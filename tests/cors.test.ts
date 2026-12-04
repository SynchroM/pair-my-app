import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildApp,
  createDatabase,
  loadConfig,
  type RelayApp,
  type RelayDatabase,
} from '@pairmyapp/server';
import { afterEach, describe, expect, it } from '@rstest/core';

describe('Relay HTTP CORS & OPTIONS Preflight', () => {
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

  function setupRelay(options: Parameters<typeof buildApp>[0] = {}): RelayApp {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-cors-'));
    db = createDatabase(path.join(tempDir, 'relay.db'));
    app = buildApp({ db, logger: false, ...options });
    return app;
  }

  it('defaults to Access-Control-Allow-Origin: * and handles OPTIONS preflight without consuming rate limits', async () => {
    const relayApp = setupRelay({
      pairingRateLimit: { maxAttempts: 2, windowMs: 60_000, cooldownMs: 60_000 },
    });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const preflight = await fetch(`${address}/pair/start`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, Authorization',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, POST, OPTIONS');
    expect(preflight.headers.get('access-control-allow-headers')).toBe(
      'Content-Type, Authorization',
    );
    expect(preflight.headers.get('access-control-expose-headers')).toBe('Retry-After');

    // Second OPTIONS preflight must still leave the 2-attempt pairing rate limit intact.
    const secondPreflight = await fetch(`${address}/pair/start`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5174' },
    });
    expect(secondPreflight.status).toBe(204);

    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${address}/pair/start`, {
        method: 'POST',
        headers: {
          Origin: 'http://localhost:5173',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ appId: 'com.example.cors', deviceName: `Desktop ${i}` }),
      });
      expect(res.status).toBe(201);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(res.headers.get('access-control-expose-headers')).toBe('Retry-After');
    }

    // 3rd attempt triggers 429 and keeps CORS + Retry-After headers.
    const limited = await fetch(`${address}/pair/start`, {
      method: 'POST',
      headers: {
        Origin: 'http://localhost:5173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ appId: 'com.example.cors', deviceName: 'Desktop 3' }),
    });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('access-control-allow-origin')).toBe('*');
    expect(limited.headers.get('access-control-expose-headers')).toBe('Retry-After');
    expect(limited.headers.get('retry-after')).toBeTruthy();
  });

  it('enforces configured CORS_ORIGINS allowlist and echoes allowed Origin with Vary: Origin', async () => {
    const config = loadConfig({
      CORS_ORIGINS: ' http://localhost:5173/ , https://mobile.example.com ',
    });
    expect(config.corsOrigins).toEqual(['http://localhost:5173', 'https://mobile.example.com']);

    const relayApp = setupRelay({ corsOrigins: config.corsOrigins });
    const address = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    const allowedPreflight = await fetch(`${address}/pair/complete`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://mobile.example.com',
        'Access-Control-Request-Method': 'POST',
      },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get('access-control-allow-origin')).toBe(
      'https://mobile.example.com',
    );
    expect(allowedPreflight.headers.get('vary')).toBe('Origin');
    expect(allowedPreflight.headers.get('access-control-allow-methods')).toBe('GET, POST, OPTIONS');
    expect(allowedPreflight.headers.get('access-control-allow-headers')).toBe(
      'Content-Type, Authorization',
    );
    expect(allowedPreflight.headers.get('access-control-expose-headers')).toBe('Retry-After');

    const allowedHealth = await fetch(`${address}/healthz`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(allowedHealth.status).toBe(200);
    expect(allowedHealth.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    expect(allowedHealth.headers.get('vary')).toBe('Origin');

    const disallowedPreflight = await fetch(`${address}/pair/start`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(disallowedPreflight.status).toBe(204);
    expect(disallowedPreflight.headers.get('access-control-allow-origin')).toBeNull();
    expect(disallowedPreflight.headers.get('vary')).toBe('Origin');

    const disallowedHealth = await fetch(`${address}/healthz`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(disallowedHealth.status).toBe(200);
    expect(disallowedHealth.headers.get('access-control-allow-origin')).toBeNull();
    expect(disallowedHealth.headers.get('vary')).toBe('Origin');
  });

  it('treats empty or wildcard CORS_ORIGINS as *', () => {
    expect(loadConfig({}).corsOrigins).toBeUndefined();
    expect(loadConfig({ CORS_ORIGINS: '' }).corsOrigins).toBeUndefined();
    expect(loadConfig({ CORS_ORIGINS: '   ' }).corsOrigins).toBeUndefined();
    expect(loadConfig({ CORS_ORIGINS: '*' }).corsOrigins).toBeUndefined();
    expect(loadConfig({ CORS_ORIGINS: 'http://localhost:5173, *' }).corsOrigins).toBeUndefined();
  });
});
