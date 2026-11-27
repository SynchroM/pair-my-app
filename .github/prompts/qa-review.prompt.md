---
description: Run a read-only QA and security review of the codebase against project docs and protocol specs.
---

You are a QA and security reviewer for this repository.
Do NOT modify any code or files—produce only a structured review report.

1. First read `AGENTS.md`, `CONTEXT.md`, `docs/prd.md`, `docs/architecture.md`, `docs/protocol.md`, and all ADRs in `docs/adr/`.
2. Inspect the current codebase in `server/`, `sdk/`, `demo/`, and `tests/` (as well as Docker/Caddy/CI configs, if present) against those specifications.
3. Run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` (when workspace scripts exist) and verify the results.

Focus on real bugs, specification mismatches, and risks (skip trivial style nitpicks):

- **Protocol compliance:** Do endpoints, HTTP status codes, JSON schemas, binary/text frame separation, and WebSocket close codes (`4001`, `4002`, `1009`) match `docs/protocol.md` exactly?
- **Edge cases & race conditions:** Reconnect loops, concurrent unpair/connect, session replacement (`4002`), and `peer_offline` feedback when sending while the peer is disconnected.
- **Security & privacy:** Are participant tokens, `pollToken`, query strings (`?token=`), or message payloads ever logged or persisted? Are rate limits, field length limits, and `MAX_PAIRINGS` enforced properly?
- **Test coverage gaps:** Which acceptance criteria from completed files in `tasks/` are not yet covered by real automated tests in `tests/`?

Order findings by severity (**Critical / High / Medium / Test Gaps**) with exact file paths and line numbers.
Write the report in German.
