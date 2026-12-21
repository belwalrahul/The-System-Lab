import type { SyntaxNode } from '@lezer/common'
import { parser } from '@lezer/python'

/** A small, lossy view of Python expressions: enough to read configuration, routes and calls. */
export type Expr =
  | { k: 'name'; v: string }
  | { k: 'attr'; of: Expr; v: string }
  | { k: 'call'; fn: Expr; args: Expr[]; kw: Record<string, Expr>; line: number }
  | { k: 'str'; v: string; f?: boolean }
  | { k: 'num'; v: number }
  | { k: 'bool'; v: boolean }
  | { k: 'list'; items: Expr[] }
  | { k: 'dict'; items: [Expr, Expr][] }
  | { k: 'sub'; of: Expr; items: Expr[] }
  | { k: 'many'; items: Expr[] }
  | { k: 'none' }

export interface Import {
  /** Absolute dotted module after relative dots are resolved. */
  module: string
  name?: string
  as: string
  line: number
  /** False for imports inside functions, which run later and cannot cause a cycle at load time. */
  top: boolean
  typing: boolean
}
export interface Call {
  /** Dotted text of what is called, with calls in the chain shown as (). */
  text: string
  expr: Extract<Expr, { k: 'call' }>
  line: number
  loops: Loop[]
  atomic: boolean
  awaited: boolean
}
export interface Loop { vars: string[]; iter: Expr; line: number; reads: { text: string; line: number }[] }
export interface Fn {
  name: string
  qual: string
  cls?: string
  line: number
  end: number
  async: boolean
  doc?: string
  decorators: { expr: Expr; line: number }[]
  params: { name: string; type?: string }[]
  calls: Call[]
  locals: Record<string, Expr>
  loops: Loop[]
  /** Dotted reads such as obj.customer.name, used to spot relation access. */
  reads: { text: string; line: number }[]
  complexity: number
  shape: string
  returns: Expr[]
}
export interface Cls {
  name: string
  line: number
  end: number
  bases: Expr[]
  kw: Record<string, Expr>
  attrs: Record<string, { value: Expr; line: number; type?: string }>
  methods: Fn[]
  inner: Cls[]
  decorators: { expr: Expr; line: number }[]
}
export interface PyFile {
  path: string
  module: string
  lines: number
  imports: Import[]
  classes: Cls[]
  functions: Fn[]
  assigns: { name: string; value: Expr; line: number }[]
  /** Calls that run when the module loads. */
  calls: Call[]
  errors: number[]
}

export const dotted = (e: Expr): string => {
  if (e.k === 'name') return e.v
  if (e.k === 'attr') return `${dotted(e.of)}.${e.v}`
  if (e.k === 'call') return `${dotted(e.fn)}()`
  if (e.k === 'sub') return dotted(e.of)
  if (e.k === 'str') return "''"
  return '?'
}
export const strOf = (e?: Expr): string | undefined => (e?.k === 'str' && !e.f ? e.v : undefined)
export const strings = (e?: Expr): string[] =>
  !e ? [] : e.k === 'str' ? [e.v] : e.k === 'list' || e.k === 'many' ? e.items.flatMap(strings) : e.k === 'dict' ? e.items.flatMap(([, v]) => strings(v)) : e.k === 'call' ? [...e.args.flatMap(strings), ...Object.values(e.kw).flatMap(strings)] : []
/** Every call inside an expression, outermost first. */
export function callsIn(e: Expr | undefined, out: Extract<Expr, { k: 'call' }>[] = []) {
  if (!e) return out
  if (e.k === 'call') { out.push(e); callsIn(e.fn, out); e.args.forEach((a) => callsIn(a, out)); Object.values(e.kw).forEach((a) => callsIn(a, out)) }
  else if (e.k === 'attr') callsIn(e.of, out)
  else if (e.k === 'sub') { callsIn(e.of, out); e.items.forEach((a) => callsIn(a, out)) }
  else if (e.k === 'list' || e.k === 'many') e.items.forEach((a) => callsIn(a, out))
  else if (e.k === 'dict') e.items.forEach(([, v]) => callsIn(v, out))
  return out
}

