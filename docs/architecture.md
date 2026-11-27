# Architecture

## Overview

PairMyApp connects a developer's **Mobile Client** and **Desktop Client** through a **Relay** server.

- **Monorepo Layout:** `server/` (Relay), `sdk/` (TypeScript reference SDK), `demo/`, `docs/`, `tests/` ([ADR-0001](./adr/0001-monorepo-structure.md)).
- **Deployment & TLS:** Node.js/TypeScript Docker container behind **Caddy** (HTTPS/WSS termination) via Docker Compose on a Hetzner VPS or self-hosted ([ADR-0003](./adr/0003-hosting-hetzner-vps-caddy.md)).
- **Isolation & Access:** Open `appId` namespaces (optionally restricted via `ALLOWED_APP_IDS`); pairings isolated per `(appId, pairId)` with per-role participant tokens.
- **State & Lifecycle:** Pending pairings live in **RAM only** (10-minute TTL); active pairings are persisted in **embedded SQLite** (Docker volume, `MAX_PAIRINGS` cap, 30-day inactivity cleanup, 4-day rolling backups) ([ADR-0004](./adr/0004-abuse-storage-protection-and-lifecycle.md), [ADR-0007](./adr/0007-observability-and-sqlite-backups.md)). **Messages are never stored.**
- **Transport & Limits:** HTTP for pairing/unpairing + `/healthz`; WebSocket (WSS, `?token=...`) separating opaque **binary** frames (max **1 MB**, 1:1 forwarded) from **text** JSON control events (`peer_offline`, `peer_online`), with 30s/10s keepalive, single active socket per role (`4001`/`4002` close codes), and per-pair rate limits ([ADR-0006](./adr/0006-websocket-limits-and-keepalive.md), [protocol.md](./protocol.md)).

```mermaid
flowchart LR
    M["Mobile Client<br/>(mobileToken + partnerName)"]
    D["Desktop Client<br/>(desktopToken + partnerName)"]
    Proxy["Caddy Reverse Proxy<br/>(HTTPS / WSS TLS)"]

    subgraph Relay["Relay Container (Node.js + TypeScript)"]
        HTTP["HTTP API<br/>(Pair / Status / Unpair / Healthz)"]
        WS["WebSocket Broker<br/>(Opaque 1 MB Frames, Keepalive)"]
        Pending[("RAM Store<br/>Pending Pairings (10m TTL)")]
        SQLite[("SQLite Volume<br/>Active Pairings (30d Cleanup)")]
    end

    M <-->|"HTTPS / WSS"| Proxy
    D <-->|"HTTPS / WSS"| Proxy
    Proxy <-->|"HTTP"| HTTP
    Proxy <-->|"WS"| WS
    HTTP --- Pending
    HTTP --- SQLite
    WS --- SQLite
```

## Pairing Flow (Sequential Short-Polling)

1. Desktop initiates pairing and receives raw pairing data (`pairingCode`, `pollToken`, `expiresAt`).
2. Desktop builds an app-specific **QR Payload** (no hardcoded Relay URL scheme) and polls sequentially (wait 1s after each response, [ADR-0005](./adr/0005-pairing-handoff-short-polling.md)).
3. Mobile scans the QR code and completes pairing; Relay persists the Active Pairing in SQLite and clears the Pending Pairing from RAM.

```mermaid
sequenceDiagram
    participant D as Desktop Client
    participant R as Relay
    participant M as Mobile Client

    D->>R: POST /pair/start (appId, desktopName)
    R-->>D: pairingCode, pollToken, expiresAt (RAM, 10m TTL)
    Note over D: Builds app-specific QR payload<br/>& displays QR code

    loop Sequential Polling (wait 1s after response)
        D->>R: GET /pair/status (pollToken)
        R-->>D: pending
    end

    M->>D: Scans QR code (gets pairingCode)
    M->>R: POST /pair/complete (pairingCode, mobileName)
    R->>R: Move from RAM to SQLite<br/>(create pairId + tokens)
    R-->>M: mobileToken, partnerName

    D->>R: GET /pair/status (pollToken)
    R-->>D: desktopToken, partnerName
```

## Real-Time Message Forwarding

Messages are forwarded in real time only while both clients are connected. A new socket for the same role cleanly replaces an older one ([ADR-0006](./adr/0006-websocket-limits-and-keepalive.md)).

```mermaid
sequenceDiagram
    participant D as Desktop Client
    participant R as Relay
    participant M as Mobile Client

    D->>R: WSS Connect (?token=desktopToken)
    M->>R: WSS Connect (?token=mobileToken)
    R-->>D: Text frame: {"type":"peer_online"}
    R-->>M: Text frame: {"type":"peer_online"}
    D->>R: Binary frame (opaque payload, max 1 MB)
    R->>M: Forward binary frame immediately
    Note over R: Nothing logged or persisted
```

## Unpairing (Online or Offline Peer)

Either side can delete/invalidate the Active Pairing. Online peers are closed with code `4001`; offline peers learn about the invalidation on their next reconnect attempt (`4001` / `404`) and clear their local token.

```mermaid
sequenceDiagram
    participant D as Desktop Client
    participant R as Relay
    participant M as Mobile Client

    D->>R: POST /pair/unpair (desktopToken)
    R->>R: Delete Active Pairing from SQLite
    R-->>D: 200 OK (Desktop deletes local token)

    Note over M: Mobile reconnects later
    M->>R: WSS Connect (?token=mobileToken)
    R-->>M: Close 4001 (pairing_invalidated)
    Note over M: Mobile deletes local token
```
