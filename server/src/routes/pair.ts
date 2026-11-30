import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { RelayDatabase } from '../db.js';
import { insertPairing } from '../pairingRepository.js';
import type { PendingPairingStore } from '../pendingStore.js';
import {
  extractBearerToken,
  isPlainObject,
  validateAppId,
  validateDeviceName,
  validatePairingCode,
} from '../validation.js';

export interface RegisterPairRoutesOptions {
  db: RelayDatabase;
  pendingStore: PendingPairingStore;
  now: () => number;
}

export function registerPairRoutes(
  server: FastifyInstance,
  options: RegisterPairRoutesOptions,
): void {
  const { db, pendingStore, now } = options;

  server.post('/pair/start', async (request, reply) => {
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

    const pending = pendingStore.create(appId, deviceName);

    request.log.info({ event: 'pair_started', appId }, 'Pending pairing created');

    return reply.code(201).send({
      pairingCode: pending.pairingCode,
      pollToken: pending.pollToken,
      expiresAt: new Date(pending.expiresAt).toISOString(),
    });
  });

  server.get('/pair/status', async (request, reply) => {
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

    try {
      insertPairing(db, {
        pairId,
        appId: pending.appId,
        desktopToken,
        mobileToken,
        desktopName: pending.desktopName,
        mobileName,
        createdAt: timestamp,
        lastSeenAt: timestamp,
      });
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
}
