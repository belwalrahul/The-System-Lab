import { fns, HTTP, isModel, isSerializer, isTask, routeEdge, urlHost } from './project'
import { callsIn, dotted, strings, strOf, type Cls, type Expr, type Fn, type PyFile } from './python'
import type { Loc, Project, Route, Step } from './types'

const last = (s: string) => s.slice(s.lastIndexOf('.') + 1)
const join = (a: string, b: string) => `${a}${b}`.replace(/\/{2,}/g, '/')
const clean = (s: string) => s.replace(/^\^/, '').replace(/\$$/, '').replace(/\\([/.-])/g, '$1').replace(/\/\?$/, '/').replace(/\(\?P<(\w+)>(?:[^()]|\([^()]*\))*\)/g, '<$1>')

const ACTIONS: Record<string, [string, boolean]> = { list: ['GET', false], create: ['POST', false], retrieve: ['GET', true], update: ['PUT', true], partial_update: ['PATCH', true], destroy: ['DELETE', true] }
const VERBS = ['get', 'post', 'put', 'patch', 'delete']
/** Which behaviour each DRF or Django base class brings with it. */
const GENERIC: Record<string, Record<string, string>> = {
  ListAPIView: { get: 'list' }, CreateAPIView: { post: 'create' }, RetrieveAPIView: { get: 'retrieve' }, UpdateAPIView: { put: 'update', patch: 'partial_update' }, DestroyAPIView: { delete: 'destroy' },
  ListCreateAPIView: { get: 'list', post: 'create' }, RetrieveUpdateAPIView: { get: 'retrieve', put: 'update', patch: 'partial_update' }, RetrieveDestroyAPIView: { get: 'retrieve', delete: 'destroy' },
  RetrieveUpdateDestroyAPIView: { get: 'retrieve', put: 'update', patch: 'partial_update', delete: 'destroy' },
  ListView: { get: 'list' }, DetailView: { get: 'retrieve' }, TemplateView: { get: 'get' }, RedirectView: { get: 'get' }, FormView: { get: 'get', post: 'post' }, CreateView: { get: 'get', post: 'create' }, UpdateView: { get: 'get', post: 'update' }, DeleteView: { get: 'get', post: 'destroy' }, LoginView: { get: 'get', post: 'post' }, LogoutView: { post: 'post' },
}
const MIXIN: Record<string, string[]> = { ModelViewSet: Object.keys(ACTIONS), ReadOnlyModelViewSet: ['list', 'retrieve'], ListModelMixin: ['list'], CreateModelMixin: ['create'], RetrieveModelMixin: ['retrieve'], UpdateModelMixin: ['update', 'partial_update'], DestroyModelMixin: ['destroy'] }

/** A piece of a URL. What the code only knows at run time stays visible as {name}. */
const piece = (p: Project, f: PyFile, e: Expr | undefined) => (e ? p.res.text(f, e) ?? (e.k === 'name' || e.k === 'attr' ? `{${last(dotted(e))}}/` : undefined) : undefined)

interface Draft { method: string; path: string; file: PyFile; cls?: Cls; fn?: Fn; action?: string; label: string; declared: Loc; framework: Route['framework']; guard?: { name: string; loc: Loc } }

