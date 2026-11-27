# ADR-0005: Desktop Pairing Handoff via Sequential Short-Polling

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

When the desktop client initiates pairing (`POST /pair/start`) and displays the QR code, it must obtain its `desktopToken` and partner display name once the mobile client completes the pairing (`POST /pair/complete`). We want the simplest possible HTTP-based mechanism that works reliably across all client platforms without connection pile-up on slow networks or extra streaming/WebSocket complexity.

## Decision

We will use **sequential HTTP short-polling** for the desktop pairing handoff:

- `POST /pair/start` returns a `pairingCode` (placed into the QR payload) and a separate `pollToken` (kept private by the desktop client).
- The desktop client polls `GET /pair/status` (using `pollToken`) sequentially: **wait 1 second after receiving each response** before sending the next request, until pairing completes, the 10-minute pending TTL expires, or the user cancels.
- Once mobile completes the pairing, the next poll returns `desktopToken` and `partnerName`, and the pending entry is removed from RAM.
- Sequential status polling is exempt from the strict 10-attempt pairing rate limit ([ADR-0004](./0004-abuse-storage-protection-and-lifecycle.md)), using a separate generous per-IP poll limit instead.

## Consequences

- Trivial to implement in any language using a standard HTTP client and a 1-second delay loop.
- Sequential waiting prevents overlapping/queued poll requests on slow connections.
- Keeping `pollToken` separate from `pairingCode` ensures only the initiating desktop client can retrieve `desktopToken`.
- Introduces up to ~1 second handoff latency after QR scan, which is acceptable for a one-time pairing flow.
