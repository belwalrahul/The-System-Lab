import { useSyncExternalStore } from 'react'
import { lab } from './lab'

export const VIEWS = [
  { id: 'topology', name: 'Live topology', group: 'Observe' },
  { id: 'requests', name: 'Request explorer', group: 'Observe' },
  { id: 'chaos', name: 'Chaos lab', group: 'Experiment' },
  { id: 'traffic', name: 'Traffic arena', group: 'Experiment' },
  { id: 'build', name: 'Architecture', group: 'Experiment' },
  { id: 'replay', name: 'Incident replay', group: 'Investigate' },
  { id: 'reports', name: 'Reports', group: 'Investigate' },
  { id: 'challenges', name: 'Challenges', group: 'Learn' },
] as const
export type ViewId = (typeof VIEWS)[number]['id']

/** Passed once to the next view, so a click there can open it already aimed at something. */
export const handoff: { target?: string } = {}

export function go(view: ViewId, to: { target?: string; rec?: string; trace?: string; t?: number } = {}) {
  handoff.target = to.target
  if (to.rec) lab.focus = { rec: to.rec, trace: to.trace, t: to.t }
  location.hash = view
  window.scrollTo(0, 0)
}

const read = (): ViewId => VIEWS.find((v) => v.id === location.hash.slice(1))?.id ?? 'topology'
export const useView = () => useSyncExternalStore((f) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, read)
