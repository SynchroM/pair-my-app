---
description: Read project context and implement a specific work package from tasks/.
---

1. First read `AGENTS.md`, `CONTEXT.md`, `docs/prd.md`, `docs/architecture.md`, `docs/protocol.md`, and all relevant ADRs in `docs/adr/`.
2. Read the requested task file in `tasks/` (if no task filename was provided, check `tasks/` and ask which task to implement).
3. Implement only the agreed task in full, adhering strictly to the Definition of Done in `AGENTS.md`:
   - Follow domain terminology from `CONTEXT.md`.
   - Write automated tests in `tests/` covering all acceptance criteria and edge cases.
   - Verify all relevant checks (`npm run lint`, `npm run typecheck`, `npm test`, `npm run build`) pass before finishing.
   - Avoid unrelated changes outside the task scope.
