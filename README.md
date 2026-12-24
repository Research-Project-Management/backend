<div align="center">

# Flux Backend

Server-side platform for **Flux** — REST API, background worker, LaTeX PDF compiler, and real-time collaboration server.

[![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![Fastify](https://img.shields.io/badge/Fastify-000000?logo=fastify&logoColor=white)](https://fastify.dev/)
[![Prisma](https://img.shields.io/badge/Prisma-7-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)](https://redis.io/)
[![Yjs](https://img.shields.io/badge/Yjs-CRDT-6B4FBB)](https://yjs.dev/)

[1. Overview](#1-overview) · [2. Services](#2-services) · [3. Getting Started](#3-getting-started)

</div>

---

## 1. Overview

Flux Backend powers the four core subsystems of Flux: **Project Management**, **Paper Library**, **Experiment Management**, and **Writing Management**.

To keep API responses fast, the backend stack runs as **six services**: the HTTP API, LaTeX compiler, real-time server, background worker, Redis, and PostgreSQL.

The web client lives in the `frontend` repository, and the AI service lives in the `ai` repository.

---

## 2. Services

![Flux Backend Services](./assets/architecture.svg)

| # | Service | Port | Role |
| :-: | :--- | :---: | :--- |
| **1** | **Backend (HTTP API)** | `18300` | Handles REST endpoints, authentication, role-based access control, and file storage. |
| **2** | **LaTeX (`CLSI`)** | `18313` | Compiles multi-file LaTeX projects into PDFs with `SyncTeX` inside an isolated TeX container. |
| **3** | **Realtime** | `18314` | Syncs multi-user LaTeX editing via `Yjs` over WebSocket and delivers real-time project messages. |
| **4** | **Worker** | internal | Processes async jobs via `BullMQ`: PDF metadata extraction, citation lookup, and external library sync. |
| **5** | **Redis** | `31679` | Backs `BullMQ` job queues, caching, and real-time pub/sub. |
| **6** | **PostgreSQL** | `24532` | Primary relational database managed with `Prisma 7`. |

---

## 3. Getting Started

### Prerequisites
- Node.js `22+`, `pnpm 10+`, and Docker Compose v2

### Environment
```bash
cp .env.example .env
```

### Run Locally
```bash
pnpm install
pnpm run dev:infra
pnpm run db:migrate
pnpm run dev
```

- `dev:infra` starts PostgreSQL, Redis, Worker, CLSI, and Realtime.
- `dev` starts the HTTP API at `http://localhost:18300`.
