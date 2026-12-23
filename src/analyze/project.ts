import { parse as parseToml } from 'smol-toml'
import { parseAllDocuments } from 'yaml'
import type { Imported, OnProgress } from './files'
import { findProblems } from './findings'
import { callsIn, dotted, moduleOf, parsePython, strings, strOf, type Call, type Cls, type Expr, type Fn, type PyFile } from './python'
import { Resolver } from './resolve'
import { findRoutes } from './routes'
import { STDLIB } from './stdlib'
import type { Certainty, Component, CompKind, Dependency, Edge, EdgeKind, Loc, Project, Unresolved } from './types'

const last = (s: string) => s.slice(s.lastIndexOf('.') + 1)
export const HTTP = /^(requests|httpx)(\.\w+)*\.(get|post|put|patch|delete|head|request|stream)$|^urllib\.request\.urlopen$/
const VIEWY = /(View|ViewSet|Resource|MethodView)$/

/** SQLModel classes are tables only with table=True. The rest describe requests and responses. */
const sqlmodel = (res: Resolver, f: PyFile, c: Cls) => (res.bases(f, c).some((b) => b === 'sqlmodel.SQLModel') ? c.kw.table?.k === 'bool' && c.kw.table.v : undefined)

export function isModel(res: Resolver, f: PyFile, c: Cls) {
  const sql = sqlmodel(res, f, c)
  if (sql !== undefined) return sql
  return res.bases(f, c).some((b) => /(^|\.)models\.Model$|^django\.contrib\.auth\.models\.(AbstractUser|AbstractBaseUser)|(^|\.)(MPTTModel|TimeStampedModel|DeclarativeBase)$|(^|\.)db\.Model$|^Base$|\.Base$/.test(b))
}
export const isSerializer = (res: Resolver, f: PyFile, c: Cls) => res.bases(f, c).some((b) => /Serializer$|^pydantic\.BaseModel$|^marshmallow\.Schema$/.test(b)) || sqlmodel(res, f, c) === false
export const isView = (res: Resolver, f: PyFile, c: Cls) => res.bases(f, c).some((b) => VIEWY.test(b))
export const isTask = (res: Resolver, f: PyFile, fn: Fn) => fn.decorators.some((d) => { const n = res.ext(f, dotted(d.expr)); return /^celery\.shared_task$|(^|\.)(app|celery\w*)\.task$|^(dramatiq\.actor|django_rq\.job|rq\.decorators\.job)$/.test(n) || /\.task(\(\))?$/.test(dotted(d.expr)) })

