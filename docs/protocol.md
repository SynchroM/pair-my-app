# PairMyApp Protocol Specification (v1)

Protocol-first contract for the Relay HTTP API and WebSocket broker. Any client platform or SDK implementing this specification can interoperate with the Relay.

## Conventions & Field Limits

- **Base transport:** HTTPS for REST endpoints, WSS for WebSocket (TLS terminated by Caddy / reverse proxy).
- **Content-Type:** `application/json` for HTTP request/response bodies.
- **Field limits:**
  - `appId`: string, `1..64` chars, pattern `^[a-zA-Z0-9._-]+$`
  - `deviceName` / `partnerName`: string, `1..64` chars (trimmed, non-empty)
- **Error response format (HTTP):**
  ```json
  { "error": "error_code", "message": "Human-readable explanation" }
  ```
- **CORS (Browser SPAs):**
  - All HTTP endpoints return CORS headers (`Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, Authorization`, `Access-Control-Expose-Headers: Retry-After`) and respond to `OPTIONS` preflight requests with `204 No Content` (without consuming pairing rate limits).
  - Controlled via the optional `CORS_ORIGINS` environment variable:
    - Unset, empty, or `*` (default): sets `Access-Control-Allow-Origin: *` so browser SPAs on any origin can connect directly.
    - Comma-separated origin allowlist (e.g. `https://desktop.example.com,https://mobile.example.com`): echoes matching request `Origin` headers in `Access-Control-Allow-Origin` and sets `Vary: Origin`; unlisted origins do not receive `Access-Control-Allow-Origin`.

---

## HTTP Endpoints

### `GET /healthz`

Healthcheck for Docker, Caddy, and monitoring.

- **200 OK:** `{ "status": "ok" }`
- **503 Service Unavailable:** `{ "status": "error", "message": "Database unavailable" }`

---

### `POST /pair/start`

Initiated by the **Desktop Client** to create a Pending Pairing in Relay RAM (10-minute TTL).

- **Rate limit:** Max 10 consecutive attempts per IP, then 1-minute cooldown (`429 Too Many Requests`).
- **Request:**
  ```json
  {
    "appId": "com.example.myapp",
    "deviceName": "MacBook Pro"
  }
  ```
- **201 Created:**
  ```json
  {
    "pairingCode": "<high-entropy-one-time-code>",
    "pollToken": "<private-desktop-poll-secret>",
    "expiresAt": "2026-11-27T13:10:00.000Z"
  }
  ```
  - The Desktop Client embeds `pairingCode` (and its relay URL / `appId`) into its app-specific **QR Payload**.
  - `pollToken` MUST remain private on the Desktop Client and MUST NOT be included in the QR code.
- **Errors:**
  - `400 Bad Request` (`invalid_input`)
  - `403 Forbidden` (`app_not_allowed` when `ALLOWED_APP_IDS` is configured)
  - `429 Too Many Requests` (`rate_limited`)
  - `503 Service Unavailable` (`capacity_exceeded` when pending RAM cap is full)

---

### `GET /pair/status`

Polled sequentially by the **Desktop Client** (**wait 1 second after each response** before issuing the next request).

- **Auth:** `Authorization: Bearer <pollToken>`
- **200 OK (still waiting):**
  ```json
  { "status": "pending" }
  ```
- **200 OK (completed by Mobile Client):**
  ```json
  {
    "status": "completed",
    "pairId": "<uuid>",
    "desktopToken": "<long-lived-desktop-token>",
    "partnerName": "Pixel 9"
  }
  ```
  - Once returned, the Pending Pairing and `pollToken` are removed from RAM.
- **Errors:**
  - `401 Unauthorized` (`missing_token`)
  - `404 Not Found` (`pairing_not_found` — unknown or expired)
  - `429 Too Many Requests` (`rate_limited`)

---

### `POST /pair/complete`

Called by the **Mobile Client** after scanning the QR code. Moves the pairing from RAM into SQLite as an Active Pairing.

- **Rate limit:** Max 10 consecutive attempts per IP, then 1-minute cooldown (`429 Too Many Requests`).
- **Request:**
  ```json
  {
    "pairingCode": "<code-from-qr>",
    "deviceName": "Pixel 9"
  }
  ```
