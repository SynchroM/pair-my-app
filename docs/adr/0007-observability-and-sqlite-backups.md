# ADR-0007: Minimal Observability and SQLite Backup Strategy

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

The Relay stores active pairings in an embedded SQLite database on a persistent Docker volume ([ADR-0003](./0003-hosting-hetzner-vps-caddy.md)) and runs unattended on a Hetzner VPS or self-hosted servers. Operators need a reliable health signal, safe logs that respect user privacy, and consistent backups without risking database corruption.

## Decision

We will implement a minimal, privacy-preserving operations baseline:

1. **Healthcheck endpoint (`GET /healthz`):**
   - Verifies the server process is responsive and SQLite is reachable (`200 OK` / `503 Service Unavailable`), used by Docker `HEALTHCHECK`, Caddy, and uptime monitoring.
2. **Structured `stdout` logging:**
   - Emit structured logs for startup/shutdown, errors, and lifecycle events (`pair`, `unpair`, cleanup).
   - **Never log participant tokens, `pollToken`, or message payloads.**
3. **Consistent SQLite backups, retention & documented restore:**
   - Perform daily backups using SQLite's online backup command (e.g. `sqlite3 ... ".backup ..."` or equivalent SQLite backup API) rather than copying raw database files while writes occur.
   - Apply a rolling **4-day backup retention** policy (prune backups older than 4 days after a successful backup) so backup storage stays strictly bounded.
   - Configure Docker container log rotation (e.g. `max-size: "10m"`, `max-file: "3"`) in `docker-compose.yml` to prevent logs from filling the disk.
   - Document a simple stop-replace-start restore runbook for operators.

## Consequences

- Zero message or credential leakage into server logs.
- Clean integration with standard Docker and reverse-proxy health checks.
- Backups are transactionally consistent even under active pairing/unpairing traffic, and disk usage stays strictly bounded by `MAX_PAIRINGS`, 4-day retention, and Docker log rotation.