function classify(res: Resolver, f: PyFile): CompKind | 'test' | 'migration' {
  const p = f.path
  if (/(^|\/)(tests?|testing)\/|(^|\/)(test_[^/]*|[^/]*_test|tests|conftest)\.py$/.test(p)) return 'test'
  if (/(^|\/)(migrations|alembic|versions)\//.test(p)) return 'migration'
  const base = p.slice(p.lastIndexOf('/') + 1)
  if (/^(manage|wsgi|asgi)\.py$/.test(base)) return 'entry'
  if (/settings/.test(p) || /^(config|conf|apps|admin|celery|gunicorn\w*)\.py$/.test(base)) return 'config'
  if (f.assigns.some((a) => a.name === 'urlpatterns')) return 'urls'
  const every = [...f.functions, ...f.classes.flatMap((c) => c.methods)]
  if (f.functions.some((x) => isTask(res, f, x))) return 'task'
  if (f.assigns.some((a) => a.value.k === 'call' && /^(flask\.Flask|fastapi\.FastAPI)$/.test(res.ext(f, dotted(a.value.fn))))) return 'entry'
  if (f.classes.some((c) => isView(res, f, c)) || every.some((x) => x.decorators.some((d) => /(^|\.)(api_view|route|get|post|put|patch|delete|require_\w+|login_required)\(?\)?$/.test(dotted(d.expr))))) return 'view'
  if (f.classes.some((c) => isModel(res, f, c))) return 'model'
  if (f.classes.some((c) => isSerializer(res, f, c))) return 'serializer'
  if (/^(views?|viewsets?|endpoints?|routers?|routes?)\.py$/.test(base) || every.some((x) => x.params[0]?.name === 'request')) return 'view'
  if (/service|repositor|usecase|domain|gateway|client|selector|manager|provider/.test(p)) return 'service'
  if (/util|helper|common|const|enum|exception|middleware|permission|validator|schema/.test(p)) return 'util'
  return every.length ? 'service' : 'util'
}

export async function analyze(src: Imported, on: OnProgress = () => {}, signal?: AbortSignal): Promise<Project> {
  const py = src.files.filter((f) => f.path.endsWith('.py'))
  // Imports are written relative to a source root, which is not always the repository root.
  const roots = [...new Set(py.filter((f) => /(^|\/)manage\.py$/.test(f.path)).map((f) => f.path.replace(/manage\.py$/, '')))]
  for (const d of ['src/', 'app/', 'backend/']) if (py.some((f) => f.path.startsWith(d)) && !src.files.some((f) => f.path === `${d}__init__.py`) && !py.some((f) => new RegExp(`^\\s*(from|import) ${d.slice(0, -1)}\\b`, 'm').test(f.text))) roots.push(d)
  roots.sort((a, b) => b.length - a.length)
  const files: PyFile[] = []
  const unresolved: Unresolved[] = []
  for (let i = 0; i < py.length; i++) {
    signal?.throwIfAborted()
    const f = py[i]
    try { files.push(parsePython(f.path, f.text, roots.find((r) => f.path.startsWith(r)) ?? '')) }
    catch { unresolved.push({ what: f.path, why: 'This file could not be parsed', loc: { file: f.path, line: 1 } }) }
    if (i % 15 === 0) { on({ stage: 'Reading the code', done: i, total: py.length }); await new Promise((r) => setTimeout(r)) }
  }
  on({ stage: 'Connecting the parts', done: py.length, total: py.length })
  await new Promise((r) => setTimeout(r))
  const res = new Resolver(files)
  const kindOf = new Map(files.map((f) => [f.path, classify(res, f)]))
  const appOf = (path: string) => {
    const r = roots.find((x) => path.startsWith(x)) ?? ''
    const parts = path.slice(r.length).split('/')
    // Django keeps apps in a folder such as apps/ often enough to look one level deeper.
    if (parts.length > 2 && /^(apps|modules|src|app|project)$/.test(parts[0])) return parts[1]
    return parts.length > 1 ? parts[0] : 'project'
  }
  const p: Project = {
    source: src, name: src.name, at: Date.now(), frameworks: [], files, res, kindOf, appOf, components: [], edges: [], routes: [], deps: [],
    imports: [], cycles: [], findings: [], unresolved, callers: new Map(), callees: new Map(), byId: new Map(), edgeOf: new Map(),
  }
  for (const f of files) if (f.errors.length) unresolved.push({ what: f.path, why: `Some lines could not be parsed (${f.errors.slice(0, 5).join(', ')})`, loc: { file: f.path, line: f.errors[0] } })
  moduleImports(p)
  dependencies(p)
  graph(p)
  signal?.throwIfAborted()
  findRoutes(p)
  await new Promise((r) => setTimeout(r))
  findProblems(p)
  return p
}

function moduleImports(p: Project) {
  const had = new Set<string>()
  for (const f of p.files) for (const i of f.imports) {
    if (i.typing) continue
    const to = (i.name && p.res.modules.get(`${i.module}.${i.name}`)) || p.res.modules.get(i.module)
    const key = `${f.path}>${to?.path}>${i.top}`
    if (to && to !== f && !had.has(key) && had.add(key)) p.imports.push({ from: f.path, to: to.path, top: i.top, loc: { file: f.path, line: i.line } })
  }
  // Tarjan's strongly connected components over imports that run at load time.
  const next = new Map<string, string[]>()
  for (const i of p.imports) if (i.top) next.set(i.from, [...(next.get(i.from) ?? []), i.to])
  const idx = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const on = new Set<string>()
  let n = 0
  for (const start of p.files.map((f) => f.path)) {
    if (idx.has(start)) continue
    const work: [string, number][] = [[start, 0]]
    while (work.length) {
      const top = work[work.length - 1]
      const [v, i] = top
      if (i === 0) { idx.set(v, n); low.set(v, n++); stack.push(v); on.add(v) }
      const w = next.get(v)?.[i]
      if (w !== undefined) {
        top[1]++
        if (!idx.has(w)) work.push([w, 0])
        else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!))
        if (i === 0 && top[1] === 0) top[1] = 1
        continue
      }
      work.pop()
      if (work.length) { const u = work[work.length - 1][0]; low.set(u, Math.min(low.get(u)!, low.get(v)!)) }
      if (low.get(v) === idx.get(v)) {
        const c: string[] = []
        let w2: string
        do { w2 = stack.pop()!; on.delete(w2); c.push(w2) } while (w2 !== v)
        if (c.length > 1) p.cycles.push(c.sort())
      }
    }
  }
}

