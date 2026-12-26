import { chromium, expect, test } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const EXTENSION_DIR = path.resolve(process.cwd(), '.output/chrome-mv3');
const FIXTURE_HTML = fs.readFileSync(path.resolve(process.cwd(), 'tests/fixtures/sample.html'), 'utf8');

function startFixtureServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(FIXTURE_HTML.replace('Synthetic Sample Page', `Synthetic Page ${req.url ?? '/'}`));
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test('built manifest enforces minimal permissions and no automatic all-site content scripts', () => {
  const manifestPath = path.join(EXTENSION_DIR, 'manifest.json');
  expect(fs.existsSync(manifestPath)).toBe(true);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    manifest_version: number;
    permissions?: string[];
    host_permissions?: string[];
    content_scripts?: unknown[];
  };

  expect(manifest.manifest_version).toBe(3);
  expect(manifest.permissions).toEqual(
    expect.arrayContaining(['activeTab', 'scripting', 'sidePanel', 'storage']),
  );
  expect(manifest.permissions).not.toContain('tabs');
  expect(manifest.host_permissions ?? []).toEqual([]);
  expect(manifest.content_scripts ?? []).toEqual([]);
});

test('extension loads in isolated Chromium profile, handles runtime EN/TR switch, and makes no external requests', async () => {
  const server = await startFixtureServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-'));
  const externalRequests: string[] = [];

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
    ],
  });

  try {
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent('serviceworker');
    }
    const extensionId = new URL(serviceWorker.url()).host;

    const fixturePage = await context.newPage();
    fixturePage.on('request', (req) => {
      const reqUrl = req.url();
      if (!reqUrl.startsWith(server.url) && !reqUrl.startsWith('chrome-extension://') && !reqUrl.startsWith('data:')) {
        externalRequests.push(reqUrl);
      }
    });

    await fixturePage.goto(`${server.url}/page-a`);
    await expect(fixturePage.locator('#dataharbor-probe-overlay-host')).toHaveCount(0);

    // Note: Opening sidepanel.html directly validates UI, i18n, and messaging contracts,
    // NOT a real toolbar-icon activeTab gesture (which requires a headed Chrome smoke check).
    const panelPage = await context.newPage();
    panelPage.on('request', (req) => {
      const reqUrl = req.url();
      if (!reqUrl.startsWith('chrome-extension://') && !reqUrl.startsWith('data:')) {
        externalRequests.push(reqUrl);
      }
    });

    await panelPage.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panelPage.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();
    await expect(panelPage.getByRole('button', { name: 'Start probe overlay' })).toBeVisible();

    // Runtime switch to Turkish and back to English.
    await panelPage.getByLabel('Language').selectOption('tr');
    await expect(panelPage.getByRole('button', { name: 'Test katmanını başlat' })).toBeVisible();
    await panelPage.getByLabel('Dil').selectOption('en');
    await expect(panelPage.getByRole('button', { name: 'Start probe overlay' })).toBeVisible();

    // No automatic content script injected into fixture page.
    await expect(fixturePage.locator('#dataharbor-probe-overlay-host')).toHaveCount(0);
    expect(externalRequests).toEqual([]);
  } finally {
    await context.close();
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
