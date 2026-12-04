# Task 05: Abuse Protection, Caps, `ALLOWED_APP_IDS` & 30-Day Cleanup

## Goal

Implement all remaining storage protection, rate limiting, namespace allowlisting, and inactivity cleanup mechanisms on `server/`, verified by automated tests.

## References

- [Protocol Spec](../docs/protocol.md)
- [ADR-0004](../docs/adr/0004-abuse-storage-protection-and-lifecycle.md)
- [ADR-0006](../docs/adr/0006-websocket-limits-and-keepalive.md)

## Scope

- Per-IP rate limiter on `POST /pair/start` and `POST /pair/complete`: max 10 consecutive attempts, then 1-minute cooldown (`429`).
- Separate generous per-IP rate limit on `GET /pair/status` so normal 1s sequential polling is never throttled.
- Global RAM pending cap and configurable SQLite `MAX_PAIRINGS` cap returning `503` (`capacity_exceeded`).
- Optional `ALLOWED_APP_IDS` env var returning `403` (`app_not_allowed`) when configured.
- Per-pair WebSocket message rate limit (`60 msg/s` → `error: rate_limited`).
- Periodic cleanup job deleting SQLite pairings whose `last_seen_at` is older than 30 days.

## Acceptance Criteria & E2E Verification

- [x] Integration tests verify `429` after 10 attempts and recovery after the 1-minute cooldown (using injectable clock/timers).
- [x] Integration test verifies `ALLOWED_APP_IDS` allows listed apps and returns `403` for unlisted apps (and allows any valid `appId` when unset).
- [x] Integration test verifies `503` when pending RAM cap or `MAX_PAIRINGS` is reached.
- [x] E2E test verifies WebSocket `rate_limited` error above 60 msg/s.
- [x] Integration test verifies 30-day inactivity cleanup deletes stale pairings and leaves recent ones untouched, and a stale peer reconnecting afterward receives `4001`.
