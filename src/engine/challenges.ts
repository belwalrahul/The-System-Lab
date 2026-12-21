import { DEFAULT_CONFIG, DEFAULT_WORKLOAD } from './config'
import type { Config, FaultSpec, Snapshot, Workload } from './types'

export interface Challenge {
  id: string
  title: string
  level: 'Starter' | 'Intermediate' | 'Hard'
  story: string
  goal: string
  holdS: number
  hints: string[]
  lesson: string
  config: Config
  workload: Workload
  fault?: FaultSpec
  pass: (s: Snapshot) => boolean
  /** One known answer. The test suite proves the challenge fails without it and passes with it. */
  solution: Partial<Config>
}

const LONG = 3600
const c = (x: Partial<Config>): Config => ({ ...DEFAULT_CONFIG, ...x })
const w = (x: Partial<Workload>): Workload => ({ ...DEFAULT_WORKLOAD, ...x })

export const CHALLENGES: Challenge[] = [
  {
    id: 'single-point', title: 'Lose a server, keep the users', level: 'Starter',
    story: 'The shop runs on one API server, and that server just died. Every visitor sees an error.',
    goal: 'Keep errors below 1% for 12 seconds while API 1 is still offline.',
    holdS: 12,
    hints: ['The load balancer can only send traffic to servers that exist.', 'Add an API replica.'],
    lesson: 'Redundancy turns a dead server from an outage into a non-event. The health check decides how quickly the balancer notices.',
    config: c({ replicas: 1, retries: 0 }), workload: w({}),
    fault: { kind: 'down', target: 'api-1', amount: 0, durationS: LONG },
    pass: (s) => s.nodes['api-1']?.health === 'down' && s.errorRate < 0.01 && s.ok > 0,
    solution: { replicas: 2 },
  },
  {
    id: 'slow-checkout', title: 'Stop making customers wait', level: 'Starter',
    story: 'Placing an order takes payment, sends an email and updates stock before the page responds.',
    goal: 'Bring p95 latency under 120 ms for 12 seconds, with fewer than 300 messages waiting.',
    holdS: 12,
    hints: ['Which part of the request does the customer really need to wait for?', 'Turn on the message queue and let workers do the rest.', 'Check that the workers keep up.'],
    lesson: 'A queue separates accepting work from doing it. The work still takes as long, but nobody waits on the page for it.',
    config: c({ queue: false }), workload: w({ rps: 100, reads: 0.4 }),
    pass: (s) => (s.p95 ?? 1e9) < 120 && s.backlog < 300 && s.errorRate < 0.01,
    solution: { queue: true, workers: 4 },
  },
  {
    id: 'backlog', title: 'Drain the backlog', level: 'Intermediate',
    story: 'Order confirmations arrive later and later. The API looks perfectly healthy.',
    goal: 'Get the message backlog under 20 and hold it there for 10 seconds.',
    holdS: 10,
    hints: ['Compare the rate going into the broker with the rate coming out.', 'One worker finishes about 28 orders a second. About 70 arrive.'],
    lesson: 'A queue hides overload, it does not remove it. Watch backlog growth, because the API metrics will not warn you.',
    config: c({ workers: 1 }), workload: w({ rps: 100, reads: 0.3 }),
    pass: (s) => s.backlog < 20 && s.nodes.broker !== undefined && s.errorRate < 0.01,
    solution: { workers: 6 },
  },
  {
    id: 'cache-outage', title: 'Survive without the cache', level: 'Intermediate',
    story: 'Redis goes down at rush hour. Reads that never touched the database now all do.',
    goal: 'With Redis still offline, keep p95 under 120 ms and errors under 1% for 12 seconds.',
    holdS: 12,
    hints: ['Look at how many queries wait for a PostgreSQL connection.', 'More connections, or a read replica, both add read capacity.'],
    lesson: 'If the system only survives with a warm cache, the cache is a required part. Size the database for the day it is cold.',
    config: c({ dbPool: 6 }), workload: w({ rps: 500, reads: 0.96 }),
    fault: { kind: 'down', target: 'cache', amount: 0, durationS: LONG },
    pass: (s) => s.nodes.cache?.health === 'down' && (s.p95 ?? 1e9) < 120 && s.errorRate < 0.01,
    solution: { dbPool: 20 },
  },
  {
    id: 'retry-storm', title: 'Calm the retry storm', level: 'Hard',
    story: 'PostgreSQL slowed down. Every timeout triggers five instant retries, which slow it down more.',
    goal: 'While PostgreSQL is still slow, keep calls to it under 40 per second and p95 under 200 ms for 12 seconds.',
    holdS: 12,
    hints: ['Each query that times out still keeps running inside the database.', 'Fewer retries helps, but requests keep hitting a database that cannot answer.', 'A circuit breaker stops asking.'],
    lesson: 'Retries fix brief glitches and amplify real overload. A breaker gives the database room to recover, at the price of failing some requests quickly.',
    config: c({ retries: 5, backoff: 'none', breaker: false, timeoutMs: 300 }), workload: w({ rps: 200 }),
    fault: { kind: 'slow', target: 'db', amount: 20, durationS: LONG },
    pass: (s) => s.faults.some((f) => f.target === 'db') && s.nodes.db.rps < 40 && (s.p95 ?? 1e9) < 200,
    solution: { breaker: true, retries: 0 },
  },
]
