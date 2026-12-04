import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_MAX_PAIRINGS } from '../config.js';
import type { RelayDatabase } from '../db.js';
import {
  type AuthenticatedParticipant,
  deletePairingByToken,
  insertPairingIfUnderCap,
} from '../pairingRepository.js';
import { PendingCapacityError, type PendingPairingStore } from '../pendingStore.js';
import { IpRateLimiter } from '../rateLimiter.js';
import {
  extractBearerToken,
  isPlainObject,
  validateAppId,
  validateDeviceName,
  validatePairingCode,
} from '../validation.js';

export const DEFAULT_PAIRING_RATE_LIMIT_MAX_ATTEMPTS = 10;
export const DEFAULT_PAIRING_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_PAIRING_RATE_LIMIT_COOLDOWN_MS = 60_000;

export const DEFAULT_STATUS_RATE_LIMIT_MAX_ATTEMPTS = 300;
export const DEFAULT_STATUS_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_STATUS_RATE_LIMIT_COOLDOWN_MS = 60_000;

export const DEFAULT_UNPAIR_RATE_LIMIT_MAX_ATTEMPTS = 60;
export const DEFAULT_UNPAIR_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_UNPAIR_RATE_LIMIT_COOLDOWN_MS = 60_000;

export interface RateLimitConfig {
  maxAttempts?: number;
  windowMs?: number;
  cooldownMs?: number;
}

export interface RegisterPairRoutesOptions {
  db: RelayDatabase;
  pendingStore: PendingPairingStore;
  now: () => number;
  allowedAppIds?: string[] | Set<string>;
  maxPairings?: number;
  pairingRateLimit?: RateLimitConfig;
  statusRateLimit?: RateLimitConfig;
  unpairRateLimit?: RateLimitConfig;
  onPairingInvalidated?: (pairId: string) => void;
}

