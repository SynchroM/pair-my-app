# Task 07: Separate Desktop & Mobile React SPAs, Relay CORS & Self-Hosting Quickstart

## Goal

Enable CORS on the Relay for direct browser-to-Relay communication, build two independent runnable React + Vite SPAs (`demo/desktop/` and `demo/mobile/`) using `@pairmyapp/sdk` that work completely on `localhost` (via copyable QR payload string) while also rendering a QR code and supporting URL parameters for future mobile scanning, and update the root `README.md`.

## References

- [PRD](../docs/prd.md)
- [Protocol Spec](../docs/protocol.md)
- [ADR-0001](../docs/adr/0001-monorepo-structure.md)

## Scope

- **Relay CORS Support (`server/` & `docs/protocol.md`):**
  - Add CORS headers and `OPTIONS` preflight handling to the Relay HTTP server (`Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, Authorization`, `Access-Control-Expose-Headers: Retry-After`).
  - Support optional `CORS_ORIGINS` env var (default `*` when unset/empty so browser SPAs can connect directly; comma-separated origin allowlist when configured).
  - Expose `CORS_ORIGINS` in `docker-compose.yml` and document CORS behavior in `docs/protocol.md`.
- **Two Independent React + Vite SPAs in `demo/` (Option A):**
  - Separate static React + TypeScript + Vite SPAs in `demo/desktop/` (e.g. port `5173`) and `demo/mobile/` (e.g. port `5174`) with isolated origins and `localStorage` state, coordinated via scripts in `demo/package.json` (`dev:desktop`, `dev:mobile`, `build`, `typecheck`).
  - **Desktop SPA (`demo/desktop/`):**
    - Configurable `relayUrl` (default `http://localhost:3000`), `appId`, `deviceName`, and optional QR target base URL.
    - Starts pairing via `startPairing()` and generates the QR payload via `buildQrPayload(...)`.
    - Displays **both** a rendered **QR code (SVG)** (for future real-device scanning when hosted/tunneled) **and** the **copyable QR payload string** (for direct `localhost` testing without firewall/tunnel setup).
    - Waits via `waitForPairing()`, persists pairing in `localStorage`, connects over WebSocket (`connect()`), shows `partnerName` + live `peerOnline` / `peerOffline` status, provides real-time chat + `unpair()`, and handles `invalidated` (`4001`) / `replaced` (`4002`).
  - **Mobile SPA (`demo/mobile/`):**
    - Configurable `deviceName` and QR payload input field (pasting the string from Desktop, parsed via `parseQrPayloadUrl()`), **plus** automatic parsing of `?code=...&relay=...&appId=...` from `window.location.search` for future real mobile QR scans.
    - Completes pairing via `completePairing()`, persists pairing in `localStorage` across reloads, connects over WebSocket (`connect()`), shows `partnerName` + live `peerOnline` / `peerOffline` status, provides real-time chat + `unpair()`, and clears `localStorage` automatically on `invalidated` (`4001`).
- **Root `README.md`:**
  - Quickstart for running Relay + both Demo SPAs locally on `localhost`.
  - Self-hosting guide via Docker Compose + Caddy (`docker-compose.yml`, `Caddyfile`, `CORS_ORIGINS`, `ALLOWED_APP_IDS`, and link to `docs/backup-and-restore.md`).
  - Basic `@pairmyapp/sdk` usage examples and updated project status checklist.
- **Real Browser E2E Verification (`tests/` & `.github/workflows/ci.yml`):**
  - Playwright-based browser E2E test (`npm run test:e2e`) serving the built `demo/desktop/` and `demo/mobile/` SPAs on two separate localhost origins against a live CORS-enabled Relay.
  - Verifies real browser CORS preflights, QR SVG rendering + copyable QR payload string, pairing completion in an isolated Mobile browser context, bidirectional real-time chat, `localStorage` persistence across page reload, and unpair with `4001` invalidation cleanup.
  - Wire `npm run test:e2e` into `.github/workflows/ci.yml` (after `npm run build`, with Chromium installed).

## Acceptance Criteria & E2E Verification

- [x] `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` pass across the full monorepo including `demo/` (`desktop` and `mobile` SPAs).
- [x] Integration tests verify Relay CORS headers and `OPTIONS` preflight behavior (default `*` and `CORS_ORIGINS` allowlist).
- [x] Real browser E2E test (`npm run test:e2e`) passes against the built `demo/desktop/` + `demo/mobile/` SPAs on separate origins and a local Relay (verifying CORS, QR SVG + payload string pairing, chat, reload persistence, and unpair/`4001` cleanup).
