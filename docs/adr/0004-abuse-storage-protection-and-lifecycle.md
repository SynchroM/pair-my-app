# ADR-0004: Abuse Protection, Storage Limits, and Pairing Lifecycle

- **Status:** Accepted
- **Date:** 2026-11-27

## Context

The Relay exposes public HTTP and WebSocket endpoints with open `appId` namespaces ([PRD](../prd.md)) and persists active pairings in an embedded SQLite database ([ADR-0003](./0003-hosting-hetzner-vps-caddy.md)). Without guardrails, uncompleted pairing requests or automated bots could exhaust persistent storage, and third-party apps could consume resources on a centrally hosted instance. Furthermore, mobile and desktop clients frequently share the same public IP behind a home or office NAT router (e.g. FritzBox), so pairing cannot require distinct client IPs.

## Decision

We will protect the Relay and bound persistent storage using the following layered rules:

1. **Pending pairings in RAM only:**
   - Uncompleted QR pairings are stored exclusively in memory (never written to SQLite) with a **10-minute TTL** and a global in-memory cap.
   - An entry is persisted to SQLite only after the mobile client completes the pairing.
2. **No IP-difference check:**
   - Mobile and desktop clients are explicitly allowed to share the same public IP (NAT / shared Wi-Fi).
3. **Rate limiting:**
   - Per-IP rate limit on pairing endpoints: **max. 10 consecutive attempts**, followed by a **1-minute cooldown**.
4. **Strict payload/field limits & global storage cap:**
   - Enforce short max lengths on stored metadata fields (`appId`, device display names).
   - Enforce a configurable global cap on persisted pairings (`MAX_PAIRINGS`), rejecting new pairings with `503 Service Unavailable` before disk exhaustion can occur.
5. **Automatic inactivity cleanup:**
   - Track a coarse `last_seen_at` timestamp per pairing (updated on connect, throttled to minimize SQLite writes).
   - Automatically delete pairings after **30 days (1 month)** of inactivity. If a client reconnects afterward, it receives the standard "pairing not found" response and clears its local token.
6. **Optional `appId` allowlist:**
   - Support an optional `ALLOWED_APP_IDS` environment variable (empty/unset = open namespace; configured = restrict to listed `appId`s) for hosted or private self-hosted deployments.

## Consequences

- Failed or abandoned QR scans leave zero trace in SQLite.
- Home/office Wi-Fi pairing works seamlessly behind NAT routers.
- Disk usage stays strictly bounded and predictable, while `ALLOWED_APP_IDS` gives operators an easy switch against unauthorized third-party traffic.
