import type { Config, Workload } from './types'

/**
 * The model's fixed assumptions, in milliseconds. They are round, plausible numbers for a
 * small web API, not measurements of any real product.
 */
export const MODEL = {
  clientHop: 3,
  lb: 0.5,
  internalHop: 0.4,
  cpuBefore: 4,
  cpuAfter: 2,
  cpuCores: 2,
  cacheOp: 0.8,
  dbRead: 18,
  dbWrite: 26,
  publish: 1.5,
  /** Payment, email and stock work that follows an order. */
  orderWork: 140,
  workerSlots: 4,
  clientTimeout: 3000,
  apiBacklog: 128,
  items: 3000,
  healthEvery: 1000,
}

export const DEFAULT_CONFIG: Config = {
  replicas: 2,
  slots: 32,
  cache: true,
  cacheTtlS: 60,
  dbPool: 12,
  readReplica: false,
  queue: true,
  workers: 2,
  timeoutMs: 1000,
  retries: 2,
  backoff: 'exponential',
  breaker: true,
  breakerThreshold: 5,
  breakerOpenS: 5,
}

export const DEFAULT_WORKLOAD: Workload = { rps: 120, reads: 0.8, shape: 'steady' }

export const LIMITS: Partial<Record<keyof Config, [number, number, number]>> = {
  replicas: [1, 6, 1],
  slots: [4, 128, 4],
  cacheTtlS: [1, 600, 1],
  dbPool: [2, 60, 1],
  workers: [1, 6, 1],
  timeoutMs: [50, 3000, 50],
  retries: [0, 6, 1],
  breakerThreshold: [1, 50, 1],
  breakerOpenS: [1, 60, 1],
}

export const CONFIG_LABELS: Record<keyof Config, string> = {
  replicas: 'API replicas',
  slots: 'Concurrent requests per replica',
  cache: 'Redis cache',
  cacheTtlS: 'Cache TTL (s)',
  dbPool: 'Database connections',
  readReplica: 'Read replica',
  queue: 'Message queue',
  workers: 'Workers',
  timeoutMs: 'Call timeout (ms)',
  retries: 'Max retries',
  backoff: 'Retry backoff',
  breaker: 'Circuit breaker',
  breakerThreshold: 'Breaker threshold',
  breakerOpenS: 'Breaker open time (s)',
}

export const PRESETS: { id: string; name: string; blurb: string; config: Config }[] = [
  {
    id: 'web',
    name: 'Resilient web stack',
    blurb: 'Two replicas, a cache, a queue and every safety mechanism on. A sensible starting point.',
    config: DEFAULT_CONFIG,
  },
  {
    id: 'single',
    name: 'Single server',
    blurb: 'One API talking straight to one database. Simple, cheap, and every part can take it down.',
    config: { ...DEFAULT_CONFIG, replicas: 1, cache: false, queue: false, retries: 0, breaker: false },
  },
  {
    id: 'cached',
    name: 'Cache-enabled API',
    blurb: 'Reads mostly skip the database. Fast until the cache disappears and all of them land at once.',
    config: { ...DEFAULT_CONFIG, queue: false, cacheTtlS: 120 },
  },
  {
    id: 'redundant',
    name: 'Redundant APIs',
    blurb: 'Four replicas behind the load balancer and a read replica behind the database. No cache.',
    config: { ...DEFAULT_CONFIG, replicas: 4, cache: false, readReplica: true },
  },
  {
    id: 'async',
    name: 'Async pipeline',
    blurb: 'Orders are accepted at once and finished by four background workers. The backlog absorbs bursts.',
    config: { ...DEFAULT_CONFIG, workers: 4 },
  },
]

export function rateAt(w: Workload, tS: number, durationS: number): number {
  const x = Math.min(1, tS / durationS)
  if (w.shape === 'ramp') return w.rps * (0.1 + 0.9 * x)
  if (w.shape === 'spike') return x > 0.35 && x < 0.6 ? w.rps : w.rps * 0.25
  if (w.shape === 'wave') return w.rps * (0.6 + 0.4 * Math.sin(tS * ((2 * Math.PI) / 20)))
  return w.rps
}

export const nodeName = (id: string): string => {
  if (id === 'client') return 'Clients'
  if (id === 'lb') return 'Load balancer'
  if (id === 'cache') return 'Redis'
  if (id === 'db') return 'PostgreSQL'
  if (id === 'db-replica') return 'Read replica'
  if (id === 'broker') return 'Message broker'
  if (id.startsWith('api-')) return `API ${id.slice(4)}`
  if (id.startsWith('worker-')) return `Worker ${id.slice(7)}`
  return id
}

export function nodesFor(c: Config): string[] {
  const n = ['client', 'lb']
  for (let i = 1; i <= c.replicas; i++) n.push(`api-${i}`)
  if (c.cache) n.push('cache')
  n.push('db')
  if (c.readReplica) n.push('db-replica')
  if (c.queue) {
    n.push('broker')
    for (let i = 1; i <= c.workers; i++) n.push(`worker-${i}`)
  }
  return n
}

export function edgesFor(nodes: string[]): [string, string][] {
  const has = (id: string) => nodes.includes(id)
  const apis = nodes.filter((n) => n.startsWith('api-'))
  const e: [string, string][] = [['client', 'lb']]
  for (const a of apis) {
    e.push(['lb', a])
    for (const d of ['cache', 'db', 'db-replica', 'broker']) if (has(d)) e.push([a, d])
  }
  if (has('db-replica')) e.push(['db', 'db-replica'])
  for (const w of nodes.filter((n) => n.startsWith('worker-'))) e.push(['broker', w])
  return e
}
