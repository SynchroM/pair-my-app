# Task 03: Real-Time WebSocket Relay & `peer_offline` Feedback Slice

## Goal

Implement real-time binary message forwarding and JSON control feedback (`peer_online`, `peer_offline`, `error: peer_offline`) across `server/` and `sdk/`.

## References

- [CONTEXT.md](../CONTEXT.md)
- [Protocol Spec](../docs/protocol.md)
- [ADR-0006](../docs/adr/0006-websocket-limits-and-keepalive.md)

## Scope

- **Server (`server/`):**
  - WebSocket endpoint `GET /ws?token=<participantToken>` via `ws` attached to Fastify.
  - Reject/close invalid tokens with close code `4001` (`pairing_invalidated`).
  - Enforce single active socket per `(pairId, role)`; replace older socket with close code `4002` (`session_replaced`).
  - Enforce 1 MB max binary frame size (`1009`), 30s ping / 10s pong keepalive, and update `last_seen_at` (throttled) on connect.
  - Forward binary frames 1:1 to peer without parsing, logging, or persisting; send JSON text control frames (`peer_online`, `peer_offline`, `error: peer_offline`).
- **SDK (`sdk/`):**
  - `connect()` with `?token=` auth and automatic reconnect with backoff (stopping on `4001` or `4002`).
  - `send(string | Uint8Array)` sending binary frames, plus callbacks/events for incoming messages, peer online/offline status, and errors (`peer_offline`, `rate_limited`).

## Acceptance Criteria & E2E Verification

- [x] E2E test in `tests/` connects paired Desktop and Mobile SDK clients to the real Relay and verifies bidirectional `string` and `Uint8Array` messaging.
- [x] E2E test verifies `peer_online` / `peer_offline` events and that sending while the peer is offline emits a `peer_offline` error (and the message is not delivered when the peer reconnects later).
- [x] E2E test verifies: invalid token closes with `4001`, duplicate role connection closes old socket with `4002`, and frames > 1 MB close with `1009`.
