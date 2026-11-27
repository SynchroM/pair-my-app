# Task 02: Pairing Flow & QR Payload Slice (Server + SDK + E2E)

## Goal

Implement the full QR-based pairing lifecycle end-to-end across `server/` and `sdk/`, from Desktop initiating pairing to Mobile completing it and Desktop receiving its token via sequential short-polling.

## References

- [CONTEXT.md](../CONTEXT.md)
- [Protocol Spec](../docs/protocol.md)
- [ADR-0004](../docs/adr/0004-abuse-storage-protection-and-lifecycle.md)
- [ADR-0005](../docs/adr/0005-pairing-handoff-short-polling.md)

## Scope

- **Server (`server/`):**
  - In-memory Pending Pairing store with 10-minute TTL (`pairingCode`, `pollToken`, `appId`, `desktopName`, `expiresAt`).
  - SQLite `pairings` table (`pairId`, `appId`, `desktopToken`, `mobileToken`, `desktopName`, `mobileName`, `createdAt`, `lastSeenAt`).
  - `POST /pair/start`, `GET /pair/status` (Bearer `pollToken`), and `POST /pair/complete`.
  - Strict input validation (`appId` & `deviceName` 1..64 chars, `appId` pattern).
  - Structured `stdout` logs for `pair` events without logging tokens.
- **SDK (`sdk/`):**
  - `startPairing({ relayUrl, appId, deviceName })` returning raw pairing data (`pairingCode`, `expiresAt`), a helper to format an app-specific QR payload (e.g. custom URI scheme / Universal Link / custom builder), and a sequential polling method (`waitForPairing` waiting 1 second after each response).
  - `completePairing({ relayUrl, pairingCode, deviceName })` returning `{ pairId, token, partnerName }`.

## Acceptance Criteria & E2E Verification

- [ ] E2E test in `tests/` boots a real Relay instance and exercises the full flow via the SDK: Desktop `startPairing` → build QR payload → Mobile `completePairing` → Desktop sequential poll returns `desktopToken` & `partnerName`.
- [ ] E2E test verifies that:
  - `pairingCode` cannot be reused twice (`404`).
  - `pollToken` is not exposed in QR helpers and wrong/missing `pollToken` is rejected (`401`/`404`).
  - Expired Pending Pairings (after 10-minute TTL, tested via injectable clock) return `404` and are never written to SQLite.
  - Pairing works when Desktop and Mobile share the same IP (`127.0.0.1`).
