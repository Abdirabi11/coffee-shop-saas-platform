# Coffee Shop SaaS

The backend of a multi-tenant platform for coffee businesses: menus, point of
sale and customer orders, kitchen, payments and refunds, inventory, staff,
finance reports and subscription billing.

Node 24, TypeScript (ESM), Express 5, PostgreSQL with Prisma 6, Redis through
the Upstash REST API, Zod, Socket.IO and node-cron. Payments go through Stripe,
EVC Plus, cash and card terminals.

## Documentation

| Document | What it covers |
|---|---|
| [RULES.md](docs/plan/RULES.md) | Binding rules: git, database, money, security, code |
| [ARCHITECTURE.md](docs/plan/ARCHITECTURE.md) | System design, HTTP and socket contracts, environment |
| [ROADMAP.md](docs/plan/ROADMAP.md) | Phases, their order and exit criteria |
| [PROMPTS.md](docs/plan/PROMPTS.md) | The work, one prompt at a time |

## Getting started

You need Node 24, pnpm, PostgreSQL and an Upstash Redis database. This is a pnpm
workspace with one lockfile at the root: don't run `npm install` in it.

```sh
pnpm install                # every package; also generates the Prisma client
docker compose -f infra/docker-compose.yml up -d postgres   # or your own PostgreSQL
cd backend
cp .env.example .env        # then replace the placeholders
pnpm db:preflight           # is DATABASE_URL local, and does it answer?
pnpm prisma migrate deploy
pnpm seed                   # optional: demo data, local development only
pnpm dev
```

The server listens on `PORT` (5004 by default). A missing or invalid variable
stops it at boot with a list of names.

## Commands

From the repo root, `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`
cover every package. Run these in `backend/`:

| Command | What it does |
|---|---|
| `pnpm dev` | Server with reload. Also runs the scheduled jobs, unless `RUN_JOBS=false` |
| `pnpm build` | Clears `dist/`, generates the Prisma client, compiles `src/server.ts` and what it imports |
| `pnpm start` | Runs the build |
| `pnpm typecheck` | Type-checks the code the server uses. Must report 0 errors |
| `pnpm db:preflight` | Read-only check that `DATABASE_URL` is local and answers |
| `pnpm seed` | Writes demo data to the database |
| `node scripts/list-unreachable.mjs` | Lists files in `src/` that nothing imports |
| `pnpm tsx scripts/run-job.ts <JobName>` | Runs one scheduled job now. Without a name, lists them |
| `pnpm tsx scripts/test-<name>.ts` | One integration test. They write to the database: local only |
| `pnpm tsx scripts/bootstrap-platform.ts` | Creates the first super admin and default plans on an empty platform |

## Running in production

`backend/Dockerfile` builds the image, from the repo root. Without Docker:

```sh
pnpm install --frozen-lockfile
cd backend
pnpm build
pnpm prisma migrate deploy
NODE_ENV=production node --enable-source-maps dist/server.js
```

- `GET /api/health` answers 200 while the process is up. `GET /api/health/ready`
  answers 200 when the database and Redis respond, otherwise 503.
- On `SIGTERM` or `SIGINT` the server stops taking requests, closes sockets and
  waits up to 25 seconds for running requests and jobs. Allow it 30 seconds
  before killing it.
- Run exactly one instance for now: sockets and events live in its memory
  (ARCHITECTURE.md §8).

## API

Send `Authorization: Bearer <access token>` on every route that needs sign-in,
and `x-tenant-uuid` on every call inside a tenant. Errors all have one shape:

```json
{ "success": false, "error": { "code": "ORDER_NOT_PAYABLE", "message": "…" }, "requestId": "…" }
```

Branch on `error.code`, never on the message. Routes are mounted in
`backend/src/server.ts`; the contracts are in ARCHITECTURE.md §5.

## License

MIT
