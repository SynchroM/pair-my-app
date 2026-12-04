import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  completePairing,
  connect,
  createRelayConnection,
  type RelayConnection,
  RelayControlError,
  startPairing,
  type WebSocketLike,
  type WebSocketLikeConstructor,
  WS_CLOSE_MESSAGE_TOO_BIG,
  WS_CLOSE_PAIRING_INVALIDATED,
  WS_CLOSE_SESSION_REPLACED,
} from '@pairmyapp/sdk';
import {
  buildApp,
  createDatabase,
  LAST_SEEN_THROTTLE_MS,
  MAX_WS_PAYLOAD_BYTES,
  type RelayApp,
  type RelayDatabase,
} from '@pairmyapp/server';
import { afterEach, describe, expect, it } from '@rstest/core';

interface DbPairingRow {
  pair_id: string;
  last_seen_at: number;
}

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

describe('Real-Time WebSocket Relay & SDK E2E', () => {
  let tempDir: string | undefined;
  let app: RelayApp | undefined;
  let db: RelayDatabase | undefined;
  const openConnections: RelayConnection[] = [];

  afterEach(async () => {
    while (openConnections.length > 0) {
      const conn = openConnections.pop();
      conn?.close();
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
      logChunks?: string[];
      ws?: {
        maxPayloadBytes?: number;
        pingIntervalMs?: number;
        pongTimeoutMs?: number;
        lastSeenThrottleMs?: number;
      };
    } = {},
  ): { db: RelayDatabase; app: RelayApp } {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-relay-'));
    const dbPath = path.join(tempDir, 'relay.db');
    db = createDatabase(dbPath);
    const logChunks = options.logChunks;

    app = buildApp({
      db,
      now: options.now,
      ws: options.ws,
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

  async function createPairedTokens(address: string): Promise<{
    pairId: string;
    desktopToken: string;
    mobileToken: string;
  }> {
    const session = await startPairing({
      relayUrl: address,
      appId: 'com.example.relay',
      deviceName: 'Desktop Client',
    });

    const mobile = await completePairing({
      relayUrl: address,
      pairingCode: session.pairingCode,
      deviceName: 'Mobile Client',
    });

    const desktop = await session.waitForPairing({ pollIntervalMs: 10 });
    return {
      pairId: desktop.pairId,
      desktopToken: desktop.desktopToken,
      mobileToken: mobile.token,
    };
  }

  it('forwards bidirectional string and Uint8Array messages between paired Desktop and Mobile SDK clients without logging secrets or payloads', async () => {
    const logChunks: string[] = [];
    const { app: relayApp } = setupRelay({ logChunks });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const { desktopToken, mobileToken } = await createPairedTokens(address);

    const desktopReceived: Uint8Array[] = [];
    const mobileReceived: Uint8Array[] = [];

    const desktop = connect({
      relayUrl: address,
      token: desktopToken,
      onMessage: (data) => desktopReceived.push(data),
    });
    openConnections.push(desktop);

    await waitForCondition(() => desktop.isConnected);
    expect(desktop.isPeerOnline).toBe(false);

    const desktopPeerOnlinePromise = waitForEvent<void>((resolve) =>
      desktop.once('peerOnline', () => resolve()),
    );

    const mobile = connect({
      relayUrl: address,
      token: mobileToken,
      onMessage: (data) => mobileReceived.push(data),
    });
    openConnections.push(mobile);

    const mobilePeerOnlinePromise = waitForEvent<void>((resolve) =>
      mobile.once('peerOnline', () => resolve()),
    );

    await Promise.all([desktopPeerOnlinePromise, mobilePeerOnlinePromise]);
    expect(desktop.isPeerOnline).toBe(true);
    expect(mobile.isPeerOnline).toBe(true);

    // Desktop -> Mobile string (UTF-8 encoded as binary frame)
    const secretText = 'hello-mobile-secret-payload-🚀';
    desktop.send(secretText);
    await waitForCondition(() => mobileReceived.length === 1);
    expect(new TextDecoder().decode(mobileReceived[0])).toBe(secretText);

    // Mobile -> Desktop arbitrary binary Uint8Array
    const binaryPayload = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff]);
    mobile.send(binaryPayload);
    await waitForCondition(() => desktopReceived.length === 1);
    expect(desktopReceived[0]).toEqual(binaryPayload);

    // Desktop -> Mobile binary Uint8Array and Mobile -> Desktop string
    const desktopBinary = new Uint8Array([10, 20, 30, 40]);
    desktop.send(desktopBinary);
    mobile.send('ack-from-mobile');

    await waitForCondition(() => mobileReceived.length === 2 && desktopReceived.length === 2);
    expect(mobileReceived[1]).toEqual(desktopBinary);
    expect(new TextDecoder().decode(desktopReceived[1])).toBe('ack-from-mobile');

    // Relay logs must never contain participant tokens or message payloads
    const combinedLogs = logChunks.join('');
    expect(combinedLogs).not.toContain(desktopToken);
    expect(combinedLogs).not.toContain(mobileToken);
    expect(combinedLogs).not.toContain(secretText);
    expect(combinedLogs).not.toContain('ack-from-mobile');
  });

  it('emits peer_online / peer_offline and returns peer_offline error without queuing dropped messages', async () => {
    const { app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const { desktopToken, mobileToken } = await createPairedTokens(address);

    const desktop = connect({ relayUrl: address, token: desktopToken });
    const mobile = connect({ relayUrl: address, token: mobileToken });
    openConnections.push(desktop, mobile);

    await waitForCondition(() => desktop.isPeerOnline && mobile.isPeerOnline);

    // Mobile disconnects -> Desktop receives peer_offline
    const peerOfflinePromise = waitForEvent<void>((resolve) =>
      desktop.once('peerOffline', () => resolve()),
    );
    mobile.close();
    await peerOfflinePromise;
    expect(desktop.isPeerOnline).toBe(false);

    // Desktop sends while Mobile is offline -> Relay replies with error: peer_offline
    const errors: Array<RelayControlError | Error> = [];
    desktop.on('error', (err) => errors.push(err));

    desktop.send('dropped-string-message');
    desktop.send(new Uint8Array([1, 2, 3]));

    await waitForCondition(() => errors.length === 2);
    expect(errors[0]).toBeInstanceOf(RelayControlError);
    expect((errors[0] as RelayControlError).code).toBe('peer_offline');
    expect(errors[1]).toBeInstanceOf(RelayControlError);
    expect((errors[1] as RelayControlError).code).toBe('peer_offline');

    // Mobile reconnects -> both see peer_online, and dropped messages are NOT delivered
    const reconnectedMessages: Uint8Array[] = [];
    const desktopOnlineAgain = waitForEvent<void>((resolve) =>
      desktop.once('peerOnline', () => resolve()),
    );
    const mobile2 = connect({
      relayUrl: address,
      token: mobileToken,
      onMessage: (data) => reconnectedMessages.push(data),
    });
    openConnections.push(mobile2);

    await Promise.all([desktopOnlineAgain, waitForCondition(() => mobile2.isPeerOnline)]);

    // Send a fresh message to prove delivery works after reconnect while old messages stayed dropped
    desktop.send('fresh-after-reconnect');
    await waitForCondition(() => reconnectedMessages.length === 1);
    expect(new TextDecoder().decode(reconnectedMessages[0])).toBe('fresh-after-reconnect');
  });

  it('closes invalid/missing tokens with 4001 and stops reconnecting', async () => {
    const { app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    let reconnectingCount = 0;
    let invalidatedCount = 0;

    const invalidClient = connect({
      relayUrl: address,
      token: 'non-existent-participant-token',
      reconnectInitialDelayMs: 20,
      reconnectJitter: 0,
      onReconnecting: () => {
        reconnectingCount += 1;
      },
      onInvalidated: () => {
        invalidatedCount += 1;
      },
    });
    openConnections.push(invalidClient);

    const closeEvent = await waitForEvent<{
      code: number;
      reason: string;
      wasClean: boolean;
      willReconnect: boolean;
    }>((resolve) => invalidClient.once('close', resolve));

    expect(closeEvent.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    expect(closeEvent.reason).toBe('pairing_invalidated');
    expect(closeEvent.willReconnect).toBe(false);
    expect(invalidatedCount).toBe(1);
    expect(invalidClient.state).toBe('closed');

    // Wait briefly to confirm no reconnect attempt occurs
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(reconnectingCount).toBe(0);

    // Missing token query param directly on /ws also closes with 4001
    const wsUrl = `${address.replace(/^http/, 'ws')}/ws`;
    const rawWs = new globalThis.WebSocket(wsUrl);
    const rawCloseCode = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for 4001 close')), 2000);
      rawWs.addEventListener('close', (ev) => {
        clearTimeout(timer);
        resolve(ev.code);
      });
    });
    expect(rawCloseCode).toBe(WS_CLOSE_PAIRING_INVALIDATED);
  });

  it('replaces duplicate active socket for same (pairId, role) with 4002 and keeps peer online', async () => {
    const { app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const { desktopToken, mobileToken } = await createPairedTokens(address);

    const desktop1 = connect({
      relayUrl: address,
      token: desktopToken,
      reconnectInitialDelayMs: 20,
      reconnectJitter: 0,
    });
    const mobile = connect({ relayUrl: address, token: mobileToken });
    openConnections.push(desktop1, mobile);

    await waitForCondition(() => desktop1.isPeerOnline && mobile.isPeerOnline);

    let mobileOfflineCount = 0;
    mobile.on('peerOffline', () => {
      mobileOfflineCount += 1;
    });

    let desktop1Reconnecting = 0;
    let desktop1Replaced = 0;
    desktop1.on('reconnecting', () => {
      desktop1Reconnecting += 1;
    });
    desktop1.on('replaced', () => {
      desktop1Replaced += 1;
    });

    const desktop1ClosePromise = waitForEvent<{
      code: number;
      reason: string;
      willReconnect: boolean;
    }>((resolve) => desktop1.once('close', resolve));

    const desktop2 = connect({ relayUrl: address, token: desktopToken });
    openConnections.push(desktop2);

    const desktop1Close = await desktop1ClosePromise;
    expect(desktop1Close.code).toBe(WS_CLOSE_SESSION_REPLACED);
    expect(desktop1Close.reason).toBe('session_replaced');
    expect(desktop1Close.willReconnect).toBe(false);
    expect(desktop1Replaced).toBe(1);
    expect(desktop1.state).toBe('closed');

    await waitForCondition(() => desktop2.isConnected && desktop2.isPeerOnline);
    expect(mobileOfflineCount).toBe(0);

    // Wait briefly to confirm replaced socket does not auto-reconnect and steal the session back
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(desktop1Reconnecting).toBe(0);
    expect(desktop2.isConnected).toBe(true);

    const mobileReceived: Uint8Array[] = [];
    mobile.on('message', (data) => mobileReceived.push(data));
    desktop2.send('from-replacement-socket');
    await waitForCondition(() => mobileReceived.length === 1);
    expect(new TextDecoder().decode(mobileReceived[0])).toBe('from-replacement-socket');
  });

  it('allows 1 MB binary frames and closes frames > 1 MB with 1009', async () => {
    const { app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const { desktopToken, mobileToken } = await createPairedTokens(address);

    const desktop = connect({
      relayUrl: address,
      token: desktopToken,
      reconnect: false,
    });
    const mobile = connect({
      relayUrl: address,
      token: mobileToken,
      reconnect: false,
    });
    openConnections.push(desktop, mobile);

    await waitForCondition(() => desktop.isPeerOnline && mobile.isPeerOnline);

    // Exactly 1 MB succeeds
    const mobileMessages: Uint8Array[] = [];
    mobile.on('message', (data) => mobileMessages.push(data));

    const exactLimitPayload = new Uint8Array(MAX_WS_PAYLOAD_BYTES);
    exactLimitPayload[0] = 0xab;
    exactLimitPayload[exactLimitPayload.length - 1] = 0xcd;
    desktop.send(exactLimitPayload);

    await waitForCondition(() => mobileMessages.length === 1);
    expect(mobileMessages[0]?.byteLength).toBe(MAX_WS_PAYLOAD_BYTES);
    expect(mobileMessages[0]?.[0]).toBe(0xab);
    expect(mobileMessages[0]?.[MAX_WS_PAYLOAD_BYTES - 1]).toBe(0xcd);

    // 1 MB + 1 byte closes sender with 1009 and is not forwarded
    const desktopClosePromise = waitForEvent<{ code: number }>((resolve) =>
      desktop.once('close', resolve),
    );
    const mobileOfflinePromise = waitForEvent<void>((resolve) =>
      mobile.once('peerOffline', () => resolve()),
    );

    const oversizedPayload = new Uint8Array(MAX_WS_PAYLOAD_BYTES + 1);
    desktop.send(oversizedPayload);

    const [desktopClose] = await Promise.all([desktopClosePromise, mobileOfflinePromise]);
    expect(desktopClose.code).toBe(WS_CLOSE_MESSAGE_TOO_BIG);
    expect(mobileMessages).toHaveLength(1);
  });

  it('ignores client-sent text frames, throttles last_seen_at updates, and terminates unresponsive sockets via ping/pong keepalive', async () => {
    let currentTime = 1_700_000_000_000;
    const { db: relayDb, app: relayApp } = setupRelay({
      now: () => currentTime,
      ws: {
        pingIntervalMs: 40,
        pongTimeoutMs: 30,
      },
    });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const { pairId, desktopToken, mobileToken } = await createPairedTokens(address);

    const getLastSeenAt = (): number => {
      const row = relayDb
        .prepare('SELECT pair_id, last_seen_at FROM pairings WHERE pair_id = ?')
        .get(pairId) as DbPairingRow;
      return row.last_seen_at;
    };

    expect(getLastSeenAt()).toBe(1_700_000_000_000);

    // Connect Mobile with standard WebSocket (auto-responds to pings)
    const mobile = connect({ relayUrl: address, token: mobileToken, reconnect: false });
    openConnections.push(mobile);
    await waitForCondition(() => mobile.isConnected);

    const mobileReceived: Uint8Array[] = [];
    mobile.on('message', (data) => mobileReceived.push(data));

    // Raw WebSocket client sends a text frame -> ignored and never forwarded to peer
    const rawDesktop = new globalThis.WebSocket(
      `${address.replace(/^http/, 'ws')}/ws?token=${encodeURIComponent(desktopToken)}`,
    );
    await new Promise<void>((resolve) => {
      rawDesktop.addEventListener('open', () => resolve(), { once: true });
    });
    rawDesktop.send('{"type":"peer_offline"}');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(mobileReceived).toHaveLength(0);
    expect(mobile.isPeerOnline).toBe(true);
    rawDesktop.close();
    await waitForCondition(() => !mobile.isPeerOnline);

    // Throttled last_seen_at: advance 10 minutes (< 1 hour throttle) -> unchanged
    currentTime += 10 * 60 * 1000;
    const d1 = connect({ relayUrl: address, token: desktopToken, reconnect: false });
    openConnections.push(d1);
    await waitForCondition(() => d1.isConnected);
    expect(getLastSeenAt()).toBe(1_700_000_000_000);
    d1.close();

    // Advance past 1 hour throttle -> last_seen_at updates on connect
    currentTime += LAST_SEEN_THROTTLE_MS;
    const d2 = connect({ relayUrl: address, token: desktopToken, reconnect: false });
    openConnections.push(d2);
    await waitForCondition(() => d2.isConnected);
    expect(getLastSeenAt()).toBe(currentTime);
    d2.close();

    // Keepalive termination: raw TCP WebSocket handshake that never answers ping frames
    const parsedUrl = new URL(address);
    const tcpSocket = net.connect(Number(parsedUrl.port), '127.0.0.1');
    const wsKey = crypto.randomBytes(16).toString('base64');
    await new Promise<void>((resolve, reject) => {
      tcpSocket.once('error', reject);
      tcpSocket.once('connect', () => {
        tcpSocket.write(
          `GET /ws?token=${encodeURIComponent(desktopToken)} HTTP/1.1\r\n` +
            `Host: ${parsedUrl.host}\r\n` +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            `Sec-WebSocket-Key: ${wsKey}\r\n` +
            'Sec-WebSocket-Version: 13\r\n\r\n',
        );
      });
      tcpSocket.once('data', () => resolve());
    });

    await waitForCondition(() => mobile.isPeerOnline);

    // Server sends ping after 40ms and terminates after 30ms with no pong -> mobile gets peer_offline
    const closedPromise = new Promise<void>((resolve) => {
      tcpSocket.once('close', () => resolve());
      tcpSocket.once('end', () => resolve());
    });
    await Promise.all([closedPromise, waitForCondition(() => !mobile.isPeerOnline)]);
    tcpSocket.destroy();
  });

  it('SDK reconnects with exponential backoff and surfaces rate_limited control errors', async () => {
    const { app: relayApp } = setupRelay();
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const parsed = new URL(address);
    const port = Number(parsed.port);
    const { desktopToken } = await createPairedTokens(address);

    // Test rate_limited control frame handling with a mock WebSocket
    let mockSocketInstance:
      | {
          dispatchMessage: (data: string | Uint8Array) => void;
          dispatchClose: (code: number, reason?: string) => void;
        }
      | undefined;

    class MockWebSocket implements WebSocketLike {
      readonly readyState = 1;
      binaryType: 'blob' | 'arraybuffer' = 'arraybuffer';
      private readonly map = new Map<string, Set<(ev: never) => void>>();

      constructor(_url: string) {
        mockSocketInstance = {
          dispatchMessage: (data) => {
            this.emit('message', { data });
          },
          dispatchClose: (code, reason = '') => {
            this.emit('close', { code, reason, wasClean: true });
          },
        };
        queueMicrotask(() => this.emit('open', {}));
      }

      send(): void {}
      close(): void {}

      addEventListener(type: string, listener: (ev: never) => void): void {
        let set = this.map.get(type);
        if (!set) {
          set = new Set();
          this.map.set(type, set);
        }
        set.add(listener);
      }

      removeEventListener(type: string, listener: (ev: never) => void): void {
        this.map.get(type)?.delete(listener);
      }

      private emit(type: string, ev: unknown): void {
        for (const listener of this.map.get(type) ?? []) {
          (listener as (arg: unknown) => void)(ev);
        }
      }
    }

    const rateErrors: RelayControlError[] = [];
    const mockConn = createRelayConnection({
      relayUrl: address,
      token: desktopToken,
      WebSocket: MockWebSocket as unknown as WebSocketLikeConstructor,
      onError: (err) => {
        if (err instanceof RelayControlError) {
          rateErrors.push(err);
        }
      },
    });
    openConnections.push(mockConn);
    mockConn.connect();

    await waitForCondition(() => mockConn.isConnected);
    mockSocketInstance?.dispatchMessage(
      JSON.stringify({
        type: 'error',
        code: 'rate_limited',
        message: 'Message rate limit exceeded',
      }),
    );
    expect(rateErrors).toHaveLength(1);
    expect(rateErrors[0]?.code).toBe('rate_limited');
    mockConn.close();

    // Test real server disconnect + SDK exponential backoff reconnect
    const reconnectAttempts: Array<{ attempt: number; delayMs: number }> = [];
    const client = connect({
      relayUrl: address,
      token: desktopToken,
      reconnectInitialDelayMs: 30,
      reconnectMaxDelayMs: 120,
      reconnectBackoffFactor: 2,
      reconnectJitter: 0,
      onReconnecting: (info) => reconnectAttempts.push(info),
    });
    openConnections.push(client);

    await waitForCondition(() => client.isConnected);

    // Shut down the relay server while keeping the SQLite DB file on disk
    await relayApp.close();
    app = undefined;

    // Client disconnects and schedules reconnects with exponential backoff (30ms, 60ms, ...)
    await waitForCondition(() => reconnectAttempts.length >= 2);
    expect(reconnectAttempts[0]).toEqual({ attempt: 1, delayMs: 30 });
    expect(reconnectAttempts[1]).toEqual({ attempt: 2, delayMs: 60 });

    // Bring a new relay server up on the same port and SQLite DB -> client reconnects automatically
    const dbPath = path.join(tempDir as string, 'relay.db');
    db = createDatabase(dbPath);
    app = buildApp({ db, logger: false });
    await app.server.listen({ host: '127.0.0.1', port });

    await waitForCondition(() => client.isConnected);
    expect(client.state).toBe('open');
  });

  it('strips ?token= query strings from HTTP request logs and handles SDK close() during onClose/onReconnecting and Blob/subarray payloads', async () => {
    const logChunks: string[] = [];
    const { app: relayApp } = setupRelay({ logChunks });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });
    const { desktopToken, mobileToken } = await createPairedTokens(address);

    // Non-upgrade HTTP GET to /ws?token=... must not leak the token in Fastify request logs
    const httpRes = await fetch(`${address}/ws?token=${encodeURIComponent(desktopToken)}`);
    expect(httpRes.status).toBe(404);
    expect(logChunks.join('')).not.toContain(desktopToken);
    expect(logChunks.join('')).not.toContain('token=');

    // Calling close() inside onClose must leave state === 'closed' and emit no reconnecting event
    let closeHandlerReconnecting = 0;
    let closeEventCount = 0;
    const closeInOnCloseClient = connect({
      relayUrl: address,
      token: desktopToken,
      reconnectInitialDelayMs: 20,
      reconnectJitter: 0,
      onClose: () => {
        closeEventCount += 1;
        closeInOnCloseClient.close();
      },
      onReconnecting: () => {
        closeHandlerReconnecting += 1;
      },
    });
    openConnections.push(closeInOnCloseClient);

    const mobile = connect({ relayUrl: address, token: mobileToken, reconnect: false });
    openConnections.push(mobile);
    await waitForCondition(() => closeInOnCloseClient.isPeerOnline && mobile.isPeerOnline);

    // Trigger non-terminal server close (restart) while closeInOnCloseClient closes in onClose
    await relayApp.close();
    app = undefined;

    await waitForCondition(() => closeEventCount === 1);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(closeInOnCloseClient.state).toBe('closed');
    expect(closeHandlerReconnecting).toBe(0);

    // Calling close() inside onReconnecting must leave state === 'closed' and not reconnect
    const dbPath = path.join(tempDir as string, 'relay.db');
    db = createDatabase(dbPath);
    app = buildApp({ db, logger: false });
    const restartedAddress = await app.server.listen({ host: '127.0.0.1', port: 0 });

    let reconnectCalls = 0;
    let openedAfterReconnect = false;
    const closeInOnReconnectingClient = connect({
      relayUrl: restartedAddress,
      token: desktopToken,
      reconnectInitialDelayMs: 20,
      reconnectJitter: 0,
      onReconnecting: () => {
        reconnectCalls += 1;
        closeInOnReconnectingClient.close();
      },
    });
    openConnections.push(closeInOnReconnectingClient);
    await waitForCondition(() => closeInOnReconnectingClient.isConnected);

    closeInOnReconnectingClient.on('open', () => {
      openedAfterReconnect = true;
    });

    await app.close();
    app = undefined;

    await waitForCondition(() => reconnectCalls === 1);
    expect(closeInOnReconnectingClient.state).toBe('closed');

    const parsedPort = Number(new URL(restartedAddress).port);
    db = createDatabase(dbPath);
    app = buildApp({ db, logger: false });
    await app.server.listen({ host: '127.0.0.1', port: parsedPort });

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(openedAfterReconnect).toBe(false);
    expect(closeInOnReconnectingClient.state).toBe('closed');

    // send() throws when disconnected; subarray Uint8Array & Blob payloads decode accurately
    expect(() => closeInOnReconnectingClient.send('offline')).toThrow(
      'Cannot send message: WebSocket is not connected',
    );

    const desktopSub = connect({
      relayUrl: restartedAddress,
      token: desktopToken,
      reconnect: false,
    });
    const mobileSub = connect({ relayUrl: restartedAddress, token: mobileToken, reconnect: false });
    openConnections.push(desktopSub, mobileSub);
    await waitForCondition(() => desktopSub.isPeerOnline && mobileSub.isPeerOnline);

    const subReceived: Uint8Array[] = [];
    mobileSub.on('message', (data) => subReceived.push(data));
    const backingBuffer = new Uint8Array([99, 1, 2, 3, 88]);
    desktopSub.send(backingBuffer.subarray(1, 4));
    await waitForCondition(() => subReceived.length === 1);
    expect(subReceived[0]).toEqual(new Uint8Array([1, 2, 3]));

    // Verify Blob message handling via WebSocketLike mock
    let dispatchBlob: ((blob: Blob) => void) | undefined;
    class BlobMockWs implements WebSocketLike {
      readonly readyState = 1;
      binaryType: 'blob' | 'arraybuffer' = 'blob';
      private readonly map = new Map<string, Set<(ev: never) => void>>();

      constructor(_url: string) {
        dispatchBlob = (blob) => {
          for (const listener of this.map.get('message') ?? []) {
            (listener as (ev: unknown) => void)({ data: blob });
          }
        };
        queueMicrotask(() => {
          for (const listener of this.map.get('open') ?? []) {
            (listener as (ev: unknown) => void)({});
          }
        });
      }

      send(): void {}
      close(): void {}
      addEventListener(type: string, listener: (ev: never) => void): void {
        let set = this.map.get(type);
        if (!set) {
          set = new Set();
          this.map.set(type, set);
        }
        set.add(listener);
      }
      removeEventListener(type: string, listener: (ev: never) => void): void {
        this.map.get(type)?.delete(listener);
      }
    }

    const blobReceived: Uint8Array[] = [];
    const blobConn = createRelayConnection({
      relayUrl: restartedAddress,
      token: desktopToken,
      WebSocket: BlobMockWs as unknown as WebSocketLikeConstructor,
      onMessage: (data) => blobReceived.push(data),
    });
    openConnections.push(blobConn);
    blobConn.connect();
    await waitForCondition(() => blobConn.isConnected);
    dispatchBlob?.(new Blob([new Uint8Array([7, 8, 9])]));
    await waitForCondition(() => blobReceived.length === 1);
    expect(blobReceived[0]).toEqual(new Uint8Array([7, 8, 9]));
  });
});
