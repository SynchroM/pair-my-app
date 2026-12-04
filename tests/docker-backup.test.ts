import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  completePairing,
  connect,
  type RelayConnection,
  startPairing,
  unpair,
  WS_CLOSE_PAIRING_INVALIDATED,
} from '@pairmyapp/sdk';
import { afterAll, afterEach, describe, expect, it } from '@rstest/core';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const TEST_IMAGE = 'pairmyapp-relay:test';

function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 20,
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
  timeoutMs = 5000,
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

async function waitForHealthz(baseUrl: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.status === 200) {
        const body = (await res.json()) as { status?: string };
        if (body.status === 'ok') {
          return;
        }
      }
    } catch {
      // Container port may not be ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Container /healthz did not become healthy within ${timeoutMs}ms`);
}

async function getMappedRelayUrl(containerId: string): Promise<string> {
  const { stdout } = await execFileAsync('docker', ['port', containerId, '3000/tcp'], {
    cwd: REPO_ROOT,
  });
  const line = stdout.trim().split('\n')[0]?.trim() ?? '';
  const match = /:(\d+)$/.exec(line);
  if (!match?.[1]) {
    throw new Error(`Unable to parse mapped port from docker port output: ${stdout}`);
  }
  return `http://127.0.0.1:${match[1]}`;
}

