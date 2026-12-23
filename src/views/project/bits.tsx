import { highlightTree, classHighlighter } from '@lezer/highlight'
import { parser } from '@lezer/python'
import { useMemo, useState, type ReactNode } from 'react'
import type { Certainty, Finding, Loc } from '../../analyze/types'
import type { Verdict } from '../../analyze/runtime'
import { go } from '../../nav'
import { store } from '../../projectStore'

export const CERTAIN: Record<Certainty, string> = { confirmed: 'Seen in code', inferred: 'Inferred', configured: 'Configured, not checked' }
export function Sure({ c }: { c: Certainty }) { return <span className={`tag ${c}`}>{CERTAIN[c]}</span> }

export function openCode(loc: Loc) { store.set({ loc }); go('code') }
export function Src({ loc, children }: { loc: Loc; children?: ReactNode }) {
  return <button type="button" className="src" onClick={() => openCode(loc)}>{children}<code>{loc.file}:{loc.line}</code></button>
}

const colour = (text: string): { t: string; c: string }[] => {
  const out: { t: string; c: string }[] = []
  let at = 0
  highlightTree(parser.parse(text), classHighlighter, (from, to, c) => { if (from > at) out.push({ t: text.slice(at, from), c: '' }); out.push({ t: text.slice(from, to), c }); at = to })
  if (at < text.length) out.push({ t: text.slice(at), c: '' })
  return out
}
/** Source split into highlighted lines. Text stays text: nothing from the project becomes markup. */
export function codeLines(text: string, python: boolean): ReactNode[] {
  const parts = python ? colour(text) : [{ t: text, c: '' }]
  const lines: ReactNode[][] = [[]]
  for (const p of parts) p.t.split('\n').forEach((s, i) => { if (i) lines.push([]); if (s) lines[lines.length - 1].push(<span key={lines[lines.length - 1].length} className={p.c || undefined}>{s}</span>) })
  return lines
}
export function Excerpt({ loc, around = 3, marks = [] }: { loc: Loc; around?: number; marks?: number[] }) {
  const text = store.project?.source.files.find((f) => f.path === loc.file)?.text
  const lines = useMemo(() => (text === undefined ? [] : codeLines(text, loc.file.endsWith('.py'))), [text, loc.file])
  if (text === undefined) return <p className="quiet">This file is not in the opened project.</p>
  const from = Math.max(1, loc.line - around)
  return <pre className="codeb" tabIndex={0} aria-label={`${loc.file} from line ${from}`}>{lines.slice(from - 1, loc.line + around).map((l, i) => <span key={i} className={`cl${from + i === loc.line || marks.includes(from + i) ? ' hit' : ''}`}><i>{from + i}</i>{l}{'\n'}</span>)}</pre>
}

export function Copy({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [s, set] = useState('')
  const say = (x: string) => { set(x); setTimeout(() => set(''), 2500) }
  return <button type="button" className="ghost sm" onClick={() => navigator.clipboard.writeText(text).then(() => say('Copied'), () => say('Copying was blocked'))}>{s || label}</button>
}

export function evidenceLabel(f: Finding, v: Verdict | null): { text: string; cls: string } {
  if (v?.state === 'verified') return { text: 'Verified at run time', cls: 'verified' }
  if (v?.state === 'not repeated') return { text: 'Not reproduced', cls: 'calm' }
  return f.evidence === 'static' ? { text: 'Seen in code', cls: 'confirmed' } : { text: 'Suspected', cls: 'inferred' }
}
export function Need({ what }: { what: string }) {
  if (store.restoring || store.busy) return <section className="panel empty"><h2>Opening your project again</h2><p className="quiet">It was kept in this browser from before the page reloaded.</p></section>
  return <section className="panel empty"><h2>Open a project first</h2><p className="quiet">{what}</p><div className="btns"><button type="button" className="primary" onClick={() => go('project')}>Open a project</button><button type="button" className="ghost" onClick={() => void store.sample()}>Use the sample shop</button></div></section>
}
