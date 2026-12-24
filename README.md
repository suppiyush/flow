# Flow

Flow is a workflow automation platform, like a small n8n or Zapier. You draw a graph of nodes in the browser, and Flow runs it when you click a button or when a Stripe or Google Forms webhook arrives.

The interesting part is the engine: it runs independent nodes in parallel, follows conditional branches, retries what is worth retrying, and can resume a failed run from the node that failed.

![A finished run in the editor](docs/screenshot.jpg)

## Quick start

```bash
# You need Docker. No accounts or API keys.
docker compose up --build
```

Open http://localhost:3100, sign up with any email, and choose **Create example workflow**, then **Run workflow**. The example loads two things in parallel, branches on the result and joins again. Inngest's own dashboard is at http://localhost:8288.

## How it works

```mermaid
flowchart LR
  B[Browser] -->|run| API[tRPC API]
  W[Stripe / Google Forms] -->|signed webhook| H[Webhook route]
  H -->|"delivery + pending run,<br>one transaction"| DB[(PostgreSQL)]
  API -->|pending run| DB
  API & H -->|event| I[Inngest]
  R[Resend job, every minute] -->|runs never queued| I
  I -->|one step per node| E[Engine]
  E -->|"which node is ready?"| P[Planner]
  E -->|status and output| DB
  E --> O[HTTP, AI, Slack, Discord]
```

**Inngest provides** the queue, durable steps, retry timing and concurrency limits.

**Flow provides** the graph planner, branching and joins, node history, resume, the rules for what to retry, webhook verification and deduplication, and outbound request safety.

| Part | Where |
|---|---|
| Planner: pure functions, no database or Inngest | [`src/engine/graph.ts`](src/engine/graph.ts) |
| Checks before a workflow is saved | [`src/engine/validate.ts`](src/engine/validate.ts) |
| Running one node and recording it | [`src/engine/run.ts`](src/engine/run.ts) |
| Creating, queueing and resuming runs | [`src/engine/executions.ts`](src/engine/executions.ts) |
| Webhooks | [`src/webhooks`](src/webhooks) |
| Outbound requests | [`src/engine/outbound.ts`](src/engine/outbound.ts) |
| Inngest functions | [`src/inngest/functions.ts`](src/inngest/functions.ts) |

## Design decisions

**A node starts when its own parents finish, not level by level.** A slow branch doesn't hold up a fast one. The cost is more calls between Inngest and the app.

**Joins wait for every parent.** A node runs if at least one incoming path is active. If every path was skipped, it is skipped too. If any parent failed, it is blocked. There is no "run on first arrival" mode.

**Outputs live in PostgreSQL, not in Inngest.** Each step returns only a small status. A node sees the outputs of its ancestors and nothing from parallel branches. The cost is a few extra queries per node.

**Each run keeps a snapshot of its graph.** Editing a workflow doesn't change a run in progress. It also means a resumed run uses the old settings, so after fixing a setting you start a new run instead.

**Webhooks are saved before they are queued.** The delivery and its pending run are written in one transaction, with a unique key on trigger and event ID. If queueing fails, a job sends the run again.

**Outbound addresses are checked inside the socket's DNS lookup.** The address checked is the address connected to, so a DNS answer that changes in between doesn't help an attacker. Every redirect is checked again.

## What happens when something fails

| Failure | Result |
|---|---|
| Timeout, network error, 408, 429 or 5xx | Up to 3 retries. `Retry-After` is followed, up to an hour. |
| Other 4xx, or a wrong setting | Fails at once |
| One branch fails | Other branches finish. Nodes below the failure are blocked. The run fails and can be resumed. |
| The app dies during a run | Inngest calls the step again after restart. Finished nodes don't repeat. |
| Inngest is down when a webhook arrives | Flow answers 200 and queues the run later |
| The database is too busy to save a webhook | Flow answers 500, so the sender tries again. Stripe does, and so does the Google Forms script. |
| The same webhook arrives again | Flow answers 200 and does nothing |
| Bad signature or unknown address | The same 401 for both |

**Side effects can repeat.** If the app dies after Slack accepts a message but before Flow saves that, the retry sends it again. Slack and Discord webhooks offer no way to prevent this. HTTP nodes send an `Idempotency-Key` that stays the same across retries and resumes, which helps only with APIs that support it.