export function findRoutes(p: Project) {
  const { res } = p
  const drafts: Draft[] = []
  const giveUp = (what: string, why: string, loc: Loc): void => { p.unresolved.push({ what, why, loc }) }

  function classRoutes(path: string, file: PyFile, cls: Cls, declared: Loc, map?: Record<string, string>) {
    const bases = res.bases(file, cls).map(last)
    const methods: Record<string, string> = map ?? {}
    if (!map) {
      for (const b of bases) Object.assign(methods, GENERIC[b])
      for (const v of VERBS) if (res.method(file, cls, v)) methods[v] = v
    }
    const drf = res.bases(file, cls).some((b) => b.startsWith('rest_framework'))
    if (!Object.keys(methods).length) giveUp(`${cls.name} at ${path}`, 'The HTTP methods of this view are decided by code outside the project', declared)
    for (const [verb, action] of Object.entries(methods)) {
      const m = res.method(file, cls, action) ?? res.method(file, cls, verb)
      drafts.push({ method: verb.toUpperCase(), path, file, cls, fn: m?.fn, action, label: map ? `${cls.name}.${action}` : cls.name, declared, framework: drf ? 'DRF' : 'Django' })
    }
  }

  function router(file: PyFile, name: string, prefix: string) {
    const t = res.name(file, name)
    const at = t?.k === 'var' ? t.file : file
    const v = t?.k === 'var' ? t.name : name
    const regs = [...at.calls, ...fns(at).flatMap((f) => f.calls)].filter((c) => c.text === `${v}.register`)
    if (!regs.length) giveUp(`Router ${name}`, 'No register() calls were found for this router', { file: at.path, line: 1 })
    const slash = t?.k === 'var' && t.value.k === 'call' && t.value.kw.trailing_slash?.k === 'bool' && !t.value.kw.trailing_slash.v ? '' : '/'
    for (const c of regs) {
      const loc = { file: at.path, line: c.line }
      const pre = strOf(c.expr.args[0] ?? c.expr.kw.prefix)
      const vs = c.expr.args[1] ?? c.expr.kw.viewset
      const k = vs && res.expr(at, vs)
      if (pre === undefined || k?.k !== 'cls') { giveUp(`${v}.register(${pre ?? '…'})`, 'The viewset or its prefix is not written out in the code', loc); continue }
      const base = join(`${prefix}/`, clean(pre))
      const { file: vf, cls } = k
      const names = res.bases(vf, cls).map(last)
      const actions = new Set(names.flatMap((n) => MIXIN[n] ?? []))
      for (const a of Object.keys(ACTIONS)) if (res.method(vf, cls, a)) actions.add(a)
      const key = strOf(res.attr(vf, cls, 'lookup_url_kwarg')?.value) ?? strOf(res.attr(vf, cls, 'lookup_field')?.value) ?? 'pk'
      for (const [a, [method, detail]] of Object.entries(ACTIONS)) if (actions.has(a)) drafts.push({ method, path: base + (detail ? `/<${key}>` : '') + slash, file: vf, cls, fn: res.method(vf, cls, a)?.fn, action: a, label: `${cls.name}.${a}`, declared: loc, framework: 'DRF' })
      for (const m of cls.methods) for (const d of m.decorators) {
        if (d.expr.k !== 'call' || last(dotted(d.expr.fn)) !== 'action') continue
        const detail = d.expr.kw.detail?.k === 'bool' && d.expr.kw.detail.v
        const verbs = strings(d.expr.kw.methods)
        for (const verb of verbs.length ? verbs : ['get']) drafts.push({ method: verb.toUpperCase(), path: `${base}${detail ? `/<${key}>` : ''}/${clean(strOf(d.expr.kw.url_path) ?? m.name)}${slash}`, file: vf, cls, fn: m, action: m.name, label: `${cls.name}.${m.name}`, declared: loc, framework: 'DRF' })
      }
      routeEdge(p, at.path, vf.path, loc, 'routes to')
    }
  }

  function view(e: Expr, path: string, file: PyFile, loc: Loc): void {
    if (e.k === 'call') {
      const text = dotted(e.fn)
      if (text.endsWith('.as_view')) {
        const t = res.name(file, text.replace(/\.as_view$/, ''))
        if (t?.k === 'cls') {
          const map = e.args[0]?.k === 'dict' ? Object.fromEntries(e.args[0].items.map(([a, b]) => [strOf(a) ?? '', strOf(b) ?? ''])) : undefined
          classRoutes(path, t.file, t.cls, loc, map)
          return routeEdge(p, file.path, t.file.path, loc, 'routes to')
        }
        const ext = t?.k === 'ext' ? last(t.name.replace(/\.as_view$/, '')) : ''
        for (const [verb] of Object.entries(GENERIC[ext] ?? { get: '' })) drafts.push({ method: verb.toUpperCase(), path, file, label: ext || text, declared: loc, framework: 'Django' })
        return
      }
      // Something like cache_page(60)(view) or csrf_exempt(view): look at the innermost argument.
      const inner = e.args.find((a) => a.k !== 'str' && a.k !== 'num')
      if (inner) return view(inner, path, file, loc)
    }
    const t = res.expr(file, e)
    if (t?.k === 'fn') {
      const api = t.fn.decorators.find((d) => last(dotted(d.expr).replace(/\(\)$/, '')) === 'api_view')
      const only = t.fn.decorators.find((d) => /require_(http_methods|GET|POST|safe)/.test(dotted(d.expr)))
      const verbs = api ? (strings(api.expr).length ? strings(api.expr) : ['GET']) : only ? (strings(only.expr).length ? strings(only.expr) : [/POST/.test(dotted(only.expr)) ? 'POST' : 'GET']) : ['ANY']
      for (const m of verbs) drafts.push({ method: m.toUpperCase(), path, file: t.file, fn: t.fn, label: t.fn.name, declared: loc, framework: api ? 'DRF' : 'Django' })
      return routeEdge(p, file.path, t.file.path, loc, 'routes to')
    }
    giveUp(`Handler of ${path}`, t?.k === 'ext' ? `It comes from ${t.name.split('.')[0]}, outside this project` : 'The view is created at run time', loc)
  }

  function patterns(e: Expr, prefix: string, file: PyFile, seen: Set<string>): void {
    if (e.k === 'list' || e.k === 'many') return e.items.forEach((x) => patterns(x, prefix, file, seen))
    if (e.k === 'name') { const t = res.expr(file, e); if (t?.k === 'var' && !seen.has(`${t.file.path}#${t.name}`)) patterns(t.value, prefix, t.file, new Set([...seen, `${t.file.path}#${t.name}`])); return }
    if (e.k === 'attr' && e.v === 'urls') return router(file, dotted(e.of), prefix.replace(/\/$/, ''))
    if (e.k !== 'call') return
    const name = last(dotted(e.fn))
    const loc = { file: file.path, line: e.line }
    if (!/^(path|re_path|url)$/.test(name)) { if (name !== 'static') e.args.forEach((a) => patterns(a, prefix, file, seen)); return }
    const raw = piece(p, file, e.args[0] ?? e.kw.route)
    if (raw === undefined) return giveUp(`${name}(…)`, 'The URL is built at run time', loc)
    const path = join(prefix, clean(raw))
    const target = e.args[1] ?? e.kw.view
    if (target?.k === 'call' && last(dotted(target.fn)) === 'include') {
      const inc = target.args[0]?.k === 'list' && target.args[0].items.length === 2 && strOf(target.args[0].items[1]) !== undefined ? target.args[0].items[0] : target.args[0]
      const s = strOf(inc)
      if (s !== undefined) {
        const m = res.modules.get(s)
        if (!m) return giveUp(`include("${s}")`, 'These routes belong to an installed package', loc)
        routeEdge(p, file.path, m.path, loc, 'includes routes of')
        return urls(m, path, seen)
      }
      const t = inc && (inc.k === 'name' || inc.k === 'attr') && !(inc.k === 'attr' && inc.v === 'urls') ? res.expr(file, inc) : undefined
      if (t?.k === 'mod') return urls(t.file, path, seen)
      if (inc) return patterns(inc, path, file, seen)
      return
    }
    if (target?.k === 'attr' && dotted(target) === 'admin.site.urls') return void drafts.push({ method: 'ANY', path, file, label: 'Django admin', declared: loc, framework: 'Django' })
    if (target) view(target, path, file, loc)
  }
  function urls(m: PyFile, prefix: string, seen: Set<string>) {
    if (seen.has(m.path + prefix)) return
    const s = new Set([...seen, m.path + prefix])
    for (const a of m.assigns) if (a.name === 'urlpatterns') patterns(a.value, prefix, m, s)
  }

  const live = p.files.filter((f) => !['test', 'migration'].includes(p.kindOf.get(f.path)!))
  const rootNames = live.flatMap((f) => f.assigns.filter((a) => a.name === 'ROOT_URLCONF').map((a) => strOf(a.value)))
  const rootFiles = [...new Set(rootNames)].map((n) => n && res.modules.get(n)).filter((f): f is PyFile => !!f)
  const all = live.filter((f) => f.assigns.some((a) => a.name === 'urlpatterns'))
  // Without ROOT_URLCONF, start from modules nobody includes.
  const included = new Set(all.flatMap((f) => f.assigns.filter((a) => a.name === 'urlpatterns').flatMap((a) => callsIn(a.value).filter((c) => last(dotted(c.fn)) === 'include').flatMap((c) => strings(c.args[0])))))
  for (const f of rootFiles.length ? rootFiles : all.filter((x) => !included.has(x.module))) urls(f, '/', new Set())

  // Flask and FastAPI declare routes with decorators, and nest them with prefixes.
  interface Unit { file: PyFile; name: string; prefix: string; kind: 'Flask' | 'FastAPI'; parents: { unit?: Unit; prefix: string }[] }
  const units: Unit[] = []
  for (const f of live) for (const [name, v] of [...f.assigns.map((a) => [a.name, a.value] as const), ...fns(f).flatMap((fn) => Object.entries(fn.locals))]) {
    if (v.k !== 'call') continue
    const n = res.ext(f, dotted(v.fn))
    const kind = /^flask(\.\w+)*\.(Flask|Blueprint)$/.test(n) ? 'Flask' : /^fastapi(\.\w+)*\.(FastAPI|APIRouter)$/.test(n) ? 'FastAPI' : undefined
    if (kind) units.push({ file: f, name, kind, prefix: piece(p, f, v.kw.prefix ?? v.kw.url_prefix) ?? '', parents: [] })
  }
  const unit = (f: PyFile, text: string) => { const t = res.name(f, text); return units.find((u) => (t?.k === 'var' ? u.file === t.file && u.name === t.name : u.file === f && u.name === text)) }
  for (const f of live) for (const c of [...f.calls, ...fns(f).flatMap((fn) => fn.calls)]) {
    if (!/\.(include_router|register_blueprint)$/.test(c.text) || !c.expr.args[0]) continue
    const child = unit(f, dotted(c.expr.args[0])) ?? units.find((u) => fns(f).some((fn) => fn.name && u.file === f && u.name === dotted(c.expr.args[0])))
    const parent = unit(f, c.text.replace(/\.\w+$/, ''))
    const pre = piece(p, f, c.expr.kw.prefix ?? c.expr.kw.url_prefix)
    if (child) { child.parents.push({ unit: parent, prefix: child.kind === 'Flask' && pre !== undefined ? pre : (pre ?? '') + (child.kind === 'FastAPI' ? child.prefix : pre === undefined ? child.prefix : '') }); routeEdge(p, f.path, child.file.path, { file: f.path, line: c.line }, 'includes routes of') }
    else giveUp(c.text, 'The included router could not be traced', { file: f.path, line: c.line })
  }
  const prefixes = (u: Unit, depth = 0): string[] => (u.parents.length && depth < 6 ? u.parents.flatMap((x) => (x.unit && x.unit.parents.length ? prefixes(x.unit, depth + 1) : [x.unit && !x.unit.parents.length ? x.unit.prefix : '']).map((b) => b + x.prefix)) : [u.prefix])
  if (units.length) for (const f of live) for (const fn of fns(f)) for (const d of fn.decorators) {
    if (d.expr.k !== 'call' || d.expr.fn.k !== 'attr') continue
    const verb = d.expr.fn.v
    const u = /^(route|api_route|get|post|put|patch|delete|websocket)$/.test(verb) ? unit(f, dotted(d.expr.fn.of)) : undefined
    if (!u) continue
    const raw = strOf(d.expr.args[0] ?? d.expr.kw.path ?? d.expr.kw.rule)
    const loc = { file: f.path, line: d.line }
    if (raw === undefined) { giveUp(`@${dotted(d.expr)}`, 'The URL is built at run time', loc); continue }
    const verbs = /route$/.test(verb) ? (strings(d.expr.kw.methods).length ? strings(d.expr.kw.methods) : ['GET']) : [verb === 'websocket' ? 'WS' : verb]
    const before = u.kind === 'Flask' ? live.flatMap((x) => fns(x).filter((y) => y.decorators.some((z) => /\.before_request$/.test(dotted(z.expr)) && unit(x, dotted(z.expr).replace(/\.\w+$/, '')) === u)).map((y) => ({ name: y.name, loc: { file: x.path, line: y.line } })))[0] : undefined
    for (const pre of new Set(prefixes(u))) for (const m of verbs) drafts.push({ method: m.toUpperCase(), path: join('/', pre + raw), file: f, fn, label: fn.qual, declared: loc, framework: u.kind, guard: before })
  }

  const seen = new Set<string>()
  for (const d of drafts) {
    const id = `${d.method} ${d.path}`
    if (seen.has(id)) continue
    seen.add(id)
    p.routes.push(finish(p, d, id))
  }
  p.routes.sort((a, b) => a.path.localeCompare(b.path) || VERBS.indexOf(a.method.toLowerCase()) - VERBS.indexOf(b.method.toLowerCase()))
}

