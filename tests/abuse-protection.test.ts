import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  completePairing,
  connect,
  type RelayConnection,
  RelayControlError,
  startPairing,
  WS_CLOSE_PAIRING_INVALIDATED,
} from '@pairmyapp/sdk';
import {
  buildApp,
  createDatabase,
  loadConfig,
  PAIRING_INACTIVITY_TTL_MS,
  PENDING_PAIRING_TTL_MS,
  type RelayApp,
  type RelayDatabase,
} from '@pairmyapp/server';
import { afterEach, describe, expect, it } from '@rstest/core';

function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3000,
  intervalMs = 10,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (predicate()) {
      resolve();
      return;
    }

    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() >= deadline) {
        clearInterval(timer);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
      }
    }, intervalMs);
  });
}

function waitForEvent<T>(
  subscribe: (resolve: (value: T) => void) => () => void,
  timeoutMs = 3000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const unsubscribe = subscribe((value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(value);
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      unsubscribe();
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for event`));
    }, timeoutMs);
  });
}

describe('Abuse Protection, Caps, ALLOWED_APP_IDS & 30-Day Cleanup', () => {
  let tempDir: string | undefined;
  let app: RelayApp | undefined;
  let db: RelayDatabase | undefined;
  const openConnections: RelayConnection[] = [];

  afterEach(async () => {
    while (openConnections.length > 0) {
      openConnections.pop()?.close();
    }
    if (app) {
      await app.close();
      app = undefined;
    }
    if (db?.open) {
      db.close();
      db = undefined;
    }
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
      tempDir = undefined;
    }
  });

  function setupRelay(
    options: {
      now?: () => number;
      allowedAppIds?: string[];
      maxPairings?: number;
      maxPendingPairings?: number;
      cleanupIntervalMs?: number;
      inactivityTtlMs?: number;
      statusRateLimit?: { maxAttempts?: number; windowMs?: number; cooldownMs?: number };
    } = {},
  ): { db: RelayDatabase; app: RelayApp } {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-abuse-'));
    const dbPath = path.join(tempDir, 'relay.db');
    db = createDatabase(dbPath);

    app = buildApp({
      db,
      logger: false,
      now: options.now,
      allowedAppIds: options.allowedAppIds,
      maxPairings: options.maxPairings,
      maxPendingPairings: options.maxPendingPairings,
      cleanupIntervalMs: options.cleanupIntervalMs,
      inactivityTtlMs: options.inactivityTtlMs,
      statusRateLimit: options.statusRateLimit,
    });

    return { db, app };
  }

  it('enforces 10-attempt per-IP pairing rate limit with 1-minute cooldown and keeps sequential status polling exempt', async () => {
    let currentTime = 1_700_000_000_000;
    const { app: relayApp } = setupRelay({ now: () => currentTime });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    let lastPollToken = '';
    for (let i = 0; i < 10; i++) {
      const res = await fetch(`${address}/pair/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: 'com.example.rate', deviceName: `Device ${i}` }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { pollToken: string };
      lastPollToken = body.pollToken;
    }

    // 11th pairing attempt from same IP -> 429 rate_limited
    const blockedStart = await fetch(`${address}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.example.rate', deviceName: 'Device 11' }),
    });
    expect(blockedStart.status).toBe(429);
    expect(blockedStart.headers.get('retry-after')).toBe('60');
    await expect(blockedStart.json()).resolves.toMatchObject({ error: 'rate_limited' });

    // /pair/complete has its own 10-attempt per-IP rate limit and 1-minute cooldown
    for (let i = 0; i < 10; i++) {
      const completeRes = await fetch(`${address}/pair/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: `unknown-code-${i}`, deviceName: 'Phone' }),
      });
      expect(completeRes.status).toBe(404);
    }

    const blockedComplete = await fetch(`${address}/pair/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: 'unknown-code-11', deviceName: 'Phone' }),
    });
    expect(blockedComplete.status).toBe(429);
    expect(blockedComplete.headers.get('retry-after')).toBe('60');
    await expect(blockedComplete.json()).resolves.toMatchObject({ error: 'rate_limited' });

    // Sequential status polling (1s apart) is NOT blocked by the 10-attempt pairing limiter
    for (let i = 0; i < 15; i++) {
      const statusRes = await fetch(`${address}/pair/status`, {
        headers: { Authorization: `Bearer ${lastPollToken}` },
      });
      expect(statusRes.status).toBe(200);
      await expect(statusRes.json()).resolves.toEqual({ status: 'pending' });
      currentTime += 1000;
    }

    // 59 seconds after the 10th attempt, pairing is still in cooldown
    currentTime = 1_700_000_059_999;
    const stillBlocked = await fetch(`${address}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.example.rate', deviceName: 'Device 12' }),
    });
    expect(stillBlocked.status).toBe(429);

    // After full 1-minute cooldown, both /pair/start and /pair/complete recover
    currentTime = 1_700_000_060_000;
    const recovered = await fetch(`${address}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.example.rate', deviceName: 'Recovered Device' }),
    });
    expect(recovered.status).toBe(201);
    const { pairingCode } = (await recovered.json()) as { pairingCode: string };

    const recoveredComplete = await fetch(`${address}/pair/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode, deviceName: 'Recovered Phone' }),
    });
    expect(recoveredComplete.status).toBe(200);
  });

  it('enforces a separate generous rate limit on GET /pair/status', async () => {
    let currentTime = 1_700_000_000_000;
    const { app: relayApp } = setupRelay({
      now: () => currentTime,
      statusRateLimit: { maxAttempts: 3, windowMs: 60_000, cooldownMs: 60_000 },
    });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const startRes = await fetch(`${address}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.example.statuslimit', deviceName: 'Desktop' }),
    });
    const { pollToken } = (await startRes.json()) as { pollToken: string };

    for (let i = 0; i < 3; i++) {
      const res = await fetch(`${address}/pair/status`, {
        headers: { Authorization: `Bearer ${pollToken}` },
      });
      expect(res.status).toBe(200);
    }

    const throttled = await fetch(`${address}/pair/status`, {
      headers: { Authorization: `Bearer ${pollToken}` },
    });
    expect(throttled.status).toBe(429);
    await expect(throttled.json()).resolves.toMatchObject({ error: 'rate_limited' });

    currentTime += 60_000;
    const recovered = await fetch(`${address}/pair/status`, {
      headers: { Authorization: `Bearer ${pollToken}` },
    });
    expect(recovered.status).toBe(200);
  });

  it('enforces ALLOWED_APP_IDS when configured and allows any valid appId when unset', async () => {
    // Configured allowlist -> listed apps succeed (201), unlisted apps return 403 app_not_allowed
    const cfg = loadConfig({
      ALLOWED_APP_IDS: 'com.example.allowed1, com.example.allowed2',
      MAX_PAIRINGS: '50',
      MAX_PENDING_PAIRINGS: '25',
      TRUST_PROXY: 'true',
    });
    expect(cfg.allowedAppIds).toEqual(['com.example.allowed1', 'com.example.allowed2']);
    expect(cfg.maxPairings).toBe(50);
    expect(cfg.maxPendingPairings).toBe(25);
    expect(cfg.trustProxy).toBe(true);

    const { app: restrictedApp } = setupRelay({ allowedAppIds: cfg.allowedAppIds });
    const restrictedAddress = await restrictedApp.server.listen({ host: '127.0.0.1', port: 0 });

    const allowedRes = await fetch(`${restrictedAddress}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.example.allowed2', deviceName: 'Desktop' }),
    });
    expect(allowedRes.status).toBe(201);

    const blockedRes = await fetch(`${restrictedAddress}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.example.other', deviceName: 'Desktop' }),
    });
    expect(blockedRes.status).toBe(403);
    await expect(blockedRes.json()).resolves.toMatchObject({ error: 'app_not_allowed' });

    await restrictedApp.close();
    app = undefined;
    db = undefined;
    fs.rmSync(tempDir as string, { recursive: true, force: true });
    tempDir = undefined;

    // Empty/unset ALLOWED_APP_IDS -> open namespace
    const openCfg = loadConfig({ ALLOWED_APP_IDS: '   ' });
    expect(openCfg.allowedAppIds).toBeUndefined();

    const { app: openApp } = setupRelay({ allowedAppIds: openCfg.allowedAppIds });
    const openAddress = await openApp.server.listen({ host: '127.0.0.1', port: 0 });

    const anyAppRes = await fetch(`${openAddress}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.any.thirdparty.app', deviceName: 'Desktop' }),
    });
    expect(anyAppRes.status).toBe(201);
  });

  it('returns 503 capacity_exceeded when pending RAM cap or MAX_PAIRINGS is reached', async () => {
    let currentTime = 1_700_000_000_000;
    const { db: relayDb, app: relayApp } = setupRelay({
      now: () => currentTime,
      maxPendingPairings: 2,
      maxPairings: 2,
    });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    // Fill pending RAM cap (2)
    const p1 = await startPairing({
      relayUrl: address,
      appId: 'com.example.cap',
      deviceName: 'Desktop 1',
    });
    const p2 = await startPairing({
      relayUrl: address,
      appId: 'com.example.cap',
      deviceName: 'Desktop 2',
    });

    const overPendingRes = await fetch(`${address}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.example.cap', deviceName: 'Desktop 3' }),
    });
    expect(overPendingRes.status).toBe(503);
    await expect(overPendingRes.json()).resolves.toMatchObject({ error: 'capacity_exceeded' });

    // Complete p1 & p2 and poll them so they move into SQLite and free pending RAM slots
    await completePairing({
      relayUrl: address,
      pairingCode: p1.pairingCode,
      deviceName: 'Mobile 1',
    });
    await p1.waitForPairing({ pollIntervalMs: 10 });

    await completePairing({
      relayUrl: address,
      pairingCode: p2.pairingCode,
      deviceName: 'Mobile 2',
    });
    await p2.waitForPairing({ pollIntervalMs: 10 });

    // Pending RAM slot is now free -> p3 starts cleanly, and an expired pending entry is pruned too
    const p3 = await startPairing({
      relayUrl: address,
      appId: 'com.example.cap',
      deviceName: 'Desktop 3',
    });

    // MAX_PAIRINGS (2) is now reached in SQLite -> completing p3 returns 503 capacity_exceeded
    const overMaxPairingsRes = await fetch(`${address}/pair/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pairingCode: p3.pairingCode, deviceName: 'Mobile 3' }),
    });
    expect(overMaxPairingsRes.status).toBe(503);
    await expect(overMaxPairingsRes.json()).resolves.toMatchObject({ error: 'capacity_exceeded' });

    const countRow = relayDb.prepare('SELECT COUNT(*) AS count FROM pairings').get() as {
      count: number;
    };
    expect(countRow.count).toBe(2);

    // Expiring p3 frees its pending slot for another startPairing
    currentTime += PENDING_PAIRING_TTL_MS;
    const p4 = await startPairing({
      relayUrl: address,
      appId: 'com.example.cap',
      deviceName: 'Desktop 4',
    });
    expect(p4.pairingCode.length).toBeGreaterThan(0);
  });

  it('enforces per-pair WebSocket 60 msg/s rate limit and emits rate_limited control error', async () => {
    let currentTime = 1_700_000_000_000;
    const { app: relayApp } = setupRelay({ now: () => currentTime });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.wsrate',
      deviceName: 'Desktop',
    });
    const mobilePair = await completePairing({
      relayUrl: address,
      pairingCode: session.pairingCode,
      deviceName: 'Mobile',
    });
    const desktopPair = await session.waitForPairing({ pollIntervalMs: 10 });

    const desktopErrors: Array<RelayControlError | Error> = [];
    const mobileReceived: Uint8Array[] = [];

    const desktop = connect({
      relayUrl: address,
      token: desktopPair.desktopToken,
      reconnect: false,
      onError: (err) => desktopErrors.push(err),
    });
    const mobile = connect({
      relayUrl: address,
      token: mobilePair.token,
      reconnect: false,
      onMessage: (data) => mobileReceived.push(data),
    });
    openConnections.push(desktop, mobile);

    await waitForCondition(() => desktop.isPeerOnline && mobile.isPeerOnline);

    // 60 messages within 1 second succeed
    for (let i = 0; i < 60; i++) {
      desktop.send(`msg-${i}`);
    }
    await waitForCondition(() => mobileReceived.length === 60);
    expect(desktopErrors).toHaveLength(0);

    // 61st and 62nd messages in the same second trigger error: rate_limited and are NOT forwarded
    desktop.send('msg-61');
    desktop.send('msg-62');

    await waitForCondition(() => desktopErrors.length === 2);
    expect(desktopErrors[0]).toBeInstanceOf(RelayControlError);
    expect((desktopErrors[0] as RelayControlError).code).toBe('rate_limited');
    expect((desktopErrors[1] as RelayControlError).code).toBe('rate_limited');
    expect(mobileReceived).toHaveLength(60);

    // Next second resets per-pair rate limit window
    currentTime += 1000;
    desktop.send('msg-next-second');
    await waitForCondition(() => mobileReceived.length === 61);
    expect(new TextDecoder().decode(mobileReceived[60])).toBe('msg-next-second');
  });

  it('deletes pairings inactive for 30 days via cleanup job, leaves recent ones intact, and rejects stale peers with 4001', async () => {
    let currentTime = 1_700_000_000_000;
    const { db: relayDb, app: relayApp } = setupRelay({
      now: () => currentTime,
      cleanupIntervalMs: 50,
    });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const createPair = async (name: string) => {
      const session = await startPairing({
        relayUrl: address,
        appId: 'com.example.cleanup',
        deviceName: `${name} Desktop`,
      });
      const mobile = await completePairing({
        relayUrl: address,
        pairingCode: session.pairingCode,
        deviceName: `${name} Mobile`,
      });
      const desktop = await session.waitForPairing({ pollIntervalMs: 10 });
      return {
        pairId: desktop.pairId,
        desktopToken: desktop.desktopToken,
        mobileToken: mobile.token,
      };
    };

    const stalePair = await createPair('Stale');
    const recentPair = await createPair('Recent');

    // Advance 15 days and connect recentPair so its last_seen_at refreshes
    currentTime += 15 * 24 * 60 * 60 * 1000;
    const recentConn = connect({
      relayUrl: address,
      token: recentPair.desktopToken,
      reconnect: false,
    });
    openConnections.push(recentConn);
    await waitForCondition(() => recentConn.isConnected);
    recentConn.close();

    // Advance another 15 days -> stalePair is now 30 days inactive; recentPair is 15 days old
    currentTime += 15 * 24 * 60 * 60 * 1000;

    // Wait for periodic cleanup timer to run and remove stalePair
    await waitForCondition(() => {
      const rows = relayDb.prepare('SELECT pair_id FROM pairings').all() as Array<{
        pair_id: string;
      }>;
      return rows.length === 1 && rows[0]?.pair_id === recentPair.pairId;
    });

    // Stale peer reconnecting afterward receives 4001 pairing_invalidated
    const staleReconnect = connect({
      relayUrl: address,
      token: stalePair.mobileToken,
      reconnect: false,
    });
    openConnections.push(staleReconnect);
    const staleClose = await waitForEvent<{ code: number; reason: string }>((resolve) =>
      staleReconnect.once('close', resolve),
    );
    expect(staleClose.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    expect(staleClose.reason).toBe('pairing_invalidated');

    // Recent pair still connects normally
    const recentReconnect = connect({
      relayUrl: address,
      token: recentPair.mobileToken,
      reconnect: false,
    });
    openConnections.push(recentReconnect);
    await waitForCondition(() => recentReconnect.isConnected);
    recentReconnect.close();

    // Also verify immediate 30-day expiry enforcement on connect even before periodic cleanup fires
    const manualCleanupApp = buildApp({
      db: relayDb,
      logger: false,
      now: () => currentTime,
      cleanupIntervalMs: 0,
    });
    const manualAddress = await manualCleanupApp.server.listen({ host: '127.0.0.1', port: 0 });
    try {
      currentTime += PAIRING_INACTIVITY_TTL_MS;
      const expiredOnConnect = connect({
        relayUrl: manualAddress,
        token: recentPair.desktopToken,
        reconnect: false,
      });
      openConnections.push(expiredOnConnect);
      const expiredClose = await waitForEvent<{ code: number }>((resolve) =>
        expiredOnConnect.once('close', resolve),
      );
      expect(expiredClose.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    } finally {
      await manualCleanupApp.close();
    }
  });

  it('closes an already-connected peer with 4001 when the other peer triggers 30-day inactivity deletion on WS connect', async () => {
    let currentTime = 1_700_000_000_000;
    const { db: relayDb, app: relayApp } = setupRelay({
      now: () => currentTime,
      cleanupIntervalMs: 0,
    });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.stalepeer',
      deviceName: 'Desktop',
    });
    const mobile = await completePairing({
      relayUrl: address,
      pairingCode: session.pairingCode,
      deviceName: 'Mobile',
    });
    const desktop = await session.waitForPairing({ pollIntervalMs: 10 });

    // Desktop connects within the 1h last_seen_at throttle window and stays connected.
    currentTime += 10 * 60 * 1000;
    const desktopConn = connect({
      relayUrl: address,
      token: desktop.desktopToken,
      reconnect: false,
    });
    openConnections.push(desktopConn);
    await waitForCondition(() => desktopConn.isConnected);

    const desktopClosePromise = waitForEvent<{ code: number; reason: string }>((resolve) =>
      desktopConn.once('close', resolve),
    );

    // Advance past 30 days since pairing creation; Mobile connects and triggers expiry deletion.
    currentTime += PAIRING_INACTIVITY_TTL_MS;
    const mobileConn = connect({
      relayUrl: address,
      token: mobile.token,
      reconnect: false,
    });
    openConnections.push(mobileConn);
    const mobileClose = await waitForEvent<{ code: number; reason: string }>((resolve) =>
      mobileConn.once('close', resolve),
    );

    expect(mobileClose.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    expect(mobileClose.reason).toBe('pairing_invalidated');

    const desktopClose = await desktopClosePromise;
    expect(desktopClose.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    expect(desktopClose.reason).toBe('pairing_invalidated');
    expect(relayApp.wsRelay.getConnectedRoles(desktop.pairId)).toEqual({
      desktop: false,
      mobile: false,
    });
    expect(relayDb.prepare('SELECT COUNT(*) AS count FROM pairings').get()).toEqual({ count: 0 });
  });

  it('enforces per-IP rate limits on POST /pair/unpair and GET /ws upgrades and respects CIDR/preset TRUST_PROXY', async () => {
    let currentTime = 1_700_000_000_000;
    const { trustProxy } = loadConfig({ TRUST_PROXY: 'loopback,uniquelocal' });
    expect(trustProxy).toBe('loopback,uniquelocal');

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-abuse-'));
    db = createDatabase(path.join(tempDir, 'relay.db'));
    app = buildApp({
      db,
      logger: false,
      now: () => currentTime,
      trustProxy,
      cleanupIntervalMs: 0,
      pairingRateLimit: { maxAttempts: 2, windowMs: 60_000, cooldownMs: 60_000 },
      unpairRateLimit: { maxAttempts: 2, windowMs: 60_000, cooldownMs: 60_000 },
      ws: {
        connectRateLimit: { maxAttempts: 2, windowMs: 60_000, cooldownMs: 60_000 },
      },
    });
    const address = await app.server.listen({ host: '127.0.0.1', port: 0 });

    // TRUST_PROXY=loopback,uniquelocal trusts loopback proxy hop and stops at first untrusted IP, ignoring spoofed leftmost X-Forwarded-For entries
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${address}/pair/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `198.51.100.${i + 1}, 203.0.113.10`,
        },
        body: JSON.stringify({ appId: 'com.example.proxy', deviceName: `D${i}` }),
      });
      expect(res.status).toBe(201);
    }
    const spoofBlocked = await fetch(`${address}/pair/start`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.99, 203.0.113.10',
      },
      body: JSON.stringify({ appId: 'com.example.proxy', deviceName: 'Spoofed' }),
    });
    expect(spoofBlocked.status).toBe(429);

    // POST /pair/unpair per-IP rate limit (429) and cooldown recovery
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${address}/pair/unpair`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer unknown-token-${i}`,
          'X-Forwarded-For': '203.0.113.20',
        },
      });
      expect(res.status).toBe(404);
    }
    const unpairBlocked = await fetch(`${address}/pair/unpair`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer unknown-token-3',
        'X-Forwarded-For': '203.0.113.20',
      },
    });
    expect(unpairBlocked.status).toBe(429);
    expect(unpairBlocked.headers.get('retry-after')).toBe('60');
    await expect(unpairBlocked.json()).resolves.toMatchObject({ error: 'rate_limited' });

    // GET /ws per-IP upgrade rate limit (ignores spoofed leftmost X-Forwarded-For) and cooldown recovery
    const parsedUrl = new URL(address);
    const attemptWsUpgrade = async (xff: string): Promise<string> => {
      const net = await import('node:net');
      const crypto = await import('node:crypto');
      return new Promise((resolve, reject) => {
        const socket = net.connect(Number(parsedUrl.port), '127.0.0.1');
        let responseHead = '';
        socket.once('error', reject);
        socket.once('connect', () => {
          socket.write(
            'GET /ws?token=unknown HTTP/1.1\r\n' +
              `Host: ${parsedUrl.host}\r\n` +
              `X-Forwarded-For: ${xff}\r\n` +
              'Upgrade: websocket\r\n' +
              'Connection: Upgrade\r\n' +
              `Sec-WebSocket-Key: ${crypto.randomBytes(16).toString('base64')}\r\n` +
              'Sec-WebSocket-Version: 13\r\n\r\n',
          );
        });
        socket.on('data', (chunk) => {
          responseHead += chunk.toString('utf8');
          if (responseHead.includes('\r\n\r\n')) {
            socket.destroy();
            resolve(responseHead);
          }
        });
      });
    };

    const ws1 = await attemptWsUpgrade('198.51.100.1, 203.0.113.30');
    const ws2 = await attemptWsUpgrade('198.51.100.2, 203.0.113.30');
    expect(ws1.startsWith('HTTP/1.1 101 ')).toBe(true);
    expect(ws2.startsWith('HTTP/1.1 101 ')).toBe(true);

    const wsBlocked = await attemptWsUpgrade('198.51.100.3, 203.0.113.30');
    expect(wsBlocked.startsWith('HTTP/1.1 429 Too Many Requests')).toBe(true);
    expect(wsBlocked).toContain('Retry-After: 60');
    expect(wsBlocked).toContain('"error":"rate_limited"');

    // Different real client IP is unaffected
    const wsOtherIp = await attemptWsUpgrade('203.0.113.31');
    expect(wsOtherIp.startsWith('HTTP/1.1 101 ')).toBe(true);

    // Cooldown recovery after 60s
    currentTime += 60_000;
    const unpairRecovered = await fetch(`${address}/pair/unpair`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer unknown-token-4',
        'X-Forwarded-For': '203.0.113.20',
      },
    });
    expect(unpairRecovered.status).toBe(404);

    const wsRecovered = await attemptWsUpgrade('203.0.113.30');
    expect(wsRecovered.startsWith('HTTP/1.1 101 ')).toBe(true);
  });
});
