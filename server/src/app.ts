import Fastify, {
  type FastifyError,
  type FastifyInstance,
  type FastifyServerOptions,
} from 'fastify';
import { DEFAULT_MAX_PAIRINGS, DEFAULT_MAX_PENDING_PAIRINGS } from './config.js';
import { createDatabase, isDatabaseHealthy, type RelayDatabase } from './db.js';
import { deleteStalePairings } from './pairingRepository.js';
import { PendingPairingStore } from './pendingStore.js';
import { type RateLimitConfig, registerPairRoutes } from './routes/pair.js';
import {
  PAIRING_INACTIVITY_TTL_MS,
  registerWebSocketRelay,
  type WebSocketRelay,
  type WebSocketRelayOptions,
} from './ws.js';

export const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export interface BuildAppOptions {
  db?: RelayDatabase;
  dbPath?: string;
  logger?: FastifyServerOptions['logger'];
  trustProxy?: FastifyServerOptions['trustProxy'];
  now?: () => number;
  allowedAppIds?: string[] | Set<string>;
  corsOrigins?: string[] | Set<string>;
  maxPairings?: number;
  maxPendingPairings?: number;
  pairingRateLimit?: RateLimitConfig;
  statusRateLimit?: RateLimitConfig;
  unpairRateLimit?: RateLimitConfig;
  inactivityTtlMs?: number;
  cleanupIntervalMs?: number;
  ws?: WebSocketRelayOptions;
}

export interface RelayApp {
  server: FastifyInstance;
  db: RelayDatabase;
  pendingStore: PendingPairingStore;
  wsRelay: WebSocketRelay;
  runCleanup: () => number;
  close: () => Promise<void>;
}

function sanitizeLogUrl(rawUrl: string | undefined): string | undefined {
  if (typeof rawUrl !== 'string') {
    return rawUrl;
  }

  const queryIndex = rawUrl.indexOf('?');
  return queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;
}

function buildLoggerOption(logger: FastifyServerOptions['logger']): FastifyServerOptions['logger'] {
  if (logger === false) {
    return false;
  }

  const defaultRedact = ['req.headers.authorization', 'headers.authorization'];
  const sanitizeReqSerializer = (req: {
    method: string;
    url: string;
    headers: Record<string, unknown>;
    host: string;
    ip: string;
    socket?: { remotePort?: number };
  }) => ({
    method: req.method,
    url: sanitizeLogUrl(req.url),
    version:
      typeof req.headers['accept-version'] === 'string' ? req.headers['accept-version'] : undefined,
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket ? req.socket.remotePort : undefined,
  });

  if (logger === undefined || logger === true) {
    return {
      serializers: {
        req: sanitizeReqSerializer,
      },
      redact: defaultRedact,
    };
  }

  return {
    ...logger,
    serializers: {
      ...logger.serializers,
      req: logger.serializers?.req ?? sanitizeReqSerializer,
    },
    redact: logger.redact ?? defaultRedact,
  };
}