- **200 OK:**
  ```json
  {
    "pairId": "<uuid>",
    "mobileToken": "<long-lived-mobile-token>",
    "partnerName": "MacBook Pro"
  }
  ```
- **Errors:**
  - `400 Bad Request` (`invalid_input`)
  - `404 Not Found` (`pairing_not_found` — unknown, expired, or already completed)
  - `429 Too Many Requests` (`rate_limited`)
  - `503 Service Unavailable` (`capacity_exceeded` when `MAX_PAIRINGS` is reached)

---

### `POST /pair/unpair`

Called by either **Desktop Client** or **Mobile Client** to delete/invalidate an Active Pairing.

- **Auth:** `Authorization: Bearer <participantToken>` (`desktopToken` or `mobileToken`)
- **200 OK:**
  ```json
  { "status": "unpaired" }
  ```
  - Relay deletes the pairing from SQLite immediately.
  - If the peer currently holds an open WebSocket connection, the Relay closes it with WebSocket close code `4001` (`pairing_invalidated`).
- **Errors:**
  - `401 Unauthorized` (`missing_token`)
  - `404 Not Found` (`pairing_not_found` — already unpaired or cleaned up; client should delete its local token)
  - `429 Too Many Requests` (`rate_limited`)

---

## WebSocket Endpoint

### `GET /ws?token=<participantToken>`

Establishes the real-time connection for an Active Pairing.

- **Authentication:** `token` query parameter (`desktopToken` or `mobileToken`).
  - If missing, unknown, unpaired, or expired by the 30-day inactivity cleanup, the Relay rejects/closes with code **`4001`** (`pairing_invalidated`). Clients MUST delete their local token upon receiving `4001`.
- **Connection rate limit:** Generous per-IP upgrade limit (default 300 attempts/minute, returning `429 Too Many Requests` before WebSocket upgrade) to prevent connection/auth flooding without blocking legitimate NAT reconnects.
- **Single active socket per role:**
  - If a newer connection authenticates for the same `(pairId, role)`, the Relay closes the previous socket with code **`4002`** (`session_replaced`).
- **Keepalive:**
  - Relay sends a WebSocket `ping` every **30 seconds**; if no `pong` arrives within **10 seconds**, the Relay terminates the socket.
- **Updates `last_seen_at`:**
  - On successful connection (throttled to avoid excessive SQLite writes) for the 30-day inactivity cleanup.

### Frame Separation (Binary = App Data, Text = Relay Control)

| Frame Type | Direction | Purpose & Rules |
| --- | --- | --- |
| **Binary Frame** | Client → Relay → Peer | **100% opaque application payload** (max **1 MB**). Relay never parses, logs, or stores it. Forwarded immediately if the peer is connected; dropped with an `error` control frame if the peer is offline. |
| **Text Frame** | Relay → Client | **Relay control events (JSON)**. Never forwarded between clients; clients should ignore unknown fields/event types for forward compatibility. |

*(Client → Relay Text frames are reserved and rejected/ignored by the Relay in v1.)*

### Relay Control Events (Text Frames, JSON)

- **Peer connected (presence):**
  Sent on initial connect if the peer is already online, and whenever the peer connects later:
  ```json
  { "type": "peer_online" }
  ```
- **Peer disconnected (presence):**
  Sent when the paired peer disconnects:
  ```json
  { "type": "peer_offline" }
  ```
- **Send failed because peer is offline:**
  Sent when the client sends a binary frame while the peer is disconnected:
  ```json
  {
    "type": "error",
    "code": "peer_offline",
    "message": "Paired peer is not connected"
  }
  ```
- **Per-pair message rate limit exceeded (> 60 msg/s):**
  ```json
  {
    "type": "error",
    "code": "rate_limited",
    "message": "Message rate limit exceeded"
  }
  ```

### WebSocket Close Codes

| Code | Reason | Client Behavior |
| --- | --- | --- |
| `4001` | `pairing_invalidated` | Pairing does not exist or was unpaired. **Delete local token and stop reconnecting.** |
| `4002` | `session_replaced` | Another connection with the same token took over. **Do not auto-reconnect.** |
| `1009` | Message too big | Frame exceeded 1 MB limit. |
| Other (`1006`, `1001`, etc.) | Network / restart | Reconnect with backoff while local token exists. |
