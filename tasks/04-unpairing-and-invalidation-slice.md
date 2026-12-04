# Task 04: Unpairing & Offline Peer Invalidation Slice

## Goal

Implement unpairing from either Desktop or Mobile across `server/` and `sdk/`, ensuring both online and offline peers delete their local pairing state.

## References

- [CONTEXT.md](../CONTEXT.md)
- [Protocol Spec](../docs/protocol.md)
- [Architecture](../docs/architecture.md)

## Scope

- **Server (`server/`):**
  - `POST /pair/unpair` authenticated with `Authorization: Bearer <participantToken>`.
  - Immediately delete the Active Pairing from SQLite, close any open peer WebSocket with `4001` (`pairing_invalidated`), and log the `unpair` event without logging tokens.
  - Return `404` (`pairing_not_found`) if already unpaired/unknown.
- **SDK (`sdk/`):**
  - `unpair()` method calling `POST /pair/unpair`, closing any active socket, and clearing stored local session/token state (even if server responds `404`).
  - Automatic local state invalidation callback/hook when receiving WebSocket close `4001`.

## Acceptance Criteria & E2E Verification

- [x] E2E test (peer online): Desktop calls `unpair()` while Mobile is connected → Mobile receives `4001`, clears its local state, does not reconnect, and subsequent connects fail with `4001`.
- [x] E2E test (peer offline): Mobile disconnects, Desktop calls `unpair()`, Mobile later tries `connect()` → rejected with `4001`, clears its local state; calling `unpair()` again returns `404` and clears local state cleanly.
