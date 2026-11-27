# ADR-0001: Monorepo with `server/`, `sdk/`, and `demo/`

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

PairMyApp consists of a TypeScript/Node.js Relay server, a protocol specification, a lightweight TypeScript reference SDK, and potentially demo/example apps. Using separate repositories early on creates coordination overhead when evolving the protocol, server, and SDK together. A single top-level `src/` folder also does not clearly separate these independent deliverables.

## Decision

We will manage the project in a **single GitHub repository (monorepo)** and organize deliverables into dedicated top-level folders instead of a single `src/` directory:

- `server/` – Relay server (Dockerized TypeScript/Node.js)
- `sdk/` – TypeScript reference client SDK
- `demo/` – Example/demo integration (e.g. desktop/mobile test clients)
- `docs/` – PRD, architecture documentation, protocol specification, and ADRs
- `tests/` – End-to-end / integration tests documenting current system behavior

## Consequences

- Protocol changes, server code, SDK updates, and integration tests can be developed and verified in a single commit/PR.
- Clear separation between server runtime (`server/`), publishable client library (`sdk/`), and examples (`demo/`).
- If large, independent native SDKs (Swift, Kotlin, Flutter, etc.) are added in later versions, they can be split into separate repositories if needed.
