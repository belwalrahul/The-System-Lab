import type { Imported } from './files'
import type { Fn, PyFile } from './python'
import type { Resolver } from './resolve'

export interface Loc { file: string; line: number }
/** How sure the analysis is. Nothing here means "running" or "healthy". */
export type Certainty = 'confirmed' | 'inferred' | 'configured'
export type EdgeKind = 'route' | 'call' | 'import' | 'data' | 'queue' | 'http'
export type CompKind =
  | 'entry' | 'urls' | 'view' | 'serializer' | 'service' | 'task' | 'model' | 'config' | 'util'
  | 'database' | 'cache' | 'broker' | 'worker' | 'external' | 'container'

export interface Component {
  id: string
  kind: CompKind
  label: string
  /** The app or package it belongs to. Empty for infrastructure. */
  app: string
  file?: string
  locs: Loc[]
  note?: string
}
export interface Relation { kind: EdgeKind; certainty: Certainty; locs: Loc[]; note: string }
export interface Edge { from: string; to: string; relations: Relation[] }

export interface Step { kind: CompKind | 'middleware' | 'permission'; label: string; loc?: Loc; certainty: Certainty; depth: number; comp?: string; note?: string }
export interface Route {
  id: string
  method: string
  path: string
  framework: 'Django' | 'DRF' | 'Flask' | 'FastAPI'
  handler: string
  /** Dotted name as a running Django reports it, used to match traces. */
  runtime: string
  loc: Loc
  declared: Loc
  auth: { text: string; source: 'declared' | 'default' | 'none' | 'runtime'; loc?: Loc }
  schema: { role: string; name: string; fields: string[]; loc: Loc }[]
  steps: Step[]
  doc?: string
}

export type Evidence = 'static' | 'potential' | 'runtime'
export interface Finding {
  id: string
  rule: string
  title: string
  why: string
  severity: 'high' | 'medium' | 'low'
  confidence: 'high' | 'medium' | 'low'
  evidence: Exclude<Evidence, 'runtime'>
  locs: (Loc & { note: string })[]
  next: string
  /** The code can show this, but only a running project can show that it matters. */
  check?: { kind: 'repeat-query'; views: string[]; file?: string; from?: number; to?: number }
}

export interface Dependency {
  name: string
  spec: string
  loc?: Loc
  status: 'used' | 'not seen' | 'undeclared'
  usedBy: string[]
  note?: string
}
export interface Unresolved { what: string; why: string; loc: Loc }
export interface Project {
  source: Imported
  name: string
  at: number
  python?: string
  frameworks: { name: string; version?: string; support: 'full' | 'partial'; loc?: Loc }[]
  files: PyFile[]
  res: Resolver
  kindOf: Map<string, CompKind | 'test' | 'migration'>
  appOf: (path: string) => string
  components: Component[]
  edges: Edge[]
  routes: Route[]
  deps: Dependency[]
  /** Module imports inside the project, by file path. */
  imports: { from: string; to: string; top: boolean; loc: Loc }[]
  cycles: string[][]
  findings: Finding[]
  unresolved: Unresolved[]
  byId: Map<string, Component>
  edgeOf: Map<string, Edge>
  callers: Map<Fn, { file: PyFile; fn?: Fn; line: number }[]>
  callees: Map<Fn, { file: PyFile; fn: Fn; line: number }[]>
}
