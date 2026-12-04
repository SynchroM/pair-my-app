import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { buildApp, createDatabase, type RelayApp, type RelayDatabase } from '@pairmyapp/server';
import { afterEach, describe, expect, it } from '@rstest/core';
import { type Browser, chromium } from 'playwright';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const DESKTOP_DIST_DIR = path.join(REPO_ROOT, 'demo', 'desktop', 'dist');
const MOBILE_DIST_DIR = path.join(REPO_ROOT, 'demo', 'mobile', 'dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

interface StaticServerHandle {
  origin: string;
  close: () => Promise<void>;
}

async function startStaticSpaServer(distDir: string): Promise<StaticServerHandle> {
  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error(
      `Built SPA not found at ${distDir}. Run "npm run build" before running browser E2E tests.`,
    );
  }

  const resolvedRoot = path.resolve(distDir);
  const server = http.createServer((req, res) => {
    const urlPath = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    const relativePath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const candidatePath = path.resolve(resolvedRoot, relativePath);

    const safeFilePath =
      candidatePath.startsWith(resolvedRoot + path.sep) &&
      fs.existsSync(candidatePath) &&
      fs.statSync(candidatePath).isFile()
        ? candidatePath
        : path.join(resolvedRoot, 'index.html');

    const ext = path.extname(safeFilePath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
    });
    fs.createReadStream(safeFilePath).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe('Demo Desktop & Mobile React SPAs Browser E2E', () => {
  let tempDir: string | undefined;
  let db: RelayDatabase | undefined;
  let relayApp: RelayApp | undefined;
  let desktopServer: StaticServerHandle | undefined;
  let mobileServer: StaticServerHandle | undefined;
  let browser: Browser | undefined;

  afterEach(async () => {
    if (browser) {
      await browser.close();
      browser = undefined;
    }
    if (desktopServer) {
      await desktopServer.close();
      desktopServer = undefined;
    }
    if (mobileServer) {
      await mobileServer.close();
      mobileServer = undefined;
    }
    if (relayApp) {
      await relayApp.close();
      relayApp = undefined;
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

  it('pairs via CORS-enabled Relay, renders QR SVG + payload, chats, persists across reload, unpairs with 4001, and supports Mobile URL query params', async () => {
    desktopServer = await startStaticSpaServer(DESKTOP_DIST_DIR);
    mobileServer = await startStaticSpaServer(MOBILE_DIST_DIR);
    expect(desktopServer.origin).not.toBe(mobileServer.origin);

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairmyapp-browser-e2e-'));
    db = createDatabase(path.join(tempDir, 'relay.db'));
    relayApp = buildApp({
      db,
      corsOrigins: [desktopServer.origin, mobileServer.origin],
      logger: false,
    });
    const serverPreflights: Array<{
      url: string;
      origin: string | undefined;
      allowOrigin: string | number | string[] | undefined;
      statusCode: number;
    }> = [];
    relayApp.server.addHook('onResponse', async (request, reply) => {
      if (request.method === 'OPTIONS') {
        serverPreflights.push({
          url: request.url,
          origin: typeof request.headers.origin === 'string' ? request.headers.origin : undefined,
          allowOrigin: reply.getHeader('access-control-allow-origin'),
          statusCode: reply.statusCode,
        });
      }
    });
    const relayOrigin = await relayApp.server.listen({ host: '127.0.0.1', port: 0 });

    browser = await chromium.launch({ headless: true });

    const desktopContext = await browser.newContext({
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const mobileContext = await browser.newContext();
    const desktopPage = await desktopContext.newPage();
    const mobilePage = await mobileContext.newPage();

    // 1. Desktop starts pairing and renders QR SVG + copyable QR payload string
    await desktopPage.goto(desktopServer.origin);
    await desktopPage.getByLabel('Relay URL').fill(relayOrigin);
    await desktopPage.getByLabel('Application (appId)').fill('com.example.e2e');
    await desktopPage.getByLabel('Device Name').fill('Browser Desktop');
    await desktopPage.getByLabel('QR Target Base URL (optional)').fill(mobileServer.origin);
    await desktopPage.getByTestId('start-pairing-btn').click();

    const qrSvg = desktopPage.getByTestId('qr-svg');
    await qrSvg.waitFor({ state: 'visible' });
    const svgBox = await qrSvg.boundingBox();
    expect(svgBox).not.toBeNull();
    expect(svgBox?.width).toBeGreaterThan(100);
    expect(svgBox?.height).toBeGreaterThan(100);

    const qrPayload = await desktopPage.getByTestId('qr-payload-input').inputValue();
    expect(qrPayload.startsWith(`${mobileServer.origin}/?`)).toBe(true);
    expect(qrPayload).toContain(`relay=${encodeURIComponent(relayOrigin)}`);
    expect(qrPayload).toContain('appId=com.example.e2e');
    expect(qrPayload).not.toContain('pollToken');

    await desktopPage.getByTestId('copy-qr-btn').click();
    await desktopPage
      .getByTestId('copy-qr-btn')
      .filter({ hasText: 'Copied!' })
      .waitFor({ state: 'visible' });

    // Verify real browser CORS preflight occurred from Desktop origin
    expect(
      serverPreflights.some(
        (entry) =>
          entry.url === '/pair/start' &&
          entry.origin === desktopServer?.origin &&
          entry.statusCode === 204 &&
          entry.allowOrigin === desktopServer?.origin,
      ),
    ).toBe(true);

    // 2. Mobile pastes QR payload string in an isolated browser context and completes pairing
    await mobilePage.goto(mobileServer.origin);
    await mobilePage.getByLabel('Device Name').fill('Browser Mobile');
    await mobilePage.getByTestId('mobile-qr-input').fill(qrPayload);
    await mobilePage.getByTestId('parsed-qr-preview').waitFor({ state: 'visible' });
    expect(await mobilePage.getByTestId('parsed-app-id').textContent()).toBe('com.example.e2e');
    expect(await mobilePage.getByTestId('parsed-relay').textContent()).toBe(relayOrigin);

    await mobilePage.getByTestId('complete-pairing-btn').click();

    // Both sides reach paired + open WebSocket + Peer Online state
    await mobilePage.getByTestId('partner-name').waitFor({ state: 'visible' });
    expect(await mobilePage.getByTestId('partner-name').textContent()).toBe('Browser Desktop');
    await desktopPage.getByTestId('partner-name').waitFor({ state: 'visible' });
    expect(await desktopPage.getByTestId('partner-name').textContent()).toBe('Browser Mobile');

    await desktopPage
      .getByTestId('connection-status')
      .filter({ hasText: 'WS: open' })
      .waitFor({ state: 'visible' });
    await desktopPage
      .getByTestId('peer-status')
      .filter({ hasText: 'Peer Online' })
      .waitFor({ state: 'visible' });
    await mobilePage
      .getByTestId('connection-status')
      .filter({ hasText: 'WS: open' })
      .waitFor({ state: 'visible' });
    await mobilePage
      .getByTestId('peer-status')
      .filter({ hasText: 'Peer Online' })
      .waitFor({ state: 'visible' });

    expect(
      serverPreflights.some(
        (entry) =>
          entry.url === '/pair/complete' &&
          entry.origin === mobileServer?.origin &&
          entry.statusCode === 204 &&
          entry.allowOrigin === mobileServer?.origin,
      ),
    ).toBe(true);

    // Verify isolated localStorage persistence on both origins
    const desktopStorageBefore = await desktopContext.storageState();
    const mobileStorageBefore = await mobileContext.storageState();
    expect(
      desktopStorageBefore.origins
        .find((o) => o.origin === desktopServer?.origin)
        ?.localStorage.find((item) => item.name === 'pairmyapp.desktop.pairing')?.value,
    ).toBeTruthy();
    expect(
      mobileStorageBefore.origins
        .find((o) => o.origin === mobileServer?.origin)
        ?.localStorage.find((item) => item.name === 'pairmyapp.mobile.pairing')?.value,
    ).toBeTruthy();

    // 3. Bidirectional real-time chat
    await desktopPage.getByTestId('chat-input').fill('Hello from Browser Desktop!');
    await desktopPage.getByTestId('send-btn').click();
    await mobilePage
      .getByTestId('chat-log')
      .getByText('Hello from Browser Desktop!')
      .waitFor({ state: 'visible' });

    await mobilePage.getByTestId('chat-input').fill('Reply from Browser Mobile!');
    await mobilePage.getByTestId('send-btn').click();
    await desktopPage
      .getByTestId('chat-log')
      .getByText('Reply from Browser Mobile!')
      .waitFor({ state: 'visible' });

    // 4. Reload both Mobile and Desktop pages -> pairings persist in localStorage and WebSockets reconnect
    await mobilePage.reload();
    await desktopPage.reload();
    await mobilePage.getByTestId('partner-name').waitFor({ state: 'visible' });
    await desktopPage.getByTestId('partner-name').waitFor({ state: 'visible' });
    expect(await mobilePage.getByTestId('partner-name').textContent()).toBe('Browser Desktop');
    expect(await desktopPage.getByTestId('partner-name').textContent()).toBe('Browser Mobile');
    await mobilePage
      .getByTestId('connection-status')
      .filter({ hasText: 'WS: open' })
      .waitFor({ state: 'visible' });
    await mobilePage
      .getByTestId('peer-status')
      .filter({ hasText: 'Peer Online' })
      .waitFor({ state: 'visible' });
    await desktopPage
      .getByTestId('connection-status')
      .filter({ hasText: 'WS: open' })
      .waitFor({ state: 'visible' });
    await desktopPage
      .getByTestId('peer-status')
      .filter({ hasText: 'Peer Online' })
      .waitFor({ state: 'visible' });

    await mobilePage.getByTestId('chat-input').fill('Still paired after reload!');
    await mobilePage.getByTestId('send-btn').click();
    await desktopPage
      .getByTestId('chat-log')
      .getByText('Still paired after reload!')
      .waitFor({ state: 'visible' });

    // 5. Desktop unpairs -> Mobile receives 4001 invalidation and clears localStorage
    await desktopPage.getByTestId('unpair-btn').click();
    await desktopPage.getByTestId('start-pairing-btn').waitFor({ state: 'visible' });
    const desktopStorageAfter = await desktopContext.storageState();
    expect(
      desktopStorageAfter.origins
        .find((o) => o.origin === desktopServer?.origin)
        ?.localStorage.find((item) => item.name === 'pairmyapp.desktop.pairing'),
    ).toBeUndefined();

    await mobilePage.getByTestId('complete-pairing-btn').waitFor({ state: 'visible' });
    expect(await mobilePage.getByTestId('notice-banner').textContent()).toContain('4001');
    const mobileStorageAfter = await mobileContext.storageState();
    expect(
      mobileStorageAfter.origins
        .find((o) => o.origin === mobileServer?.origin)
        ?.localStorage.find((item) => item.name === 'pairmyapp.mobile.pairing'),
    ).toBeUndefined();

    // 6. Verify Mobile automatic URL query parameter parsing (?code=...&relay=...&appId=...)
    await desktopPage.getByLabel('QR Target Base URL (optional)').fill(mobileServer.origin);
    await desktopPage.getByTestId('start-pairing-btn').click();
    await desktopPage.getByTestId('qr-payload-input').waitFor({ state: 'visible' });
    const urlQrPayload = await desktopPage.getByTestId('qr-payload-input').inputValue();

    await mobilePage.goto(urlQrPayload);
    await mobilePage.getByTestId('parsed-qr-preview').waitFor({ state: 'visible' });
    expect(await mobilePage.getByTestId('parsed-app-id').textContent()).toBe('com.example.e2e');
    expect(await mobilePage.getByTestId('parsed-relay').textContent()).toBe(relayOrigin);

    await mobilePage.getByTestId('complete-pairing-btn').click();
    await mobilePage.getByTestId('partner-name').waitFor({ state: 'visible' });
    await desktopPage.getByTestId('partner-name').waitFor({ state: 'visible' });

    await desktopContext.close();
    await mobileContext.close();
  }, 45_000);
});