export function registerPairRoutes(
  server: FastifyInstance,
  options: RegisterPairRoutesOptions,
): void {
  const { db, pendingStore, now, onPairingInvalidated } = options;
  const maxPairings = options.maxPairings ?? DEFAULT_MAX_PAIRINGS;

  const allowedAppsList = options.allowedAppIds
    ? [...options.allowedAppIds].map((id) => id.trim()).filter((id) => id.length > 0)
    : [];
  const allowedAppsSet = allowedAppsList.length > 0 ? new Set(allowedAppsList) : null;

  const startLimiter = new IpRateLimiter({
    maxAttempts: options.pairingRateLimit?.maxAttempts ?? DEFAULT_PAIRING_RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: options.pairingRateLimit?.windowMs ?? DEFAULT_PAIRING_RATE_LIMIT_WINDOW_MS,
    cooldownMs: options.pairingRateLimit?.cooldownMs ?? DEFAULT_PAIRING_RATE_LIMIT_COOLDOWN_MS,
    now,
  });

  const completeLimiter = new IpRateLimiter({
    maxAttempts: options.pairingRateLimit?.maxAttempts ?? DEFAULT_PAIRING_RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: options.pairingRateLimit?.windowMs ?? DEFAULT_PAIRING_RATE_LIMIT_WINDOW_MS,
    cooldownMs: options.pairingRateLimit?.cooldownMs ?? DEFAULT_PAIRING_RATE_LIMIT_COOLDOWN_MS,
    now,
  });

  const statusLimiter = new IpRateLimiter({
    maxAttempts: options.statusRateLimit?.maxAttempts ?? DEFAULT_STATUS_RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: options.statusRateLimit?.windowMs ?? DEFAULT_STATUS_RATE_LIMIT_WINDOW_MS,
    cooldownMs: options.statusRateLimit?.cooldownMs ?? DEFAULT_STATUS_RATE_LIMIT_COOLDOWN_MS,
    now,
  });

  const unpairLimiter = new IpRateLimiter({
    maxAttempts: options.unpairRateLimit?.maxAttempts ?? DEFAULT_UNPAIR_RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: options.unpairRateLimit?.windowMs ?? DEFAULT_UNPAIR_RATE_LIMIT_WINDOW_MS,
    cooldownMs: options.unpairRateLimit?.cooldownMs ?? DEFAULT_UNPAIR_RATE_LIMIT_COOLDOWN_MS,
    now,
  });

  server.post('/pair/start', async (request, reply) => {
    const rateDecision = startLimiter.checkAndConsume(request.ip);
    if (!rateDecision.allowed) {
      return reply.code(429).header('Retry-After', String(rateDecision.retryAfterSeconds)).send({
        error: 'rate_limited',
        message: 'Too many pairing attempts, please try again later',
      });
    }

    if (!isPlainObject(request.body)) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: 'Request body must be a JSON object',
      });
    }

    const appId = validateAppId(request.body.appId);
    if (!appId) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: 'appId must be 1..64 characters matching ^[a-zA-Z0-9._-]+$',
      });
    }

    const deviceName = validateDeviceName(request.body.deviceName);
    if (!deviceName) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: 'deviceName must be a non-empty string of 1..64 characters',
      });
    }

    if (allowedAppsSet && !allowedAppsSet.has(appId)) {
      return reply.code(403).send({
        error: 'app_not_allowed',
        message: 'Application is not allowed on this relay',
      });
    }

    let pending: ReturnType<PendingPairingStore['create']>;
    try {
      pending = pendingStore.create(appId, deviceName);
    } catch (error) {
      if (error instanceof PendingCapacityError) {
        return reply.code(503).send({
          error: 'capacity_exceeded',
          message: 'Pending pairing capacity exceeded',
        });
      }
      throw error;
    }

    request.log.info({ event: 'pair_started', appId }, 'Pending pairing created');

    return reply.code(201).send({
      pairingCode: pending.pairingCode,
      pollToken: pending.pollToken,
      expiresAt: new Date(pending.expiresAt).toISOString(),
    });
  });

  server.get('/pair/status', async (request, reply) => {
    const rateDecision = statusLimiter.checkAndConsume(request.ip);
    if (!rateDecision.allowed) {
      return reply.code(429).header('Retry-After', String(rateDecision.retryAfterSeconds)).send({
        error: 'rate_limited',
        message: 'Too many status requests, please try again later',
      });
    }

    const pollToken = extractBearerToken(request.headers.authorization);
    if (!pollToken) {
      return reply.code(401).send({
        error: 'missing_token',
        message: 'Missing or invalid Authorization Bearer token',
      });
    }

    const result = pendingStore.pollByToken(pollToken);
    if (!result) {
      return reply.code(404).send({
        error: 'pairing_not_found',
        message: 'Pending pairing not found or expired',
      });
    }

    return reply.code(200).send(result);
  });

  server.post('/pair/complete', async (request, reply) => {
    const rateDecision = completeLimiter.checkAndConsume(request.ip);
    if (!rateDecision.allowed) {
      return reply.code(429).header('Retry-After', String(rateDecision.retryAfterSeconds)).send({
        error: 'rate_limited',
        message: 'Too many pairing attempts, please try again later',
      });
    }

    if (!isPlainObject(request.body)) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: 'Request body must be a JSON object',
      });
    }

    const pairingCode = validatePairingCode(request.body.pairingCode);
    if (!pairingCode) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: 'pairingCode must be a non-empty string',
      });
    }

    const mobileName = validateDeviceName(request.body.deviceName);
    if (!mobileName) {
      return reply.code(400).send({
        error: 'invalid_input',
        message: 'deviceName must be a non-empty string of 1..64 characters',
      });
    }

    const pending = pendingStore.getPendingByCode(pairingCode);
    if (!pending) {
      return reply.code(404).send({
        error: 'pairing_not_found',
        message: 'Pending pairing not found, expired, or already completed',
      });
    }

    const pairId = crypto.randomUUID();
    const desktopToken = crypto.randomBytes(32).toString('base64url');
    const mobileToken = crypto.randomBytes(32).toString('base64url');
    const timestamp = now();

    let inserted: boolean;
    try {
      inserted = insertPairingIfUnderCap(
        db,
        {
          pairId,
          appId: pending.appId,
          desktopToken,
          mobileToken,
          desktopName: pending.desktopName,
          mobileName,
          createdAt: timestamp,
          lastSeenAt: timestamp,
        },
        maxPairings,
      );
    } catch (error) {
      request.log.error(
        { err: error, event: 'pair_failed', appId: pending.appId },
        'Failed to persist pairing',
      );
      return reply.code(503).send({
        error: 'database_unavailable',
        message: 'Database unavailable',
      });
    }

    if (!inserted) {
      return reply.code(503).send({
        error: 'capacity_exceeded',
        message: 'Maximum active pairings capacity reached',
      });
    }

    pendingStore.markCompleted(pairingCode, {
      pairId,
      desktopToken,
      partnerName: mobileName,
    });

    request.log.info({ event: 'pair', pairId, appId: pending.appId }, 'Pairing completed');

    return reply.code(200).send({
      pairId,
      mobileToken,
      partnerName: pending.desktopName,
    });
  });

  server.post('/pair/unpair', async (request, reply) => {
    const rateDecision = unpairLimiter.checkAndConsume(request.ip);
    if (!rateDecision.allowed) {
      return reply.code(429).header('Retry-After', String(rateDecision.retryAfterSeconds)).send({
        error: 'rate_limited',
        message: 'Too many unpair requests, please try again later',
      });
    }

    const participantToken = extractBearerToken(request.headers.authorization);
    if (!participantToken) {
      return reply.code(401).send({
        error: 'missing_token',
        message: 'Missing or invalid Authorization Bearer token',
      });
    }

    let deleted: AuthenticatedParticipant | null;
    try {
      deleted = deletePairingByToken(db, participantToken);
    } catch (error) {
      request.log.error(
        { err: error, event: 'unpair_failed' },
        'Failed to delete pairing from database',
      );
      return reply.code(503).send({
        error: 'database_unavailable',
        message: 'Database unavailable',
      });
    }

    if (!deleted) {
      return reply.code(404).send({
        error: 'pairing_not_found',
        message: 'Active pairing not found or already unpaired',
      });
    }

    onPairingInvalidated?.(deleted.pairId);

    request.log.info(
      { event: 'unpair', pairId: deleted.pairId, appId: deleted.appId, role: deleted.role },
      'Pairing unpaired',
    );

    return reply.code(200).send({ status: 'unpaired' });
  });
}
