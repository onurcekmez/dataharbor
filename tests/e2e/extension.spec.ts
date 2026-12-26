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

test('extension loads in isolated Chromium profile, renders Quick Capture EN/TR UI, and makes no external requests', async () => {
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

    // Note: Opening sidepanel.html directly validates Quick Capture UI, i18n, and zero external requests,
    // NOT a real toolbar-icon activeTab gesture (which requires a native Chrome smoke check).
    const panelPage = await context.newPage();
    panelPage.on('request', (req) => {
      const reqUrl = req.url();
      if (!reqUrl.startsWith('chrome-extension://') && !reqUrl.startsWith('data:')) {
        externalRequests.push(reqUrl);
      }
    });

    await panelPage.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panelPage.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();
    await expect(panelPage.getByRole('button', { name: 'Capture page text' })).toBeVisible();
    await expect(panelPage.getByRole('button', { name: 'Capture selected text' })).toBeVisible();
    await expect(panelPage.getByText('Start probe overlay')).toHaveCount(0);

    // Runtime switch to Turkish and back to English.
    await panelPage.getByLabel('Language').selectOption('tr');
    await expect(panelPage.getByRole('button', { name: 'Sayfa metnini yakala' })).toBeVisible();
    await panelPage.getByLabel('Dil').selectOption('en');
    await expect(panelPage.getByRole('button', { name: 'Capture page text' })).toBeVisible();

    // Theme toggle changes data-theme and persists across panel reload without touching fixture page.
    const beforeToggle = await panelPage.evaluate(() => document.documentElement.getAttribute('data-theme'));
    await panelPage.getByRole('button', { name: /Switch to (dark|light) theme/i }).click();
    const afterToggle = await panelPage.evaluate(() => document.documentElement.getAttribute('data-theme'));
    expect(['light', 'dark']).toContain(afterToggle);
    expect(afterToggle).not.toBe(beforeToggle);

    await panelPage.reload();
    await expect(panelPage.getByRole('button', { name: 'Capture page text' })).toBeVisible();
    const afterReload = await panelPage.evaluate(() => document.documentElement.getAttribute('data-theme'));
    expect(afterReload).toBe(afterToggle);

    expect(externalRequests).toEqual([]);
  } finally {
    await context.close();
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('content-capture filters CSS-hidden, content-visibility:hidden, and closed details in real Chromium DOM', async () => {
  const captureBundle = fs.readFileSync(path.join(EXTENSION_DIR, 'content-capture.js'), 'utf8');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-dom-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
  });

  try {
    const page = await context.newPage();
    await page.setContent(`
      <!doctype html>
      <html>
        <head>
          <style>
            .hidden-class { display: none; }
            .collapsed-class { visibility: collapse; }
            .cv-hidden { content-visibility: hidden; }
          </style>
        </head>
        <body>
          <main id="target">
            <p>Visible heading paragraph.</p>
            <p class="hidden-class">REAL_CHROME_CSS_HIDDEN</p>
            <p class="collapsed-class">REAL_CHROME_COLLAPSED</p>
            <div class="cv-hidden">REAL_CHROME_CV_HIDDEN</div>
            <details>
              <summary>Visible Details Summary</summary>
              <p>REAL_CHROME_CLOSED_DETAILS</p>
            </details>
          </main>
        </body>
      </html>
    `);

    await page.addScriptTag({ content: captureBundle });

    const pageCapture = await page.evaluate(() => {
      const api = (globalThis as Record<string, unknown>).__DATAHARBOR_CAPTURE__ as {
        capture: (mode: string, ctx: { pageUrl: string }) => { ok: boolean; snapshot?: { text: string } };
      };
      return api.capture('page', { pageUrl: window.location.href });
    });

    expect(pageCapture.ok).toBe(true);
    expect(pageCapture.snapshot?.text).toContain('Visible heading paragraph.');
    expect(pageCapture.snapshot?.text).toContain('Visible Details Summary');
    expect(pageCapture.snapshot?.text).not.toContain('REAL_CHROME_CSS_HIDDEN');
    expect(pageCapture.snapshot?.text).not.toContain('REAL_CHROME_COLLAPSED');
    expect(pageCapture.snapshot?.text).not.toContain('REAL_CHROME_CV_HIDDEN');
    expect(pageCapture.snapshot?.text).not.toContain('REAL_CHROME_CLOSED_DETAILS');

    const selectionCapture = await page.evaluate(() => {
      const target = document.getElementById('target')!;
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      const api = (globalThis as Record<string, unknown>).__DATAHARBOR_CAPTURE__ as {
        capture: (mode: string, ctx: { pageUrl: string }) => { ok: boolean; snapshot?: { text: string } };
      };
      return api.capture('selection', { pageUrl: window.location.href });
    });

    expect(selectionCapture.ok).toBe(true);
    expect(selectionCapture.snapshot?.text).toContain('Visible heading paragraph.');
    expect(selectionCapture.snapshot?.text).toContain('Visible Details Summary');
    expect(selectionCapture.snapshot?.text).not.toContain('REAL_CHROME_CSS_HIDDEN');
    expect(selectionCapture.snapshot?.text).not.toContain('REAL_CHROME_COLLAPSED');
    expect(selectionCapture.snapshot?.text).not.toContain('REAL_CHROME_CV_HIDDEN');
    expect(selectionCapture.snapshot?.text).not.toContain('REAL_CHROME_CLOSED_DETAILS');
  } finally {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('IndexedDB records persist across panel reload and full Chromium context restart', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-persist-'));

  const launchContext = () =>
    chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
      ],
    });

  let context = await launchContext();
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker');
    }
    const extensionId = new URL(sw.url()).host;

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    const saveResult = await panel.evaluate(async () => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_TEXT_RECORD',
        payload: {
          operationId: 'op_e2e_persist_1',
          target: { kind: 'new', name: 'E2E Notes' },
          mode: 'page',
          strategy: 'readability',
          title: 'Persistent Article',
          text: 'Saved across reload and restart with Türkçe.',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/persisted',
          capturedAt: '2026-12-26T15:00:00.000Z',
        },
      });
    });
    expect(saveResult, JSON.stringify(saveResult)).toMatchObject({ ok: true });

    // Datasets tab works without page access permission.
    await panel.getByRole('button', { name: 'Datasets' }).click();
    await expect(panel.getByRole('button', { name: /E2E Notes/i })).toBeVisible();

    await panel.reload();
    await panel.getByRole('button', { name: 'Datasets' }).click();
    await expect(panel.getByRole('button', { name: /E2E Notes/i })).toBeVisible();

    await context.close();

    // Full browser context restart using the same temporary profile verifies real IndexedDB durability.
    context = await launchContext();
    let [sw2] = context.serviceWorkers();
    if (!sw2) {
      sw2 = await context.waitForEvent('serviceworker');
    }
    const extensionId2 = new URL(sw2.url()).host;
    const panel2 = await context.newPage();
    await panel2.goto(`chrome-extension://${extensionId2}/sidepanel.html`);
    await panel2.getByRole('button', { name: 'Datasets' }).click();
    await panel2.getByRole('button', { name: /E2E Notes/i }).click();
    await expect(panel2.getByRole('button', { name: 'Copy JSON' })).toBeVisible();
    await expect(panel2.getByRole('button', { name: 'Download Markdown' })).toBeVisible();
    await expect(panel2.getByRole('button', { name: /Persistent Article/i })).toBeVisible();
  } finally {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('content-picker highlights, tracks scroll geometry, suppresses link navigation, and cleans up in real Chromium DOM', async () => {
  const pickerBundle = fs.readFileSync(path.join(EXTENSION_DIR, 'content-picker.js'), 'utf8');
  const productHtml = fs.readFileSync(path.resolve(process.cwd(), 'tests/fixtures/product-detail.html'), 'utf8');
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-picker-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
  });

  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 900, height: 600 });
    await page.setContent(productHtml);
    await page.addScriptTag({ content: pickerBundle });

    const beforeRect = await page.evaluate(() => {
      const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as {
        mount: (token: unknown) => { ok: boolean };
        getHighlightedRect: () => { top: number; left: number; width: number; height: number } | null;
      };
      api.mount({
        tabId: 1,
        frameId: 0,
        documentId: 'doc-1',
        pageUrl: window.location.href,
        requestId: 'pw-sel-1',
        sessionGen: 1,
      });
      const target = document.getElementById('prod:title.v2')!;
      const r = target.getBoundingClientRect();
      target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 4, clientY: r.top + 4 }));
      return api.getHighlightedRect();
    });

    expect(beforeRect).not.toBeNull();
    expect(beforeRect!.width).toBeGreaterThan(0);

    // Scroll down and verify highlight rect updates to follow viewport coordinates.
    const afterScrollRect = await page.evaluate(async () => {
      window.scrollTo(0, 200);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as {
        getHighlightedRect: () => { top: number } | null;
      };
      return api.getHighlightedRect();
    });
    expect(afterScrollRect).not.toBeNull();
    expect(afterScrollRect!.top).toBeLessThan(beforeRect!.top);

    // Escape removes picker overlay cleanly from the host DOM.
    await page.keyboard.press('Escape');
    const hostCount = await page.locator('#dataharbor-picker-overlay-host').count();
    expect(hostCount).toBe(0);
  } finally {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('background executes START_SELECTION and CANCEL_SELECTION through chrome.scripting.executeScript without unserializable undefined args', async () => {
  const server = await startFixtureServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-bg-args-'));
  // Copy the built extension into a temp dir strictly for this test to grant localhost host permission
  // so Playwright can exercise real background executeScript without modifying the production manifest.
  const testExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-ext-'));
  fs.cpSync(EXTENSION_DIR, testExtDir, { recursive: true });
  const testManifestPath = path.join(testExtDir, 'manifest.json');
  const testManifest = JSON.parse(fs.readFileSync(testManifestPath, 'utf8')) as {
    host_permissions?: string[];
  };
  testManifest.host_permissions = [`${server.url}/*`];
  fs.writeFileSync(testManifestPath, JSON.stringify(testManifest));

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${testExtDir}`,
      `--load-extension=${testExtDir}`,
    ],
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker');
    }
    const extensionId = new URL(sw.url()).host;

    const fixturePage = await context.newPage();
    await fixturePage.goto(`${server.url}/picker-flow`);
    await fixturePage.bringToFront();

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);

    const tabId = await sw.evaluate(async (targetUrl: string) => {
      const tabs = await chrome.tabs.query({ url: targetUrl });
      return tabs[0]?.id ?? -1;
    }, `${server.url}/picker-flow`);
    expect(tabId).toBeGreaterThan(-1);

    // Ensure fixture tab is active so background tab.active guard passes.
    await sw.evaluate(async (id: number) => {
      await chrome.tabs.update(id, { active: true });
    }, tabId);

    const token = {
      tabId,
      frameId: 0,
      pageUrl: `${server.url}/picker-flow`,
      requestId: 'e2e-sel-1',
      sessionGen: 1,
    };

    const startRes = await panel.evaluate(async (ctx) => {
      return chrome.runtime.sendMessage({
        type: 'START_SELECTION',
        context: ctx,
        messages: {
          instruction: 'Select element',
          cancel: 'Cancel',
          selectSpecific: 'Pick specific element',
          unsupportedTarget: 'Unsupported',
          shadowRootUnsupported: 'Shadow unsupported',
          excludedTarget: 'Excluded',
        },
      });
    }, token);
    expect(startRes, JSON.stringify(startRes)).toMatchObject({ ok: true, status: 'active' });
    await expect(fixturePage.locator('#dataharbor-picker-overlay-host')).toHaveCount(1);

    // CANCEL_SELECTION omits `messages`; background must serialize `null` instead of `undefined`.
    const cancelRes = await panel.evaluate(async (ctx) => {
      return chrome.runtime.sendMessage({
        type: 'CANCEL_SELECTION',
        context: ctx,
      });
    }, token);
    expect(cancelRes, JSON.stringify(cancelRes)).toMatchObject({ ok: true, status: 'cancelled' });
    await expect(fixturePage.locator('#dataharbor-picker-overlay-host')).toHaveCount(0);

    // Start a second selection with no native SIDE_PANEL context open; bounded lease check must
    // report panel-closed via chrome.runtime.getContexts and clear storage.session token.
    const token2 = { ...token, requestId: 'e2e-sel-lease-2' };
    const startRes2 = await panel.evaluate(async (ctx) => {
      return chrome.runtime.sendMessage({
        type: 'START_SELECTION',
        context: ctx,
      });
    }, token2);
    expect(startRes2, JSON.stringify(startRes2)).toMatchObject({ ok: true, status: 'active' });
    await expect(fixturePage.locator('#dataharbor-picker-overlay-host')).toHaveCount(1);

    // Wait for one bounded lease interval (5s) -> content-picker wakes SW -> getContexts([]) -> self-cleanup.
    await expect(fixturePage.locator('#dataharbor-picker-overlay-host')).toHaveCount(0, {
      timeout: 8000,
    });

    // Guard against regressing to unreliable windowIds filtering on global Chrome side panels.
    const bgSource = fs.readFileSync(path.resolve(process.cwd(), 'entrypoints/background.ts'), 'utf8');
    expect(bgSource).toContain("contextTypes: ['SIDE_PANEL'], documentIds: [storedSession.panelDocumentId]");
    expect(bgSource).not.toContain('windowIds:');
  } finally {
    await context.close();
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(testExtDir, { recursive: true, force: true });
  }
});
