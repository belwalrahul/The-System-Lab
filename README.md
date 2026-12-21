# The System Lab

An interactive playground for exploring distributed systems. Watch requests travel through a load balancer, API replicas, a cache, a database and a queue. Then break something, see how far the damage spreads, and replay exactly what happened.

![Live topology](docs/topology.png)

Everything runs in the browser. There is no backend, and no real Redis or PostgreSQL. Behind the interface is a discrete-event simulator with real queues, timeouts, retries, health checks and circuit breakers, so every number on screen comes out of the model.

## What you can do

| View | What it is for |
|---|---|
| Live topology | See sampled requests move through the system, and inspect any part |
| Request explorer | Follow one request step by step, or compare a cache hit with a miss |
| Chaos lab | Take parts offline, add latency, slow them down or pause them |
| Traffic arena | Run identical traffic against two setups, and find the breaking point |
| Architecture | Add and remove parts, test a design, then apply it to the running system |
| Incident replay | Rewind a recording and step through its events |
| Reports | Compare two runs, with observations kept apart from hypotheses, and export Markdown |
| Challenges | Five systems in trouble for you to fix |

![Incident replay](docs/replay.png)

## Run it

Needs Node.js 22 or newer.

```bash
npm install
npm run dev      # development server
npm test         # engine tests
npm run build    # type check and production build in dist/
```

## How it works

```
src/engine/   the simulator. Plain TypeScript, no DOM, no React
  clock.ts      virtual time: a binary heap of callbacks
  station.ts    a resource with limited capacity and a waiting line
  breaker.ts    closed, open and half-open circuit breaker
  sim.ts        the request flow, faults, health checks and metrics
  run.ts        finished runs, load sweeps and replay lookup
  report.ts     comparison, observations, hypotheses and export
  challenges.ts the five scenarios
src/lab.ts    the live system shared by all views
src/ui/       topology, charts, waterfall and form controls
src/views/    the eight screens
tests/        engine tests, including a proof that every challenge can be solved
```

Design decisions worth knowing:

- **Runs are repeatable.** All randomness is seeded, and each request has its own random stream. Two architectures tested with one seed receive the same requests, so a comparison shows the effect of the change and not of luck.
- **Replay does not re-simulate.** The simulator records one snapshot per second plus events and sampled traces. Replay only looks things up.
- **Traces are tail-sampled.** Each second keeps some failures, the slowest requests and an even spread of the rest.
- **Abandoned queries keep running.** When a call times out, the database still finishes the work. That is what turns eager retries into a retry storm.
- **Redis restarts empty,** so a cache outage hurts for longer than the outage itself.

## Limits of the model

Service times are plausible round numbers, not measurements. They are listed in `src/engine/config.ts` and in the app under Architecture. The model leaves out network partitions between replicas, replication lag, garbage collection pauses and autoscaling. Use it to understand behaviour, not to size a production system.

## Deploy

`.github/workflows/deploy.yml` tests every push and publishes `main` to GitHub Pages. To switch it on, open the repository's Settings, choose Pages, and set the source to GitHub Actions.
