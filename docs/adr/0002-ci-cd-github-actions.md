# ADR-0002: CI/CD with GitHub Actions (Build/Test First, Publish Later)

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

The repository is hosted on GitHub as a monorepo ([ADR-0001](./0001-monorepo-structure.md)). We need automated quality checks and builds without operating a separate build server, while keeping public container and npm package publishing disabled until the system is tested and ready.

## Decision

We will use **GitHub Actions** in two phases:

1. **Initial CI workflow (from start):** Run typechecking, linting, automated tests (`server/`, `sdk/`, `tests/`), and a Docker image build verification on pushes and pull requests without publishing artifacts.
2. **Deferred release workflow (after testing):** Add tag/release-triggered publishing for the multi-arch Docker image (`linux/amd64`, `linux/arm64`) to GitHub Container Registry (GHCR) and the TypeScript SDK to npm.

## Consequences

- Zero dedicated build-server maintenance.
- Every change is verified automatically, including Docker buildability, before any public release exists.
- Publishing workflows can be enabled cleanly later once end-to-end testing is complete.