## Benchmarks

Measured on one laptop (Intel i5-11260H, 32 GB RAM, Windows 11), plugged in and in its fastest power mode, with a production build, local PostgreSQL and **Inngest's dev server**. These are not production numbers. The dev server checks its queue every 150 ms, which adds a wait before every step, so the last column repeats some tests with a 10 ms check.

| Test | Result | With a 10 ms check |
|---|---|---|
| 8 independent 200 ms requests | 1,468 ms | 714 ms |
| 7 requests of 200 ms with branches and joins, longest path 4 | 2,479 ms | 1,428 ms |
| Engine and queue time per node, in a chain of 10 instant requests | 195 ms | 67 ms |
| 100 runs at once from 10 users, 3 nodes each | 11.4 runs/s, P50 8.0 s, P99 8.8 s, 0 failed |  |
| 1,000 signed webhook deliveries of 100 events | 100 runs, all answered 200 |  |
| Resuming a 5-node run that failed at the last node | 1 request, 574 ms |  |
| App killed 3 times, each with 20 runs in progress | 60 of 60 runs finished, 30 of 300 requests sent twice |  |

Times are medians: 7 runs for the first three tests, 3 for throughput and resuming. The webhook test ran three times with the same counts. P50 and P99 count from the moment the batch of 100 was sent.

The machine matters a lot. On battery in a power-saving mode, the same laptop managed 3.6 runs/s, and 40 of 3,000 webhook deliveries were answered with 500 because the database was too busy. All 100 events in each test still ran exactly once, because later deliveries of the same events got through.

Raw results are in [`bench/results`](bench/results). To repeat them, start PostgreSQL as described below, then:

```bash
npm run build
npm run bench -- --scenario parallel,mixed,overhead,throughput,webhooks,resume,crash
```

## Development

```bash
docker run -d --name flow-db -e POSTGRES_USER=flow -e POSTGRES_PASSWORD=flow -e POSTGRES_DB=flow -p 127.0.0.1:5544:5432 postgres:16-alpine
cp .env.example .env
npm ci
npx prisma generate
npx prisma migrate deploy
npm run dev           # the app, on port 3100
npm run inngest:dev   # Inngest, in a second terminal
```

Billing (Polar), GitHub and Google login, and Sentry stay off until their variables in `.env` are set.

### Tests

```bash
npm test              # unit and integration tests; needs PostgreSQL
npm run build && npm run test:e2e   # the real app with Inngest; takes about 2 minutes
```

The planner is also tested with random graphs, checked against the rules written a second time in the test. Integration tests use a real PostgreSQL database. End-to-end tests start the production build and Inngest, and include stopping both in the middle.

## Deployment

The [live demo](https://flow-phi-coral-46.vercel.app) is published by Vercel from `main`.

Settings for a hosted copy on free plans, besides the database address and secrets:

| Variable | Value | Why |
|---|---|---|
| `MAX_STEPS_PER_USER` | `5` | Inngest's free plan runs 5 steps at once |
| `RESEND_CRON` | `*/30 * * * *` | Running every minute would use up the monthly quota and keep a serverless database awake. A run that failed to queue can wait about 30 minutes. |
| `DEMO_API_URL` | `https://<your domain>/api/demo` | Turns on the example workflow |
| `INNGEST_DEV`, `NEXT_PUBLIC_INNGEST_DEV`, `OUTBOUND_ALLOWLIST` | not set | For local use only |

## Limitations

- Side effects are at-least-once, as described above.
- The benchmarks and end-to-end tests use Inngest's dev server. Flow has not been load-tested in production.
- If Inngest itself loses a run it already accepted, that run stays "running". Nothing cleans it up yet.
- Old runs and webhook deliveries are never deleted.
- Slack and Discord webhook URLs are stored in the node settings without encryption, and copied into each run's snapshot.
- A workflow can have 200 nodes, and an HTTP response can be 1 MB.
- There are no loops, delays or schedules.
- AI, Slack, Discord, Stripe and Google Forms were tested with generated requests and local stand-ins, not against the real services.
- Flow uses version 3 of the Inngest SDK. Version 4 is out and changes how parallel steps are scheduled.
