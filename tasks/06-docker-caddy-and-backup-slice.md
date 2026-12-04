# Task 06: Docker Image, Compose + Caddy Setup, Backup/Restore & CI Docker Check

## Goal

Package the Relay into a production-ready multi-stage Docker container with Docker Compose + Caddy (HTTPS/WSS), log rotation, SQLite backup/restore scripts & docs, and enable Docker build verification in CI.

## References

- [ADR-0002](../docs/adr/0002-ci-cd-github-actions.md)
- [ADR-0003](../docs/adr/0003-hosting-hetzner-vps-caddy.md)
- [ADR-0007](../docs/adr/0007-observability-and-sqlite-backups.md)

## Scope

- Multi-stage `Dockerfile` for `server/` (Node.js 26 LTS, non-root runtime user, `HEALTHCHECK` calling `/healthz`, persistent volume path for SQLite).
- Reference `docker-compose.yml` + `Caddyfile` (HTTPS/WSS proxy, query-string logging disabled so WS tokens are never logged, Docker log rotation `max-size: 10m` / `max-file: 3`).
- SQLite daily backup script using online `.backup` + 4-day rolling retention, plus a concise operator backup/restore runbook in `docs/`.
- Update `.github/workflows/ci.yml` to verify `docker build` succeeds on push/PR.

## Acceptance Criteria & E2E Verification

- [x] `docker build` succeeds cleanly.
- [x] E2E container smoke test: start container with mounted temp volume, verify `GET /healthz` returns `200`, create a pairing, restart container, verify pairing persists across restart.
- [x] Backup & restore script test: run backup script against an active SQLite file, verify 4-day retention pruning, stop container, restore backup file, restart container, and confirm pairings are intact.
