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
  { id: 'project', name: 'Project', group: 'Understand' },
  { id: 'map', name: 'Architecture map', group: 'Understand' },
  { id: 'code', name: 'Code explorer', group: 'Understand' },
  { id: 'api', name: 'API map', group: 'Understand' },
  { id: 'deps', name: 'Dependencies', group: 'Investigate' },
  { id: 'findings', name: 'Findings', group: 'Investigate' },
  { id: 'runtime', name: 'Runtime', group: 'Measure' },
  { id: 'trials', name: 'Experiments', group: 'Measure' },
  { id: 'share', name: 'Report', group: 'Measure' },
] as const
/** The sandbox comes first in the list, project analysis after it. */
export const isProject = (id: string) => VIEWS.findIndex((v) => v.id === id) >= VIEWS.findIndex((v) => v.id === 'project')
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
