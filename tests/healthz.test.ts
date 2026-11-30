import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp, createDatabase, type RelayApp, type RelayDatabase } from '@pairmyapp/server';
import { afterEach, describe, expect, it } from '@rstest/core';

describe('GET /healthz', () => {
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

  it('returns 200 with { status: "ok" } when SQLite is available', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-healthz-'));
    const dbPath = path.join(tempDir, 'relay.db');
    db = createDatabase(dbPath);
    app = buildApp({ db, logger: false });

    const address = await app.server.listen({ host: '127.0.0.1', port: 0 });
    const response = await fetch(`${address}/healthz`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ok' });
  });

  it('returns 503 when the SQLite database is closed', async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-healthz-'));
    const dbPath = path.join(tempDir, 'relay.db');
    db = createDatabase(dbPath);
    app = buildApp({ db, logger: false });

    const address = await app.server.listen({ host: '127.0.0.1', port: 0 });
    db.close();

    const response = await fetch(`${address}/healthz`);

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      status: 'error',
      message: 'Database unavailable',
    });
  });
});
