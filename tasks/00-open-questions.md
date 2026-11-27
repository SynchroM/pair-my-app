# Open Setup & Architecture Questions

To be clarified one by one in dialog. Once decided, architectural decisions will be recorded as ADRs in `docs/adr/`.

## Setup & Operations

1. ~~**Repository Structure (ADR candidate):**~~ **Decided → [ADR-0001](../docs/adr/0001-monorepo-structure.md)**
   Single GitHub monorepo with `server/`, `sdk/`, and `demo/` instead of a single `src/` directory.
2. ~~**Build Server / CI/CD & Publishing (ADR candidate):**~~ **Decided → [ADR-0002](../docs/adr/0002-ci-cd-github-actions.md)**
   GitHub Actions for CI (typecheck, lint, tests, Docker build verification) initially; container (GHCR) and npm publishing deferred until tested.
3. ~~**Hosting & TLS Setup (ADR candidate):**~~ **Decided → [ADR-0003](../docs/adr/0003-hosting-hetzner-vps-caddy.md)**
   Hetzner VPS with Docker Compose + Caddy (HTTPS/WSS) and persistent SQLite volume; deterministic OS hardening + Hermes Agent under guardrails.

## Security, Abuse & Storage Protection

4. ~~**DoS & Storage Flooding Protection (ADR candidate):**~~ **Decided → [ADR-0004](../docs/adr/0004-abuse-storage-protection-and-lifecycle.md)**
   Pending pairings in RAM only (10 min TTL + cap); rate limit (10 attempts, 1 min cooldown); no IP-difference check (NAT compatibility); strict field limits + `MAX_PAIRINGS` cap.
5. ~~**Open Namespace Abuse Control:**~~ **Decided → [ADR-0004](../docs/adr/0004-abuse-storage-protection-and-lifecycle.md)**
   Optional `ALLOWED_APP_IDS` env var (unset = open, set = allowlist).

## Missing Technical Details to Clarify

6. ~~**Stale / Abandoned Pairings Lifecycle:**~~ **Decided → [ADR-0004](../docs/adr/0004-abuse-storage-protection-and-lifecycle.md)**
   Coarse `last_seen_at` tracking; automatic cleanup after 30 days (1 month) of inactivity.
7. ~~**Desktop Pairing Handoff Mechanism:**~~ **Decided → [ADR-0005](../docs/adr/0005-pairing-handoff-short-polling.md)**
   Sequential HTTP short-polling (wait 1 second after each response) using a separate `pollToken`.
8. ~~**WebSocket Limits & Keepalive:**~~ **Decided → [ADR-0006](../docs/adr/0006-websocket-limits-and-keepalive.md)**
   1 MB max frame size; 30s ping / 10s pong timeout; single active socket per role (new replaces old); 60 msg/s per-pair rate limit.
9. ~~**Observability & Operations:**~~ **Decided → [ADR-0007](../docs/adr/0007-observability-and-sqlite-backups.md)**
   `GET /healthz`, structured `stdout` logs (never logging tokens or payloads), consistent SQLite `.backup` with 4-day retention + Docker log rotation, and stop-replace-start restore runbook.
