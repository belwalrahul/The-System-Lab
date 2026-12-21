import { dotted, type Call, type Cls, type Expr, type Fn, type PyFile } from './python'

export type Target =
  | { k: 'fn'; file: PyFile; fn: Fn; cls?: Cls }
  | { k: 'cls'; file: PyFile; cls: Cls; rest: string[] }
  | { k: 'mod'; file: PyFile; rest: string[] }
  | { k: 'var'; file: PyFile; name: string; value: Expr; rest: string[] }
  /** Something outside the project, by its full import name. */
  | { k: 'ext'; name: string }

/** Follows names through imports. Returns undefined when the code alone cannot say. */
export class Resolver {
  modules = new Map<string, PyFile>()
  constructor(public files: PyFile[]) {
    for (const f of files) if (!this.modules.has(f.module)) this.modules.set(f.module, f)
  }

  private inModule(file: PyFile, parts: string[], depth: number): Target | undefined {
    if (!parts.length) return { k: 'mod', file, rest: [] }
    const [head, ...rest] = parts
    const cls = file.classes.find((c) => c.name === head)
    if (cls) {
      if (rest.length) { const m = this.method(file, cls, rest[0]); if (m) return { k: 'fn', ...m } }
      return { k: 'cls', file, cls, rest }
    }
    const fn = file.functions.find((f) => f.qual === head)
    if (fn) return { k: 'fn', file, fn }
    const v = file.assigns.findLast((a) => a.name === head)
    if (v) return { k: 'var', file, name: head, value: v.value, rest }
    const imp = file.imports.find((i) => i.as === head && (i.name || i.module.split('.')[0] === head || i.as !== i.module))
    if (imp && depth < 6) return this.viaImport(imp, rest, depth + 1)
    const sub = this.modules.get(file.module ? `${file.module}.${head}` : head)
    if (sub && sub !== file) return this.inModule(sub, rest, depth + 1)
    for (const star of file.imports) if (star.name === '*' && depth < 6) {
      const m = this.modules.get(star.module)
      const t = m && this.inModule(m, parts, depth + 1)
      if (t) return t
    }
  }

  private viaImport(imp: PyFile['imports'][number], rest: string[], depth: number): Target | undefined {
    if (imp.name) {
      const sub = this.modules.get(`${imp.module}.${imp.name}`)
      const own = this.modules.get(imp.module)
      const t = own && this.inModule(own, [imp.name, ...rest], depth)
      if (t) return t
      if (sub) return this.inModule(sub, rest, depth)
      if (own) return
      return { k: 'ext', name: [imp.module, imp.name, ...rest].join('.') }
    }
    // "import a.b" binds a, "import a.b as c" binds a.b.
    const parts = imp.as === imp.module.split('.')[0] && imp.as !== imp.module ? [imp.as, ...rest] : [...imp.module.split('.'), ...rest]
    for (let n = parts.length; n > 0; n--) { const m = this.modules.get(parts.slice(0, n).join('.')); if (m) return this.inModule(m, parts.slice(n), depth) }
    return { k: 'ext', name: parts.join('.') }
  }

  name(file: PyFile, text: string): Target | undefined {
    return this.inModule(file, text.replaceAll('()', '').split('.').filter((p) => p !== '?'), 0)
  }
  expr(file: PyFile, e: Expr) { return this.name(file, dotted(e)) }

  /** Full import name for something external, or the text itself when unknown. */
  ext(file: PyFile, text: string): string {
    const t = this.name(file, text)
    return t?.k === 'ext' ? t.name : text.replaceAll('()', '')
  }

