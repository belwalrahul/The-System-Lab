import { stats, verdict, type RuntimeData } from './runtime'
import type { Project } from './types'

/** A light summary of one analysis. It holds names and counts, never source code. */
export interface ProjectSnapshot {
  format: 'system-lab-snapshot'
  version: 1
  name: string
  at: number
  files: number
  lines: number
  modules: string[]
  routes: string[]
  deps: string[]
  infra: string[]
  findings: { id: string; title: string; severity: string }[]
}
export function takeSnapshot(p: Project): ProjectSnapshot {
  return {
    format: 'system-lab-snapshot', version: 1, name: p.name, at: Date.now(), files: p.files.length, lines: p.files.reduce((a, f) => a + f.lines, 0),
    modules: p.components.filter((c) => c.file).map((c) => c.id), routes: p.routes.map((r) => `${r.id} → ${r.handler}`), deps: p.deps.filter((d) => d.status !== 'undeclared').map((d) => `${d.name} ${d.spec}`.trim()),
    infra: p.components.filter((c) => !c.file).map((c) => c.label), findings: p.findings.map((f) => ({ id: f.id, title: f.title, severity: f.severity })),
  }
}
export function readSnapshot(text: string): ProjectSnapshot {
  let x: Partial<ProjectSnapshot> | null
  try { x = JSON.parse(text) } catch { throw new Error('This file is not valid JSON.') }
  if (x?.format !== 'system-lab-snapshot') throw new Error('This is not a System Lab snapshot.')
  const l = (a: unknown) => (Array.isArray(a) ? a.filter((y): y is string => typeof y === 'string') : [])
  return { format: 'system-lab-snapshot', version: 1, name: String(x.name ?? ''), at: Number(x.at) || 0, files: Number(x.files) || 0, lines: Number(x.lines) || 0, modules: l(x.modules), routes: l(x.routes), deps: l(x.deps), infra: l(x.infra), findings: (Array.isArray(x.findings) ? x.findings : []).map((f) => ({ id: String(f?.id), title: String(f?.title), severity: String(f?.severity) })) }
}
export interface Change { what: string; added: string[]; removed: string[] }
export function diffSnapshots(a: ProjectSnapshot, b: ProjectSnapshot): Change[] {
  const d = (what: string, x: string[], y: string[]): Change => ({ what, added: y.filter((v) => !x.includes(v)), removed: x.filter((v) => !y.includes(v)) })
  const ids = (s: ProjectSnapshot) => new Set(s.findings.map((f) => f.id))
  return [
    d('Modules', a.modules, b.modules), d('Routes', a.routes, b.routes), d('Dependencies', a.deps, b.deps), d('Infrastructure', a.infra, b.infra),
    { what: 'Findings', added: b.findings.filter((f) => !ids(a).has(f.id)).map((f) => f.title), removed: a.findings.filter((f) => !ids(b).has(f.id)).map((f) => f.title) },
  ]
}

const cell = (x: string) => x.replaceAll('|', '\\|').replaceAll('\n', ' ')
export function projectReport(p: Project, d: RuntimeData | null, live: boolean, marks: Record<string, string>): string {
  const L: string[] = [`# ${p.name}: project analysis`, '', `Created with The System Lab on ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.`, '', '## Scope', '']
  const py = p.files.length
  L.push(`- ${py} Python files, ${p.files.reduce((a, f) => a + f.lines, 0).toLocaleString('en')} lines`, `- ${p.source.skipped.length} files or folders left out`, `- Frameworks: ${p.frameworks.map((f) => `${f.name}${f.version ? ` (${f.version})` : ''}`).join(', ') || 'none recognised'}`)
  L.push('', '## Architecture', '', '_From the source code and configuration. Nothing here was checked while running._', '')
  const apps = [...new Set(p.components.filter((c) => c.file).map((c) => c.app))]
  for (const a of apps) L.push(`- **${a}:** ${p.components.filter((c) => c.app === a && c.file).map((c) => `${c.label} (${c.kind})`).join(', ')}`)
  for (const c of p.components.filter((x) => !x.file)) L.push(`- **${c.label}:** ${c.kind}, configured in ${c.locs.map((l) => `\`${l.file}:${l.line}\``).slice(0, 3).join(', ')}`)
  L.push('', `## Endpoints (${p.routes.length})`, '', '| Method | Path | Handler | Access |', '|---|---|---|---|', ...p.routes.slice(0, 200).map((r) => `| ${r.method} | \`${cell(r.path)}\` | \`${r.handler}\` | ${cell(r.auth.text)} |`))
  if (p.routes.length > 200) L.push('', `…and ${p.routes.length - 200} more`)
  L.push('', `## Findings (${p.findings.length})`, '')
  for (const f of p.findings.slice(0, 100)) {
    const v = verdict(f, d)
    const kind = v?.state === 'verified' ? `verified at run time: ${v.total} queries in one request, ${v.repeats.map((r) => `${r.count}× from line ${r.line ?? '?'}`).join(', ')}` : f.evidence === 'static' ? 'seen in the code' : v?.state === 'not repeated' ? `suspected, not reproduced in ${v.seen} recorded requests` : 'suspected, not verified'
    L.push(`### ${f.title}`, '', `Priority ${f.severity}, confidence ${f.confidence}, ${kind}${marks[f.id] ? `, marked “${marks[f.id]}”` : ''}.`, '', f.why, '', ...f.locs.map((l) => `- \`${l.file}:${l.line}\` ${l.note}`), '', `Next step: ${f.next}`, '')
  }
  L.push('## Dependencies', '', '| Package | Version | Status |', '|---|---|---|', ...p.deps.map((x) => `| ${x.name} | ${cell(x.spec) || 'any'} | ${x.status === 'not seen' ? 'not seen in use (uncertain)' : x.status} |`))
  if (d) {
    L.push('', `## Runtime (${live ? 'live connection' : 'recorded'})`, '', `${d.info.framework}, Python ${d.info.python}, ${d.traces.length} requests recorded.`, '')
    if (d.captures.length) L.push('| Experiment | Requests | p50 | p95 | Errors | Queries per request |', '|---|---:|---:|---:|---:|---:|', ...d.captures.map((c) => { const s = stats(c.results); return `| ${cell(c.name)} | ${s.n} | ${s.p50?.toFixed(1)} ms | ${s.p95?.toFixed(1)} ms | ${(s.errors * 100).toFixed(0)}% | ${s.queries.toFixed(1)} |` }))
  }
  L.push('', '## What could not be resolved', '', ...(p.unresolved.length ? p.unresolved.slice(0, 50).map((u) => `- ${u.what}: ${u.why} (\`${u.loc.file}:${u.loc.line}\`)`) : ['- Nothing was left unresolved, but dynamic behaviour can still hide relationships.']))
  return L.join('\n') + '\n'
}
