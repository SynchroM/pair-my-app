import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  completePairing,
  connect,
  createMemoryPairingStorage,
  type RelayConnection,
  RelayHttpError,
  startPairing,
  unpair,
  WS_CLOSE_PAIRING_INVALIDATED,
} from '@pairmyapp/sdk';
import { buildApp, createDatabase, type RelayApp, type RelayDatabase } from '@pairmyapp/server';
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

describe('Unpairing & Offline Peer Invalidation E2E', () => {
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

  function setupRelay(options: { logChunks?: string[] } = {}): {
    db: RelayDatabase;
    app: RelayApp;
  } {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-unpair-'));
    const dbPath = path.join(tempDir, 'relay.db');
    db = createDatabase(dbPath);
    const logChunks = options.logChunks;

    app = buildApp({
      db,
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

  async function pairClients(address: string): Promise<{
    pairId: string;
    desktopToken: string;
    mobileToken: string;
    desktopName: string;
    mobileName: string;
  }> {
    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.unpair',
      deviceName: 'MacBook Pro',
    });

    const mobile = await completePairing({
      relayUrl: address,
      pairingCode: session.pairingCode,
      deviceName: 'Pixel 9',
    });

    const desktop = await session.waitForPairing({ pollIntervalMs: 10 });
    return {
      pairId: desktop.pairId,
      desktopToken: desktop.desktopToken,
      mobileToken: mobile.token,
      desktopName: 'MacBook Pro',
      mobileName: 'Pixel 9',
    };
  }

  it('unpairs while peer is online: closes peer with 4001, clears local state, stops reconnect, rejects future connects, and logs without secrets', async () => {
    const logChunks: string[] = [];
    const { db: relayDb, app: relayApp } = setupRelay({ logChunks });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const paired = await pairClients(address);

    const desktopStorage = createMemoryPairingStorage({
      pairId: paired.pairId,
      token: paired.desktopToken,
      partnerName: paired.mobileName,
      relayUrl: address,
    });
    const mobileStorage = createMemoryPairingStorage({
      pairId: paired.pairId,
      token: paired.mobileToken,
      partnerName: paired.desktopName,
      relayUrl: address,
    });

    let mobileInvalidated = 0;
    let mobileReconnecting = 0;

    const desktop = connect({
      relayUrl: address,
      token: paired.desktopToken,
      storage: desktopStorage,
    });
    const mobile = connect({
      relayUrl: address,
      token: paired.mobileToken,
      storage: mobileStorage,
      reconnectInitialDelayMs: 20,
      reconnectJitter: 0,
      onInvalidated: () => {
        mobileInvalidated += 1;
      },
      onReconnecting: () => {
        mobileReconnecting += 1;
      },
    });
    openConnections.push(desktop, mobile);

    await waitForCondition(() => desktop.isPeerOnline && mobile.isPeerOnline);

    const mobileClosePromise = waitForEvent<{
      code: number;
      reason: string;
      willReconnect: boolean;
    }>((resolve) => mobile.once('close', resolve));

    const unpairResult = await desktop.unpair();
    expect(unpairResult).toEqual({ status: 'unpaired' });
    expect(desktop.state).toBe('closed');
    expect(desktopStorage.get()).toBeNull();

    const mobileClose = await mobileClosePromise;
    expect(mobileClose.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    expect(mobileClose.reason).toBe('pairing_invalidated');
    expect(mobileClose.willReconnect).toBe(false);
    expect(mobileInvalidated).toBe(1);
    expect(mobile.state).toBe('closed');
    expect(mobileStorage.get()).toBeNull();

    // Confirm no auto-reconnect occurs
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(mobileReconnecting).toBe(0);

    // SQLite row was immediately deleted
    const rows = relayDb.prepare('SELECT * FROM pairings').all();
    expect(rows).toHaveLength(0);

    // Subsequent connect attempts with either token fail with 4001
    for (const token of [paired.desktopToken, paired.mobileToken]) {
      const retry = connect({ relayUrl: address, token, reconnect: false });
      openConnections.push(retry);
      const retryClose = await waitForEvent<{ code: number }>((resolve) =>
        retry.once('close', resolve),
      );
      expect(retryClose.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    }

    // Logs contain structured unpair event and never leak participant tokens
    const combinedLogs = logChunks.join('');
    const parsedLogs = logChunks.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      parsedLogs.some(
        (entry) =>
          entry.event === 'unpair' && entry.pairId === paired.pairId && entry.role === 'desktop',
      ),
    ).toBe(true);
    expect(combinedLogs).not.toContain(paired.desktopToken);
    expect(combinedLogs).not.toContain(paired.mobileToken);
  });

  it('unpairs while peer is offline: rejects later reconnect with 4001, clears local state, and handles repeated unpair (404)', async () => {
    const { app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const paired = await pairClients(address);

    const desktopStorage = createMemoryPairingStorage({
      pairId: paired.pairId,
      token: paired.desktopToken,
      partnerName: paired.mobileName,
    });
    const mobileStorage = createMemoryPairingStorage({
      pairId: paired.pairId,
      token: paired.mobileToken,
      partnerName: paired.desktopName,
    });

    const desktop = connect({
      relayUrl: address,
      token: paired.desktopToken,
      storage: desktopStorage,
      reconnect: false,
    });
    const mobile = connect({
      relayUrl: address,
      token: paired.mobileToken,
      storage: mobileStorage,
      reconnectInitialDelayMs: 20,
      reconnectJitter: 0,
    });
    openConnections.push(desktop, mobile);

    await waitForCondition(() => desktop.isPeerOnline && mobile.isPeerOnline);

    // Mobile goes offline first
    const desktopOfflinePromise = waitForEvent<void>((resolve) =>
      desktop.once('peerOffline', () => resolve()),
    );
    mobile.close();
    await desktopOfflinePromise;
    expect(mobileStorage.get()).not.toBeNull();

    // Desktop unpairs while Mobile is offline
    await expect(desktop.unpair()).resolves.toEqual({ status: 'unpaired' });
    expect(desktopStorage.get()).toBeNull();

    // Mobile later tries to connect -> rejected with 4001 and clears local state
    let mobileInvalidated = 0;
    let mobileReconnecting = 0;
    mobile.on('invalidated', () => {
      mobileInvalidated += 1;
    });
    mobile.on('reconnecting', () => {
      mobileReconnecting += 1;
    });

    const mobileClosePromise = waitForEvent<{ code: number; willReconnect: boolean }>((resolve) =>
      mobile.once('close', resolve),
    );
    mobile.connect();

    const mobileClose = await mobileClosePromise;
    expect(mobileClose.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    expect(mobileClose.willReconnect).toBe(false);
    expect(mobileInvalidated).toBe(1);
    expect(mobileStorage.get()).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(mobileReconnecting).toBe(0);

    // Calling unpair() again returns 404 and still clears local state cleanly
    let clearedHookCalled = false;
    const staleStorage = createMemoryPairingStorage({
      pairId: paired.pairId,
      token: paired.mobileToken,
      partnerName: paired.desktopName,
    });
    const staleConn = connect({
      relayUrl: address,
      token: paired.mobileToken,
      reconnect: false,
    });
    openConnections.push(staleConn);
    await waitForEvent((resolve) => staleConn.once('close', resolve));

    let secondError: unknown;
    try {
      await unpair({
        relayUrl: address,
        token: paired.mobileToken,
        connection: staleConn,
        storage: staleStorage,
        onClearState: () => {
          clearedHookCalled = true;
        },
      });
    } catch (error) {
      secondError = error;
    }

    expect(secondError).toBeInstanceOf(RelayHttpError);
    expect(secondError).toMatchObject({
      status: 404,
      code: 'pairing_not_found',
    });
    expect(staleStorage.get()).toBeNull();
    expect(clearedHookCalled).toBe(true);
    expect(staleConn.state).toBe('closed');

    // Repeating connection.unpair() on Desktop also returns 404 cleanly
    await expect(desktop.unpair()).rejects.toMatchObject({
      status: 404,
      code: 'pairing_not_found',
    });
  });

  it('supports Mobile-initiated unpair, enforces Bearer auth (401), and preserves local state on 503 database outage', async () => {
    const { db: relayDb, app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const paired = await pairClients(address);

    // Missing or malformed Authorization header -> 401 missing_token
    const missingAuth = await fetch(`${address}/pair/unpair`, { method: 'POST' });
    expect(missingAuth.status).toBe(401);
    await expect(missingAuth.json()).resolves.toMatchObject({ error: 'missing_token' });

    const malformedAuth = await fetch(`${address}/pair/unpair`, {
      method: 'POST',
      headers: { Authorization: 'Basic dXNlcjpwYXNz' },
    });
    expect(malformedAuth.status).toBe(401);
    await expect(malformedAuth.json()).resolves.toMatchObject({ error: 'missing_token' });

    const desktopStorage = createMemoryPairingStorage({
      pairId: paired.pairId,
      token: paired.desktopToken,
      partnerName: paired.mobileName,
    });
    const mobileStorage = createMemoryPairingStorage({
      pairId: paired.pairId,
      token: paired.mobileToken,
      partnerName: paired.desktopName,
    });

    const desktop = connect({
      relayUrl: address,
      token: paired.desktopToken,
      storage: desktopStorage,
      reconnect: false,
    });
    const mobile = connect({
      relayUrl: address,
      token: paired.mobileToken,
      storage: mobileStorage,
      reconnect: false,
    });
    openConnections.push(desktop, mobile);
    await waitForCondition(() => desktop.isPeerOnline && mobile.isPeerOnline);

    // If database is unavailable (503), unpair() must fail without wiping local state
    relayDb.close();
    await expect(mobile.unpair()).rejects.toMatchObject({
      status: 503,
      code: 'database_unavailable',
    });
    expect(mobileStorage.get()).not.toBeNull();
    expect(mobile.isConnected).toBe(true);

    // Reopen DB on the same file and verify Mobile-initiated unpair closes Desktop with 4001
    const dbPath = path.join(tempDir as string, 'relay.db');
    db = createDatabase(dbPath);
    const port = Number(new URL(address).port);
    await relayApp.close();
    app = buildApp({ db, logger: false });
    const reopenedAddress = await app.server.listen({ host: '127.0.0.1', port });

    const desktop2 = connect({
      relayUrl: reopenedAddress,
      token: paired.desktopToken,
      storage: desktopStorage,
      reconnect: false,
    });
    const mobile2 = connect({
      relayUrl: reopenedAddress,
      token: paired.mobileToken,
      storage: mobileStorage,
      reconnect: false,
    });
    openConnections.push(desktop2, mobile2);
    await waitForCondition(() => desktop2.isPeerOnline && mobile2.isPeerOnline);

    const desktop2ClosePromise = waitForEvent<{ code: number }>((resolve) =>
      desktop2.once('close', resolve),
    );

    await expect(mobile2.unpair()).resolves.toEqual({ status: 'unpaired' });
    expect(mobileStorage.get()).toBeNull();

    const desktop2Close = await desktop2ClosePromise;
    expect(desktop2Close.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    expect(desktopStorage.get()).toBeNull();
  });
});
