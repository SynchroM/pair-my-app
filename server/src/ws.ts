import type { IncomingMessage } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import type { RelayDatabase } from './db.js';
import {
  type AuthenticatedParticipant,
  findPairingByToken,
  type ParticipantRole,
  touchPairingLastSeen,
} from './pairingRepository.js';
import { IpRateLimiter } from './rateLimiter.js';
import type { RateLimitConfig } from './routes/pair.js';

export const MAX_WS_PAYLOAD_BYTES = 1024 * 1024;
export const WS_PING_INTERVAL_MS = 30_000;
export const WS_PONG_TIMEOUT_MS = 10_000;
export const LAST_SEEN_THROTTLE_MS = 60 * 60 * 1000;
export const WS_MAX_MESSAGES_PER_SECOND = 60;
export const WS_MESSAGE_RATE_WINDOW_MS = 1000;
export const PAIRING_INACTIVITY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const DEFAULT_WS_CONNECT_RATE_LIMIT_MAX_ATTEMPTS = 300;
export const DEFAULT_WS_CONNECT_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_WS_CONNECT_RATE_LIMIT_COOLDOWN_MS = 60_000;

export const WS_CLOSE_PAIRING_INVALIDATED = 4001;
export const WS_CLOSE_SESSION_REPLACED = 4002;
export const WS_CLOSE_MESSAGE_TOO_BIG = 1009;

export interface WebSocketRelayOptions {
  maxPayloadBytes?: number;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  lastSeenThrottleMs?: number;
  maxMessagesPerSecond?: number;
  messageRateWindowMs?: number;
  inactivityTtlMs?: number;
  connectRateLimit?: RateLimitConfig;
}

export interface RegisterWebSocketRelayOptions extends WebSocketRelayOptions {
  db: RelayDatabase;
  now: () => number;
  trustProxy?: FastifyServerOptions['trustProxy'];
}

export interface WebSocketRelay {
  invalidatePairing(pairId: string): void;
  getConnectedRoles(pairId: string): { desktop: boolean; mobile: boolean };
  closeAll(): Promise<void>;
}

interface ActiveClient {
  ws: WebSocket;
  pairId: string;
  role: ParticipantRole;
  pingTimer: ReturnType<typeof setInterval>;
  pongTimer: ReturnType<typeof setTimeout> | undefined;
  awaitingPong: boolean;
}

interface PairSockets {
  desktop?: ActiveClient;
  mobile?: ActiveClient;
}

interface PairRateState {
  windowStart: number;
  count: number;
}

type RelayControlMessage =
  | { type: 'peer_online' }
  | { type: 'peer_offline' }
  | { type: 'error'; code: string; message: string };

function sendControlMessage(ws: WebSocket, payload: RelayControlMessage): void {
  if (ws.readyState !== WebSocket.OPEN) {
    return;
  }

  ws.send(JSON.stringify(payload), { binary: false });
}

function clearKeepaliveTimers(client: ActiveClient): void {
  clearInterval(client.pingTimer);
  if (client.pongTimer !== undefined) {
    clearTimeout(client.pongTimer);
    client.pongTimer = undefined;
  }
  client.awaitingPong = false;
}

function normalizeIp(address: string): string {
  return address.startsWith('::ffff:') ? address.slice(7) : address;
}

function parseForwardedFor(headerValue: string | string[] | undefined): string[] {
  const raw = Array.isArray(headerValue) ? headerValue.join(',') : headerValue;
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((entry) => normalizeIp(entry.trim()))
    .filter((entry) => entry.length > 0);
}

const TRUST_PROXY_PRESETS: Record<string, string[]> = {
  loopback: ['127.0.0.1/8', '::1/128'],
  linklocal: ['169.254.0.0/16', 'fe80::/10'],
  uniquelocal: ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'],
};

function addRuleToBlockList(blockList: net.BlockList, rule: string): void {
  const preset = TRUST_PROXY_PRESETS[rule];
  if (preset) {
    for (const cidr of preset) {
      addRuleToBlockList(blockList, cidr);
    }
    return;
  }

  const slashIndex = rule.indexOf('/');
  if (slashIndex >= 0) {
    const addr = normalizeIp(rule.slice(0, slashIndex));
    const prefix = Number(rule.slice(slashIndex + 1));
    const ipVersion = net.isIP(addr);
    if (ipVersion !== 0 && Number.isInteger(prefix)) {
      blockList.addSubnet(addr, prefix, ipVersion === 6 ? 'ipv6' : 'ipv4');
    }
    return;
  }

  const normalized = normalizeIp(rule);
  const ipVersion = net.isIP(normalized);
  if (ipVersion !== 0) {
    blockList.addAddress(normalized, ipVersion === 6 ? 'ipv6' : 'ipv4');
  }
}

