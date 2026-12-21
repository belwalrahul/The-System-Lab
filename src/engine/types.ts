export type Backoff = 'none' | 'fixed' | 'exponential'

/** Everything about the architecture a user may change. */
export interface Config {
  replicas: number
  /** Requests one API replica will work on at the same time. */
  slots: number
  cache: boolean
  cacheTtlS: number
  /** Connections open to each database at once. */
  dbPool: number
  readReplica: boolean
  queue: boolean
  workers: number
  /** How long the API waits for one database or cache call. */
  timeoutMs: number
  retries: number
  backoff: Backoff
  breaker: boolean
  breakerThreshold: number
  breakerOpenS: number
}

export type Shape = 'steady' | 'ramp' | 'spike' | 'wave'
export interface Workload {
  rps: number
  /** Share of requests that are reads, from 0 to 1. The rest create orders. */
  reads: number
  shape: Shape
}

export type FaultKind = 'down' | 'latency' | 'slow' | 'pause'
export interface FaultSpec {
  kind: FaultKind
  target: string
  /** Extra milliseconds for latency, a multiplier for slow, unused otherwise. */
  amount: number
  durationS: number
}
export interface ActiveFault extends FaultSpec {
  id: number
  startedAt: number
  endsAt: number
}
export interface ScheduledFault extends FaultSpec {
  atS: number
}

export type Health = 'healthy' | 'degraded' | 'down' | 'recovering'
export type BreakerState = 'closed' | 'open' | 'half-open'

export interface NodeStat {
  health: Health
  /** 0..1 share of capacity in use. */
  util: number
  /** Work waiting for capacity at the end of the second. */
  queue: number
  rps: number
  /** 0..1 */
  errors: number
  /** Mean time per operation, including waiting. */
  ms: number
}

export interface Snapshot {
  t: number
  offered: number
  ok: number
  failed: number
  /** Latency covers successful responses only; failures are counted in errorRate. */
  p50: number | null
  p95: number | null
  p99: number | null
  errorRate: number
  hitRate: number | null
  backlog: number
  nodes: Record<string, NodeStat>
  breakers: Record<string, BreakerState>
  faults: ActiveFault[]
}

export type EventLevel = 'info' | 'good' | 'warn' | 'bad'
export interface LabEvent {
  id: number
  t: number
  level: EventLevel
  node: string
  type: 'fault' | 'health' | 'breaker' | 'routing' | 'config' | 'run'
  text: string
}

export type SpanStatus = 'ok' | 'miss' | 'hit' | 'error' | 'timeout' | 'cut'
export interface Span {
  node: string
  name: string
  start: number
  end: number
  status: SpanStatus
  note?: string
}

export interface Trace {
  id: string
  method: 'GET' | 'POST'
  path: string
  start: number
  end: number
  status: number
  error?: string
  replica?: string
  cache: 'hit' | 'miss' | 'bypass' | 'none'
  dbCalls: number
  retries: number
  spans: Span[]
  /** Nodes in the order the request touched them; ok is false where a hop failed. */
  hops: { node: string; ok: boolean }[]
  job?: { worker: string; queuedAt: number; start: number; end: number }
}

export interface JobHop {
  t: number
  worker: string
}

export interface Summary {
  requests: number
  ok: number
  failed: number
  throughput: number
  p50: number | null
  p95: number | null
  p99: number | null
  errorRate: number
  hitRate: number | null
  peakBacklog: number
  apiUtil: number
  dbUtil: number
  retries: number
}

export interface RunSpec {
  name: string
  config: Config
  workload: Workload
  seed: number
  durationS: number
  faults: ScheduledFault[]
}

/** A finished or ongoing recording. Replay reads this and never touches the simulator. */
export interface Recording {
  id: string
  spec: RunSpec
  snapshots: Snapshot[]
  events: LabEvent[]
  traces: Trace[]
  jobs: JobHop[]
}
export interface Run extends Recording {
  summary: Summary
}
