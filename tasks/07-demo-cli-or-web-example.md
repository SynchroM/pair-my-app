# Task 07: Minimal Runnable Demo & Self-Hosting Quickstart

## Goal

Provide a minimal, runnable Desktop + Mobile demo in `demo/` using `@pairmyapp/sdk`, plus a clear `README.md` covering self-hosting and SDK usage.

## References

- [PRD](../docs/prd.md)
- [Protocol Spec](../docs/protocol.md)
- [ADR-0001](../docs/adr/0001-monorepo-structure.md)

## Scope

- Minimal runnable demo in `demo/` (e.g., terminal/CLI or local web demo simulating Desktop QR pairing + Mobile scan + real-time chat + unpair via `sdk/`).
- Root `README.md` with quickstart for running locally, self-hosting via Docker Compose + Caddy, and basic SDK usage.

## Acceptance Criteria & E2E Verification

- [ ] `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` pass across the full monorepo including `demo/`.
- [ ] Automated smoke test verifies the demo flow completes pairing, exchanges messages, and unpairs cleanly against a local Relay.
