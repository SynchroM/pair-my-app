# AGENTS.md

Rules for collaborating with coding agents in this repository.

## Workflow

1. **Check context first**: Before making changes, read `docs/prd.md`, `docs/architecture.md`, `docs/protocol.md`, `CONTEXT.md`, and relevant ADRs in `docs/adr/`.
2. **Work task-by-task**: Open work packages live in `tasks/`. Only work on the agreed task and avoid unrequested side changes.
3. **Document architectural decisions**: Record significant technical or structural decisions as ADRs in `docs/adr/` (including context, decision, and rationale / "why").
4. **Tests as documentation of current state**: Verify and document expected behavior through tests in `tests/`.
5. **Use domain terminology consistently**: Apply the canonical terms from `CONTEXT.md` across code, tests, and documentation.

## Tech Stack & Verification

- **Stack (see `docs/adr/0008-node-typescript-stack.md`):** Node.js 26 LTS, npm Workspaces (`server/`, `sdk/`, `demo/`), TypeScript (ESM, `strict`), Fastify + `ws`, `better-sqlite3`, Rstest, Biome.
- **Standard root verification commands** (once workspace scripts are initialized):
  - `npm run lint` (Biome check)
  - `npm run typecheck` (TypeScript check)
  - `npm test` (Rstest)
  - `npm run build`

## Definition of Done (DoD)

A task is only considered done when:

- [ ] All requirements of the corresponding work package (`tasks/`) are fully implemented.
- [ ] New or changed functionality is covered by tests in `tests/`.
- [ ] All relevant tests, linters, and builds pass.
- [ ] New domain terms have been added to `CONTEXT.md` (if introduced).
- [ ] Relevant architectural decisions have been documented in `docs/adr/` (if made).
- [ ] No temporary files or unused artifacts remain.