describe('Docker Container, Backup & Restore E2E', () => {
  const containersToRemove: string[] = [];
  const tempDirsToRemove: string[] = [];
  const openConnections: RelayConnection[] = [];

  afterEach(async () => {
    while (openConnections.length > 0) {
      openConnections.pop()?.close();
    }
    while (containersToRemove.length > 0) {
      const cid = containersToRemove.pop();
      if (cid) {
        await execFileAsync('docker', ['rm', '-f', cid], { cwd: REPO_ROOT }).catch(() => {});
      }
    }
    while (tempDirsToRemove.length > 0) {
      const dir = tempDirsToRemove.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  afterAll(async () => {
    await execFileAsync('docker', ['image', 'rm', '-f', TEST_IMAGE], { cwd: REPO_ROOT }).catch(
      () => {},
    );
  });

  async function startRelayContainer(volumeDir: string): Promise<{
    containerId: string;
    relayUrl: string;
  }> {
    const uid = process.getuid?.() ?? 1000;
    const gid = process.getgid?.() ?? 1000;
    const { stdout } = await execFileAsync(
      'docker',
      [
        'run',
        '-d',
        '--user',
        `${uid}:${gid}`,
        '-p',
        '127.0.0.1::3000',
        '-v',
        `${volumeDir}:/data`,
        TEST_IMAGE,
      ],
      { cwd: REPO_ROOT },
    );

    const containerId = stdout.trim();
    containersToRemove.push(containerId);
    const relayUrl = await getMappedRelayUrl(containerId);
    await waitForHealthz(relayUrl);
    return { containerId, relayUrl };
  }

  it('builds the Docker image, passes /healthz, persists pairings across restart, and supports online backup/4-day retention/restore', async () => {
    // 1. Build Docker image cleanly
    await execFileAsync('docker', ['build', '-t', TEST_IMAGE, '.'], {
      cwd: REPO_ROOT,
      maxBuffer: 10 * 1024 * 1024,
    });

    const volumeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-docker-vol-'));
    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-docker-bak-'));
    tempDirsToRemove.push(volumeDir, backupDir);

    // 2. Start container with mounted volume and verify GET /healthz returns 200
    const { containerId, relayUrl: initialUrl } = await startRelayContainer(volumeDir);
    const healthRes = await fetch(`${initialUrl}/healthz`);
    expect(healthRes.status).toBe(200);
    await expect(healthRes.json()).resolves.toEqual({ status: 'ok' });

    // Create a pairing while running in container
    const session = await startPairing({
      relayUrl: initialUrl,
      appId: 'com.example.docker',
      deviceName: 'Docker Desktop',
    });
    const mobilePair = await completePairing({
      relayUrl: initialUrl,
      pairingCode: session.pairingCode,
      deviceName: 'Docker Mobile',
    });
    const desktopPair = await session.waitForPairing({ pollIntervalMs: 10 });
    expect(fs.existsSync(path.join(volumeDir, 'pairmyapp.db'))).toBe(true);

    // 3. Restart container and verify pairing persists across restart
    await execFileAsync('docker', ['restart', containerId], { cwd: REPO_ROOT });
    const restartedUrl = await getMappedRelayUrl(containerId);
    await waitForHealthz(restartedUrl);

    const desktop1 = connect({ relayUrl: restartedUrl, token: desktopPair.desktopToken });
    const mobile1 = connect({ relayUrl: restartedUrl, token: mobilePair.token });
    openConnections.push(desktop1, mobile1);
    await waitForCondition(() => desktop1.isPeerOnline && mobile1.isPeerOnline);

    const receivedBeforeBackup: Uint8Array[] = [];
    mobile1.on('message', (data) => receivedBeforeBackup.push(data));
    desktop1.send('persisted-across-restart');
    await waitForCondition(() => receivedBeforeBackup.length === 1);
    expect(new TextDecoder().decode(receivedBeforeBackup[0])).toBe('persisted-across-restart');

    // Keep container & WebSocket connections active while running online backup script + 4-day retention check
    const staleBackupPath = path.join(backupDir, 'pairmyapp-2020-01-01T00-00-00-000Z.db');
    const recentBackupPath = path.join(backupDir, 'pairmyapp-recent.db');
    fs.writeFileSync(staleBackupPath, 'stale-backup');
    fs.writeFileSync(recentBackupPath, 'recent-backup');

    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    const oneDayAgo = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000);
    fs.utimesSync(staleBackupPath, fiveDaysAgo, fiveDaysAgo);
    fs.utimesSync(recentBackupPath, oneDayAgo, oneDayAgo);

    const { stdout: backupStdout } = await execFileAsync(
      'node',
      [
        path.join(REPO_ROOT, 'scripts', 'backup-sqlite.mjs'),
        '--db',
        path.join(volumeDir, 'pairmyapp.db'),
        '--out',
        backupDir,
        '--retention-days',
        '4',
      ],
      { cwd: REPO_ROOT },
    );

    const backupSummary = JSON.parse(backupStdout.trim()) as {
      event: string;
      backupFile: string;
      pruned: string[];
    };
    expect(backupSummary.event).toBe('backup_completed');
    expect(fs.existsSync(backupSummary.backupFile)).toBe(true);
    expect(backupSummary.pruned).toContain('pairmyapp-2020-01-01T00-00-00-000Z.db');
    expect(fs.existsSync(staleBackupPath)).toBe(false);
    expect(fs.existsSync(recentBackupPath)).toBe(true);

    // Mutate live database AFTER backup (unpair) to prove restore actually rolls state back
    const mobileClosePromise = waitForEvent<{ code: number }>((resolve) =>
      mobile1.once('close', resolve),
    );
    await expect(desktop1.unpair()).resolves.toEqual({ status: 'unpaired' });
    const mobileClose = await mobileClosePromise;
    expect(mobileClose.code).toBe(WS_CLOSE_PAIRING_INVALIDATED);
    await expect(unpair({ relayUrl: restartedUrl, token: mobilePair.token })).rejects.toMatchObject(
      { status: 404 },
    );

    // 4. Stop container, restore backup file, restart container, and confirm pairing is intact
    await execFileAsync('docker', ['stop', containerId], { cwd: REPO_ROOT });
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(path.join(volumeDir, `pairmyapp.db${suffix}`), { force: true });
    }
    fs.copyFileSync(backupSummary.backupFile, path.join(volumeDir, 'pairmyapp.db'));

    await execFileAsync('docker', ['start', containerId], { cwd: REPO_ROOT });
    const restoredUrl = await getMappedRelayUrl(containerId);
    await waitForHealthz(restoredUrl);

    const desktopRestored = connect({ relayUrl: restoredUrl, token: desktopPair.desktopToken });
    const mobileRestored = connect({ relayUrl: restoredUrl, token: mobilePair.token });
    openConnections.push(desktopRestored, mobileRestored);
    await waitForCondition(() => desktopRestored.isPeerOnline && mobileRestored.isPeerOnline);

    const receivedAfterRestore: Uint8Array[] = [];
    desktopRestored.on('message', (data) => receivedAfterRestore.push(data));
    mobileRestored.send('intact-after-restore');
    await waitForCondition(() => receivedAfterRestore.length === 1);
    expect(new TextDecoder().decode(receivedAfterRestore[0])).toBe('intact-after-restore');
  }, 180_000);

  it('runs --prune-only without better-sqlite3 installed on the host', async () => {
    const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-prune-only-'));
    const backupDir = path.join(isolatedDir, 'backups');
    tempDirsToRemove.push(isolatedDir);
    fs.mkdirSync(backupDir, { recursive: true });

    const standaloneScript = path.join(isolatedDir, 'backup-sqlite.mjs');
    fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'backup-sqlite.mjs'), standaloneScript);

    const staleBackupPath = path.join(backupDir, 'pairmyapp-2020-01-01T00-00-00-000Z.db');
    const recentBackupPath = path.join(backupDir, 'pairmyapp-recent.db');
    fs.writeFileSync(staleBackupPath, 'stale');
    fs.writeFileSync(recentBackupPath, 'recent');

    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    const oneDayAgo = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000);
    fs.utimesSync(staleBackupPath, fiveDaysAgo, fiveDaysAgo);
    fs.utimesSync(recentBackupPath, oneDayAgo, oneDayAgo);

    const { stdout } = await execFileAsync(
      'node',
      [standaloneScript, '--out', backupDir, '--retention-days', '4', '--prune-only'],
      { cwd: isolatedDir },
    );

    const result = JSON.parse(stdout.trim()) as { event: string; pruned: string[] };
    expect(result.event).toBe('backup_pruned');
    expect(result.pruned).toEqual(['pairmyapp-2020-01-01T00-00-00-000Z.db']);
    expect(fs.existsSync(staleBackupPath)).toBe(false);
    expect(fs.existsSync(recentBackupPath)).toBe(true);
  });
});