export function buildApp(options: BuildAppOptions = {}): RelayApp {
  const ownsDb = options.db === undefined;
  const db = options.db ?? createDatabase(options.dbPath ?? './data/pairmyapp.db');
  const now = options.now ?? Date.now;
  const maxPendingPairings = options.maxPendingPairings ?? DEFAULT_MAX_PENDING_PAIRINGS;
  const maxPairings = options.maxPairings ?? DEFAULT_MAX_PAIRINGS;
  const inactivityTtlMs = options.inactivityTtlMs ?? PAIRING_INACTIVITY_TTL_MS;
  const cleanupIntervalMs = options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;

  const pendingStore = new PendingPairingStore({
    now,
    maxPending: maxPendingPairings,
  });

  const server = Fastify({
    logger: buildLoggerOption(options.logger),
    ...(options.trustProxy !== undefined ? { trustProxy: options.trustProxy } : {}),
  });

  const corsOriginsList = options.corsOrigins
    ? [...options.corsOrigins]
        .map((origin) => origin.trim().replace(/\/+$/, ''))
        .filter((origin) => origin.length > 0)
    : [];
  const allowedCorsOrigins =
    corsOriginsList.length > 0 && !corsOriginsList.includes('*') ? new Set(corsOriginsList) : null;

  const CORS_ALLOW_METHODS = 'GET, POST, OPTIONS';
  const CORS_ALLOW_HEADERS = 'Content-Type, Authorization';
  const CORS_EXPOSE_HEADERS = 'Retry-After';

  server.addHook('onRequest', async (request, reply) => {
    if (allowedCorsOrigins === null) {
      reply.header('Access-Control-Allow-Origin', '*');
      reply.header('Access-Control-Allow-Methods', CORS_ALLOW_METHODS);
      reply.header('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
      reply.header('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
    } else {
      reply.header('Vary', 'Origin');
      const originHeader = request.headers.origin;
      const origin = typeof originHeader === 'string' ? originHeader.trim() : undefined;
      if (origin && allowedCorsOrigins.has(origin)) {
        reply.header('Access-Control-Allow-Origin', origin);
        reply.header('Access-Control-Allow-Methods', CORS_ALLOW_METHODS);
        reply.header('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
        reply.header('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
      }
    }

    if (request.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  });

  server.setNotFoundHandler((request, reply) => {
    const safeUrl = sanitizeLogUrl(request.url) ?? '/';
    return reply.code(404).send({
      error: 'not_found',
      message: `Route ${request.method}:${safeUrl} not found`,
    });
  });

  server.setErrorHandler((error: FastifyError, _request, reply) => {
    const statusCode = error.statusCode ?? 500;
    if (statusCode === 400) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: error.message,
      });
    }

    if (statusCode >= 500) {
      server.log.error({ err: error }, 'Unhandled server error');
      return reply.code(statusCode).send({
        error: 'internal_error',
        message: 'Internal server error',
      });
    }

    return reply.code(statusCode).send({
      error: 'request_error',
      message: error.message,
    });
  });

  server.get('/healthz', async (_request, reply) => {
    if (!isDatabaseHealthy(db)) {
      return reply.code(503).send({
        status: 'error',
        message: 'Database unavailable',
      });
    }

    return reply.code(200).send({ status: 'ok' });
  });

  const wsRelay = registerWebSocketRelay(server, {
    db,
    now,
    inactivityTtlMs,
    trustProxy: options.trustProxy,
    ...options.ws,
  });
  registerPairRoutes(server, {
    db,
    pendingStore,
    now,
    allowedAppIds: options.allowedAppIds,
    maxPairings,
    pairingRateLimit: options.pairingRateLimit,
    statusRateLimit: options.statusRateLimit,
    unpairRateLimit: options.unpairRateLimit,
    onPairingInvalidated: (pairId) => {
      wsRelay.invalidatePairing(pairId);
    },
  });

  const runCleanup = (): number => {
    pendingStore.pruneExpired();

    if (!db.open) {
      return 0;
    }

    try {
      const cutoff = now() - inactivityTtlMs;
      const deletedIds = deleteStalePairings(db, cutoff);
      for (const pairId of deletedIds) {
        wsRelay.invalidatePairing(pairId);
      }

      if (deletedIds.length > 0) {
        server.log.info(
          { event: 'cleanup', deletedCount: deletedIds.length },
          'Deleted stale inactive pairings',
        );
      }

      return deletedIds.length;
    } catch (error) {
      server.log.error(
        { err: error, event: 'cleanup_failed' },
        'Failed to clean up stale pairings',
      );
      return 0;
    }
  };

  runCleanup();

  let cleanupTimer: ReturnType<typeof setInterval> | undefined;
  if (cleanupIntervalMs > 0) {
    cleanupTimer = setInterval(runCleanup, cleanupIntervalMs);
    cleanupTimer.unref();
  }

  const stopCleanupTimer = (): void => {
    if (cleanupTimer !== undefined) {
      clearInterval(cleanupTimer);
      cleanupTimer = undefined;
    }
  };

  server.addHook('onClose', async () => {
    stopCleanupTimer();
    await wsRelay.closeAll();
    if (ownsDb && db.open) {
      db.close();
    }
  });

  return {
    server,
    db,
    pendingStore,
    wsRelay,
    runCleanup,
    close: async () => {
      stopCleanupTimer();
      await wsRelay.closeAll();
      await server.close();
      if (ownsDb && db.open) {
        db.close();
      }
    },
  };
}
