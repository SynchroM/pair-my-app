# Task 01: Monorepo Workspace, Server Skeleton & `/healthz` Slice

## Goal

Set up the Node.js 26 LTS + npm Workspaces monorepo foundation (`server/`, `sdk/`, `demo/`, `tests/`) with TypeScript, Biome, Rstest, GitHub Actions CI, and a runnable Fastify Relay skeleton exposing `GET /healthz` backed by SQLite.

## References

- [AGENTS.md](../AGENTS.md)
- [ADR-0001](../docs/adr/0001-monorepo-structure.md)
- [ADR-0002](../docs/adr/0002-ci-cd-github-actions.md)
- [ADR-0008](../docs/adr/0008-node-typescript-stack.md)
- [Protocol Spec](../docs/protocol.md)

## Scope

- Initialize root `package.json` with npm workspaces (`server`, `sdk`, `demo`), shared TypeScript base config (`strict: true`, ESM), Biome config, and Rstest config (`better-sqlite3` externalized).
- Add root scripts: `lint`, `typecheck`, `test`, `build`.
- Create minimal `server/` package (Fastify + `better-sqlite3` initializing the SQLite schema/connection) and `GET /healthz`.
- Create minimal `sdk/` package scaffold so workspace imports resolve cleanly.
- Add `.github/workflows/ci.yml` running `lint`, `typecheck`, `test`, and `build` on push/PR (no publishing yet).

## Acceptance Criteria & E2E Verification

- [x] `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` all pass cleanly from the repo root.
- [x] Integration test in `tests/` boots the real Fastify server against a temporary SQLite database and verifies `GET /healthz` returns `200` with `{ "status": "ok" }`.
- [x] Integration test verifies `GET /healthz` returns `503` when the database is closed/unavailable.
