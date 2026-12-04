# PairMyApp

PairMyApp enables developers to pair their mobile apps with desktop apps through a real-time relay. Both clients connect to the same relay, which forwards opaque binary messages in real time while both sides are connected—without storing messages for later delivery.

The relay is built in TypeScript (Node.js 26 LTS) as a self-hostable Docker container and supports multiple applications in parallel via open `appId` namespaces.

## Repository Structure

```text
├── AGENTS.md                 # Collaboration rules, tooling commands & Definition of Done
├── CONTEXT.md                # Canonical glossary of domain terms
├── Dockerfile                # Multi-stage production image for the Relay server
├── docker-compose.yml        # Relay + Caddy TLS reverse proxy stack
├── Caddyfile                 # Caddy HTTPS/WSS config with token/auth log redaction
├── scripts/                  # SQLite online backup & retention scripts
├── docs/
│   ├── prd.md                # Product goal, scope, and boundaries
│   ├── architecture.md       # System overview and sequence diagrams
│   ├── protocol.md           # Protocol-First HTTP + WebSocket specification (v1)
│   ├── backup-and-restore.md # Daily backup & stop-replace-start restore runbook
│   └── adr/                  # Architectural Decision Records (0001–0008)
├── tasks/                    # Vertical, E2E-testable implementation work packages
├── server/                   # Relay server (Fastify + ws + better-sqlite3)
├── sdk/                      # Lightweight TypeScript reference client SDK (@pairmyapp/sdk)
├── demo/                     # Two independent React + Vite SPAs (demo/desktop & demo/mobile)
└── tests/                    # Integration, Docker/backup, and browser E2E tests
```

## Local Quickstart (Relay + Demo SPAs)

Requires **Node.js 26 LTS**.

1. **Install dependencies and build workspaces:**

   ```bash
   npm install
   npm run build
   ```

2. **Start the Relay server** (default `http://localhost:3000`):

   ```bash
   npm run start -w @pairmyapp/server
   ```

3. **Start the Desktop Demo SPA** in a second terminal (`http://localhost:5173`):

   ```bash
   npm run dev:desktop -w @pairmyapp/demo
   ```

4. **Start the Mobile Demo SPA** in a third terminal (`http://localhost:5174`):

   ```bash
   npm run dev:mobile -w @pairmyapp/demo
   ```

5. **Pair and chat on `localhost`:**
   - In the Desktop SPA (`:5173`), click **Start Pairing** to render a QR code SVG and a copyable QR payload string.
   - Copy the QR payload string and paste it into the Mobile SPA (`:5174`), or open the generated URL directly on `:5174/?code=...&relay=...&appId=...`, then click **Complete Pairing**.
   - Both sides connect over WebSocket, show live `Peer Online` / `Peer Offline` status, persist their pairing in `localStorage` across reloads, exchange real-time messages, and support **Unpair** (which closes the peer with code `4001` and clears local tokens).

## Self-Hosting with Docker Compose + Caddy

PairMyApp ships with a production [`Dockerfile`](./Dockerfile), [`docker-compose.yml`](./docker-compose.yml), and [`Caddyfile`](./Caddyfile) for automatic HTTPS/WSS termination via Caddy and persistent SQLite storage on the `relay_data` volume.

1. **Configure environment variables** (in `.env` or shell):

   ```bash
   RELAY_DOMAIN=relay.example.com
   # Optional: restrict browser origins (defaults to * when unset/empty)
   CORS_ORIGINS=https://desktop.example.com,https://mobile.example.com
   # Optional: restrict allowed application namespaces (defaults to open namespace)
   ALLOWED_APP_IDS=com.example.myapp
   ```

   Additional tuning variables: `LOG_LEVEL` (`info`), `TRUST_PROXY` (`loopback,uniquelocal`), `MAX_PAIRINGS` (`10000`), `MAX_PENDING_PAIRINGS` (`1000`).

2. **Start the stack:**

   ```bash
   docker compose up -d --build
   ```

