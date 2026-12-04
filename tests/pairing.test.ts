import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  completePairing,
  type PairingQrData,
  parseQrPayloadUrl,
  RelayHttpError,
  startPairing,
} from '@pairmyapp/sdk';
import {
  buildApp,
  createDatabase,
  PENDING_PAIRING_TTL_MS,
  type RelayApp,
  type RelayDatabase,
} from '@pairmyapp/server';
import { afterEach, describe, expect, it } from '@rstest/core';

interface DbPairingRow {
  pair_id: string;
  app_id: string;
  desktop_token: string;
  mobile_token: string;
  desktop_name: string;
  mobile_name: string;
  created_at: number;
  last_seen_at: number;
}

describe('Pairing Flow & QR Payload E2E', () => {
  let tempDir: string | undefined;
  let app: RelayApp | undefined;
  let db: RelayDatabase | undefined;

  afterEach(async () => {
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

  function setupRelay(options: { now?: () => number; logChunks?: string[] } = {}): {
    db: RelayDatabase;
    app: RelayApp;
  } {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-pairing-'));
    const dbPath = path.join(tempDir, 'relay.db');
    db = createDatabase(dbPath);
    const logChunks = options.logChunks;

    app = buildApp({
      db,
      now: options.now,
      logger: logChunks
        ? {
            level: 'info',
            stream: {
              write(msg: string) {
                logChunks.push(msg);
              },
            },
          }
        : false,
    });

    return { db, app };
  }

  it('completes the full Desktop -> QR -> Mobile -> Desktop flow on 127.0.0.1 and logs without secrets', async () => {
    const logChunks: string[] = [];
    const { db: relayDb, app: relayApp } = setupRelay({ logChunks });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.notes',
      deviceName: '  MacBook Pro  ',
    });

    expect(session.pairingCode.length).toBeGreaterThanOrEqual(20);
    expect(Number.isNaN(Date.parse(session.expiresAt))).toBe(false);

    // Pending pairing must remain in RAM only until Mobile completes it.
    const rowsBeforeComplete = relayDb.prepare('SELECT * FROM pairings').all();
    expect(rowsBeforeComplete).toHaveLength(0);

    // Custom URI scheme QR payload
    const schemeQr = session.buildQrPayload({ scheme: 'notesapp' });
    const parsedScheme = parseQrPayloadUrl(schemeQr);
    expect(schemeQr.startsWith('notesapp://pair?')).toBe(true);
    expect(parsedScheme).toEqual({
      pairingCode: session.pairingCode,
      relayUrl: address,
      appId: 'com.example.notes',
    });

    // Universal Link QR payload
    const universalQr = session.buildQrPayload({ baseUrl: 'https://notes.example.com/pair' });
    const parsedUniversal = parseQrPayloadUrl(universalQr);
    expect(universalQr.startsWith('https://notes.example.com/pair?')).toBe(true);
    expect(parsedUniversal.pairingCode).toBe(session.pairingCode);

    // Custom QR builder receives only public QR fields (no pollToken)
    let capturedQrData: PairingQrData | undefined;
    const customQr = session.buildQrPayload((data) => {
      capturedQrData = data;
      return JSON.stringify({ c: data.pairingCode, r: data.relayUrl });
    });
    expect(Object.keys(capturedQrData ?? {}).sort()).toEqual([
      'appId',
      'expiresAt',
      'pairingCode',
      'relayUrl',
    ]);
    expect(JSON.parse(customQr)).toEqual({
      c: session.pairingCode,
      r: address,
    });

    // Start sequential polling on Desktop, then complete from Mobile on the same IP (127.0.0.1)
    const waitPromise = session.waitForPairing();

    await new Promise((resolve) => setTimeout(resolve, 150));

    const mobileResult = await completePairing({
      relayUrl: parsedScheme.relayUrl ?? address,
      pairingCode: parsedScheme.pairingCode,
      deviceName: 'Pixel 9',
    });

    expect(mobileResult.partnerName).toBe('MacBook Pro');
    expect(mobileResult.pairId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(mobileResult.token.length).toBeGreaterThanOrEqual(32);

    const desktopResult = await waitPromise;
    expect(desktopResult.pairId).toBe(mobileResult.pairId);
    expect(desktopResult.partnerName).toBe('Pixel 9');
    expect(desktopResult.desktopToken.length).toBeGreaterThanOrEqual(32);
    expect(desktopResult.desktopToken).not.toBe(mobileResult.token);

    // Active pairing persisted in SQLite
    const rowsAfterComplete = relayDb.prepare('SELECT * FROM pairings').all() as DbPairingRow[];
    expect(rowsAfterComplete).toHaveLength(1);
    const saved = rowsAfterComplete[0];
    expect(saved).toMatchObject({
      pair_id: mobileResult.pairId,
      app_id: 'com.example.notes',
      desktop_token: desktopResult.desktopToken,
      mobile_token: mobileResult.token,
      desktop_name: 'MacBook Pro',
      mobile_name: 'Pixel 9',
    });
    expect(saved?.created_at).toBeGreaterThan(0);
    expect(saved?.last_seen_at).toBe(saved?.created_at);

    // Pending store should be empty once Desktop retrieves its token
    expect(relayApp.pendingStore.size()).toBe(0);

    // Structured logs contain pair events and never leak tokens or pairing codes
    const combinedLogs = logChunks.join('');
    const parsedLogs = logChunks.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsedLogs.some((entry) => entry.event === 'pair')).toBe(true);
    expect(combinedLogs).not.toContain(session.pairingCode);
    expect(combinedLogs).not.toContain(desktopResult.desktopToken);
    expect(combinedLogs).not.toContain(mobileResult.token);
  });

  it('polls sequentially waiting ~1 second after each response and supports AbortSignal', async () => {
    const { app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.seq',
      deviceName: 'Desktop',
    });

    const pollEvents: Array<{ requestAt: number; responseAt: number; inFlight: number }> = [];
    let inFlight = 0;

    const trackedFetch: typeof globalThis.fetch = async (input, init) => {
      inFlight += 1;
      const requestAt = performance.now();
      try {
        const res = await globalThis.fetch(input, init);
        const responseAt = performance.now();
        pollEvents.push({ requestAt, responseAt, inFlight });
        return res;
      } finally {
        inFlight -= 1;
      }
    };

    const pollPromise = session.waitForPairing({ fetch: trackedFetch });

    // Complete after 1200ms so at least 2 polls occur (~0ms pending, ~1000ms pending, ~2000ms completed)
    setTimeout(() => {
      void completePairing({
        relayUrl: address,
        pairingCode: session.pairingCode,
        deviceName: 'Mobile',
      });
    }, 1200);

    const result = await pollPromise;
    expect(result.partnerName).toBe('Mobile');
    expect(pollEvents.length).toBeGreaterThanOrEqual(2);

    for (let i = 0; i < pollEvents.length; i++) {
      const current = pollEvents[i];
      expect(current?.inFlight).toBe(1);
      if (i > 0) {
        const prev = pollEvents[i - 1];
        const gapMs = (current?.requestAt ?? 0) - (prev?.responseAt ?? 0);
        // Sequential polling must wait ~1s after receiving the previous response
        expect(gapMs).toBeGreaterThanOrEqual(950);
      }
    }

    // Verify AbortSignal stops polling cleanly
    const abortSession = await startPairing({
      relayUrl: address,
      appId: 'com.example.seq',
      deviceName: 'Desktop 2',
    });
    const controller = new AbortController();
    const abortedPoll = abortSession.waitForPairing({ signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(abortedPoll).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('prevents reusing a pairingCode twice (404)', async () => {
    const { app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.reuse',
      deviceName: 'Desktop',
    });

    const firstComplete = await completePairing({
      relayUrl: address,
      pairingCode: session.pairingCode,
      deviceName: 'Phone 1',
    });
    expect(firstComplete.partnerName).toBe('Desktop');

    let secondError: unknown;
    try {
      await completePairing({
        relayUrl: address,
        pairingCode: session.pairingCode,
        deviceName: 'Phone 2',
      });
    } catch (error) {
      secondError = error;
    }

    expect(secondError).toBeInstanceOf(RelayHttpError);
    expect(secondError).toMatchObject({
      status: 404,
      code: 'pairing_not_found',
    });

    // Desktop retrieves completed pairing once; a second poll must also 404
    const desktopResult = await session.waitForPairing({ pollIntervalMs: 10 });
    expect(desktopResult.partnerName).toBe('Phone 1');

    await expect(session.waitForPairing({ pollIntervalMs: 10 })).rejects.toMatchObject({
      status: 404,
      code: 'pairing_not_found',
    });
  });

  it('never exposes pollToken in QR helpers and rejects missing or wrong pollToken (401/404)', async () => {
    const logChunks: string[] = [];
    const { app: relayApp } = setupRelay({ logChunks });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    // Start via SDK and verify pollToken is not present on session or QR helpers
    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.secret',
      deviceName: 'Desktop',
    });

    expect('pollToken' in session).toBe(false);
    expect(JSON.stringify(session)).not.toContain('pollToken');

    let qrInputKeys: string[] = [];
    const builtPayload = session.buildQrPayload((data) => {
      qrInputKeys = Object.keys(data);
      return JSON.stringify(data);
    });
    expect(qrInputKeys).not.toContain('pollToken');
    expect(builtPayload).not.toContain('pollToken');

    // Direct /pair/start to inspect raw pollToken and verify logs never leak it
    const rawStartRes = await fetch(`${address}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ appId: 'com.example.secret', deviceName: 'Desktop Raw' }),
    });
    expect(rawStartRes.status).toBe(201);
    const rawStartBody = (await rawStartRes.json()) as {
      pairingCode: string;
      pollToken: string;
      expiresAt: string;
    };
    expect(logChunks.join('')).not.toContain(rawStartBody.pollToken);
    expect(logChunks.join('')).not.toContain(rawStartBody.pairingCode);

    // Missing Authorization header -> 401
    const missingAuthRes = await fetch(`${address}/pair/status`);
    expect(missingAuthRes.status).toBe(401);
    await expect(missingAuthRes.json()).resolves.toMatchObject({ error: 'missing_token' });

    // Malformed Authorization header -> 401
    const badSchemeRes = await fetch(`${address}/pair/status`, {
      headers: { Authorization: 'Basic dXNlcjpwYXNz' },
    });
    expect(badSchemeRes.status).toBe(401);
    await expect(badSchemeRes.json()).resolves.toMatchObject({ error: 'missing_token' });

    // Wrong pollToken -> 404
    const wrongTokenRes = await fetch(`${address}/pair/status`, {
      headers: { Authorization: 'Bearer wrong-poll-token' },
    });
    expect(wrongTokenRes.status).toBe(404);
    await expect(wrongTokenRes.json()).resolves.toMatchObject({ error: 'pairing_not_found' });
  });

  it('expires Pending Pairings after 10-minute TTL without writing to SQLite', async () => {
    let currentTime = 1_700_000_000_000;
    const { db: relayDb, app: relayApp } = setupRelay({ now: () => currentTime });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.ttl',
      deviceName: 'Desktop',
    });

    // Advance clock just before TTL -> pending pairing is still active in RAM
    currentTime += PENDING_PAIRING_TTL_MS - 1;
    expect(relayApp.pendingStore.size()).toBe(1);

    // Advance to exact 10-minute TTL -> expired
    currentTime += 1;

    await expect(
      completePairing({
        relayUrl: address,
        pairingCode: session.pairingCode,
        deviceName: 'Late Mobile',
      }),
    ).rejects.toMatchObject({
      status: 404,
      code: 'pairing_not_found',
    });

    await expect(session.waitForPairing({ pollIntervalMs: 10 })).rejects.toMatchObject({
      status: 404,
      code: 'pairing_not_found',
    });

    // Expired pending pairings must never be written to SQLite
    const rows = relayDb.prepare('SELECT * FROM pairings').all();
    expect(rows).toHaveLength(0);
    expect(relayApp.pendingStore.size()).toBe(0);
  });

  it('enforces strict input validation on appId, deviceName, and pairingCode', async () => {
    const { app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const invalidStartPayloads = [
      { appId: '', deviceName: 'Desktop' },
      { appId: 'a'.repeat(65), deviceName: 'Desktop' },
      { appId: 'bad app id', deviceName: 'Desktop' },
      { appId: 'bad/app', deviceName: 'Desktop' },
      { appId: 'valid.app', deviceName: '   ' },
      { appId: 'valid.app', deviceName: 'x'.repeat(65) },
      { appId: 123, deviceName: 'Desktop' },
    ];

    for (const payload of invalidStartPayloads) {
      const res = await fetch(`${address}/pair/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toMatchObject({ error: 'invalid_input' });
    }

    const invalidCompletePayloads = [
      { pairingCode: '', deviceName: 'Mobile' },
      { pairingCode: '   ', deviceName: 'Mobile' },
      { pairingCode: 'some-code', deviceName: '' },
      { pairingCode: 'some-code', deviceName: 'y'.repeat(65) },
    ];

    for (const payload of invalidCompletePayloads) {
      const res = await fetch(`${address}/pair/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toMatchObject({ error: 'invalid_input' });
    }

    const malformedJsonRes = await fetch(`${address}/pair/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid json',
    });
    expect(malformedJsonRes.status).toBe(400);
    await expect(malformedJsonRes.json()).resolves.toMatchObject({ error: 'invalid_input' });
  });

  it('delivers completed handoff to Desktop even when completed right before the 10-minute boundary', async () => {
    let currentTime = 1_700_000_000_000;
    const { app: relayApp } = setupRelay({ now: () => currentTime });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.boundary',
      deviceName: 'Desktop',
    });

    // Mobile completes 500ms before the 10-minute pending TTL expires.
    currentTime += PENDING_PAIRING_TTL_MS - 500;
    const mobileResult = await completePairing({
      relayUrl: address,
      pairingCode: session.pairingCode,
      deviceName: 'Mobile',
    });

    // Desktop's next 1s poll lands 500ms after the original pending TTL.
    currentTime += 1000;
    const desktopResult = await session.waitForPairing({ pollIntervalMs: 10 });
    expect(desktopResult.pairId).toBe(mobileResult.pairId);
    expect(desktopResult.partnerName).toBe('Mobile');
  });
});