function settingsValue(p: Project, dict: string, key: string) {
  for (const f of p.files) for (const a of f.assigns) if (a.name === dict && a.value.k === 'dict') { const v = a.value.items.find(([k]) => strOf(k) === key); if (v) return { value: v[1], loc: { file: f.path, line: a.line } } }
}
const names = (e: Expr): string[] => (e.k === 'list' || e.k === 'many' ? e.items.flatMap(names) : e.k === 'str' ? [last(e.v)] : e.k === 'call' ? [last(dotted(e.fn))] : e.k === 'none' ? [] : [last(dotted(e))])

function permission(p: Project, d: Draft): Route['auth'] {
  const { res } = p
  const at = (f: PyFile, line: number) => ({ file: f.path, line })
  const list = (e: Expr, loc: Loc): Route['auth'] => { const n = names(e); return n.length ? { text: n.join(', '), source: 'declared', loc } : { text: 'Open to everyone', source: 'declared', loc } }
  for (const dec of d.fn?.decorators ?? []) {
    const n = last(dotted(dec.expr).replace(/\(\)$/, ''))
    if (n === 'action' && dec.expr.k === 'call' && dec.expr.kw.permission_classes) return list(dec.expr.kw.permission_classes, at(d.file, dec.line))
    if (n === 'permission_classes' && dec.expr.k === 'call') return list(dec.expr.args[0] ?? { k: 'none' }, at(d.file, dec.line))
    if (/login_required|permission_required|user_passes_test|jwt_required|staff_member_required|auth_required/.test(n)) return { text: n, source: 'declared', loc: at(d.file, dec.line) }
  }
  if (d.cls) {
    const m = res.method(d.file, d.cls, 'get_permissions')
    if (m) return { text: 'Chosen by get_permissions()', source: 'runtime', loc: at(m.file, m.fn.line) }
    const a = res.attr(d.file, d.cls, 'permission_classes')
    if (a) return list(a.value, at(a.file, a.line))
    const mix = res.bases(d.file, d.cls).map(last).find((b) => /(LoginRequired|PermissionRequired|UserPassesTest|AccessMixin)/.test(b))
    if (mix) return { text: mix, source: 'declared', loc: at(d.file, d.cls.line) }
  }
  if (d.framework === 'FastAPI' && d.fn) {
    // Depends() can sit in a default value, in the decorator, or in a named Annotated type.
    const types = d.fn.params.flatMap((x) => { const t = x.type && /^[\w.]+$/.test(x.type) ? res.name(d.file, x.type) : undefined; return t?.k === 'var' ? callsIn(t.value) : [] })
    const deps = [...d.fn.calls.map((c) => c.expr), ...d.fn.decorators.flatMap((x) => callsIn(x.expr)), ...types].filter((c) => /(^|\.)(Depends|Security)$/.test(dotted(c.fn))).map((c) => (c.args[0] ? dotted(c.args[0]) : '')).filter((x) => /user|auth|token|admin|permission|key/i.test(x))
    if (deps.length) return { text: [...new Set(deps)].join(', '), source: 'declared', loc: at(d.file, d.fn.line) }
  }
  if (d.framework === 'Flask' && d.guard) return { text: `Checked by ${d.guard.name}() before each request`, source: 'runtime', loc: d.guard.loc }
  if (d.framework === 'DRF') {
    const def = settingsValue(p, 'REST_FRAMEWORK', 'DEFAULT_PERMISSION_CLASSES')
    if (def) return { text: `${names(def.value).join(', ') || 'AllowAny'} (project default)`, source: 'default', loc: def.loc }
    return { text: 'None. DRF allows everyone by default', source: 'none' }
  }
  return { text: d.label === 'Django admin' ? 'Staff login (Django admin)' : 'None found', source: d.label === 'Django admin' ? 'default' : 'none' }
}