export const moduleOf = (path: string) => path.replace(/\.pyi?$/, '').replace(/\/__init__$/, '').replaceAll('/', '.')

export function parsePython(path: string, src: string, root = ''): PyFile {
  const rel = root && path.startsWith(root) ? path.slice(root.length) : path
  const mod = moduleOf(rel) === '__init__' ? '' : moduleOf(rel)
  const pkg = rel.endsWith('__init__.py') ? mod.split('.') : mod.split('.').slice(0, -1)
  const starts = [0]
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1)
  const line = (pos: number) => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= pos) lo = m; else hi = m - 1 }
    return lo + 1
  }
  const text = (n: SyntaxNode) => src.slice(n.from, n.to)
  const kids = (n: SyntaxNode) => { const a: SyntaxNode[] = []; for (let c = n.firstChild; c; c = c.nextSibling) if (c.name !== 'Comment') a.push(c); return a }
  const file: PyFile = { path, module: mod, lines: src.endsWith('\n') ? starts.length - 1 : starts.length, imports: [], classes: [], functions: [], assigns: [], calls: [], errors: [] }

  const unquote = (n: SyntaxNode): Expr => {
    const t = text(n)
    const m = /^([a-zA-Z]*)("""|'''|"|')([\s\S]*?)\2$/.exec(t)
    if (!m) return { k: 'str', v: t }
    return { k: 'str', v: /r/i.test(m[1]) ? m[3] : m[3].replace(/\\(['"\\])/g, '$1'), ...(/f/i.test(m[1]) ? { f: true } : {}) }
  }

  function args(n: SyntaxNode) {
    const out: { args: Expr[]; kw: Record<string, Expr> } = { args: [], kw: {} }
    const parts: SyntaxNode[][] = [[]]
    for (const c of kids(n)) {
      if (c.name === '(' || c.name === ')') continue
      if (c.name === ',') parts.push([])
      else parts[parts.length - 1].push(c)
    }
    for (const p of parts) {
      if (!p.length) continue
      const eq = p.findIndex((c) => c.name === 'AssignOp')
      if (eq === 1 && p[0].name === 'VariableName') out.kw[text(p[0])] = expr(p[2])
      else if (p[0].name === '**') out.kw['**'] = expr(p[1])
      else if (p.some((c) => c.name === 'for')) out.args.push({ k: 'many', items: p.filter((c) => !/^(for|in|if|async|,)$/.test(c.name)).map(expr) })
      else out.args.push(expr(p[p.length - 1]))
    }
    return out
  }

  function expr(n: SyntaxNode | undefined | null): Expr {
    if (!n) return { k: 'none' }
    const c = kids(n)
    switch (n.name) {
      case 'VariableName': return { k: 'name', v: text(n) }
      case 'Number': return { k: 'num', v: Number(text(n).replaceAll('_', '')) }
      case 'Boolean': return { k: 'bool', v: text(n) === 'True' }
      case 'String': return unquote(n)
      case 'FormatString': return unquote(n)
      case 'ContinuedString': { const p = c.map(unquote); return { k: 'str', v: p.map((x) => (x.k === 'str' ? x.v : '')).join(''), ...(p.some((x) => x.k === 'str' && x.f) ? { f: true } : {}) } }
      case 'MemberExpression': {
        const of = expr(c[0])
        const last = c[c.length - 1]
        return last.name === 'PropertyName' ? { k: 'attr', of, v: text(last) } : { k: 'sub', of, items: c.slice(1).filter((x) => !/^[[\],:]$/.test(x.name)).map(expr) }
      }
      case 'CallExpression': return { k: 'call', fn: expr(c[0]), ...args(c[c.length - 1]), line: line(c[c.length - 1].from) }
      case 'ArrayExpression': case 'TupleExpression': case 'SetExpression':
        return { k: 'list', items: c.filter((x) => !/^[[\](){},*]$/.test(x.name)).map(expr) }
      case 'ParenthesizedExpression': return expr(c[1])
      case 'AwaitExpression': return expr(c[1])
      case 'DictionaryExpression': {
        const items: [Expr, Expr][] = []
        const v = c.filter((x) => !/^[{},]$/.test(x.name))
        for (let i = 0; i < v.length; i++) if (v[i + 1]?.name === ':') { items.push([expr(v[i]), expr(v[i + 2])]); i += 2 }
        return { k: 'dict', items }
      }
      case 'None': return { k: 'none' }
      default: {
        const items = c.filter((x) => /Expression|Name|String|Number|Boolean/.test(x.name)).map(expr)
        return items.length ? { k: 'many', items } : { k: 'none' }
      }
    }
  }

  function importStatement(n: SyntaxNode, top: boolean, typing: boolean) {
    const c = kids(n)
    const ln = line(n.from)
    if (c[0].name === 'from') {
      const at = c.findIndex((x) => x.name === 'import')
      let dots = 0
      const parts: string[] = []
      for (const x of c.slice(1, at)) {
        if (x.name === 'VariableName') parts.push(text(x))
        else if (!parts.length) dots += text(x).replace(/[^.]/g, '').length
      }
      const base = dots ? [...pkg.slice(0, pkg.length - dots + 1), ...parts] : parts
      const names = c.slice(at + 1).filter((x) => !/^[(),]$/.test(x.name))
      for (let i = 0; i < names.length; i++) {
        const name = text(names[i])
        const as = names[i + 1]?.name === 'as' ? text(names[(i += 2)]) : name
        file.imports.push({ module: base.join('.'), name, as, line: ln, top, typing })
      }
      return
    }
    let cur: string[] = []
    const flush = (as?: string) => { if (cur.length) file.imports.push({ module: cur.join('.'), as: as ?? cur[0], line: ln, top, typing }); cur = [] }
    for (let i = 1; i < c.length; i++) {
      if (c[i].name === 'VariableName') cur.push(text(c[i]))
      else if (c[i].name === 'as') flush(text(c[++i]))
      else if (c[i].name === ',') flush()
    }
    flush()
  }

  interface Ctx { fn?: Fn; cls?: Cls; loops: Loop[]; atomic: boolean; typing: boolean; awaited?: boolean }

  /** Collects calls and attribute reads anywhere under a node. */
  function scan(n: SyntaxNode, x: Ctx) {
    if (n.name === 'LambdaExpression' || n.name === 'ParamList') { /* still scanned, as part of the function around it */ }
    if (/^(ArrayComprehension|SetComprehension|DictionaryComprehension|Comprehension)Expression$/.test(n.name) || (n.name === 'ArgList' && kids(n).some((c) => c.name === 'for'))) {
      const c = kids(n)
      const f = c.findIndex((y) => y.name === 'for')
      const inn = c.findIndex((y, i) => i > f && y.name === 'in')
      if (f > 0 && inn > 0) {
        const loop: Loop = { vars: c.slice(f + 1, inn).flatMap((y) => names(y)), iter: expr(c[inn + 1]), line: line(c[f].from), reads: [] }
        x.fn?.loops.push(loop)
        scan(c[inn + 1], x)
        const inner = { ...x, loops: [...x.loops, loop] }
        c.forEach((y, i) => { if (i < f || i > inn + 1) scan(y, inner) })
        return
      }
    }
    if (n.name === 'CallExpression') {
      const e = expr(n) as Extract<Expr, { k: 'call' }>
      const call: Call = { text: dotted(e.fn), expr: e, line: e.line, loops: x.loops, atomic: x.atomic, awaited: !!x.awaited }
      ;(x.fn ? x.fn.calls : file.calls).push(call)
      kids(n).forEach((c) => scan(c, { ...x, awaited: false }))
      return
    }
    if (n.name === 'AwaitExpression') { kids(n).forEach((c) => scan(c, { ...x, awaited: true })); return }
    if (n.name === 'MemberExpression' && n.lastChild?.name === 'PropertyName') {
      const r = { text: dotted(expr(n)), line: line(n.lastChild.from) }
      x.fn?.reads.push(r)
      for (const l of x.loops) l.reads.push(r)
    }
    if (x.fn && (n.name === 'BinaryExpression' && kids(n).some((c) => c.name === 'and' || c.name === 'or') || n.name === 'ConditionalExpression')) x.fn.complexity++
    kids(n).forEach((c) => scan(c, { ...x, awaited: false }))
  }
  const names = (n: SyntaxNode): string[] => (n.name === 'VariableName' ? [text(n)] : kids(n).flatMap(names))

  function statement(n: SyntaxNode, x: Ctx, decorators: { expr: Expr; line: number }[] = []): void {
    const c = kids(n)
    switch (n.name) {
      case 'ImportStatement': return importStatement(n, !x.fn, x.typing)
      case 'DecoratedStatement': {
        const d = c.filter((y) => y.name === 'Decorator').map((y) => {
          const p = kids(y).slice(1)
          let e: Expr = { k: 'none' }
          for (const q of p) {
            if (q.name === 'VariableName') e = e.k === 'none' ? { k: 'name', v: text(q) } : { k: 'attr', of: e, v: text(q) }
            else if (q.name === 'PropertyName') e = { k: 'attr', of: e, v: text(q) }
            else if (q.name === 'ArgList') e = { k: 'call', fn: e, ...args(q), line: line(q.from) }
            else if (/Expression$/.test(q.name)) e = expr(q)
          }
          return { expr: e, line: line(y.from) }
        })
        const target = c.find((y) => y.name === 'FunctionDefinition' || y.name === 'ClassDefinition')
        return target && statement(target, x, d)
      }
      case 'FunctionDefinition': {
        const name = text(c.find((y) => y.name === 'VariableName')!)
        const body = c.find((y) => y.name === 'Body')
        const params: Fn['params'] = []
        const pl = c.find((y) => y.name === 'ParamList')
        if (pl) {
          const p = kids(pl)
          p.forEach((y, i) => {
            if (y.name !== 'VariableName' || p[i - 1]?.name === 'AssignOp') return
            const t = p[i + 1]?.name === 'TypeDef' ? text(p[i + 1]).replace(/^:\s*/, '') : undefined
            params.push({ name: text(y), type: t })
          })
        }
        const doc = body && kids(body)[1]?.name === 'ExpressionStatement' && kids(kids(body)[1])[0]?.name === 'String' ? strOf(unquote(kids(kids(body)[1])[0]))?.trim() : undefined
        const outer = x.fn
        const fn: Fn = {
          name, qual: x.cls ? `${x.cls.name}.${name}` : outer ? `${outer.qual}.${name}` : name, cls: x.cls?.name,
          line: line(n.from), end: line(n.to), async: c[0].name === 'async', doc, decorators, params, calls: [], locals: {}, loops: [], reads: [], complexity: 1,
          // Names and layout are dropped, so copies with only whitespace or comment changes still match.
          shape: body ? kids(body).slice(doc ? 2 : 1).map((s) => text(s).replace(/#.*$/gm, '').replace(/\s+/g, ' ').trim()).join('\n') : '', returns: [],
        }
        if (x.cls) x.cls.methods.push(fn)
        else file.functions.push(fn)
        const atomic = decorators.some((d) => /(^|\.)atomic(\(\))?$/.test(dotted(d.expr)))
        const pd = pl ?? undefined
        if (pd) scan(pd, { fn, loops: [], atomic: false, typing: false })
        if (body) block(body, { fn, loops: [], atomic, typing: x.typing })
        return
      }
      case 'ClassDefinition': {
        const a = c.find((y) => y.name === 'ArgList')
        const cls: Cls = { name: text(c[1]), line: line(n.from), end: line(n.to), bases: a ? args(a).args : [], kw: a ? args(a).kw : {}, attrs: {}, methods: [], inner: [], decorators }
        if (x.cls) x.cls.inner.push(cls)
        else file.classes.push(cls)
        const body = c.find((y) => y.name === 'Body')
        if (body) block(body, { ...x, cls, fn: undefined, loops: [], atomic: false })
        return
      }
      case 'AssignStatement': case 'UpdateStatement': {
        const eq = c.findIndex((y) => y.name === 'AssignOp' || y.name === 'UpdateOp')
        const type = c.find((y) => y.name === 'TypeDef')
        const value = eq > 0 ? expr(c[eq + 1]) : ({ k: 'none' } as Expr)
        const target = c[0]
        if (target.name === 'VariableName') {
          const name = text(target)
          if (x.fn) x.fn.locals[name] = value
          else if (x.cls) x.cls.attrs[name] = { value, line: line(n.from), type: type && text(type).replace(/^:\s*/, '') }
          else file.assigns.push({ name, value, line: line(n.from) })
        } else if (x.fn && target.name === 'MemberExpression') x.fn.locals[dotted(expr(target))] = value
        c.forEach((y) => scan(y, x))
        return
      }
      case 'ForStatement': {
        const inn = c.findIndex((y) => y.name === 'in')
        const loop: Loop = { vars: c.slice(0, inn).flatMap(names), iter: expr(c[inn + 1]), line: line(n.from), reads: [] }
        x.fn?.loops.push(loop)
        if (x.fn) x.fn.complexity++
        scan(c[inn + 1], x)
        c.filter((y) => y.name === 'Body').forEach((b, i) => block(b, i ? x : { ...x, loops: [...x.loops, loop] }))
        return
      }
      case 'WithStatement': {
        const head = c.filter((y) => y.name !== 'Body')
        head.forEach((y) => scan(y, x))
        const atomic = x.atomic || head.some((y) => /(^|\.)atomic\(\)$/.test(dotted(expr(y))))
        c.filter((y) => y.name === 'Body').forEach((b) => block(b, { ...x, atomic }))
        return
      }
      case 'ReturnStatement': if (c[1]) { x.fn?.returns.push(expr(c[1])); scan(c[1], x) } return
      case 'IfStatement': case 'WhileStatement': case 'TryStatement': case 'MatchStatement': {
        const typing = x.typing || (n.name === 'IfStatement' && !!c[1] && /(^|\.)TYPE_CHECKING$/.test(dotted(expr(c[1]))))
        for (const y of c) {
          if (x.fn && /^(if|elif|while|except|case)$/.test(y.name)) x.fn.complexity++
          if (y.name === 'Body' || y.name === 'MatchBody' || y.name === 'MatchClause') block(y, { ...x, typing })
          else scan(y, x)
        }
        return
      }
      case '⚠': file.errors.push(line(n.from)); return
      default: c.forEach((y) => scan(y, x))
    }
  }
  function block(n: SyntaxNode, x: Ctx) {
    for (const c of kids(n)) if (/Statement$|Definition$|StatementGroup|⚠|MatchClause/.test(c.name)) c.name === 'StatementGroup' ? block(c, x) : statement(c, x)
  }

  const tree = parser.parse(src)
  tree.iterate({ enter: (n) => { if (n.type.isError) file.errors.push(line(n.from)) } })
  block(tree.topNode, { loops: [], atomic: false, typing: false })
  file.errors = [...new Set(file.errors)].slice(0, 20)
  return file
}