const DIST: Record<string, string> = {
  rest_framework: 'djangorestframework', PIL: 'pillow', yaml: 'pyyaml', dotenv: 'python-dotenv', jwt: 'pyjwt', corsheaders: 'django-cors-headers', django_filters: 'django-filter', environ: 'django-environ',
  bs4: 'beautifulsoup4', dateutil: 'python-dateutil', cv2: 'opencv-python', sklearn: 'scikit-learn', psycopg2: 'psycopg2-binary', MySQLdb: 'mysqlclient', storages: 'django-storages', debug_toolbar: 'django-debug-toolbar',
  drf_spectacular: 'drf-spectacular', drf_yasg: 'drf-yasg', rest_framework_simplejwt: 'djangorestframework-simplejwt', django_redis: 'django-redis', whitenoise: 'whitenoise', attr: 'attrs', google: 'google-*', flask_sqlalchemy: 'flask-sqlalchemy', django_celery_beat: 'django-celery-beat', pydantic_settings: 'pydantic-settings', jose: 'python-jose', multipart: 'python-multipart', dj_database_url: 'dj-database-url', magic: 'python-magic', crum: 'django-crum',
}
const norm = (s: string) => s.toLowerCase().replaceAll(/[_.]+/g, '-')

function dependencies(p: Project) {
  const declared = new Map<string, { name: string; spec: string; loc: Loc }>()
  const add = (raw: string, loc: Loc) => {
    const m = /^\s*([A-Za-z0-9][\w.-]*)(?:\[[^\]]*\])?\s*([^;#]*)/.exec(raw)
    if (m && !declared.has(norm(m[1]))) declared.set(norm(m[1]), { name: m[1], spec: m[2].trim(), loc })
  }
  for (const f of p.source.files) {
    const lines = f.text.split('\n')
    const at = (s: string) => ({ file: f.path, line: Math.max(1, lines.findIndex((l) => l.includes(s)) + 1) })
    if (/requirements[^/]*\.(txt|in)$|requirements\/[^/]+\.txt$/.test(f.path)) lines.forEach((l, i) => !/^\s*(#|-|$|git\+|https?:)/.test(l) && add(l, { file: f.path, line: i + 1 }))
    else if (/pyproject\.toml$|Pipfile$/.test(f.path)) {
      try {
        const t = parseToml(f.text) as Record<string, any>
        for (const d of [...(t.project?.dependencies ?? []), ...Object.values(t.project?.['optional-dependencies'] ?? {}).flat(), ...Object.values(t['dependency-groups'] ?? {}).flat()] as unknown[]) if (typeof d === 'string') add(d, at(d))
        const poetry = { ...t.tool?.poetry?.dependencies, ...t.tool?.poetry?.group?.dev?.dependencies, ...t.packages }
        for (const [k, v] of Object.entries(poetry)) if (k !== 'python') add(`${k} ${typeof v === 'string' ? v : (v as { version?: string })?.version ?? ''}`, at(k))
        p.python ??= t.project?.['requires-python'] ?? t.tool?.poetry?.dependencies?.python ?? t.requires?.python_version
      } catch { p.unresolved.push({ what: f.path, why: 'This manifest could not be parsed', loc: { file: f.path, line: 1 } }) }
    } else if (/Dockerfile/.test(f.path)) p.python ??= /^FROM\s+\S*python:(\d[\d.]*)/im.exec(f.text)?.[1]
  }
  const used = new Map<string, Set<string>>()
  for (const f of p.files) for (const i of f.imports) {
    const top = i.module.split('.')[0]
    if (!top || STDLIB.has(top) || p.res.modules.has(top) || p.files.some((x) => x.module.startsWith(top + '.'))) continue
    used.set(top, (used.get(top) ?? new Set()).add(f.path))
  }
  const everything = p.source.files.filter((f) => /settings|Dockerfile|Procfile|compose|celery\.py$|config/.test(f.path)).map((f) => f.text).join('\n')
  const claimed = new Set<string>()
  // Tools that are run as commands are never imported. Count them when the project shows it uses them.
  const all = p.source.files
  const tests = all.some((f) => /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$|(^|\/)tests?\//.test(f.path))
  const toolConf = all.filter((f) => /(^|\/)(pyproject\.toml|setup\.cfg|tox\.ini|pytest\.ini|\.pre-commit-config\.ya?ml|\.flake8|mypy\.ini|\.coveragerc|Makefile|noxfile\.py)$|\.github\/workflows\//.test(f.path)).map((f) => f.text).join('\n')
  const ran = (key: string): string | undefined => {
    if (/^pytest(-|$)/.test(key) || key === 'nose2') return tests ? 'Runs the tests. The project has test files.' : undefined
    if (['coverage', 'tox', 'nox', 'black', 'ruff', 'flake8', 'mypy', 'isort', 'pylint', 'pre-commit', 'bandit'].includes(key)) {
      if (new RegExp(`\\b${key}\\b`, 'i').test(toolConf)) return 'A command-line tool, configured in the project.'
      if (key === 'coverage' && tests) return 'Measures test coverage. The project has test files.'
    }
    return undefined
  }
  for (const [key, d] of declared) {
    const hits = [...used].filter(([m]) => { const dist = norm(DIST[m] ?? m); return dist === key || norm(m) === key || (key.startsWith('google-') && m === 'google') || (key.startsWith('psycopg') && m.startsWith('psycopg')) || key === `${dist}-binary` })
    hits.forEach(([m]) => claimed.add(m))
    const usedBy = [...new Set(hits.flatMap(([, s]) => [...s]))]
    const named = !usedBy.length && (new RegExp(`\\b${key.replace(/^django-|-/g, (x) => (x === '-' ? '[-_]' : ''))}\\b`, 'i').test(everything) || (key.startsWith('psycopg') && /postgres/i.test(everything)) || (key === 'mysqlclient' && /mysql/i.test(everything)))
    const tool = usedBy.length || named ? undefined : ran(key)
    p.deps.push({ name: d.name, spec: d.spec, loc: d.loc, usedBy, status: usedBy.length || named || tool ? 'used' : 'not seen', note: usedBy.length ? undefined : named ? 'Named in configuration, not imported' : tool ?? 'Never imported. It may still be used by a plugin, a command or another package.' })
  }
  const any = declared.size > 0
  for (const [m, by] of used) if (!claimed.has(m)) {
    const code = [...by].filter((f) => p.kindOf.get(f) !== 'test')
    if (code.length || !any) p.deps.push({ name: DIST[m] ?? m, spec: '', usedBy: [...by], status: 'undeclared', note: any ? 'Imported, but missing from every manifest found. Another package may bring it in.' : 'No dependency manifest was found.' } as Dependency)
  }
  p.deps.sort((a, b) => a.name.localeCompare(b.name))
  for (const [m, name, full] of [['django', 'Django', 1], ['rest_framework', 'Django REST Framework', 1], ['flask', 'Flask', 1], ['fastapi', 'FastAPI', 1], ['celery', 'Celery', 1], ['sqlalchemy', 'SQLAlchemy', 0], ['pydantic', 'Pydantic', 0], ['graphene', 'GraphQL (Graphene)', 0], ['channels', 'Django Channels', 0], ['tornado', 'Tornado', 0], ['aiohttp', 'aiohttp', 0], ['ninja', 'Django Ninja', 0]] as const) {
    if (!used.has(m)) continue
    const d = declared.get(norm(DIST[m] ?? m))
    p.frameworks.push({ name, version: d?.spec || undefined, support: full ? 'full' : 'partial', loc: d?.loc })
  }
}

const ENGINES: [RegExp, string][] = [[/postg|psycopg/i, 'PostgreSQL'], [/mysql|maria/i, 'MySQL'], [/sqlite/i, 'SQLite'], [/oracle/i, 'Oracle'], [/mongo/i, 'MongoDB'], [/mssql|sqlserver/i, 'SQL Server'], [/redis|valkey/i, 'Redis'], [/memcache/i, 'Memcached'], [/amqp|rabbit/i, 'RabbitMQ'], [/sqs/i, 'Amazon SQS'], [/kafka/i, 'Kafka'], [/elastic|opensearch/i, 'Elasticsearch'], [/nginx|traefik|caddy|haproxy/i, 'Reverse proxy']]
const engine = (s: string) => ENGINES.find(([r]) => r.test(s))?.[1]

/** Fills in {CONSTANT} parts of an f-string from module-level text, so a host can be read. */
export function urlHost(p: Project, f: PyFile, e: Expr | undefined, fn?: Fn): string | undefined {
  let t = e?.k === 'str' ? e.v : undefined
  if (e?.k === 'name') { const l = fn?.locals[e.v]; if (l) return l.k === 'name' ? undefined : urlHost(p, f, l); const v = p.res.name(f, e.v); return v?.k === 'var' ? urlHost(p, v.file, v.value) : undefined }
  if (e?.k === 'many') return urlHost(p, f, e.items[0], fn)
  t = t?.replace(/\{([\w.]+)\}/g, (all, n: string) => { const v = p.res.name(f, n); return (v?.k === 'var' && strOf(v.value)) || all })
  return /^https?:\/\/(?:[^/@]*@)?([\w.-]+)/.exec(t ?? '')?.[1]
}

function graph(p: Project) {
  const { res } = p
  const comps = new Map<string, Component>()
  const edges = new Map<string, Edge>()
  const comp = (c: Component) => {
    const old = comps.get(c.id)
    if (!old) comps.set(c.id, c)
    else { old.locs.push(...c.locs.filter((l) => !old.locs.some((o) => o.file === l.file && o.line === l.line))); old.note ??= c.note }
    return c.id
  }
  const link = (from: string, to: string, kind: EdgeKind, certainty: Certainty, loc: Loc, note: string) => {
    if (from === to || !comps.has(from) || !comps.has(to)) return
    const k = `${from}>${to}`
    let e = edges.get(k)
    if (!e) edges.set(k, (e = { from, to, relations: [] }))
    const r = e.relations.find((x) => x.kind === kind && x.note === note)
    if (r) { if (r.locs.length < 12 && !r.locs.some((l) => l.file === loc.file && l.line === loc.line)) r.locs.push(loc) }
    else e.relations.push({ kind, certainty, locs: [loc], note })
  }
  for (const f of p.files) {
    const kind = p.kindOf.get(f.path)!
    if (kind === 'test' || kind === 'migration' || !(f.classes.length || f.functions.length || f.assigns.length || f.calls.length) || f.path.endsWith('__init__.py') && !f.functions.length && !f.classes.length) continue
    comp({ id: f.path, kind, label: last(f.module) || f.path, app: p.appOf(f.path), file: f.path, locs: [{ file: f.path, line: 1 }] })
  }

  // Infrastructure named in configuration. This says what the code asks for, not what is running.
  const infra = (kind: CompKind, name: string, loc: Loc, note?: string) => comp({ id: `${kind}:${name}`, kind, label: name, app: '', locs: [loc], note })
  let db: string | undefined
  let cache: string | undefined
  let broker: string | undefined
  const nice = (x: string) => x[0].toUpperCase() + x.slice(1)
  for (const f of p.files) {
    if (p.kindOf.get(f.path) === 'test' || p.kindOf.get(f.path) === 'migration') continue
    // Flask projects often keep settings as attributes of a Config class.
    const held = /config|settings/.test(f.path) ? f.classes.flatMap((c) => Object.entries(c.attrs).map(([name, a]) => ({ name, value: a.value, line: a.line }))) : []
    for (const a of [...f.assigns, ...held]) {
      const loc = { file: f.path, line: a.line }
      const all = strings(a.value).join(' ')
      if (a.name === 'DATABASES' && a.value.k === 'dict') for (const [k, v] of a.value.items) {
        const eng = v.k === 'dict' ? v.items.find(([n]) => strOf(n) === 'ENGINE')?.[1] : undefined
        const id = infra('database', engine(strings(eng).join(' ') || strings(v).join(' ')) ?? 'Database', loc, eng ? undefined : 'The engine is decided when the project starts')
        if (strOf(k) === 'default' || !db) db = id
      }
      if (/^(SQLALCHEMY_DATABASE_URI|DATABASE_URL|SQLALCHEMY_DATABASE_URL)$/.test(a.name)) db ??= infra('database', engine(all) ?? 'Database', loc)
      if (a.name === 'CACHES' && a.value.k === 'dict') for (const [k, v] of a.value.items) {
        const be = v.k === 'dict' ? v.items.find(([n]) => strOf(n) === 'BACKEND')?.[1] : undefined
        const b = strings(be).join(' ')
        const id = infra('cache', engine(b) ?? (/locmem/i.test(b) ? 'In-process cache' : /dummy/i.test(b) ? 'Dummy cache' : /\.db\./.test(b) ? 'Database cache' : 'Cache'), loc)
        if (strOf(k) === 'default' || !cache) cache = id
      }
      if (/^(CELERY_)?BROKER_URL$/.test(a.name)) broker ??= infra('broker', `${engine(all) ?? 'Message'} queue`, loc)
    }
    const every: [Call, Fn?][] = [...f.calls.map((c) => [c] as [Call]), ...fns(f).flatMap((fn) => fn.calls.map((c) => [c, fn] as [Call, Fn]))]
    for (const [c, fn] of every) {
      const n = res.ext(f, c.text)
      const loc = { file: f.path, line: c.line }
      if (/^sqlalchemy\.(create_engine|ext\.asyncio\.create_async_engine)$|^sqlmodel\.create_engine$/.test(n)) db ??= infra('database', engine(strings(c.expr).join(' ')) ?? 'Database', loc)
      if (n === 'celery.Celery' && c.expr.kw.broker) broker ??= infra('broker', `${engine(strings(c.expr.kw.broker).join(' ')) ?? 'Message'} queue`, loc)
      if (/^redis\.(asyncio\.)?(Redis|StrictRedis|from_url|Redis\.from_url)$/.test(n)) cache ??= infra('cache', 'Redis', loc)
      if (HTTP.test(n)) { const h = urlHost(p, f, c.expr.args[n.endsWith('.request') ? 1 : 0] ?? c.expr.kw.url, fn); link(f.path, infra('external', h ?? 'External service', loc, h ? undefined : 'The address is built at run time'), 'http', h ? 'confirmed' : 'inferred', loc, `${n}()`) }
      if (/^django\.core\.mail\.send/.test(n)) link(f.path, infra('external', 'Email server', loc), 'http', 'configured', loc, 'send_mail()')
      if (/^boto3\.(client|resource)$/.test(n)) link(f.path, infra('external', `AWS ${strings(c.expr.args[0]).join('') || ''}`.trim(), loc), 'http', 'inferred', loc, `${n}()`)
    }
  }
  if (!db && p.files.some((f) => f.classes.some((c) => isModel(res, f, c)))) {
    const f = p.files.find((x) => x.classes.some((c) => isModel(res, x, c)))!
    db = infra('database', 'Database', { file: f.path, line: 1 }, 'Models exist, but no database configuration was found')
  }

  // Containers. One that runs a known engine is the same thing the settings point at.
  for (const s of p.source.files.filter((f) => /compose[^/]*\.ya?ml$/i.test(f.path))) {
    try {
      for (const doc of parseAllDocuments(s.text)) {
        const services = (doc as { toJS(): { services?: Record<string, { image?: string; command?: string | string[] }> } | null }).toJS()?.services ?? {}
        for (const [name, v] of Object.entries(services)) {
          const line = Math.max(1, s.text.split('\n').findIndex((l) => new RegExp(`^\\s+["']?${name.replace(/[^\w-]/g, '.')}["']?:`).test(l)) + 1)
          const loc = { file: s.path, line }
          const e = engine(v?.image ?? '')
          const command = String(v?.command ?? '')
          const same = e && [...comps.values()].filter((c) => !c.file && (c.label === e || c.label === `${e} queue`))
          if (same && same.length) same.forEach((c) => c.locs.push(loc))
          else if (/celery.*\b(worker|beat)\b/.test(command)) infra('worker', /beat/.test(command) ? 'Celery scheduler' : 'Celery worker', loc)
          else if (e) infra(e === 'Reverse proxy' ? 'container' : /Redis|Memcached/.test(e) ? 'cache' : /MQ|SQS|Kafka/.test(e) ? 'broker' : 'database', e, loc, 'Defined as a container. No code that uses it was found.')
          else infra('container', nice(name), loc, 'Container')
        }
      }
    } catch { p.unresolved.push({ what: s.path, why: 'This Compose file could not be parsed', loc: { file: s.path, line: 1 } }) }
  }
  const tasks = p.files.filter((f) => p.kindOf.get(f.path) === 'task')
  if (tasks.length) {
    broker ??= infra('broker', 'Message queue', { file: tasks[0].path, line: 1 }, 'Tasks exist, but the broker address was not found')
    const worker = comps.has('worker:Celery worker') || p.frameworks.some((f) => f.name === 'Celery') ? 'Celery worker' : 'Background worker'
    if (!comps.has(`worker:${worker}`)) infra('worker', worker, { file: tasks[0].path, line: 1 }, 'Tasks exist, so something must run them. No worker definition was found.')
    const cfg = comps.get(broker)!.locs[0]
    link(broker, `worker:${worker}`, 'queue', 'configured', cfg, 'delivers messages')
    for (const f of tasks) { const t = f.functions.find((x) => isTask(res, f, x))!; link(`worker:${worker}`, f.path, 'call', 'inferred', { file: f.path, line: t.line }, 'runs the tasks') }
  }

  // Relations found in the code itself.
  for (const f of p.files) {
    if (!comps.has(f.path)) continue
    for (const fn of [undefined, ...fns(f)]) for (const c of fn ? fn.calls : f.calls) {
      const loc = { file: f.path, line: c.line }
      const async = /\.(delay|apply_async|send)(\(\))?$/.test(c.text)
      const t = res.call(f, fn, async ? { ...c, text: c.text.replace(/\.(delay|apply_async|send)$/, '') } : c)
      if (t?.k === 'fn') {
        const task = async && isTask(res, t.file, t.fn)
        if (fn && !task) {
          push(p.callers, t.fn, { file: f, fn, line: c.line })
          push(p.callees, fn, { file: t.file, fn: t.fn, line: c.line })
        } else push(p.callers, t.fn, { file: f, fn, line: c.line })
        if (task && broker) link(f.path, broker, 'queue', 'confirmed', loc, `queues ${t.fn.name}`)
        else if (t.file !== f) link(f.path, t.file.path, 'call', 'confirmed', loc, `calls ${t.fn.qual}()`)
      } else if (t?.k === 'cls' && t.file !== f) {
        const orm = /\.(objects|query)\b/.test(c.text) || isModel(res, t.file, t.cls)
        link(f.path, t.file.path, orm ? 'data' : 'call', 'confirmed', loc, orm ? `queries ${t.cls.name}` : `uses ${t.cls.name}`)
      } else if (t?.k === 'ext' && cache && (/^django\.core\.cache\.(cache|caches)\./.test(t.name) || /^redis\./.test(t.name) && /\.(get|set|hget|hset|delete|incr|setex)$/.test(t.name))) link(f.path, cache, 'data', 'configured', loc, `cache ${last(t.name)}`)
      else if (cache && t?.k === 'var' && t.value.k === 'call' && /^redis\./.test(res.ext(t.file, dotted(t.value.fn)))) link(f.path, cache, 'data', 'configured', loc, 'uses the Redis client')
    }
    if (db && f.classes.some((c) => isModel(res, f, c))) { const m = f.classes.find((c) => isModel(res, f, c))!; link(f.path, db, 'data', 'configured', { file: f.path, line: m.line }, 'stores its tables') }
    for (const c of f.classes) for (const [name, a] of Object.entries({ ...c.attrs, ...c.inner.find((i) => i.name === 'Meta')?.attrs })) for (const e of [a.value, ...callsIn(a.value)]) {
      const t = e.k === 'name' || e.k === 'attr' ? res.expr(f, e) : e.k === 'call' ? res.expr(f, e.fn) : undefined
      if (t?.k === 'cls' && t.file !== f) link(f.path, t.file.path, isModel(res, t.file, t.cls) ? 'data' : 'call', 'confirmed', { file: f.path, line: a.line }, `${name} is ${t.cls.name}`)
    }
  }
  for (const i of p.imports) link(i.from, i.to, 'import', 'confirmed', i.loc, i.top ? 'imports' : 'imports inside a function')
  p.components = [...comps.values()]
  p.edges = [...edges.values()]
  p.byId = comps
  p.edgeOf = edges
}

export const fns = (f: PyFile): Fn[] => [...f.functions, ...f.classes.flatMap((c) => c.methods)]
function push<K, V>(m: Map<K, V[]>, k: K, v: V) { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]) }
export { moduleOf }

/** Adds route edges once routes are known. */
export function routeEdge(p: Project, from: string, to: string, loc: Loc, note: string, certainty: Certainty = 'confirmed') {
  if (from === to || !p.byId.has(from) || !p.byId.has(to)) return
  let e = p.edgeOf.get(`${from}>${to}`)
  if (!e) { p.edges.push((e = { from, to, relations: [] })); p.edgeOf.set(`${from}>${to}`, e) }
  const r = e.relations.find((x) => x.kind === 'route')
  if (r) r.locs.push(loc)
  else e.relations.unshift({ kind: 'route', certainty, locs: [loc], note })
}
