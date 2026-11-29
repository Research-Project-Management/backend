# Flux Backend

Core API, background job processor, LaTeX build service, and realtime collaboration gateway for Flux, built on NestJS 11, Fastify, Prisma 7 (PostgreSQL 16), Redis 7, BullMQ, Socket.IO, and Yjs.

To keep CPU- and I/O-bound workloads off the HTTP event loop, the codebase compiles from one TypeScript tree into four separate runtime entrypoints (`main`, `worker`, `clsi`, and `realtime`) orchestrated via Docker Compose.

## Process Topology

- **`dist/main.js` (HTTP API, port `18300`)** — Fastify REST API, authentication, RBAC, BFF bootstrap endpoints, OpenAPI spec generation, and presigned S3/CAS object uploads.
- **`dist/worker.js` (BullMQ Worker)** — Asynchronous PDF structure extraction, citation metadata enrichment, Zotero/Mendeley sync jobs, retraction indexing, and outbox/event consumers.
- **`dist/clsi.js` (CLSI Compiler, port `18313`)** — Isolated container (`Dockerfile.clsi`) executing `Tectonic` / `Latexmk` builds inside bounded scratch directories with per-tier compile timeouts (`20s` syntax, `30s` auto, `45s` draft, `90s` full).
- **`dist/realtime.js` (Realtime Gateway, port `18314`)** — Stateful WebSocket service managing `Yjs` CRDT document rooms, presence awareness, write-behind persistence to Docstore, pre-compile flush barriers, and project chat channels.

## Domain Modules (`src/modules/`)

- `identity` — Accounts, sessions, JWT rotation, and workspace authorization
- `project` — Projects, work items, dependencies, views, stickies, activity feeds, and analytics
- `library` — Reference catalog, PDF ingestion, DOI/BibTeX resolvers, academic feeds, and duplicate detection
- `experiments` — Scoped experiment nodes, versioned artifacts, trash lifecycle, and streaming downloads
- `pages` — Hierarchical pages, multi-file LaTeX docstore, snapshots, comments/review threads, and CLSI orchestration
- `files` — Content-addressable storage (`CAS`), multipart presigning, and bucket lifecycle drivers
- `integrations` — Zotero, Mendeley, and GitHub synchronization providers
- `ai` — Internal gateway client, SSE stream forwarding, and tool-execution endpoints for the Python `ai` service
- `bff` — Aggregated workspace and project shell bootstrap payloads

### Notes

- Files under `src/modules/**/domain/**` are pure TypeScript domain logic and are forbidden from importing `@nestjs/*` or `@prisma/client`.
- Modular Prisma schemas live under `prisma/schema/` and compile together during `pnpm run prisma:generate`.

## Quick Start

### Requirements

- Node.js 22+ and `pnpm` 10+
- Docker Compose v2

### Run Locally

```bash
cp .env.example .env
pnpm install

# Start PostgreSQL (24532), Redis (31679), Worker, CLSI (18313), and Realtime (18314)
pnpm run dev:infra

# Apply database migrations and start the Fastify API on http://localhost:18300
pnpm run db:migrate
pnpm run dev
```

To run `worker`, `realtime`, or `clsi` directly on the host during debugging instead of Docker, use `pnpm run dev:worker`, `pnpm run dev:realtime`, or `pnpm run dev:clsi`.

## Development

```bash
# Fast gate: oxlint + AST gates + changed Jest suites
pnpm run verify:quick

# Scoped module verification (run `pnpm run verify:module list` to see available targets)
pnpm run verify:module pages --fast

# Full CI suite (type-aware oxlint, AST gates, depcruise, jscpd, tsc, build)
pnpm run verify:ci
```
