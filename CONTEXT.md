# CONTEXT.md

Glossary of domain terms and concepts used in this project.

## Domain Terms

| Term | Meaning | Boundaries / Notes |
| --- | --- | --- |
| **Relay** | Central TypeScript/Node.js server managing pairings and forwarding real-time messages between connected clients. | Never persists messages (no store-and-forward). |
| **Desktop Client** | Application instance that initiates pairing and displays the QR code. | Authenticates afterward via its `desktopToken`. |
| **Mobile Client** | Application instance that scans the QR code and completes pairing. | Authenticates afterward via its `mobileToken`. |
| **Application (`appId`)** | Open namespace identifier separating different developer apps on the same Relay (max 64 chars). | Not an account or API key; optionally restricted via `ALLOWED_APP_IDS`. |
| **Pairing (`pairId`)** | Persistent logical link between one Desktop Client and one Mobile Client within an `appId`. | Survives disconnects; removed only on unpair or 30-day inactivity cleanup. |
| **Pending Pairing** | Uncompleted pairing waiting for QR scan, kept in Relay RAM only (10-minute TTL). | Never written to SQLite; discarded on completion or expiry. |
| **Active Pairing** | Completed pairing persisted in the Relay's SQLite store. | Deleted on explicit unpair or after 30 days without connection. |
| **`pairingCode`** | Short-lived, high-entropy secret embedded in the QR payload to complete a Pending Pairing. | Single-use; never reused after pairing completes. |
| **`pollToken`** | Private secret returned to the Desktop Client on `/pair/start` for polling `/pair/status`. | Kept secret on Desktop; must never be placed into the QR code. |
| **Participant Token** | Long-lived credential (`desktopToken` or `mobileToken`) identifying one side of an Active Pairing. | Stored locally by the client; kept out of server logs. |
| **Partner Name (`partnerName`)** | Human-readable device/client label exchanged during pairing (max 64 chars). | Shown in UI so users know which device is paired. |
| **QR Payload** | App-specific string built by the Desktop Client/SDK from raw Relay pairing data. | Format controlled by the app (e.g. custom URI scheme or JSON), never forced by the Relay. |
| **Opaque Frame** | WebSocket **binary** message forwarded 1:1 between paired clients (max 1 MB). | Relay never parses, inspects, logs, or stores payload contents. Text frames are reserved for Relay JSON control events (`peer_offline`, `peer_online`, errors). |
| **Unpair** | Action by either client to delete/invalidate an Active Pairing on the Relay. | Offline peer learns of invalidation on next reconnect and deletes its local token. |