  /** All base class names, project bases followed to the end. */
  bases(file: PyFile, cls: Cls, seen = new Set<Cls>()): string[] {
    if (seen.has(cls)) return []
    seen.add(cls)
    return cls.bases.flatMap((b) => {
      const t = this.expr(file, b)
      if (t?.k === 'cls') return [`${t.file.module}.${t.cls.name}`, ...this.bases(t.file, t.cls, seen)]
      return [t?.k === 'ext' ? t.name : dotted(b)]
    })
  }
  /** Finds an attribute on the class or a project base class. */
  attr(file: PyFile, cls: Cls, name: string, seen = new Set<Cls>()): { file: PyFile; value: Expr; line: number } | undefined {
    if (seen.has(cls)) return
    seen.add(cls)
    if (cls.attrs[name]) return { file, ...cls.attrs[name] }
    for (const b of cls.bases) { const t = this.expr(file, b); const r = t?.k === 'cls' && this.attr(t.file, t.cls, name, seen); if (r) return r }
  }
  method(file: PyFile, cls: Cls, name: string, seen = new Set<Cls>()): { file: PyFile; fn: Fn; cls: Cls } | undefined {
    if (seen.has(cls)) return
    seen.add(cls)
    const fn = cls.methods.find((m) => m.name === name)
    if (fn) return { file, fn, cls }
    for (const b of cls.bases) { const t = this.expr(file, b); const r = t?.k === 'cls' && this.method(t.file, t.cls, name, seen); if (r) return r }
  }

  /** Text of a constant, also through a settings object such as settings.API_PREFIX. */
  text(file: PyFile, e?: Expr, depth = 0): string | undefined {
    if (!e || depth > 5) return
    if (e.k === 'str') return e.f ? undefined : e.v
    if (e.k !== 'name' && e.k !== 'attr') return
    const t = this.expr(file, e)
    if (t?.k === 'cls' && t.rest.length === 1) { const a = this.attr(t.file, t.cls, t.rest[0]); return a && this.text(a.file, a.value, depth + 1) }
    if (t?.k !== 'var') return
    if (!t.rest.length) return this.text(t.file, t.value, depth + 1)
    const c = t.value.k === 'call' ? this.expr(t.file, t.value.fn) : undefined
    const a = c?.k === 'cls' && t.rest.length === 1 ? this.attr(c.file, c.cls, t.rest[0]) : undefined
    return a && this.text(a.file, a.value, depth + 1)
  }

  call(file: PyFile, fn: Fn | undefined, c: Call): Target | undefined {
    const parts = c.text.replaceAll('()', '').split('.')
    if (fn?.cls && (parts[0] === 'self' || parts[0] === 'cls') && parts.length === 2) {
      const cls = file.classes.find((x) => x.name === fn.cls)
      const m = cls && this.method(file, cls, parts[1])
      return m && { k: 'fn', ...m }
    }
    const local = fn?.locals[parts[0]] ?? (parts[0] === 'self' && fn?.cls ? file.classes.find((x) => x.name === fn.cls)?.methods.find((m) => m.name === '__init__')?.locals[`self.${parts[1]}`] : undefined)
    if (local) {
      const rest = parts.slice(parts[0] === 'self' ? 2 : 1)
      if (local.k !== 'call' || !rest.length) return
      const t = this.expr(file, local.fn)
      if (t?.k === 'cls' && !t.rest.length) { const m = this.method(t.file, t.cls, rest[0]); if (m) return { k: 'fn', ...m } }
      if (t?.k === 'ext') return { k: 'ext', name: `${t.name}.${rest.join('.')}` }
      return
    }
    if (fn?.params.some((p) => p.name === parts[0])) {
      const type = fn.params.find((p) => p.name === parts[0])?.type
      const t = type && /^[\w.]+$/.test(type) ? this.name(file, type) : undefined
      const m = t?.k === 'cls' && parts.length > 1 ? this.method(t.file, t.cls, parts[1]) : undefined
      return m && { k: 'fn', ...m }
    }
    if (fn && !fn.cls) { const inner = file.functions.find((f) => f.qual === `${fn.qual}.${parts[0]}`); if (inner) return { k: 'fn', file, fn: inner } }
    return this.name(file, c.text)
  }
}
