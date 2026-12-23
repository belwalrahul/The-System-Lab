import { fns, HTTP, isModel, isTask, urlHost } from './project'
import { callsIn, dotted, strings, strOf, type Cls, type Expr, type Fn, type PyFile } from './python'
import { HIDDEN } from './files'
import type { Finding, Loc, Project } from './types'

const last = (s: string) => s.slice(s.lastIndexOf('.') + 1)
const SEV = { high: 0, medium: 1, low: 2 }

export interface Relationship { name: string; to: string; many: boolean; loc: Loc }
/** Relations of a model, including the reverse side other models add to it. */
const known = new WeakMap<Cls, Relationship[]>()
export function relations(p: Project, file: PyFile, model: Cls): Relationship[] {
  const old = known.get(model)
  if (old) return old
  const out: Relationship[] = []
  const kinds = /(ForeignKey|OneToOneField|ManyToManyField)$/
  for (const [name, a] of Object.entries(model.attrs)) if (a.value.k === 'call' && kinds.test(dotted(a.value.fn))) {
    const to = a.value.args[0] ?? a.value.kw.to
    out.push({ name, to: last(strOf(to) ?? (to ? dotted(to) : '')), many: /Many/.test(dotted(a.value.fn)), loc: { file: file.path, line: a.line } })
  }
  for (const f of p.files) for (const c of f.classes) for (const a of Object.values(c.attrs)) {
    if (a.value.k !== 'call' || !kinds.test(dotted(a.value.fn))) continue
    const to = a.value.args[0] ?? a.value.kw.to
    if (!to || last(strOf(to) ?? dotted(to)) !== model.name || !isModel(p.res, f, c)) continue
    const one = /OneToOne/.test(dotted(a.value.fn))
    out.push({ name: strOf(a.value.kw.related_name) ?? c.name.toLowerCase() + (one ? '' : '_set'), to: c.name, many: !one, loc: { file: f.path, line: a.line } })
  }
  known.set(model, out)
  return out
}

/** Relation names a queryset loads ahead of time. "*" means every forward key. */
function preloaded(p: Project, file: PyFile, e: Expr, fn: Fn | undefined, depth = 0): string[] {
  const out: string[] = []
  const via = (x: Expr) => { if (x.k === 'name' && fn?.locals[x.v] && depth < 5) out.push(...preloaded(p, file, fn.locals[x.v], fn, depth + 1)) }
  via(e)
  for (const c of callsIn(e)) {
    const n = last(dotted(c.fn))
    if (n === 'select_related' || n === 'prefetch_related') { const s = strings({ k: 'list', items: c.args }); out.push(...(s.length ? s : ['*'])) }
    let base: Expr = c.fn
    while (base.k === 'attr' || base.k === 'call' || base.k === 'sub') base = base.k === 'call' ? base.fn : base.of
    via(base)
    c.args.forEach(via)
    const t = p.res.call(file, fn, { text: dotted(c.fn), expr: c, line: c.line, loops: [], atomic: false, awaited: false })
    if (t?.k === 'fn' && depth < 3) for (const r of [...t.fn.returns, ...t.fn.calls.map((x) => x.expr)]) out.push(...preloaded(p, t.file, r, t.fn, depth + 1))
  }
  return out
}