export function serializerFields(p: Project, f: PyFile, c: Cls): string[] {
  const meta = c.inner.find((i) => i.name === 'Meta')
  const listed = strings(meta?.attrs.fields?.value)
  const own = Object.entries(c.attrs).filter(([, a]) => a.value.k === 'call' || a.type).map(([n]) => n)
  const inherited = c.bases.flatMap((b) => { const t = p.res.expr(f, b); return t?.k === 'cls' ? serializerFields(p, t.file, t.cls) : [] })
  return [...new Set(listed.length ? listed.map((x) => (x === '__all__' ? 'all model fields' : x)) : [...inherited, ...own])]
}

function finish(p: Project, d: Draft, id: string): Route {
  const { res } = p
  const entry = d.fn ?? d.cls
  const loc = entry ? { file: d.file.path, line: entry.line } : d.declared
  const steps: Step[] = []
  const add = (s: Step) => { if (!steps.some((x) => x.kind === s.kind && x.label === s.label)) steps.push(s) }
  const comp = (path: string) => p.byId.get(path)?.id
  const infra = (kind: Step['kind']) => p.components.filter((c) => !c.file && c.kind === kind)

  const mw = p.files.flatMap((f) => f.assigns.filter((a) => a.name === 'MIDDLEWARE').map((a) => ({ n: strings(a.value).length, loc: { file: f.path, line: a.line } }))).sort((a, b) => b.n - a.n)[0]
  if (mw && (d.framework === 'Django' || d.framework === 'DRF')) add({ kind: 'middleware', label: 'Middleware', note: `${mw.n} classes run before every view`, loc: mw.loc, certainty: 'confirmed', depth: 0 })
  const auth = permission(p, d)
  if (auth.source !== 'none') add({ kind: 'permission', label: auth.text, loc: auth.loc, certainty: auth.source === 'runtime' ? 'inferred' : 'confirmed', depth: 0 })
  add({ kind: 'view', label: d.label, loc, certainty: 'confirmed', depth: 1, comp: comp(d.file.path) })

  const schema: Route['schema'] = []
  const ser = (f: PyFile, c: Cls, role: string, depth: number) => {
    add({ kind: 'serializer', label: c.name, loc: { file: f.path, line: c.line }, certainty: 'confirmed', depth, comp: comp(f.path) })
    if (!schema.some((s) => s.name === c.name)) schema.push({ role, name: c.name, fields: serializerFields(p, f, c), loc: { file: f.path, line: c.line } })
    const m = c.inner.find((i) => i.name === 'Meta')?.attrs.model
    const t = m && res.expr(f, m.value)
    if (t?.k === 'cls') model(t.file, t.cls, depth + 1)
  }
  const model = (f: PyFile, c: Cls, depth: number) => {
    add({ kind: 'model', label: c.name, loc: { file: f.path, line: c.line }, certainty: 'confirmed', depth, comp: comp(f.path) })
    for (const x of infra('database').slice(0, 1)) add({ kind: 'database', label: x.label, loc: x.locs[0], certainty: 'configured', depth: 9, comp: x.id })
  }
  /** The class attributes behind self.queryset and self.serializer_class. */
  const attribute = (name: 'queryset' | 'model' | 'serializer_class', depth: number) => {
    const a = d.cls && res.attr(d.file, d.cls, name)
    if (!a) return
    for (const e of [a.value, ...callsIn(a.value)]) {
      const t = res.name(a.file, dotted(e.k === 'call' ? e.fn : e))
      if (t?.k !== 'cls') continue
      if (name === 'serializer_class') ser(t.file, t.cls, /POST|PUT|PATCH/.test(d.method) ? 'Request and response' : 'Response', depth)
      else model(t.file, t.cls, depth)
    }
  }
  const seen = new Set<Fn>()
  const walk = (f: PyFile, fn: Fn, depth: number) => {
    if (seen.has(fn) || depth > 5) return
    seen.add(fn)
    for (const r of fn.reads) if (r.text === 'self.queryset') attribute('queryset', 3)
    if ([...fn.reads, ...fn.calls].some((r) => /^self\.serializer_class/.test(r.text))) attribute('serializer_class', 2)
    for (const c of fn.calls) {
      const at = { file: f.path, line: c.line }
      const queued = /\.(delay|apply_async|send)$/.test(c.text)
      const t = res.call(f, fn, queued ? { ...c, text: c.text.replace(/\.(delay|apply_async|send)$/, '') } : c)
      if (t?.k === 'fn') {
        if (queued && isTask(res, t.file, t.fn)) {
          for (const b of infra('broker').slice(0, 1)) add({ kind: 'broker', label: b.label, loc: at, certainty: 'configured', depth: 9, comp: b.id })
          add({ kind: 'task', label: t.fn.name, note: 'Runs later, in a worker', loc: { file: t.file.path, line: t.fn.line }, certainty: 'confirmed', depth: 10, comp: comp(t.file.path) })
          continue
        }
        if (t.fn.cls !== d.cls?.name || t.file !== d.file) add({ kind: p.kindOf.get(t.file.path) === 'view' ? 'view' : p.kindOf.get(t.file.path) === 'util' ? 'util' : 'service', label: t.fn.qual, loc: { file: t.file.path, line: t.fn.line }, certainty: 'confirmed', depth, comp: comp(t.file.path) })
        walk(t.file, t.fn, depth + 1)
      } else if (t?.k === 'cls') {
        if (isModel(res, t.file, t.cls)) model(t.file, t.cls, depth + 1)
        else if (isSerializer(res, t.file, t.cls)) ser(t.file, t.cls, c.expr.kw.data ? 'Request' : 'Response', depth)
      } else if (t?.k === 'ext') {
        if (/^django\.core\.cache\.(cache|caches)\./.test(t.name)) for (const b of infra('cache').slice(0, 1)) add({ kind: 'cache', label: b.label, loc: at, certainty: 'configured', depth: 9, comp: b.id })
        if (HTTP.test(t.name)) { const h = urlHost(p, f, c.expr.args[0], fn) ?? 'External service'; add({ kind: 'external', label: h, loc: at, certainty: 'inferred', depth: 9, comp: `external:${h}` }) }
      }
    }
  }
  if (d.fn) walk(d.file, d.fn, 2)
  if (d.cls) {
    // Generic views reach their data through class attributes and hooks, not through visible calls.
    const generic = !d.fn || d.fn.calls.some((c) => /^self\.(get_object|get_queryset|get_serializer|filter_queryset|paginate_queryset)$/.test(c.text)) || d.fn.calls.some((c) => c.text.startsWith('super().'))
    if (generic) {
      const q = res.method(d.file, d.cls, 'get_queryset')
      if (q) walk(q.file, q.fn, 2)
      if (!q || q.fn.calls.some((c) => c.text === 'super().get_queryset')) { attribute('queryset', 3); attribute('model', 3) }
      const s = res.method(d.file, d.cls, 'get_serializer_class')
      if (!d.fn || d.fn.calls.some((c) => c.text === 'self.get_serializer')) {
        attribute('serializer_class', 2)
        if (s) add({ kind: 'serializer', label: 'Chosen by get_serializer_class()', loc: { file: s.file.path, line: s.fn.line }, certainty: 'inferred', depth: 2 })
      }
    }
  }
  if (d.framework === 'FastAPI' && d.fn) {
    const body = d.fn.params.map((x) => x.type && /^[\w.]+$/.test(x.type) ? res.name(d.file, x.type) : undefined)
    for (const t of body) if (t?.k === 'cls' && isSerializer(res, t.file, t.cls)) ser(t.file, t.cls, 'Request', 2)
    for (const x of d.fn.decorators) if (x.expr.k === 'call' && x.expr.kw.response_model) { const e = x.expr.kw.response_model; const t = res.expr(d.file, e.k === 'sub' ? e.of : e); if (t?.k === 'cls') ser(t.file, t.cls, 'Response', 2) }
  }
  steps.sort((a, b) => a.depth - b.depth)
  const name = d.cls ? `${d.cls.name}${d.label.includes('.') ? `.${d.action}` : ''}` : d.fn?.name ?? d.label
  return { id, method: d.method, path: d.path, framework: d.framework, handler: `${d.file.module}.${name}`, runtime: `${d.file.module}.${name}`, loc, declared: d.declared, auth, schema, steps, doc: d.fn?.doc?.split('\n')[0] }
}
