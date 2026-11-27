# ADR-0003: Hosting on Hetzner VPS with Docker Compose and Caddy

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

The centrally hosted PairMyApp Relay needs reliable long-lived WebSocket support, persistent disk storage for active pairings (SQLite volume), automatic HTTPS/WSS TLS termination, and low operational cost. The deployment setup should also serve as a clean reference for self-hosters.

## Decision

We will host the central Relay instance on a **Hetzner VPS** using **Docker Compose** and **Caddy** as the reverse proxy:

- **TLS / Reverse Proxy:** Caddy handles automatic Let's Encrypt certificates and HTTPS/WSS termination.
- **Relay Container:** Runs the Node.js/TypeScript Relay with a mounted persistent Docker volume for the SQLite pairing store.
- **OS & Security Baseline:** Standard deterministic hardening (`unattended-upgrades`, UFW firewall allowing only ports 80/443/SSH, key-only SSH authentication, automated volume backups).
- **Maintenance:** Hermes Agent may assist with operational checks, log analysis, and maintenance tasks under explicit guardrails (preferring read-only diagnostics; requiring confirmation before firewall, SSH, proxy, deployment, or volume changes).

## Consequences

- Predictable low hosting costs and no platform-imposed WebSocket idle timeouts.
- The exact `docker-compose.yml` + `Caddyfile` setup doubles as the documented self-hosting template.
- Baseline security and backups remain deterministic regardless of agent-assisted maintenance.
