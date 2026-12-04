# SQLite Backup & Restore Runbook

This runbook describes daily consistent backups and restore procedures for the PairMyApp Relay SQLite pairing store ([ADR-0007](./adr/0007-observability-and-sqlite-backups.md)).

## How Backups Work

- The Relay stores active pairings in SQLite (`WAL` mode) at `DB_PATH` (inside Docker Compose: `/data/pairmyapp.db` on the `relay_data` volume).
- Backups use SQLite's **online backup API** (`better-sqlite3`'s `db.backup(...)`) rather than copying raw `.db` files during live writes.
- Retention is bounded to **4 days**: after each successful backup, backup files older than 4 days (`pairmyapp-*.db`) are automatically pruned.

## Daily Backup Command

### Docker Compose Deployment

Run from the repository root (for example via a daily `cron` job or systemd timer):

```bash
./scripts/backup.sh --compose
```

This creates a transactionally consistent online backup inside the running `relay` container, copies it to `./backups/pairmyapp-<timestamp>.db` on the host, and prunes host backups older than 4 days.

### Direct Local SQLite File

```bash
node ./scripts/backup-sqlite.mjs --db ./data/pairmyapp.db --out ./backups --retention-days 4
```

## Restore Runbook (Stop → Replace → Start)

1. **Stop the Relay** so no process holds open handles on SQLite or WAL files:

   ```bash
   docker compose stop relay
   ```

2. **Verify the backup file** you want to restore (for example `./backups/pairmyapp-2026-11-27T02-00-00-000Z.db`).

3. **Replace the database inside the `relay_data` volume** (and remove any stale `-wal` / `-shm` sidecar files):

   ```bash
   docker compose run --rm --no-deps -T \
     -v "$(pwd)/backups:/backups:ro" \
     relay sh -c 'rm -f /data/pairmyapp.db /data/pairmyapp.db-wal /data/pairmyapp.db-shm && cp "/backups/<backup-filename>.db" /data/pairmyapp.db'
   ```

4. **Start the Relay again** and verify `/healthz`:

   ```bash
   docker compose start relay
   docker compose ps
   ```

   Wait for the `relay` container health status to report `healthy` (or check `GET /healthz` returning `200 {"status":"ok"}`).
