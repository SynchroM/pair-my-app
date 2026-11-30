# PairMyApp

PairMyApp enables developers to pair their mobile apps with desktop apps through a real-time relay. Both clients connect to the same relay, which forwards opaque messages in real time while both sides are connected—without storing messages for later delivery.

The relay is built in TypeScript (Node.js 26 LTS) as a self-hostable Docker container and supports multiple applications in parallel via open `appId` namespaces.

## Repository Structure

```text
├── AGENTS.md          # Collaboration rules, tooling commands & Definition of Done
├── CONTEXT.md         # Canonical glossary of domain terms
├── docs/
│   ├── prd.md         # Product goal, scope, and boundaries
│   ├── architecture.md# System overview and sequence diagrams
│   ├── protocol.md    # Protocol-First HTTP + WebSocket specification (v1)
│   └── adr/           # Architectural Decision Records (0001–0008)
├── tasks/             # Vertical, E2E-testable implementation work packages
├── server/            # Relay server (Dockerized TypeScript / Fastify + ws + SQLite)
├── sdk/               # Lightweight TypeScript reference client SDK
├── demo/              # Minimal runnable demo client(s)
└── tests/             # End-to-end & integration tests
```

## Documentation

- [Product Requirements (PRD)](./docs/prd.md)
- [Architecture Overview](./docs/architecture.md)
- [Protocol Specification (v1)](./docs/protocol.md)
- [Domain Glossary](./CONTEXT.md)
- [Architectural Decision Records](./docs/adr)
- [Agent Workflow & DoD](./AGENTS.md)

## Project Status

Architecture, protocol specification, and tooling decisions are documented. Implementation is organized into vertical, E2E-testable slices in [tasks/](./tasks):

- [x] [Task 01: Monorepo Workspace, Server Skeleton & `/healthz` Slice](./tasks/01-workspace-and-healthz-slice.md)
- [ ] [Task 02: Pairing Flow & QR Payload Slice (Server + SDK + E2E)](./tasks/02-pairing-flow-and-qr-slice.md) (next)
