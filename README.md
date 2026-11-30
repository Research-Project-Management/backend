# Flux Backend

HTTP API, background job worker, LaTeX build service, and realtime collaboration gateway for Flux, built with NestJS 11, Fastify, Prisma 7 (PostgreSQL 16), Redis 7, BullMQ, Socket.IO, and Yjs.

## Runtime Entrypoints

One TypeScript source tree compiles into four separate processes (`docker-compose.yml`) so CPU- and I/O-heavy work stays off the HTTP event loop:

| Entrypoint | Default Port | Responsibility |
| :--- | :--- | :--- |
| `dist/main.js` | `18300` | Fastify REST API, authentication, RBAC, BFF shell bootstrap, OpenAPI export, and presigned S3/CAS uploads. |
| `dist/worker.js` | internal | BullMQ consumers for PDF extraction, citation lookup, Zotero/Mendeley sync, retraction indexing, and domain events. |
| `dist/clsi.js` | `18313` | Isolated TeX container (`Dockerfile.clsi`) running `Tectonic` / `Latexmk` in scratch directories with tier timeouts (`20s` syntax, `30s` auto, `45s` draft, `90s` full). |
| `dist/realtime.js` | `18314` | WebSocket gateway hosting `Yjs` CRDT rooms, presence awareness, write-behind Docstore flushes, compile barriers, and chat channels. |

## Layering and Modules

- **Core Infrastructure (`src/core/`)**: Shared Fastify setup, structured logging, Prisma client lifecycle, Redis cache/queue wiring, and resilience helpers. No new `@Global()` NestJS modules are permitted.
- **Module Structure (`src/modules/<name>/`)**: Controllers handle HTTP/DTO validation, services and facades coordinate use cases, `domain/` holds pure TypeScript models (forbidden from importing `@nestjs/*` or `@prisma/client`), and repositories encapsulate Prisma queries.
- **Database Schema (`prisma/schema/`)**: Multi-file Prisma schema merged during `pnpm run prisma:generate`, paired with SQL migrations in `prisma/migrations/`.

### Domain Modules

| Group | Modules | Scope |
| :--- | :--- | :--- |
| **Workspace & Access** | `identity`, `project`, `bff` | Accounts, JWT sessions, projects, work items, dependencies, stickies, analytics, and BFF shell payloads. |
| **Research Corpus** | `library`, `experiments`, `files`, `integrations` | Reference catalog, PDF parsing, DOI/BibTeX resolvers, academic feeds, versioned experiment artifacts, content-addressable storage (`CAS`), and Zotero/Mendeley/GitHub sync. |
| **Authoring & Collaboration** | `pages`, `realtime`, `ai` | Hierarchical pages, multi-file LaTeX docstore, snapshots, review comments, Yjs synchronization, and internal SSE/tool gateway to the Python `ai` service. |

## Quick Start

Requires Node.js 22+, `pnpm` 10+, and Docker Compose v2.

```bash
cp .env.example .env
pnpm install

# Start PostgreSQL (24532), Redis (31679), Worker, CLSI (18313), and Realtime (18314)
pnpm run dev:infra

# Run migrations and start the HTTP API on http://localhost:18300
pnpm run db:migrate
pnpm run dev
```

For host-side debugging outside Docker, start individual processes with `pnpm run dev:worker`, `pnpm run dev:realtime`, or `pnpm run dev:clsi`.

## Verification

```bash
# Fast check: oxlint + AST gates + changed Jest suites
pnpm run verify:quick

# Scoped module check (run `pnpm run verify:module list` to list targets)
pnpm run verify:module pages --fast

# Full CI suite: type-aware oxlint, AST gates, depcruise, jscpd, tsc, build
pnpm run verify:ci
```