3. **Verify health:**

   ```bash
   curl -fsS https://relay.example.com/healthz
   # {"status":"ok"}
   ```

4. **Backups and restore:** Follow the [SQLite Backup & Restore Runbook](./docs/backup-and-restore.md) (`./scripts/backup.sh --compose` with 4-day rolling retention).

## `@pairmyapp/sdk` Usage

### Desktop Client

```ts
import { connect, startPairing } from '@pairmyapp/sdk';

const session = await startPairing({
  relayUrl: 'https://relay.example.com',
  appId: 'com.example.myapp',
  deviceName: 'MacBook Pro',
});

// Build an app-specific QR payload (custom scheme or universal link)
const qrPayload = session.buildQrPayload({ scheme: 'myapp', host: 'pair' });
// Display qrPayload in your UI as a QR code...

const { pairId, desktopToken, partnerName } = await session.waitForPairing();

const connection = connect({
  relayUrl: 'https://relay.example.com',
  token: desktopToken,
  onPeerOnline: () => console.log(`${partnerName} is online`),
  onPeerOffline: () => console.log(`${partnerName} is offline`),
  onMessage: (bytes) => console.log('Received:', new TextDecoder().decode(bytes)),
  onInvalidated: () => {
    // 4001: remove persisted token locally and stop reconnecting
  },
});

connection.send('Hello from Desktop!');

// Later, to unpair:
await connection.unpair();
```

### Mobile Client

```ts
import { completePairing, connect, parseQrPayloadUrl } from '@pairmyapp/sdk';

const { pairingCode, relayUrl } = parseQrPayloadUrl(scannedQrString);

const { pairId, token, partnerName } = await completePairing({
  relayUrl: relayUrl ?? 'https://relay.example.com',
  pairingCode,
  deviceName: 'Pixel 9',
});

const connection = connect({
  relayUrl: relayUrl ?? 'https://relay.example.com',
  token,
  onMessage: (bytes) => console.log('Received:', new TextDecoder().decode(bytes)),
  onInvalidated: () => {
    // 4001: remove persisted token locally
  },
});
```

## Verification Commands

```bash
npm run lint       # Biome lint & formatting check
npm run typecheck  # TypeScript checks across sdk, server, demo, and tests
npm test           # Unit & integration tests (Rstest)
npm run build      # Build sdk, server, and both demo SPAs
npm run test:e2e   # Playwright real-browser E2E test against built demo SPAs
```

## Documentation

- [Product Requirements (PRD)](./docs/prd.md)
- [Architecture Overview](./docs/architecture.md)
- [Protocol Specification (v1)](./docs/protocol.md)
- [SQLite Backup & Restore Runbook](./docs/backup-and-restore.md)
- [Domain Glossary](./CONTEXT.md)
- [Architectural Decision Records](./docs/adr)
- [Agent Workflow & DoD](./AGENTS.md)

## Project Status

- [x] [Task 01: Monorepo Workspace, Server Skeleton & `/healthz` Slice](./tasks/01-workspace-and-healthz-slice.md)
- [x] [Task 02: Pairing Flow & QR Payload Slice (Server + SDK + E2E)](./tasks/02-pairing-flow-and-qr-slice.md)
- [x] [Task 03: Real-Time WebSocket Relay & `peer_offline` Feedback Slice](./tasks/03-realtime-websocket-relay-slice.md)
- [x] [Task 04: Unpairing & Offline Peer Invalidation Slice](./tasks/04-unpairing-and-invalidation-slice.md)
- [x] [Task 05: Abuse Protection, Caps, `ALLOWED_APP_IDS` & 30-Day Cleanup](./tasks/05-abuse-protection-and-cleanup-slice.md)
- [x] [Task 06: Docker Image, Compose + Caddy Setup, Backup/Restore & CI Docker Check](./tasks/06-docker-caddy-and-backup-slice.md)
- [x] [Task 07: Separate Desktop & Mobile React SPAs, Relay CORS & Self-Hosting Quickstart](./tasks/07-demo-cli-or-web-example.md)

