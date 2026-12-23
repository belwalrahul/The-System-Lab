# The System Lab

A developer tool with two halves that share one idea: make backend systems something you can see.

- **Sandbox:** a simulated distributed system. Watch requests travel, break parts on purpose, run load tests and replay what happened.
- **Your project:** open a real Django, DRF, Flask or FastAPI codebase. The lab maps its architecture, lists its endpoints, finds likely problems, and checks them against real requests from your local server.

![Findings, verified by a recorded request](docs/findings.png)

It all runs in the browser. There is no backend, and code you open never leaves your computer. The open project is kept in the browser's storage, so a reload does not lose it, until you press **Close project**.

## Your project

| View | What it is for |
|---|---|
| Project | Open a folder, a `.zip` or a public GitHub repository, and check the scope first |
| Architecture map | Routes, views, services, models, queues and outside services, with the code behind every line. With runtime data, real queries and calls move along the lines as dots |
| Code explorer | Read the source with callers, callees, findings and measured costs beside it |
| API map | Every endpoint, who may call it, and the code it can reach |
| Dependencies | Module coupling, circular imports, unused and undeclared packages |
| Findings | N+1 queries (including foreign keys read in a loop), settings sent back to the caller, blocking calls in async code, missing timeouts, tasks queued inside transactions, exact and near copies of code, and more |
| Runtime | Real requests from your local project, matched to routes and lines |
| Experiments | Measure an endpoint before and after a change |
| Report | Export the analysis, save snapshots and compare them |

![Recorded queries moving across the architecture map](docs/traffic.png)

The lab always says how it knows something. **Seen in code** is a fact about the source. **Configured** means the settings ask for it, not that it runs. **Suspected** means the code allows a problem. Only a recorded request makes a finding **verified**: for a query inside a loop, the lab needs to see the same query repeated from those lines, and it shows which lines sent them.

![Experiment on the sample project](docs/experiment.png)

The sample project in `examples/shop` has deliberate mistakes. Its recording is real: `examples/record.py` ran it on PostgreSQL and Redis. Fixing the N+1 query cut the order list from 101 queries to 2.

### Connect a running Django project

1. Copy `agent/system_lab_agent.py` next to `manage.py`.
2. Add it to your local settings:

   ```python
   MIDDLEWARE.insert(0, "system_lab_agent.SystemLabMiddleware")
   SYSTEM_LAB_ORIGINS = ["http://localhost:5173"]  # where you open the lab
   SYSTEM_LAB_CONTROLS = True                      # optional, allows experiments
   ```

3. Start the project and connect under Runtime.

The agent does nothing unless `DEBUG` is on. It answers only to this computer and to the listed origins, and it records SQL without values. Experiments send at most 200 GET requests, and any interference applies to those requests only.

## Sandbox

| View | What it is for |
|---|---|
| Live topology | See sampled requests move through the system, and inspect any part |
| Request explorer | Follow one request step by step, or compare a cache hit with a miss |
| Chaos lab | Take parts offline, add latency, slow them down or pause them |
| Traffic arena | Run identical traffic against two setups, and find the breaking point |
| Architecture | Add and remove parts, test a design, then apply it to the running system |
| Incident replay | Rewind a recording and step through its events |
| Reports | Compare two runs, with observations kept apart from hypotheses |
| Challenges | Five systems in trouble for you to fix |

![Live topology](docs/topology.png)

No real Redis or PostgreSQL is involved here. Behind the interface is a discrete-event simulator with real queues, timeouts, retries, health checks and circuit breakers.

## Run it

Needs Node.js 22 or newer.

```bash
npm install
npm run dev      # development server
npm test         # simulator and analyzer tests
python -m unittest discover tests   # agent tests, need Django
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
src/analyze/  the project analyzer. Also free of React
  files.ts      import, exclusions and hiding of secrets
  python.ts     Python source to a small model, using the Lezer parser
  resolve.ts    follows names through imports, classes and re-exports
  project.ts    modules, infrastructure and the relations between them
  routes.ts     Django, DRF, Flask and FastAPI endpoints
  findings.ts   the rules
  runtime.ts    agent client, trace grouping and verification
src/keep.ts   keeps the open project in the browser's storage across reloads
agent/        the Django middleware that records requests
examples/     the sample shop and the script that recorded it
src/lab.ts    the live simulated system
src/projectStore.ts  the opened project
src/ui/       topology, charts, waterfall and form controls
src/views/    the screens
tests/        simulator, analyzer and agent tests
```

Design decisions worth knowing:

- **Runs are repeatable.** All randomness is seeded, and each request has its own random stream. Two architectures tested with one seed receive the same requests, so a comparison shows the effect of the change and not of luck.
- **Replay does not re-simulate.** The simulator records one snapshot per second plus events and sampled traces. Replay only looks things up.
- **Traces are tail-sampled.** Each second keeps some failures, the slowest requests and an even spread of the rest.
- **Abandoned queries keep running.** When a call times out, the database still finishes the work. That is what turns eager retries into a retry storm.
- **Redis restarts empty,** so a cache outage hurts for longer than the outage itself.

## Limits

**The analyzer** reads code without running it. Imports built from strings, reflection, dependency injection containers and generated routes can be missed, and it lists what it could not resolve. Its rules can be wrong in both directions. The runtime agent supports Django only; Flask and FastAPI projects get the static analysis.

**The simulator's** service times are plausible round numbers, not measurements. They are listed in `src/engine/config.ts` and in the app under Architecture. The model leaves out network partitions between replicas, replication lag, garbage collection pauses and autoscaling. Use it to understand behaviour, not to size a production system.

## Deploy

`.github/workflows/deploy.yml` tests every push and publishes the built site from `main` to the `gh-pages` branch, so publishing uses no Actions storage. To switch it on, open the repository's Settings, choose Pages, set the source to **Deploy from a branch**, and pick `gh-pages` and `/ (root)`.
