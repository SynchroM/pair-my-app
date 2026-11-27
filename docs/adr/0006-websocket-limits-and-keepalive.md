# ADR-0006: WebSocket Limits, Keepalive, and Connection Replacement

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

The Relay forwards opaque binary WebSocket frames in real time ([PRD](../prd.md), [Protocol Spec](../protocol.md)). Mobile clients frequently experience abrupt network switches or sleep transitions, which can leave half-open TCP connections on the server. Without payload and rate bounds, a single misbehaving client could also exhaust server memory or CPU.

## Decision

We will enforce the following WebSocket runtime limits and lifecycle rules:

1. **Authentication via query parameter:** Clients connect to `/ws?token=<participantToken>` (browser-compatible without custom headers). Invalid/unpaired tokens are rejected/closed with code **`4001`** (`pairing_invalidated`).
2. **Frame separation:** Binary frames carry 100% opaque app payloads; Text frames are reserved for Relay JSON control events (e.g. `peer_offline`, `peer_online`, `rate_limited`).
3. **Max payload size:** **1 MB** per WebSocket message frame (larger messages cause the connection to be rejected/closed with `1009 Message Too Big`).
4. **Keepalive (Ping/Pong):** Server sends a WebSocket `ping` every **30 seconds**; if no `pong` is received within **10 seconds**, the server terminates the connection as stale.
5. **Single active socket per role:** Each pairing allows at most one active WebSocket connection for `desktop` and one for `mobile`. If a client reconnects with a valid token while an older socket for the same role is still open, the new socket cleanly replaces and closes the old one with code **`4002`** (`session_replaced`).
6. **Message rate limit:** Apply a generous per-pair message rate limit (**60 messages/second**) to guard against client-side infinite loops or flooding.

## Consequences

- Memory consumption per socket stays strictly bounded.
- Stale connections from mobile network drops are detected within ~40 seconds, while fast reconnects immediately take over without waiting for timeout.
- Simple, predictable protection against accidental client loops.
