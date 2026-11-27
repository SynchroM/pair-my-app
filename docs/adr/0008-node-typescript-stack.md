# ADR-0008: Node.js 26 LTS and TypeScript Tooling Stack

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

The Relay server, TypeScript reference SDK, demo client, and tests live in a single monorepo ([ADR-0001](./0001-monorepo-structure.md)). Without pinned runtime, framework, database, test, and lint choices, contributors or AI coding agents could introduce inconsistent tooling across `server/`, `sdk/`, `demo/`, and `tests/`.

## Decision

We standardize on the following stack across the monorepo:

- **Runtime & Package Management:** **Node.js 26 LTS** with **npm Workspaces** (`server`, `sdk`, `demo`).
- **Language & Module Format:** **TypeScript** (`strict: true`, ESM `"type": "module"`).
- **Relay HTTP & WebSocket:** **Fastify** for HTTP endpoints + **`ws`** for WebSocket connections.
- **SQLite Persistence:** **`better-sqlite3`** (fast synchronous API and built-in `.backup()` support for [ADR-0007](./0007-observability-and-sqlite-backups.md)).
- **Test Runner:** **Rstest** (`@rstest/core`).
- **Linter & Formatter:** **Biome**.

## Consequences

- Single `package-lock.json` and zero-config local linking between `sdk/`, `demo/`, and `tests/`.
- Clear, predictable backend stack (`Fastify` + `ws` + `better-sqlite3`) without hidden framework magic.
- Note for Docker builds: `better-sqlite3` uses a native addon, so the Dockerfile build stage may need C++ build tools (`python3`, `make`, `g++`) if prebuilt binaries for Node 26 are unavailable on a target architecture, while keeping the runtime stage slim.
- Note for Rstest: native addons (`better-sqlite3`) should be configured as external modules in Rstest when running server tests.
