# Product Requirements Document (PRD)

## Goal

PairMyApp enables developers to pair their mobile apps with desktop apps via a real-time relay. Both clients connect to the same relay, which forwards messages only while both sides are online. The relay runs as a Docker container for self-hosting as well as a centrally hosted multi-app service.

## Scope (In Scope)

- **Relay Server (TypeScript / Node.js, Docker):**
  - Open `appId` namespaces so multiple applications can use the same relay in parallel.
  - Persistent pairing management (HTTP): desktop initiates pairing and receives raw pairing data (no hardcoded URL scheme), allowing the client/SDK to build an app-specific QR payload (supporting both OS deep links/universal links for system cameras and in-app QR scanners). Mobile completes pairing; relay stores active pairings with per-participant tokens and partner display names (embedded storage, e.g. SQLite volume).
  - Unpairing from either mobile or desktop: relay deletes the pairing; an offline peer learns about invalidation on its next reconnect so it can delete its local token.
  - Real-time forwarding (WebSocket): 1:1 forwarding of opaque binary frames (max 1 MB) while both sides are connected, plus lightweight JSON text control feedback (e.g. `peer_offline` / `peer_online`).
- **Protocol-First Specification:**
  - Documented HTTP + WebSocket protocol ([protocol.md](./protocol.md)) so any client language/platform can integrate directly.
- **Lightweight TypeScript Reference SDK:**
  - Minimal client library covering pairing (including configurable QR payload formatting), reconnect/invalidation handling, messaging, and unpairing (for Web, Electron, Tauri, Node.js, React Native, and testing).

## Boundaries (Out of Scope for v1 / Deferred)

- **No message persistence / store-and-forward:** Messages are never stored for later delivery.
- **No mandatory app registration:** `appId` is an open namespace without a pre-configured app registry.
- **No relay-side E2EE in v1:** Relies on transport encryption (HTTPS/WSS, e.g. via reverse proxy); optional E2EE stays a client-side concern.
- **No forced server-rendered UI:** Clients own their UI and QR-code rendering.
- **Deferred to later versions:**
  - Manual pairing via short numeric code entry (e.g. for SPAs or devices without a camera).
  - Native non-TypeScript SDKs (Swift, Kotlin, Flutter, C#, etc.).