function createUpgradeTrustChecker(
  trustProxy: FastifyServerOptions['trustProxy'],
): ((address: string, hop: number) => boolean) | null {
  if (!trustProxy || typeof trustProxy === 'number') {
    return null;
  }
  if (trustProxy === true) {
    return () => true;
  }
  if (typeof trustProxy === 'function') {
    return trustProxy;
  }

  const rules = (Array.isArray(trustProxy) ? trustProxy : trustProxy.split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (rules.length === 0) {
    return null;
  }

  const blockList = new net.BlockList();
  for (const rule of rules) {
    addRuleToBlockList(blockList, rule);
  }

  return (address: string) => {
    const normalized = normalizeIp(address);
    const ipVersion = net.isIP(normalized);
    if (ipVersion === 0) {
      return false;
    }
    return blockList.check(normalized, ipVersion === 6 ? 'ipv6' : 'ipv4');
  };
}

function resolveUpgradeClientIp(
  request: IncomingMessage,
  trustChecker: ((address: string, hop: number) => boolean) | null,
): string {
  const remoteAddr = normalizeIp(request.socket.remoteAddress ?? 'unknown');
  if (!trustChecker) {
    return remoteAddr;
  }

  const forwarded = parseForwardedFor(request.headers['x-forwarded-for']);
  if (forwarded.length === 0) {
    return remoteAddr;
  }

  const chain = [remoteAddr, ...forwarded.reverse()];
  for (let i = 0; i < chain.length - 1; i += 1) {
    const hopAddr = chain[i];
    if (!hopAddr || !trustChecker(hopAddr, i)) {
      return hopAddr ?? remoteAddr;
    }
  }

  return chain[chain.length - 1] ?? remoteAddr;
}

export function registerWebSocketRelay(
  server: FastifyInstance,
  options: RegisterWebSocketRelayOptions,
): WebSocketRelay {
  const { db, now, trustProxy } = options;
  const trustChecker = createUpgradeTrustChecker(trustProxy);
  const maxPayloadBytes = options.maxPayloadBytes ?? MAX_WS_PAYLOAD_BYTES;
  const pingIntervalMs = options.pingIntervalMs ?? WS_PING_INTERVAL_MS;
  const pongTimeoutMs = options.pongTimeoutMs ?? WS_PONG_TIMEOUT_MS;
  const lastSeenThrottleMs = options.lastSeenThrottleMs ?? LAST_SEEN_THROTTLE_MS;
  const maxMessagesPerSecond = options.maxMessagesPerSecond ?? WS_MAX_MESSAGES_PER_SECOND;
  const messageRateWindowMs = options.messageRateWindowMs ?? WS_MESSAGE_RATE_WINDOW_MS;
  const inactivityTtlMs = options.inactivityTtlMs ?? PAIRING_INACTIVITY_TTL_MS;

  const connectRateLimiter = new IpRateLimiter({
    maxAttempts:
      options.connectRateLimit?.maxAttempts ?? DEFAULT_WS_CONNECT_RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: options.connectRateLimit?.windowMs ?? DEFAULT_WS_CONNECT_RATE_LIMIT_WINDOW_MS,
    cooldownMs: options.connectRateLimit?.cooldownMs ?? DEFAULT_WS_CONNECT_RATE_LIMIT_COOLDOWN_MS,
    now,
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: maxPayloadBytes,
  });

  const connections = new Map<string, PairSockets>();
  const pairRateLimits = new Map<string, PairRateState>();
  let closed = false;

  const getOtherRole = (role: ParticipantRole): ParticipantRole =>
    role === 'desktop' ? 'mobile' : 'desktop';

  const invalidatePairing = (pairId: string): void => {
    pairRateLimits.delete(pairId);
    const pairSockets = connections.get(pairId);
    if (!pairSockets) {
      return;
    }

    connections.delete(pairId);

    for (const activeClient of [pairSockets.desktop, pairSockets.mobile]) {
      if (!activeClient) {
        continue;
      }
      clearKeepaliveTimers(activeClient);
      if (
        activeClient.ws.readyState === WebSocket.OPEN ||
        activeClient.ws.readyState === WebSocket.CONNECTING
      ) {
        activeClient.ws.close(WS_CLOSE_PAIRING_INVALIDATED, 'pairing_invalidated');
      }
    }
  };

  const handleConnection = (ws: WebSocket, url: URL): void => {
    let participant: AuthenticatedParticipant | null = null;
    let client: ActiveClient | undefined;

    ws.on('error', (error: Error & { code?: string }) => {
      if (participant) {
        server.log.warn(
          {
            event: 'ws_error',
            pairId: participant.pairId,
            role: participant.role,
            code: error.code,
          },
          'WebSocket client error',
        );
      } else {
        server.log.warn({ event: 'ws_error', code: error.code }, 'WebSocket client error');
      }
    });

    if (closed) {
      ws.close(1001, 'server_shutdown');
      return;
    }

    const token = url.searchParams.get('token')?.trim() ?? '';
    if (!token) {
      server.log.info(
        { event: 'ws_rejected', reason: 'pairing_invalidated' },
        'WebSocket rejected: missing token',
      );
      ws.close(WS_CLOSE_PAIRING_INVALIDATED, 'pairing_invalidated');
      return;
    }

    try {
      if (!db.open) {
        ws.close(1011, 'database_unavailable');
        return;
      }
      participant = findPairingByToken(db, token);
    } catch (error) {
      server.log.error(
        { err: error, event: 'ws_auth_error' },
        'Database error during WebSocket auth',
      );
      ws.close(1011, 'database_unavailable');
      return;
    }

    if (!participant) {
      server.log.info(
        { event: 'ws_rejected', reason: 'pairing_invalidated' },
        'WebSocket rejected: unknown pairing token',
      );
      ws.close(WS_CLOSE_PAIRING_INVALIDATED, 'pairing_invalidated');
      return;
    }

    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }

    const { pairId, role, lastSeenAt } = participant;
    const timestamp = now();
    if (timestamp - lastSeenAt >= inactivityTtlMs) {
      try {
        db.prepare('DELETE FROM pairings WHERE pair_id = ?').run(pairId);
      } catch (error) {
        server.log.error(
          { err: error, event: 'ws_stale_cleanup_failed', pairId },
          'Failed to delete expired pairing',
        );
      }
      invalidatePairing(pairId);
      server.log.info(
        { event: 'ws_rejected', reason: 'pairing_invalidated', pairId },
        'WebSocket rejected: pairing expired due to inactivity',
      );
      ws.close(WS_CLOSE_PAIRING_INVALIDATED, 'pairing_invalidated');
      return;
    }

    if (timestamp - lastSeenAt >= lastSeenThrottleMs) {
      try {
        touchPairingLastSeen(db, pairId, timestamp);
      } catch (error) {
        server.log.error(
          { err: error, event: 'ws_touch_failed', pairId },
          'Failed to update pairing last_seen_at',
        );
      }
    }

    let pairSockets = connections.get(pairId);
    if (!pairSockets) {
      pairSockets = {};
      connections.set(pairId, pairSockets);
    }

    const previousClient = pairSockets[role];

    const pingTimer = setInterval(() => {
      if (!client || ws.readyState !== WebSocket.OPEN) {
        return;
      }
      if (client.awaitingPong) {
        return;
      }

      client.awaitingPong = true;
      ws.ping();
      client.pongTimer = setTimeout(() => {
        if (client?.awaitingPong && ws.readyState === WebSocket.OPEN) {
          server.log.info(
            { event: 'ws_keepalive_timeout', pairId, role },
            'Terminating stale WebSocket connection',
          );
          ws.terminate();
        }
      }, pongTimeoutMs);
    }, pingIntervalMs);

    client = {
      ws,
      pairId,
      role,
      pingTimer,
      pongTimer: undefined,
      awaitingPong: false,
    };

    // Register the new socket before closing the previous one so the old socket's close handler
    // sees it was replaced and does not remove the new entry or send a spurious peer_offline event.
    pairSockets[role] = client;

    if (previousClient) {
      clearKeepaliveTimers(previousClient);
      if (
        previousClient.ws.readyState === WebSocket.OPEN ||
        previousClient.ws.readyState === WebSocket.CONNECTING
      ) {
        previousClient.ws.close(WS_CLOSE_SESSION_REPLACED, 'session_replaced');
      }
    }

    const otherRole = getOtherRole(role);
    const peer = pairSockets[otherRole];
    if (peer && peer.ws.readyState === WebSocket.OPEN) {
      sendControlMessage(ws, { type: 'peer_online' });
      if (!previousClient) {
        sendControlMessage(peer.ws, { type: 'peer_online' });
      }
    }

    server.log.info({ event: 'ws_connected', pairId, role }, 'WebSocket client connected');

    ws.on('pong', () => {
      if (!client) {
        return;
      }
      client.awaitingPong = false;
      if (client.pongTimer !== undefined) {
        clearTimeout(client.pongTimer);
        client.pongTimer = undefined;
      }
    });

    ws.on('message', (data: RawData, isBinary: boolean) => {
      if (!isBinary) {
        // Client -> Relay text frames are reserved and ignored in v1.
        return;
      }

      const currentTime = now();
      const rateState = pairRateLimits.get(pairId);
      if (!rateState || currentTime - rateState.windowStart >= messageRateWindowMs) {
        pairRateLimits.set(pairId, { windowStart: currentTime, count: 1 });
      } else if (rateState.count >= maxMessagesPerSecond) {
        sendControlMessage(ws, {
          type: 'error',
          code: 'rate_limited',
          message: 'Message rate limit exceeded',
        });
        return;
      } else {
        rateState.count += 1;
      }

      const currentPair = connections.get(pairId);
      const currentPeer = currentPair?.[otherRole];

      if (currentPeer && currentPeer.ws.readyState === WebSocket.OPEN) {
        currentPeer.ws.send(data, { binary: true });
        return;
      }

      sendControlMessage(ws, {
        type: 'error',
        code: 'peer_offline',
        message: 'Paired peer is not connected',
      });
    });

    ws.on('close', () => {
      if (client) {
        clearKeepaliveTimers(client);
      }

      const currentPair = connections.get(pairId);
      if (!currentPair || currentPair[role] !== client) {
        return;
      }

      delete currentPair[role];
      const currentPeer = currentPair[otherRole];

      if (!currentPair.desktop && !currentPair.mobile) {
        connections.delete(pairId);
        const rateState = pairRateLimits.get(pairId);
        if (rateState && now() - rateState.windowStart >= messageRateWindowMs) {
          pairRateLimits.delete(pairId);
        }
      } else if (currentPeer && currentPeer.ws.readyState === WebSocket.OPEN) {
        sendControlMessage(currentPeer.ws, { type: 'peer_offline' });
      }

      server.log.info({ event: 'ws_disconnected', pairId, role }, 'WebSocket client disconnected');
    });
  };

  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    if (closed) {
      socket.destroy();
      return;
    }

    let url: URL;
    try {
      url = new URL(request.url ?? '/', 'http://localhost');
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const clientIp = resolveUpgradeClientIp(request, trustChecker);
    const rateDecision = connectRateLimiter.checkAndConsume(clientIp);
    if (!rateDecision.allowed) {
      const body = JSON.stringify({
        error: 'rate_limited',
        message: 'Too many WebSocket connection attempts, please try again later',
      });
      socket.write(
        `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${rateDecision.retryAfterSeconds}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      handleConnection(ws, url);
    });
  };

  server.server.on('upgrade', onUpgrade);

  return {
    invalidatePairing,

    getConnectedRoles(pairId: string): { desktop: boolean; mobile: boolean } {
      const pairSockets = connections.get(pairId);
      return {
        desktop: pairSockets?.desktop?.ws.readyState === WebSocket.OPEN,
        mobile: pairSockets?.mobile?.ws.readyState === WebSocket.OPEN,
      };
    },

    async closeAll(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      server.server.off('upgrade', onUpgrade);

      for (const pairSockets of connections.values()) {
        for (const client of [pairSockets.desktop, pairSockets.mobile]) {
          if (!client) {
            continue;
          }
          clearKeepaliveTimers(client);
          if (
            client.ws.readyState === WebSocket.OPEN ||
            client.ws.readyState === WebSocket.CONNECTING
          ) {
            client.ws.close(1001, 'server_shutdown');
          }
        }
      }
      connections.clear();
      pairRateLimits.clear();

      await new Promise<void>((resolve) => {
        wss.close(() => {
          resolve();
        });
      });
    },
  };
}