/** Relations a serializer reads for every row it renders. */
function perRow(p: Project, f: PyFile, ser: Cls, rels: Relationship[]) {
  const out: { rel: Relationship; loc: Loc; how: string }[] = []
  const listed = strings(ser.inner.find((i) => i.name === 'Meta')?.attrs.fields?.value)
  const shown = (n: string) => !listed.length || listed.includes('__all__') || listed.includes(n)
  for (const [name, a] of Object.entries(ser.attrs)) {
    if (a.value.k !== 'call' || !shown(name)) continue
    const loc = { file: f.path, line: a.line }
    const source = strOf(a.value.kw.source) ?? name
    const rel = rels.find((r) => r.name === source.split('.')[0])
    const type = last(dotted(a.value.fn))
    if (rel && source.includes('.')) out.push({ rel, loc, how: `${name} reads ${source}` })
    else if (rel && (p.res.expr(f, a.value.fn)?.k === 'cls' || /StringRelated|SlugRelated|HyperlinkedRelated/.test(type) || (rel.many && /PrimaryKeyRelated/.test(type)))) out.push({ rel, loc, how: `${name} renders ${rel.many ? 'every related' : 'the related'} ${rel.to}` })
  }
  for (const m of ser.methods) if (/^get_/.test(m.name) && ser.attrs[m.name.slice(4)] && m.params[1]) for (const r of m.reads) {
    const [v, first, second] = r.text.replaceAll('()', '').split('.')
    const rel = v === m.params[1].name && second && rels.find((x) => x.name === first)
    if (rel) out.push({ rel, loc: { file: f.path, line: r.line }, how: `${m.name}() reads ${r.text}` })
  }
  return out
}

export function findProblems(p: Project) {
  const { res } = p
  const out: Finding[] = []
  const add = (f: Finding) => { if (!out.some((x) => x.id === f.id)) out.push(f) }
  const live = p.files.filter((f) => !['test', 'migration'].includes(p.kindOf.get(f.path)!))
  const id = (...x: string[]) => x.join('|')

  for (const c of p.cycles) {
    const names = c.map((f) => p.files.find((x) => x.path === f)!.module)
    // A package that loads its own modules at the bottom of __init__.py is the usual Flask blueprint layout.
    const init = c.find((f) => f.endsWith('__init__.py'))
    const own = !!init && c.every((f) => f.startsWith(init.replace('__init__.py', '')))
    const inside = p.imports.filter((i) => i.top && c.includes(i.from) && c.includes(i.to))
    add({
      id: id('cycle', ...c), rule: 'Circular import', title: `Circular import: ${names.length > 3 ? `${names.slice(0, 2).join(' ↔ ')} and ${names.length - 2} more` : names.join(' ↔ ')}`,
      why: own ? 'A package and its own modules import each other. Flask blueprints are often written this way on purpose, but the order of the lines in __init__.py matters.' : 'These modules import each other when they load. It works only while they load in a lucky order, and none of them can be understood, tested or moved alone.',
      severity: own ? 'low' : c.length > 4 ? 'high' : 'medium', confidence: 'high', evidence: 'static', locs: inside.slice(0, 8).map((i) => ({ ...i.loc, note: `imports ${p.files.find((x) => x.path === i.to)!.module}` })),
      next: 'Find the import that points the wrong way. Moving the shared function to a third module, or passing the value in as an argument, usually breaks the loop.',
    })
  }

  for (const f of live) {
    const inn = new Set(p.imports.filter((i) => i.to === f.path && !['test', 'migration'].includes(p.kindOf.get(i.from)!)).map((i) => i.from)).size
    const outn = new Set(p.imports.filter((i) => i.from === f.path).map((i) => i.to)).size
    if ((inn >= 6 && outn >= 6) || outn >= 16) add({ id: id('coupling', f.path), rule: 'High coupling', title: `${f.module} is tied to ${inn + outn} modules`, why: `${inn} modules import it and it imports ${outn}. Changes here are likely to spread in both directions.`, severity: 'medium', confidence: 'high', evidence: 'static', locs: [{ file: f.path, line: 1, note: `${inn} in, ${outn} out` }], next: 'Open it in Dependencies and look for groups of functions that share few imports. Those are natural places to split it.' })
  }

  // N+1, part one: a list endpoint whose serializer walks relations the queryset did not load.
  for (const r of p.routes) {
    const f = p.files.find((x) => x.path === r.loc.file)
    if (!f) continue
    const cls = f.classes.find((c) => r.handler.startsWith(`${f.module}.${c.name}`) && r.loc.line >= c.line && r.loc.line <= c.end)
    const uses: { file: PyFile; ser: Cls; source: Expr[]; fn?: Fn; loc: Loc }[] = []
    if (cls && r.method === 'GET' && !/<[^>]+>\/?$/.test(r.path) && (r.handler.endsWith('.list') || res.bases(f, cls).some((b) => /List(Create)?APIView$/.test(b)))) {
      const s = res.attr(f, cls, 'serializer_class')
      const t = s && res.expr(s.file, s.value)
      const q = res.method(f, cls, 'get_queryset')
      const qa = res.attr(f, cls, 'queryset')
      if (t?.k === 'cls' && (q || qa)) uses.push({ file: t.file, ser: t.cls, source: q ? [...q.fn.returns, ...q.fn.calls.map((c) => c.expr), ...(qa && (q.fn.reads.some((x) => x.text === 'self.queryset') || q.fn.calls.some((c) => /^super\(\)|self\.queryset/.test(c.text))) ? [qa.value] : [])] : [qa!.value], fn: q?.fn, loc: q ? { file: q.file.path, line: q.fn.calls.find((c) => /\.objects\b/.test(c.text))?.line ?? q.fn.line } : { file: qa!.file.path, line: qa!.line } })
    }
    const own = fns(f).find((x) => x.line === r.loc.line)
    if (own) for (const c of own.calls) {
      if (c.expr.kw.many?.k !== 'bool' || !c.expr.kw.many.v || !c.expr.args[0]) continue
      const t = res.call(f, own, c)
      if (t?.k === 'cls') uses.push({ file: t.file, ser: t.cls, source: [c.expr.args[0]], fn: own, loc: { file: f.path, line: c.line } })
    }
    for (const u of uses) {
      const m = u.ser.inner.find((i) => i.name === 'Meta')?.attrs.model
      const mt = m && res.expr(u.file, m.value)
      if (mt?.k !== 'cls') continue
      const rels = relations(p, mt.file, mt.cls)
      const ready = u.source.flatMap((s) => preloaded(p, f, s, u.fn))
      const missing = perRow(p, u.file, u.ser, rels).filter((x) => !ready.some((y) => y.split('__')[0] === x.rel.name || (y === '*' && !x.rel.many)))
      if (!missing.length) continue
      const names = [...new Set(missing.map((x) => x.rel.name))]
      const one = names.filter((n) => !rels.find((x) => x.name === n)!.many)
      const many = names.filter((n) => !one.includes(n))
      add({
        id: id('n+1', u.loc.file, u.ser.name), rule: 'N+1 query', title: `Possible N+1 queries in ${r.method} ${r.path}`,
        why: `${u.ser.name} reads ${names.map((n) => `“${n}”`).join(' and ')} for every ${mt.cls.name}, and the query does not load ${names.length > 1 ? 'them' : 'it'} up front. Django would then send ${names.length > 1 ? `up to ${names.length} extra queries` : 'an extra query'} per row.`,
        severity: 'high', confidence: 'high', evidence: 'potential',
        locs: [{ ...u.loc, note: 'the query' }, ...missing.map((x) => ({ ...x.loc, note: x.how }))],
        next: `Add ${[one.length && `select_related(${one.map((n) => `"${n}"`).join(', ')})`, many.length && `prefetch_related(${many.map((n) => `"${n}"`).join(', ')})`].filter(Boolean).join(' and ')} to the query, then compare the number of queries before and after.`,
        check: { kind: 'repeat-query', views: [r.runtime] },
      })
    }
  }

  const shapes = new Map<string, { f: PyFile; fn: Fn }[]>()
  const near: { f: PyFile; fn: Fn; lines: string[] }[] = []
  const text = new Map(p.source.files.map((x) => [x.path, x.text.split('\n')]))
  for (const f of live) for (const fn of fns(f)) {
    const at = (line: number, note: string) => ({ file: f.path, line, note })
    // Settings sent back to the caller. The whole settings object holds SECRET_KEY, database passwords and API keys.
    const conf = f.imports.some((i) => i.as === 'settings' && (i.module === 'django.conf' || /(^|\.)(settings|config)$/.test(i.module) || i.name === 'settings'))
    const body = (text.get(f.path) ?? []).slice(fn.line - 1, fn.end)
    const dump = conf ? body.findIndex((l) => /\bsettings\.__dict__|\bvars\(\s*settings\s*\)|\bdir\(\s*settings\s*\)|\bsettings\._wrapped\b/.test(l.replace(/#.*$/, ''))) : -1
    if (dump >= 0) {
      const rs = p.routes.filter((r) => r.loc.file === f.path && r.loc.line === fn.line)
      const open = rs.some((r) => r.auth.source === 'none' || /Open to everyone|AllowAny/.test(r.auth.text))
      add({
        id: id('settings', f.path, fn.qual), rule: 'Settings exposed', title: `${fn.qual}() can send every setting to the caller`,
        why: `It reads all of Django's settings at once, which include SECRET_KEY, database passwords and API keys${rs.length ? `, and ${rs.map((r) => (r.method === "ANY" ? r.path : `${r.method} ${r.path}`)).join(', ')} returns ${open ? 'it to anyone, without signing in' : 'it'}` : ''}. With SECRET_KEY an attacker can forge sessions and password reset links.`,
        severity: 'high', confidence: rs.length ? 'high' : 'medium', evidence: 'static',
        locs: [at(fn.line + dump, 'all settings read here'), ...(rs.length ? [at(fn.line, rs.map((r) => r.path).join(', '))] : [])],
        next: 'Return only the few values the page needs, never the settings object. If this was ever reachable from outside, replace SECRET_KEY and the passwords it held.',
      })
    }
    // N+1, part two: loops. A foreign key costs a query as soon as it is read, a many relation when
    // it is fetched (row.items.all()), so the two need a different number of dots.
    const lazy = new Map<string, { rel: Relationship; at: { text: string; line: number }; loop: number; model: string }>()
    for (const l of fn.loops) {
      const src = l.iter.k === 'name' ? fn.locals[l.iter.v] ?? l.iter : l.iter
      const q = callsIn(src).find((c) => /\.objects\b/.test(dotted(c.fn)))
      const t = q && res.name(f, dotted(q.fn))
      if (t?.k !== 'cls' || !isModel(res, t.file, t.cls)) continue
      const ready = preloaded(p, f, src, fn)
      const rels = relations(p, t.file, t.cls)
      for (const r of l.reads) {
        const [v, a, b] = r.text.replaceAll('()', '').split('.')
        const rel = l.vars.includes(v) ? rels.find((x) => x.name === a) : undefined
        if (!rel || (rel.many && !b) || ready.some((y) => y.split('__')[0] === rel.name || (y === '*' && !rel.many)) || lazy.has(rel.name)) continue
        lazy.set(rel.name, { rel, at: r, loop: l.line, model: t.cls.name })
      }
    }
    if (lazy.size) {
      const all = [...lazy.values()]
      const one = all.filter((x) => !x.rel.many).map((x) => `"${x.rel.name}"`)
      const many = all.filter((x) => x.rel.many).map((x) => `"${x.rel.name}"`)
      const views = p.routes.filter((r) => r.loc.file === f.path && r.loc.line === fn.line).map((r) => r.runtime)
      add({
        id: id('n+1', f.path, fn.qual), rule: 'N+1 query', title: `Possible N+1 ${all.length > 1 ? 'queries' : 'query'} in ${fn.qual}()`,
        why: `Reading ${all.map((x) => x.at.text).join(', ').replace(/, ([^,]*)$/, ' and $1')} inside a loop over ${all[0].model} rows sends ${all.length > 1 ? 'extra queries' : 'an extra query'} for every row, because the query does not load ${all.length > 1 ? 'them' : 'it'} up front.`,
        severity: 'medium', confidence: 'high', evidence: 'potential',
        locs: [{ file: f.path, line: all[0].loop, note: 'the loop' }, ...all.map((x) => ({ file: f.path, line: x.at.line, note: `reads ${x.at.text}` }))],
        next: `Add ${[one.length && `select_related(${one.join(', ')})`, many.length && `prefetch_related(${many.join(', ')})`].filter(Boolean).join(' and ')} to the query, then compare the number of queries before and after.`,
        check: { kind: 'repeat-query', views, file: f.path, from: fn.line, to: fn.end },
      })
    }
    for (const c of fn.calls) {
      const t = res.call(f, fn, c)
      const n = t?.k === 'ext' ? t.name : ''
      const orm = /\.objects\.(?:.*\.)?(a?get|a?first|a?last|a?count|a?exists|a?create|a?get_or_create|a?update_or_create|a?update|a?delete|a?bulk_create)$/.exec(c.text)
      if (orm && c.loops.length && !/bulk_create/.test(orm[1])) add({ id: id('loopq', f.path, fn.qual, c.text), rule: 'Query in a loop', title: `Query inside a loop in ${fn.qual}()`, why: `${c.text}() runs once for every item, so its cost grows with the data.`, severity: 'medium', confidence: 'medium', evidence: 'potential', locs: [at(c.line, 'the query'), at(c.loops[0].line, 'the loop')], next: 'Fetch everything the loop needs in one query first, for example with in_bulk() or filter(pk__in=…), or write with bulk_create().', check: { kind: 'repeat-query', views: [], file: f.path, from: c.line, to: c.line } })
      if (fn.async && !c.awaited) {
        const blocks = /^(time\.sleep|subprocess\.(run|call|check_output|check_call)|os\.system)$|^requests(\.\w+)*\.\w+$|^urllib\.request\.urlopen$|^httpx\.(get|post|put|patch|delete|request)$/.test(n) ? n : orm && !orm[1].startsWith('a') ? c.text : ''
        if (blocks) add({ id: id('block', f.path, fn.qual, blocks), rule: 'Blocking call in async code', title: `${blocks}() blocks the event loop in ${fn.qual}()`, why: 'While this call waits, the worker cannot make progress on any other request it is handling.', severity: 'high', confidence: orm ? 'medium' : 'high', evidence: 'potential', locs: [at(c.line, 'the blocking call'), at(fn.line, 'the async function')], next: orm ? 'Use the async version of the ORM call, such as aget() or afirst().' : /sleep/.test(blocks) ? 'Use await asyncio.sleep() instead.' : 'Use an async client such as httpx.AsyncClient, or move the call to a thread with asyncio.to_thread().' })
      }
      if (/^requests\./.test(n) && HTTP.test(n) && !c.expr.kw.timeout && !c.expr.kw['**'] || n === 'urllib.request.urlopen' && !c.expr.kw.timeout && c.expr.args.length < 3) {
        const host = urlHost(p, f, c.expr.args[n.endsWith('.request') ? 1 : 0], fn)
        const task = isTask(res, f, fn)
        add({ id: id('timeout', f.path, fn.qual, c.text), rule: 'Missing timeout', title: `No timeout on the call to ${host ?? 'an external service'} in ${fn.qual}()`, why: `${n}() waits forever by default. If ${host ?? 'the other side'} stops answering, this ${task ? 'worker slot is stuck' : 'request and the worker behind it are stuck'} until someone restarts it.`, severity: task ? 'medium' : 'high', confidence: 'high', evidence: 'static', locs: [at(c.line, 'the call')], next: 'Pass timeout=(3, 10) or similar, then decide what should happen when it is exceeded.' })
      }
      if (c.atomic && /\.(delay|apply_async)$/.test(c.text) && !fn.calls.some((o) => /(^|\.)on_commit$/.test(o.text) && callsIn(o.expr).some((x) => x.line === c.line && dotted(x.fn) === c.text))) {
        const task = res.call(f, fn, { ...c, text: c.text.replace(/\.\w+$/, '') })
        if (task?.k === 'fn') add({ id: id('atomic', f.path, fn.qual, c.text), rule: 'Task queued in a transaction', title: `${task.fn.name} is queued before ${fn.qual}() commits`, why: 'The worker can pick the message up before the transaction is saved and find nothing in the database. If the transaction rolls back, the task still runs.', severity: 'high', confidence: 'high', evidence: 'potential', locs: [at(c.line, 'queued here'), at(fn.line, 'inside this transaction'), { file: task.file.path, line: task.fn.line, note: 'the task' }], next: `Wrap it: transaction.on_commit(lambda: ${c.text}(…)).` })
      }
    }
    if (fn.complexity > 15) add({ id: id('complex', f.path, fn.qual), rule: 'Complex function', title: `${fn.qual}() has ${fn.complexity} separate paths`, why: `That is hard to follow and takes about ${fn.complexity} test cases to cover. Linters commonly warn at ten.`, severity: fn.complexity > 20 ? 'medium' : 'low', confidence: 'high', evidence: 'static', locs: [at(fn.line, `${fn.end - fn.line + 1} lines`)], next: 'Look for a branch that can become its own function, or a chain of ifs that can become a lookup.' })
    if (fn.shape.length > 220 && fn.end - fn.line >= 6) shapes.set(fn.shape, [...(shapes.get(fn.shape) ?? []), { f, fn }])
    // Near copies need enough lines that a high share of them matching means something.
    const lines = body.slice(1).map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean)
    if (lines.length >= 7 && lines.join('').length > 150) near.push({ f, fn, lines })
  }
  for (const s of shapes.values()) if (s.length > 1) add({ id: id('copy', ...s.map((x) => `${x.f.path}:${x.fn.qual}`)), rule: 'Repeated code', title: `${s[0].fn.qual}() has ${s.length > 2 ? `${s.length - 1} identical copies` : 'an identical copy'}`, why: 'The bodies are the same line for line. A fix in one is easily forgotten in the other.', severity: 'low', confidence: 'high', evidence: 'static', locs: s.map((x) => ({ file: x.f.path, line: x.fn.line, note: x.fn.qual })), next: 'Keep one and import it from the other places.' })

  // Near copies: bodies that mostly match line for line, compared only with others of similar length.
  near.sort((a, b) => a.lines.length - b.lines.length)
  const exact = new Set([...shapes.values()].filter((s) => s.length > 1).flatMap((s) => s.map((x) => x.fn)))
  let budget = 40_000
  const pairs: { a: (typeof near)[0]; b: (typeof near)[0]; r: number }[] = []
  for (let i = 0; i < near.length && budget > 0; i++) for (let j = i + 1; j < near.length && budget > 0; j++) {
    const a = near[i], b = near[j]
    if (b.lines.length > a.lines.length * 1.4) break
    if (a.fn.shape === b.fn.shape || (exact.has(a.fn) && exact.has(b.fn))) continue
    budget--
    const r = likeness(a.lines, b.lines)
    if (r >= 0.8) pairs.push({ a, b, r })
  }
  for (const { a, b, r } of pairs.sort((x, y) => y.r - x.r).slice(0, 12)) {
    const same = a.f.path === b.f.path
    add({
      id: id('near', `${a.f.path}:${a.fn.qual}`, `${b.f.path}:${b.fn.qual}`), rule: 'Repeated code', title: a.fn.qual === b.fn.qual && !same ? `${a.fn.qual}() in ${a.f.path} and ${b.f.path} is ${Math.round(r * 100)}% the same` : `${a.fn.qual}() and ${b.fn.qual}() are ${Math.round(r * 100)}% the same`,
      why: `The two bodies match line for line except for a few changes${same ? '' : `, in ${a.f.path} and ${b.f.path}`}. A fix made in one is easily missed in the other.`,
      severity: 'low', confidence: 'medium', evidence: 'static',
      locs: [{ file: a.f.path, line: a.fn.line, note: a.fn.qual }, { file: b.f.path, line: b.fn.line, note: b.fn.qual }],
      next: 'Move the shared part into one function, with the differences as parameters.',
    })
  }

  // Settings. Files meant for local use or tests are allowed to be relaxed.
  for (const f of live) for (const a of f.assigns) {
    if (!/settings|config/.test(f.path) || /local|dev|test/.test(f.path)) continue
    const at = [{ file: f.path, line: a.line, note: a.name }]
    const conf = (rule: string, title: string, why: string, severity: Finding['severity'], next: string) => add({ id: id('conf', f.path, a.name), rule, title, why, severity, confidence: 'medium', evidence: 'static', locs: at, next })
    if (a.name === 'DEBUG' && a.value.k === 'bool' && a.value.v) conf('Configuration', 'DEBUG is always on', 'Error pages would show code and settings to visitors if this file is used in production.', 'medium', 'Read it from the environment and default to False.')
    if (a.name === 'ALLOWED_HOSTS' && strings(a.value).includes('*')) conf('Configuration', 'Any host name is accepted', 'ALLOWED_HOSTS contains “*”, which switches off protection against forged Host headers.', 'medium', 'List the real host names.')
    if (a.name === 'SECRET_KEY' && a.value.k === 'str' && (a.value.v === HIDDEN || a.value.v.length > 12)) conf('Configuration', 'SECRET_KEY is written in the code', 'Anyone who can read the repository can forge sessions. Its value was hidden before analysis.', 'high', 'Load it from the environment and replace the current key.')
    if (/^CORS_(ALLOW_ALL_ORIGINS|ORIGIN_ALLOW_ALL)$/.test(a.name) && a.value.k === 'bool' && a.value.v) conf('Configuration', 'Every website may call this API', `${a.name} is on.`, 'medium', 'List the origins that need access.')
  }
  const drf = p.routes.filter((r) => r.framework === 'DRF')
  if (drf.length) {
    const open = drf.filter((r) => r.auth.source === 'none' && r.method !== 'GET')
    if (open.length) add({ id: 'open-writes', rule: 'No permission declared', title: `${open.length} write endpoint${open.length > 1 ? 's declare' : ' declares'} no permission`, why: 'Django REST Framework lets everyone in when neither the view nor the project says otherwise. That may be intended, but the code does not say so.', severity: 'medium', confidence: 'medium', evidence: 'static', locs: open.slice(0, 8).map((r) => ({ ...r.loc, note: `${r.method} ${r.path}` })), next: 'Set DEFAULT_PERMISSION_CLASSES to IsAuthenticated, then open the exceptions one by one.' })
    const paged = p.files.some((f) => f.assigns.some((a) => a.name === 'REST_FRAMEWORK' && a.value.k === 'dict' && a.value.items.some(([k]) => strOf(k) === 'DEFAULT_PAGINATION_CLASS')))
    const lists = drf.filter((r) => { const f = p.files.find((x) => x.path === r.loc.file); const c = f?.classes.find((x) => r.handler.startsWith(`${f.module}.${x.name}`)); if (!f || !c || r.method !== 'GET' || /<[^>]+>\/?$/.test(r.path) || !(r.handler.endsWith('.list') || res.bases(f, c).some((b) => /List(Create)?APIView$/.test(b)))) return false; return !res.attr(f, c, 'pagination_class') })
    if (!paged && lists.length) add({ id: 'pagination', rule: 'No pagination', title: `${lists.length} list endpoint${lists.length > 1 ? 's have' : ' has'} no pagination class`, why: 'The response may grow with the table. A limit inside the query also works, so check each one.', severity: 'low', confidence: 'medium', evidence: 'potential', locs: lists.slice(0, 8).map((r) => ({ ...r.loc, note: `${r.method} ${r.path}` })), next: 'Set DEFAULT_PAGINATION_CLASS and PAGE_SIZE for the project.' })
  }
  p.findings = out.sort((a, b) => SEV[a.severity] - SEV[b.severity] || a.rule.localeCompare(b.rule))
}

/** How alike two bodies are, by their longest common run of lines: 1 means identical. */
function likeness(a: string[], b: string[]): number {
  let prev = new Array<number>(b.length + 1).fill(0)
  for (const x of a) {
    const row = new Array<number>(b.length + 1).fill(0)
    for (let j = 0; j < b.length; j++) row[j + 1] = x === b[j] ? prev[j] + 1 : Math.max(prev[j + 1], row[j])
    prev = row
  }
  return (2 * prev[b.length]) / (a.length + b.length)
}
