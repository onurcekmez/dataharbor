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
    minimum_chrome_version?: string;
    permissions?: string[];
    host_permissions?: string[];
    content_scripts?: unknown[];
  };

  expect(manifest.manifest_version).toBe(3);
  expect(manifest.minimum_chrome_version).toBe('116');
  expect([...(manifest.permissions ?? [])].sort()).toEqual([
    'activeTab',
    'scripting',
    'sidePanel',
    'storage',
  ]);
  expect(manifest.permissions).not.toContain('tabs');
  expect(manifest.host_permissions ?? []).toEqual([]);
  expect(manifest.content_scripts ?? []).toEqual([]);
  expect(fs.existsSync(path.join(EXTENSION_DIR, 'content-probe.js'))).toBe(false);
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
    // Wait deterministically for the side panel React mount and initial port.onConnect
    // orphan-cleanup handshake before issuing START_SELECTION.
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();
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
    await expect(panel2.getByRole('button', { name: 'Copy' })).toBeVisible();
    await expect(panel2.getByRole('button', { name: 'Download' })).toBeVisible();
    await expect(panel2.getByRole('button', { name: 'Show preview' })).toHaveAttribute('aria-expanded', 'false');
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
    // Wait deterministically for the side panel React mount and initial port.onConnect
    // orphan-cleanup handshake before issuing START_SELECTION.
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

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

test('background EXTRACT_FIELDS runs content-fields.js in real Chromium DOM with full text, EN/TR numbers, hidden filtering, and ambiguous rejection', async () => {
  const longText = 'B'.repeat(380);
  const fieldsHtml = `<!doctype html>
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <title>Fields E2E Fixture</title>
        <style>.css-hidden { display: none; }</style>
      </head>
      <body>
        <main>
          <div id="desc"><p>${longText}</p><span class="css-hidden">SECRET_HIDDEN</span></div>
          <span id="price-en">1,250.75</span>
          <span id="price-tr">1.250,75</span>
          <span id="price-bad">$99.00</span>
          <a id="apply" href="https://example.com/apply?token=secret#frag">Apply</a>
          <span class="dup">First</span>
          <span class="dup">Second</span>
        </main>
      </body>
    </html>`;

  const server = await new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fieldsHtml);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => srv.close(() => done())),
      });
    });
  });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-fields-'));
  const testExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-fields-ext-'));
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
    args: [`--disable-extensions-except=${testExtDir}`, `--load-extension=${testExtDir}`],
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker');
    }
    const extensionId = new URL(sw.url()).host;

    const fixturePage = await context.newPage();
    await fixturePage.goto(`${server.url}/detail`);
    await fixturePage.bringToFront();

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    // Wait deterministically for the side panel React mount and initial port.onConnect
    // orphan-cleanup handshake before issuing START_SELECTION.
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    const tabId = await sw.evaluate(async (targetUrl: string) => {
      const tabs = await chrome.tabs.query({ url: targetUrl });
      return tabs[0]?.id ?? -1;
    }, `${server.url}/detail`);
    expect(tabId).toBeGreaterThan(-1);

    await sw.evaluate(async (id: number) => {
      await chrome.tabs.update(id, { active: true });
    }, tabId);

    const token = {
      tabId,
      frameId: 0,
      pageUrl: `${server.url}/detail`,
      requestId: 'e2e-fields-1',
      sessionGen: 1,
    };

    const res = await panel.evaluate(async (ctx) => {
      return chrome.runtime.sendMessage({
        type: 'EXTRACT_FIELDS',
        context: ctx,
        fields: [
          { id: 'f-desc', name: 'Description', selector: '#desc', extractionType: 'visible-text', dataType: 'text' },
          { id: 'f-en', name: 'Price EN', selector: '#price-en', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
          { id: 'f-tr', name: 'Price TR', selector: '#price-tr', extractionType: 'visible-text', dataType: 'number', numberLocale: 'tr' },
          { id: 'f-bad', name: 'Bad Price', selector: '#price-bad', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
          { id: 'f-link', name: 'Link', selector: '#apply', extractionType: 'link-url', dataType: 'url' },
          { id: 'f-dup', name: 'Dup', selector: '.dup', extractionType: 'visible-text', dataType: 'text' },
          { id: 'f-miss', name: 'Missing', selector: '.missing', extractionType: 'visible-text', dataType: 'text' },
        ],
      });
    }, token);

    // Manual EXTRACT_FIELDS without selectionRefId MUST be rejected.
    expect(res).toMatchObject({ ok: false, status: 'error', message: 'missing-element-identity' });

    // Save a reusable template scoped to /detail and run EXTRACT_WITH_TEMPLATE via background IPC.
    const tplSave = await panel.evaluate(async (origin) => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_TEMPLATE',
        payload: {
          name: 'Detail E2E Template',
          siteRule: { origin, pathPrefix: '/detail' },
          fields: [
            { id: 'f-desc', name: 'Description', selector: '#desc', selectorStrategy: 'id', extractionType: 'visible-text', dataType: 'text', warnings: [] },
            { id: 'f-en', name: 'Price EN', selector: '#price-en', selectorStrategy: 'id', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en', warnings: [] },
            { id: 'f-tr', name: 'Price TR', selector: '#price-tr', selectorStrategy: 'id', extractionType: 'visible-text', dataType: 'number', numberLocale: 'tr', warnings: [] },
            { id: 'f-bad', name: 'Bad Price', selector: '#price-bad', selectorStrategy: 'id', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en', warnings: [] },
            { id: 'f-link', name: 'Link', selector: '#apply', selectorStrategy: 'id', extractionType: 'link-url', dataType: 'url', warnings: [] },
            { id: 'f-dup', name: 'Dup', selector: '.dup', selectorStrategy: 'class', extractionType: 'visible-text', dataType: 'text', warnings: [] },
            { id: 'f-miss', name: 'Missing', selector: '.missing', selectorStrategy: 'class', extractionType: 'visible-text', dataType: 'text', warnings: [] },
          ],
        },
      });
    }, server.url);
    expect(tplSave, JSON.stringify(tplSave)).toMatchObject({ ok: true, status: 'saved' });
    const tplId = tplSave.template.id as string;

    const tplRes = await panel.evaluate(
      async ({ ctx, id }) => {
        return chrome.runtime.sendMessage({
          type: 'EXTRACT_WITH_TEMPLATE',
          templateId: id,
          templateRevision: 1,
          context: ctx,
        });
      },
      { ctx: token, id: tplId },
    );

    expect(tplRes.ok, JSON.stringify(tplRes)).toBe(true);
    expect(tplRes.status).toBe('extracted');
    expect(tplRes.snapshot.template).toEqual({
      templateId: tplId,
      templateRevision: 1,
      templateName: 'Detail E2E Template',
    });
    expect(tplRes.snapshot.fields[0].value).toBe(longText);
    expect(tplRes.snapshot.fields[0].value).not.toContain('SECRET_HIDDEN');
    expect(tplRes.snapshot.fields[1]).toMatchObject({ status: 'ok', value: 1250.75 });
    expect(tplRes.snapshot.fields[2]).toMatchObject({ status: 'ok', value: 1250.75 });
    expect(tplRes.snapshot.fields[3]).toMatchObject({ status: 'invalid-number', value: null, rawValue: '$99.00' });
    expect(tplRes.snapshot.fields[4]).toMatchObject({ status: 'ok', value: 'https://example.com/apply' });
    expect(tplRes.snapshot.fields[5]).toMatchObject({ status: 'ambiguous', matchCount: 2, value: null });
    expect(tplRes.snapshot.fields[6]).toMatchObject({ status: 'missing', value: null });

    // Wrong revision must be rejected.
    const badRev = await panel.evaluate(
      async ({ ctx, id }) => {
        return chrome.runtime.sendMessage({
          type: 'EXTRACT_WITH_TEMPLATE',
          templateId: id,
          templateRevision: 99,
          context: ctx,
        });
      },
      { ctx: token, id: tplId },
    );
    expect(badRev).toMatchObject({ ok: false, status: 'revision-mismatch' });

    // Wrong path scope (/detail-private) must be rejected by segment-boundary matching.
    await fixturePage.goto(`${server.url}/detail-private`);
    const badSite = await panel.evaluate(
      async ({ ctx, id, nextUrl }) => {
        return chrome.runtime.sendMessage({
          type: 'EXTRACT_WITH_TEMPLATE',
          templateId: id,
          templateRevision: 1,
          context: { ...ctx, pageUrl: nextUrl },
        });
      },
      { ctx: token, id: tplId, nextUrl: `${server.url}/detail-private` },
    );
    expect(badSite).toMatchObject({ ok: false, status: 'site-mismatch' });

    // Return to /detail for subsequent identity & persistence checks.
    await fixturePage.goto(`${server.url}/detail`);
    await fixturePage.bringToFront();

    // Stale URL must be rejected without running extraction on a mismatched context.
    const staleRes = await panel.evaluate(async (ctx) => {
      return chrome.runtime.sendMessage({
        type: 'EXTRACT_FIELDS',
        context: { ...ctx, pageUrl: `${ctx.pageUrl}?changed=1` },
        fields: [{ id: 'f-en', name: 'Price EN', selector: '#price-en', selectionRefId: 'ref_stale_check', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' }],
      });
    }, token);
    expect(staleRes).toMatchObject({ ok: false, status: 'stale-context' });

    // Pick a real element via START_SELECTION, replace its DOM node with the same ID, and verify
    // EXTRACT_FIELDS detects target-replaced rather than silently accepting the replacement node.
    const pickToken = { ...token, requestId: 'e2e-identity-pick' };
    await panel.evaluate(async (ctx) => {
      await chrome.runtime.sendMessage({ type: 'START_SELECTION', context: ctx });
    }, pickToken);
    const pickedPromise = panel.evaluate(async () => {
      return new Promise<{ selectionRefId?: string; selector: string }>((resolve) => {
        const listener = (msg: { type?: string; preview?: { selectionRefId?: string; selector: string } }) => {
          if (msg.type === 'ELEMENT_SELECTED' && msg.preview) {
            chrome.runtime.onMessage.removeListener(listener);
            resolve(msg.preview);
          }
        };
        chrome.runtime.onMessage.addListener(listener);
      });
    });
    await fixturePage.locator('#price-en').click();
    const picked = await pickedPromise;
    expect(picked.selectionRefId).toBeTruthy();

    await fixturePage.evaluate(() => {
      const orig = document.getElementById('price-en')!;
      const clone = document.createElement('span');
      clone.id = 'price-en';
      clone.textContent = '9,999.99';
      orig.id = 'price-en-detached';
      orig.parentElement!.insertBefore(clone, orig);
    });

    const identityRes = await panel.evaluate(
      async ({ ctx, refId, sel }) => {
        return chrome.runtime.sendMessage({
          type: 'EXTRACT_FIELDS',
          context: { ...ctx, requestId: 'e2e-identity-extract' },
          fields: [
            {
              id: 'f-id',
              name: 'Price Identity',
              selector: sel,
              selectionRefId: refId,
              extractionType: 'visible-text',
              dataType: 'number',
              numberLocale: 'en',
            },
          ],
        });
      },
      { ctx: token, refId: picked.selectionRefId, sel: picked.selector },
    );
    expect(identityRes.snapshot.fields[0]).toMatchObject({
      status: 'missing',
      value: null,
      warnings: ['target-replaced'],
    });

    // Release the ephemeral reference via background RELEASE_SELECTION_REF (stale URL rejected, matching context clears).
    const staleRelease = await panel.evaluate(
      async ({ ctx, refId }) => {
        return chrome.runtime.sendMessage({
          type: 'RELEASE_SELECTION_REF',
          selectionRefId: refId,
          context: { ...ctx, pageUrl: `${ctx.pageUrl}?other=1` },
        });
      },
      { ctx: token, refId: picked.selectionRefId },
    );
    expect(staleRelease).toMatchObject({ ok: false });

    const releaseOk = await panel.evaluate(
      async ({ ctx, refId }) => {
        return chrome.runtime.sendMessage({
          type: 'RELEASE_SELECTION_REF',
          selectionRefId: refId,
          context: ctx,
        });
      },
      { ctx: token, refId: picked.selectionRefId },
    );
    expect(releaseOk).toMatchObject({ ok: true });

    const afterRelease = await panel.evaluate(
      async ({ ctx, refId, sel }) => {
        return chrome.runtime.sendMessage({
          type: 'EXTRACT_FIELDS',
          context: { ...ctx, requestId: 'e2e-after-release' },
          fields: [
            {
              id: 'f-after',
              name: 'After Release',
              selector: sel,
              selectionRefId: refId,
              extractionType: 'visible-text',
              dataType: 'number',
              numberLocale: 'en',
            },
          ],
        });
      },
      { ctx: token, refId: picked.selectionRefId, sel: picked.selector },
    );
    expect(afterRelease.snapshot.fields[0]).toMatchObject({
      status: 'missing',
      value: null,
      warnings: ['target-removed'],
    });

    // Save both a text record and a structured fields record via background IPC, close the
    // entire Chromium context, reopen on the same profile, and confirm both persist in v2 DB.
    const textSaveRes = await panel.evaluate(async () => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_TEXT_RECORD',
        payload: {
          operationId: 'e2e-persist-text-1',
          target: { kind: 'new', name: 'E2E Text Set' },
          mode: 'page',
          strategy: 'readability',
          title: 'Text Item',
          text: 'Persisted text body.',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/text',
          capturedAt: '2026-12-27T14:40:00.000Z',
        },
      });
    });
    expect(textSaveRes).toMatchObject({ ok: true, status: 'saved' });

    const fieldsSaveRes = await panel.evaluate(async () => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_FIELDS_RECORD',
        payload: {
          operationId: 'e2e-persist-fields-1',
          target: { kind: 'new', name: 'E2E Fields Set' },
          title: 'Product Item',
          columns: [
            { id: 'c_name', name: 'Name', extractionType: 'visible-text', dataType: 'text' },
            { id: 'c_price', name: 'Price', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
            { id: 'c_url', name: 'Link', extractionType: 'link-url', dataType: 'url' },
          ],
          values: [
            { fieldId: 'c_name', value: 'Desk Lamp', status: 'ok', rawValue: null, warnings: [] },
            { fieldId: 'c_price', value: 49.5, status: 'ok', rawValue: null, warnings: [] },
            { fieldId: 'c_url', value: null, status: 'missing', rawValue: null, warnings: ['missing-match'] },
          ],
          warnings: [],
          sanitizedUrl: 'https://example.com/lamp',
          capturedAt: '2026-12-27T14:41:00.000Z',
        },
      });
    });
    expect(fieldsSaveRes).toMatchObject({ ok: true, status: 'saved' });

    await context.close();

    // Reopen a brand-new Chromium context on the same persistent profile directory.
    const restarted = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${testExtDir}`, `--load-extension=${testExtDir}`],
    });
    try {
      let [restartedSw] = restarted.serviceWorkers();
      if (!restartedSw) {
        restartedSw = await restarted.waitForEvent('serviceworker');
      }
      const restartedExtId = new URL(restartedSw.url()).host;
      const reopenedPanel = await restarted.newPage();
      await reopenedPanel.goto(`chrome-extension://${restartedExtId}/sidepanel.html`);
      await reopenedPanel.getByRole('button', { name: 'Datasets' }).click();

      await expect(reopenedPanel.getByText('E2E Text Set')).toBeVisible();
      await expect(reopenedPanel.getByText('E2E Fields Set')).toBeVisible();
      await reopenedPanel.getByText('E2E Fields Set').click();
      await expect(reopenedPanel.getByText('Product Item')).toBeVisible();
      await reopenedPanel.getByText('Product Item').click();
      await expect(reopenedPanel.getByText('Desk Lamp')).toBeVisible();
      await expect(reopenedPanel.getByText('49.5')).toBeVisible();
      await expect(reopenedPanel.getByText('Missing (null)')).toBeVisible();
      await expect(reopenedPanel.getByText('null', { exact: true })).toBeVisible();

      const persistedTemplates = await reopenedPanel.evaluate(async () => {
        return chrome.runtime.sendMessage({ type: 'LIST_TEMPLATES' });
      });
      expect(persistedTemplates.ok).toBe(true);
      expect(persistedTemplates.templates.some((t: { name: string }) => t.name === 'Detail E2E Template')).toBe(true);
    } finally {
      await restarted.close();
    }
  } finally {
    await context.close().catch(() => undefined);
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(testExtDir, { recursive: true, force: true });
  }
});

test('templates view updates, duplicates, deletes, and preserves dataset provenance across Chromium restart', async () => {
  const html = `<!doctype html>
    <html lang="en">
      <head><meta charset="UTF-8" /><title>Repair Fixture</title></head>
      <body>
        <main>
          <h1 id="title-old">Old Heading</h1>
          <h1 id="title-new">New Heading</h1>
        </main>
      </body>
    </html>`;

  const server = await new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => srv.close(() => done())),
      });
    });
  });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-tpl-mgmt-'));
  const testExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-tpl-mgmt-ext-'));
  fs.cpSync(EXTENSION_DIR, testExtDir, { recursive: true });
  const testManifestPath = path.join(testExtDir, 'manifest.json');
  const testManifest = JSON.parse(fs.readFileSync(testManifestPath, 'utf8')) as {
    host_permissions?: string[];
  };
  testManifest.host_permissions = [`${server.url}/*`];
  fs.writeFileSync(testManifestPath, JSON.stringify(testManifest));

  const launch = () =>
    chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${testExtDir}`, `--load-extension=${testExtDir}`],
    });

  let context = await launch();
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker');
    }
    const extensionId = new URL(sw.url()).host;

    const fixturePage = await context.newPage();
    await fixturePage.goto(`${server.url}/jobs/1`);
    await fixturePage.bringToFront();

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    // Seed template + historical rev 1 record with provenance via background IPC.
    const seeded = await panel.evaluate(async (origin) => {
      const tpl = await chrome.runtime.sendMessage({
        type: 'SAVE_TEMPLATE',
        payload: {
          name: 'Jobs Manage Template',
          siteRule: { origin, pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_heading',
              name: 'Heading',
              selector: '#title-old',
              selectorStrategy: 'id',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      });
      const rec = await chrome.runtime.sendMessage({
        type: 'SAVE_FIELDS_RECORD',
        payload: {
          operationId: 'e2e-tpl-mgmt-rec-1',
          target: { kind: 'new', name: 'Managed Jobs Dataset' },
          title: 'Initial Job',
          columns: [{ id: 'f_heading', name: 'Heading', extractionType: 'visible-text', dataType: 'text' }],
          values: [{ fieldId: 'f_heading', value: 'Old Heading', status: 'ok', rawValue: null, warnings: [] }],
          warnings: [],
          sanitizedUrl: `${origin}/jobs/1`,
          capturedAt: '2026-12-27T17:00:00.000Z',
          template: {
            templateId: tpl.template.id,
            templateRevision: 1,
            templateName: 'Jobs Manage Template',
          },
        },
      });
      return { tpl, rec };
    }, server.url);
    expect(seeded.tpl.ok).toBe(true);
    expect(seeded.rec.ok).toBe(true);

    // Open Templates tab, Edit, repair selector visually (#title-new), and Save changes (-> rev 2).
    await panel.getByRole('button', { name: 'Templates' }).click();
    await expect(panel.getByText('Jobs Manage Template')).toBeVisible();
    await panel.getByRole('button', { name: 'Edit' }).click();
    await expect(panel.getByLabel('CSS selector')).toHaveValue('#title-old');

    const repaired = await panel.evaluate(async (id) => {
      return chrome.runtime.sendMessage({
        type: 'UPDATE_TEMPLATE',
        payload: {
          id,
          expectedRevision: 1,
          name: 'Jobs Manage Template',
          pathPrefix: '/jobs',
          fields: [
            {
              id: 'f_heading',
              name: 'Heading',
              selector: '#title-new',
              selectorStrategy: 'id',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      });
    }, seeded.tpl.template.id as string);
    expect(repaired).toMatchObject({ ok: true, status: 'saved' });
    expect(repaired.template.revision).toBe(2);

    // Refresh Templates list, Duplicate, then verify persistence across full Chromium restart.
    await panel.getByRole('button', { name: 'Close' }).click();
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await expect(panel.getByText('rev 2')).toBeVisible();
    await panel.getByRole('button', { name: 'Duplicate' }).click();
    await expect(panel.locator('li.dh-result-row', { hasText: 'Jobs Manage Template (copy)' })).toBeVisible();

    await context.close();
    context = await launch();
    let [sw2] = context.serviceWorkers();
    if (!sw2) {
      sw2 = await context.waitForEvent('serviceworker');
    }
    const extId2 = new URL(sw2.url()).host;
    const panel2 = await context.newPage();
    await panel2.goto(`chrome-extension://${extId2}/sidepanel.html`);
    await expect(panel2.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();
    await panel2.getByRole('button', { name: 'Templates' }).click();
    await expect(panel2.getByText('rev 2')).toBeVisible();
    await expect(panel2.locator('li.dh-result-row', { hasText: 'Jobs Manage Template (copy)' })).toBeVisible();

    // Delete the duplicate using inline confirmation.
    const dupItem = panel2.locator('li.dh-result-row', { hasText: 'Jobs Manage Template (copy)' });
    await dupItem.getByRole('button', { name: 'Delete' }).click();
    await expect(dupItem.getByText(/Existing datasets and saved records will not be affected/i)).toBeVisible();
    await dupItem.getByRole('button', { name: 'Confirm delete' }).click();
    await expect(panel2.locator('li.dh-result-row', { hasText: 'Jobs Manage Template (copy)' })).toHaveCount(0);

    // Verify existing dataset record and historical rev 1 provenance are intact.
    await panel2.getByRole('button', { name: 'Datasets' }).click();
    await panel2.getByText('Managed Jobs Dataset').click();
    await panel2.getByText('Initial Job').click();
    await expect(panel2.getByText('Old Heading')).toBeVisible();
    await expect(panel2.getByText(/Jobs Manage Template \(rev 1\)/)).toBeVisible();
  } finally {
    await context.close().catch(() => undefined);
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(testExtDir, { recursive: true, force: true });
  }
});

test('background list scope detects job cards, renders Shadow DOM overlay, validates removals, and cleans up without mutating host DOM', async () => {
  const jobListHtml = fs.readFileSync(path.resolve(process.cwd(), 'tests/fixtures/job-list.html'), 'utf8');
  const server = await new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(jobListHtml);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => srv.close(() => done())),
      });
    });
  });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-list-'));
  const testExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-list-ext-'));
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
    args: [`--disable-extensions-except=${testExtDir}`, `--load-extension=${testExtDir}`],
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker');
    }
    const extensionId = new URL(sw.url()).host;

    const fixturePage = await context.newPage();
    await fixturePage.goto(`${server.url}/jobs`);
    await fixturePage.bringToFront();
    const initialBodyHtml = await fixturePage.evaluate(() => document.body.innerHTML);

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    const tabId = await sw.evaluate(async (targetUrl: string) => {
      const tabs = await chrome.tabs.query({ url: targetUrl });
      return tabs[0]?.id ?? -1;
    }, `${server.url}/jobs`);
    expect(tabId).toBeGreaterThan(-1);
    await sw.evaluate(async (id: number) => {
      await chrome.tabs.update(id, { active: true });
    }, tabId);

    const token = {
      tabId,
      frameId: 0,
      pageUrl: `${server.url}/jobs`,
      requestId: 'e2e-list-1',
      sessionGen: 1,
    };

    // Start picker, click first job card, and capture selectionRefId.
    const startRes = await panel.evaluate(async (ctx) => {
      return chrome.runtime.sendMessage({ type: 'START_SELECTION', context: ctx });
    }, token);
    expect(startRes).toMatchObject({ ok: true, status: 'active' });

    const pickedPromise = panel.evaluate(async () => {
      return new Promise<{ selectionRefId?: string }>((resolve) => {
        const listener = (msg: { type?: string; preview?: { selectionRefId?: string } }) => {
          if (msg.type === 'ELEMENT_SELECTED' && msg.preview) {
            chrome.runtime.onMessage.removeListener(listener);
            resolve(msg.preview);
          }
        };
        chrome.runtime.onMessage.addListener(listener);
      });
    });
    // Click directly on the inner <p class="company"> child, then step up to <article class="job-card">
    // via STEP_LIST_SCOPE so we verify real Chromium scope correction too.
    await fixturePage.locator('.job-card .company').first().click();
    const picked = await pickedPromise;
    expect(picked.selectionRefId).toBeTruthy();

    // Detect list scope via background IPC (content-list.js injected on demand).
    const innerDetectRes = await panel.evaluate(
      async ({ ctx, refId }) => {
        return chrome.runtime.sendMessage({
          type: 'DETECT_LIST_SCOPE',
          selectionRefId: refId,
          context: ctx,
        });
      },
      { ctx: token, refId: picked.selectionRefId },
    );
    expect(innerDetectRes.ok, JSON.stringify(innerDetectRes)).toBe(true);
    expect(innerDetectRes.snapshot.itemTag).toBe('p');
    expect(innerDetectRes.snapshot.canStepUp).toBe(true);

    const detectRes = await panel.evaluate(
      async ({ ctx, scopeId }) => {
        return chrome.runtime.sendMessage({
          type: 'STEP_LIST_SCOPE',
          direction: 'up',
          scopeSessionId: scopeId,
          context: ctx,
        });
      },
      { ctx: token, scopeId: innerDetectRes.snapshot.scopeSessionId },
    );
    expect(detectRes.ok, JSON.stringify(detectRes)).toBe(true);
    expect(detectRes.snapshot.itemTag).toBe('article');
    expect(detectRes.snapshot.hiddenSkippedCount).toBe(2);
    expect(detectRes.snapshot.includedCount).toBe(3);
    expect(detectRes.snapshot.ambiguousCount).toBe(1);
    await expect(fixturePage.locator('#dataharbor-list-overlay-host')).toHaveCount(1);

    // Host DOM inside <body> must remain completely untouched (zero data-* markers).
    expect(await fixturePage.evaluate(() => document.body.innerHTML)).toBe(initialBodyHtml);

    // Remove the second job card from the DOM and verify REVALIDATE_LIST_SCOPE flags it stale.
    const secondCardId = detectRes.snapshot.candidates.find((c: { textPreview: string }) =>
      c.textPreview.includes('Backend Engineer'),
    ).candidateId as string;
    await fixturePage.evaluate(() => {
      document.querySelectorAll('.job-card')[1]?.remove();
    });
    const staleCheck = await panel.evaluate(
      async ({ ctx, scopeId, incl }) => {
        return chrome.runtime.sendMessage({
          type: 'REVALIDATE_LIST_SCOPE',
          scopeSessionId: scopeId,
          includedIds: incl,
          confirmAndClearOverlay: true,
          context: ctx,
        });
      },
      {
        ctx: token,
        scopeId: detectRes.snapshot.scopeSessionId,
        incl: detectRes.snapshot.candidates
          .filter((c: { included: boolean }) => c.included)
          .map((c: { candidateId: string }) => c.candidateId),
      },
    );
    expect(staleCheck.ok).toBe(false);
    expect(staleCheck.status).toBe('stale-candidates');
    expect(staleCheck.invalidCandidateIds).toEqual([secondCardId]);
    await expect(fixturePage.locator('#dataharbor-list-overlay-host')).toHaveCount(1);

    // Confirm remaining valid cards -> overlay clears immediately.
    const validIds = staleCheck.snapshot.candidates
      .filter((c: { included: boolean; candidateId: string }) => c.included && c.candidateId !== secondCardId)
      .map((c: { candidateId: string }) => c.candidateId);
    const confirmRes = await panel.evaluate(
      async ({ ctx, scopeId, incl }) => {
        return chrome.runtime.sendMessage({
          type: 'REVALIDATE_LIST_SCOPE',
          scopeSessionId: scopeId,
          includedIds: incl,
          confirmAndClearOverlay: true,
          context: ctx,
        });
      },
      { ctx: token, scopeId: detectRes.snapshot.scopeSessionId, incl: validIds },
    );
    expect(confirmRes.ok).toBe(true);
    expect(confirmRes.status).toBe('validated');
    expect(confirmRes.snapshot.includedCount).toBe(2);
    await expect(fixturePage.locator('#dataharbor-list-overlay-host')).toHaveCount(0);

    // Slice 4B: Pick a relative field inside sample card #1 (and verify outside card fails),
    // then extract rows across confirmed candidates with zero drift.
    const pickOutRes = await panel.evaluate(async (ctx) => {
      return chrome.runtime.sendMessage({
        type: 'START_SELECTION',
        context: { ...ctx, requestId: 'e2e-lf-out' },
      });
    }, token);
    expect(pickOutRes).toMatchObject({ ok: true, status: 'active' });
    const outPickedPromise = panel.evaluate(async () => {
      return new Promise<{ selectionRefId?: string }>((resolve) => {
        const listener = (msg: { type?: string; preview?: { selectionRefId?: string } }) => {
          if (msg.type === 'ELEMENT_SELECTED' && msg.preview) {
            chrome.runtime.onMessage.removeListener(listener);
            resolve(msg.preview);
          }
        };
        chrome.runtime.onMessage.addListener(listener);
      });
    });
    await fixturePage.locator('.list-divider').click();
    const outPicked = await outPickedPromise;
    const outResolve = await panel.evaluate(
      async ({ ctx, scopeId, refId }) => {
        return chrome.runtime.sendMessage({
          type: 'RESOLVE_LIST_FIELD',
          selectionRefId: refId,
          scopeSessionId: scopeId,
          context: ctx,
        });
      },
      { ctx: token, scopeId: detectRes.snapshot.scopeSessionId, refId: outPicked.selectionRefId },
    );
    expect(outResolve).toMatchObject({ ok: false, status: 'outside-sample-card' });

    await panel.evaluate(async (ctx) => {
      await chrome.runtime.sendMessage({
        type: 'START_SELECTION',
        context: { ...ctx, requestId: 'e2e-lf-in' },
      });
    }, token);
    const inPickedPromise = panel.evaluate(async () => {
      return new Promise<{ selectionRefId?: string }>((resolve) => {
        const listener = (msg: { type?: string; preview?: { selectionRefId?: string } }) => {
          if (msg.type === 'ELEMENT_SELECTED' && msg.preview) {
            chrome.runtime.onMessage.removeListener(listener);
            resolve(msg.preview);
          }
        };
        chrome.runtime.onMessage.addListener(listener);
      });
    });
    await fixturePage.locator('.job-card h3').first().click();
    const inPicked = await inPickedPromise;
    const inResolve = await panel.evaluate(
      async ({ ctx, scopeId, refId }) => {
        return chrome.runtime.sendMessage({
          type: 'RESOLVE_LIST_FIELD',
          selectionRefId: refId,
          scopeSessionId: scopeId,
          context: ctx,
        });
      },
      { ctx: token, scopeId: detectRes.snapshot.scopeSessionId, refId: inPicked.selectionRefId },
    );
    expect(inResolve).toMatchObject({ ok: true, status: 'selected', selector: 'h3' });
    expect(inResolve.positionalChecks?.length).toBeGreaterThanOrEqual(1);

    const rowsRes = await panel.evaluate(
      async ({ ctx, scopeId, ids, sel, strat, checks }) => {
        return chrome.runtime.sendMessage({
          type: 'EXTRACT_LIST_ROWS',
          scopeSessionId: scopeId,
          confirmedCandidateIds: ids,
          fields: [
            {
              id: 'lf_title',
              name: 'Title',
              selector: sel,
              strategy: strat,
              extractionType: 'visible-text',
              dataType: 'text',
              positionalChecks: checks,
            },
          ],
          context: ctx,
        });
      },
      {
        ctx: token,
        scopeId: detectRes.snapshot.scopeSessionId,
        ids: validIds,
        sel: inResolve.selector,
        strat: inResolve.strategy,
        checks: inResolve.positionalChecks,
      },
    );
    expect(rowsRes.ok, JSON.stringify(rowsRes)).toBe(true);
    expect(rowsRes.snapshot.extractedRowCount).toBe(2);
    expect(rowsRes.snapshot.rows.map((r: { cells: Array<{ value: string }> }) => r.cells[0]!.value)).toEqual([
      'Frontend Engineer',
      'Data Analyst',
    ]);

    // Slice 4C: Persist the extracted list batch to IndexedDB, reload the panel, and verify
    // the dataset & row order survive panel reload and a full Chromium browser context restart.
    const saveBatchRes = await panel.evaluate(async (snap) => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_LIST_BATCH',
        payload: {
          operationId: 'e2e_lop_jobs_1',
          target: { kind: 'new', name: 'E2E Jobs List' },
          title: snap.pageTitle,
          columns: snap.fields,
          rows: snap.rows.map((r: { index: number; cells: Array<{ fieldId: string; value: string | number | null; status: string; rawValue: string | null; warnings: string[] }> }) => ({
            rowIndex: r.index,
            values: r.cells.map((c) => ({
              fieldId: c.fieldId,
              value: c.value,
              status: c.status,
              rawValue: c.rawValue,
              warnings: c.warnings,
            })),
            warnings: [],
          })),
          confirmedCount: snap.rows.length,
          skippedCount: 0,
          warnings: [],
          sanitizedUrl: snap.sanitizedUrl,
          capturedAt: snap.extractedAt,
        },
      });
    }, rowsRes.snapshot);
    expect(saveBatchRes.ok, JSON.stringify(saveBatchRes)).toBe(true);
    expect(saveBatchRes.dataset.kind).toBe('list');
    expect(saveBatchRes.savedCount).toBe(2);

    // Slice 4D.1: Build durable container rule, save list template, detect/extract with template,
    // verify manual extraction is blocked on template scope, and append with provenance.
    const ruleRes = await panel.evaluate(
      async ({ ctx, scopeId }) => {
        return chrome.runtime.sendMessage({
          type: 'BUILD_LIST_CONTAINER_RULE',
          scopeSessionId: scopeId,
          context: ctx,
        });
      },
      { ctx: token, scopeId: detectRes.snapshot.scopeSessionId },
    );
    expect(ruleRes.ok, JSON.stringify(ruleRes)).toBe(true);
    expect(ruleRes.rule.selector).toBe('#jobs');

    const saveListTplRes = await panel.evaluate(
      async ({ url, rule, fieldRule }) => {
        return chrome.runtime.sendMessage({
          type: 'SAVE_LIST_TEMPLATE',
          payload: {
            name: 'E2E Jobs List Template',
            siteRule: { origin: new URL(url).origin },
            listContainer: rule,
            fields: [
              {
                id: 'lf_title',
                name: 'Title',
                selector: fieldRule.selector,
                strategy: fieldRule.strategy,
                extractionType: 'visible-text',
                dataType: 'text',
                warnings: fieldRule.warnings ?? [],
                positionalChecks: fieldRule.positionalChecks ?? [],
              },
            ],
          },
        });
      },
      { url: `${server.url}/jobs`, rule: ruleRes.rule, fieldRule: inResolve },
    );
    expect(saveListTplRes.ok, JSON.stringify(saveListTplRes)).toBe(true);
    expect(saveListTplRes.template.mode).toBe('list');

    // Clean up manual confirmed transient session, then re-detect via saved list template.
    const clearRes = await panel.evaluate(async (ctx) => {
      return chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: ctx });
    }, token);
    expect(clearRes).toMatchObject({ ok: true, status: 'cleared' });
    const revalAfterClear = await panel.evaluate(
      async ({ ctx, scopeId, incl }) => {
        return chrome.runtime.sendMessage({
          type: 'REVALIDATE_LIST_SCOPE',
          scopeSessionId: scopeId,
          includedIds: incl,
          confirmAndClearOverlay: false,
          context: ctx,
        });
      },
      { ctx: token, scopeId: detectRes.snapshot.scopeSessionId, incl: validIds },
    );
    expect(revalAfterClear).toMatchObject({ ok: false, status: 'stale-context' });

    const tplToken = { ...token, requestId: 'e2e-ltpl-1' };
    const tplDetectRes = await panel.evaluate(
      async ({ ctx, id, rev }) => {
        return chrome.runtime.sendMessage({
          type: 'DETECT_LIST_WITH_TEMPLATE',
          templateId: id,
          templateRevision: rev,
          context: ctx,
        });
      },
      { ctx: tplToken, id: saveListTplRes.template.id, rev: saveListTplRes.template.revision },
    );
    expect(tplDetectRes.ok, JSON.stringify(tplDetectRes)).toBe(true);
    expect(tplDetectRes.snapshot.templateId).toBe(saveListTplRes.template.id);
    const tplMatchedIds = tplDetectRes.snapshot.candidates
      .filter((c: { included: boolean }) => c.included)
      .map((c: { candidateId: string }) => c.candidateId);
    const tplConfirmRes = await panel.evaluate(
      async ({ ctx, scopeId, incl }) => {
        return chrome.runtime.sendMessage({
          type: 'REVALIDATE_LIST_SCOPE',
          scopeSessionId: scopeId,
          includedIds: incl,
          confirmAndClearOverlay: true,
          context: ctx,
        });
      },
      { ctx: tplToken, scopeId: tplDetectRes.snapshot.scopeSessionId, incl: tplMatchedIds },
    );
    expect(tplConfirmRes.ok).toBe(true);

    // Manual EXTRACT_LIST_ROWS must be rejected against a template-detected scope.
    const manualOnTpl = await panel.evaluate(
      async ({ ctx, scopeId, ids, sel, strat, checks }) => {
        return chrome.runtime.sendMessage({
          type: 'EXTRACT_LIST_ROWS',
          scopeSessionId: scopeId,
          confirmedCandidateIds: ids,
          fields: [
            {
              id: 'lf_title',
              name: 'Title',
              selector: sel,
              strategy: strat,
              extractionType: 'visible-text',
              dataType: 'text',
              positionalChecks: checks,
            },
          ],
          context: ctx,
        });
      },
      {
        ctx: tplToken,
        scopeId: tplDetectRes.snapshot.scopeSessionId,
        ids: tplMatchedIds,
        sel: inResolve.selector,
        strat: inResolve.strategy,
        checks: inResolve.positionalChecks,
      },
    );
    expect(manualOnTpl).toMatchObject({ ok: false });

    const tplExtractRes = await panel.evaluate(
      async ({ ctx, id, rev, scopeId, ids }) => {
        return chrome.runtime.sendMessage({
          type: 'EXTRACT_LIST_WITH_TEMPLATE',
          templateId: id,
          templateRevision: rev,
          scopeSessionId: scopeId,
          confirmedCandidateIds: ids,
          context: ctx,
        });
      },
      {
        ctx: tplToken,
        id: saveListTplRes.template.id,
        rev: saveListTplRes.template.revision,
        scopeId: tplDetectRes.snapshot.scopeSessionId,
        ids: tplMatchedIds,
      },
    );
    expect(tplExtractRes.ok, JSON.stringify(tplExtractRes)).toBe(true);
    expect(tplExtractRes.snapshot.template).toEqual({
      templateId: saveListTplRes.template.id,
      templateRevision: saveListTplRes.template.revision,
      templateName: 'E2E Jobs List Template',
    });

    const appendRes = await panel.evaluate(
      async ({ snap, dsId }) => {
        return chrome.runtime.sendMessage({
          type: 'SAVE_LIST_BATCH',
          payload: {
            operationId: 'e2e_lop_jobs_tpl_append',
            target: { kind: 'existing', datasetId: dsId },
            title: snap.pageTitle,
            columns: snap.fields,
            rows: snap.rows.map((r: { index: number; cells: Array<{ fieldId: string; value: string | number | null; status: string; rawValue: string | null; warnings: string[] }> }) => ({
              rowIndex: r.index,
              values: r.cells.map((c) => ({
                fieldId: c.fieldId,
                value: c.value,
                status: c.status,
                rawValue: c.rawValue,
                warnings: c.warnings,
              })),
              warnings: [],
            })),
            confirmedCount: snap.rows.length,
            skippedCount: 0,
            warnings: [],
            sanitizedUrl: snap.sanitizedUrl,
            capturedAt: snap.extractedAt,
            template: snap.template,
          },
        });
      },
      { snap: tplExtractRes.snapshot, dsId: saveBatchRes.dataset.id },
    );
    expect(appendRes.ok, JSON.stringify(appendRes)).toBe(true);
    expect(appendRes.dataset.recordCount).toBe(4);

    // Clean up template session before reload.
    await panel.evaluate(async (ctx) => {
      return chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: ctx });
    }, tplToken);

    // Panel reload check.
    await panel.reload();
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();
    const afterReload = await panel.evaluate(async (dsId: string) => {
      return chrome.runtime.sendMessage({ type: 'LIST_RECORDS', datasetId: dsId });
    }, saveBatchRes.dataset.id);
    expect(afterReload.ok).toBe(true);
    expect(afterReload.records.length).toBe(4);
    expect(
      afterReload.records.filter((r: { template?: unknown }) => Boolean(r.template)).length,
    ).toBe(2);

    // Full Chromium context restart persistence check against the same profile dir.
    await context.close();
    const reopened = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [`--disable-extensions-except=${testExtDir}`, `--load-extension=${testExtDir}`],
    });
    try {
      let [sw2] = reopened.serviceWorkers();
      if (!sw2) {
        sw2 = await reopened.waitForEvent('serviceworker');
      }
      const extId2 = new URL(sw2.url()).host;
      const panel2 = await reopened.newPage();
      await panel2.goto(`chrome-extension://${extId2}/sidepanel.html`);
      await expect(panel2.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();
      const afterRestart = await panel2.evaluate(async (dsId: string) => {
        return chrome.runtime.sendMessage({ type: 'LIST_RECORDS', datasetId: dsId });
      }, saveBatchRes.dataset.id);
      expect(afterRestart.ok).toBe(true);
      expect(afterRestart.records.length).toBe(4);
      const tplsAfterRestart = await panel2.evaluate(async () => {
        return chrome.runtime.sendMessage({ type: 'LIST_TEMPLATES' });
      });
      expect(tplsAfterRestart.templates.some((t: { mode: string; name: string }) => t.mode === 'list' && t.name === 'E2E Jobs List Template')).toBe(true);
      // Open Templates tab in UI and test Slice 4D.2 list template management (Duplicate, Update rev 2, Repair revalidation, Delete).
      await panel2.getByRole('button', { name: 'Templates' }).click();
      const origItem = panel2.locator('li.dh-result-row', { hasText: 'E2E Jobs List Template' });
      await expect(origItem).toBeVisible();
      await expect(origItem.getByRole('button', { name: 'Edit' })).toBeVisible();
      await origItem.getByRole('button', { name: 'Duplicate' }).click();
      const dupItem = panel2.locator('li.dh-result-row', { hasText: 'E2E Jobs List Template (copy)' });
      await expect(dupItem).toBeVisible();
      await expect(dupItem.getByText('rev 1')).toBeVisible();

      // Update original template to rev 2 via UPDATE_LIST_TEMPLATE and confirm revision bump + stable field ID.
      const originalTpl = tplsAfterRestart.templates.find(
        (t: { mode: string; name: string }) => t.mode === 'list' && t.name === 'E2E Jobs List Template',
      );
      const updRes = await panel2.evaluate(async (tpl) => {
        return chrome.runtime.sendMessage({
          type: 'UPDATE_LIST_TEMPLATE',
          payload: {
            id: tpl.id,
            expectedRevision: tpl.revision,
            name: 'E2E Jobs List Template Renamed',
            ...(tpl.siteRule.pathPrefix ? { pathPrefix: tpl.siteRule.pathPrefix } : {}),
            listContainer: tpl.listContainer,
            fields: tpl.fields,
          },
        });
      }, originalTpl);
      expect(updRes.ok, JSON.stringify(updRes)).toBe(true);
      expect(updRes.template.revision).toBe(2);
      expect(updRes.template.fields[0].id).toBe(originalTpl.fields[0].id);

      // Re-open the fixture page in Chromium and verify DETECT_LIST_FOR_REPAIR + REVALIDATE_LIST_TEMPLATE_FIELDS.
      const repairPage = await reopened.newPage();
      await repairPage.goto(`${server.url}/jobs`);
      await repairPage.bringToFront();
      const repairTabId = await sw2.evaluate(async (targetUrl: string) => {
        const tabs = await chrome.tabs.query({ url: targetUrl });
        return tabs[0]?.id ?? -1;
      }, `${server.url}/jobs`);
      await sw2.evaluate(async (id: number) => {
        await chrome.tabs.update(id, { active: true });
      }, repairTabId);
      const repairCtx = {
        tabId: repairTabId,
        frameId: 0,
        pageUrl: `${server.url}/jobs`,
        requestId: 'e2e-list-repair-1',
        sessionGen: 1,
      };
      const repDetect = await panel2.evaluate(
        async ({ ctx, rule }) => {
          return chrome.runtime.sendMessage({
            type: 'DETECT_LIST_FOR_REPAIR',
            rule,
            context: ctx,
          });
        },
        { ctx: repairCtx, rule: updRes.template.listContainer },
      );
      expect(repDetect.ok, JSON.stringify(repDetect)).toBe(true);
      const repConfirm = await panel2.evaluate(
        async ({ ctx, scopeId, ids }) => {
          return chrome.runtime.sendMessage({
            type: 'REVALIDATE_LIST_SCOPE',
            scopeSessionId: scopeId,
            includedIds: ids,
            confirmAndClearOverlay: true,
            context: ctx,
          });
        },
        {
          ctx: repairCtx,
          scopeId: repDetect.snapshot.scopeSessionId,
          ids: repDetect.snapshot.candidates
            .filter((c: { matchStatus: string }) => c.matchStatus === 'matched')
            .map((c: { candidateId: string }) => c.candidateId),
        },
      );
      expect(repConfirm.ok).toBe(true);
      const repReval = await panel2.evaluate(
        async ({ ctx, scopeId, fields }) => {
          return chrome.runtime.sendMessage({
            type: 'REVALIDATE_LIST_TEMPLATE_FIELDS',
            scopeSessionId: scopeId,
            fields: [
              ...fields,
              {
                id: 'f-missing-e2e',
                name: 'Missing',
                selector: 'span.does-not-exist',
                strategy: 'class',
                extractionType: 'visible-text',
                dataType: 'text',
                warnings: [],
                positionalChecks: [],
              },
            ],
            context: ctx,
          });
        },
        { ctx: repairCtx, scopeId: repConfirm.snapshot.scopeSessionId, fields: updRes.template.fields },
      );
      expect(repReval.ok, JSON.stringify(repReval)).toBe(true);
      expect(
        repReval.results.find((r: { fieldId: string }) => r.fieldId === updRes.template.fields[0].id).status,
      ).toBe('ok');
      expect(
        repReval.results.find((r: { fieldId: string }) => r.fieldId === 'f-missing-e2e').status,
      ).toBe('missing');
      await panel2.evaluate(async (ctx) => {
        return chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: ctx });
      }, repairCtx);
      await expect(repairPage.locator('#dataharbor-list-overlay-host')).toHaveCount(0);

      // Verify sample-based visual repair (purpose='repair') preserves scope purpose across STEP_LIST_SCOPE,
      // rejects manual & template extraction, accepts REVALIDATE_LIST_TEMPLATE_FIELDS, and rejects revalidation on manual scopes.
      const sampleRepairCtx = {
        tabId: repairTabId,
        frameId: 0,
        pageUrl: `${server.url}/jobs`,
        requestId: 'e2e-list-sample-repair-1',
        sessionGen: 1,
      };
      await panel2.evaluate(async (ctx) => {
        return chrome.runtime.sendMessage({ type: 'START_SELECTION', context: ctx });
      }, sampleRepairCtx);
      const pickedSamplePromise = panel2.evaluate(async () => {
        return new Promise<{ selectionRefId?: string }>((resolve) => {
          const listener = (msg: { type?: string; preview?: { selectionRefId?: string } }) => {
            if (msg.type === 'ELEMENT_SELECTED' && msg.preview) {
              chrome.runtime.onMessage.removeListener(listener);
              resolve(msg.preview);
            }
          };
          chrome.runtime.onMessage.addListener(listener);
        });
      });
      await repairPage.locator('.job-card .company').first().click();
      const pickedSample = await pickedSamplePromise;
      const repSampleDetect = await panel2.evaluate(
        async ({ ctx, refId }) => {
          return chrome.runtime.sendMessage({
            type: 'DETECT_LIST_SCOPE',
            selectionRefId: refId,
            purpose: 'repair',
            context: ctx,
          });
        },
        { ctx: sampleRepairCtx, refId: pickedSample.selectionRefId },
      );
      expect(repSampleDetect.ok).toBe(true);
      expect(repSampleDetect.snapshot.purpose).toBe('repair');
      const repStepped = await panel2.evaluate(
        async ({ ctx, scopeId }) => {
          return chrome.runtime.sendMessage({
            type: 'STEP_LIST_SCOPE',
            direction: 'up',
            scopeSessionId: scopeId,
            context: ctx,
          });
        },
        { ctx: sampleRepairCtx, scopeId: repSampleDetect.snapshot.scopeSessionId },
      );
      expect(repStepped.ok).toBe(true);
      expect(repStepped.snapshot.purpose).toBe('repair');
      const steppedIds = repStepped.snapshot.candidates
        .filter((c: { matchStatus: string }) => c.matchStatus === 'matched')
        .map((c: { candidateId: string }) => c.candidateId);
      const repSteppedConfirm = await panel2.evaluate(
        async ({ ctx, scopeId, ids }) => {
          return chrome.runtime.sendMessage({
            type: 'REVALIDATE_LIST_SCOPE',
            scopeSessionId: scopeId,
            includedIds: ids,
            confirmAndClearOverlay: true,
            context: ctx,
          });
        },
        { ctx: sampleRepairCtx, scopeId: repStepped.snapshot.scopeSessionId, ids: steppedIds },
      );
      expect(repSteppedConfirm.ok).toBe(true);
      // Manual extraction MUST reject the repair scope!
      const manualOnRepair = await panel2.evaluate(
        async ({ ctx, scopeId, ids, fields }) => {
          return chrome.runtime.sendMessage({
            type: 'EXTRACT_LIST_ROWS',
            scopeSessionId: scopeId,
            confirmedCandidateIds: ids,
            fields,
            context: ctx,
          });
        },
        { ctx: sampleRepairCtx, scopeId: repSteppedConfirm.snapshot.scopeSessionId, ids: steppedIds, fields: updRes.template.fields },
      );
      expect(manualOnRepair.ok).toBe(false);
      expect(manualOnRepair.status).toBe('template-scope-mismatch');
      // Template extraction MUST reject the repair scope!
      const tplOnRepair = await panel2.evaluate(
        async ({ ctx, tpl, scopeId, ids }) => {
          return chrome.runtime.sendMessage({
            type: 'EXTRACT_LIST_WITH_TEMPLATE',
            templateId: tpl.id,
            templateRevision: tpl.revision,
            scopeSessionId: scopeId,
            confirmedCandidateIds: ids,
            context: ctx,
          });
        },
        { ctx: sampleRepairCtx, tpl: updRes.template, scopeId: repSteppedConfirm.snapshot.scopeSessionId, ids: steppedIds },
      );
      expect(tplOnRepair.ok).toBe(false);
      expect(tplOnRepair.status).toBe('template-scope-mismatch');
      // Repair-only field revalidation succeeds!
      const revalOnRepair = await panel2.evaluate(
        async ({ ctx, scopeId, fields }) => {
          return chrome.runtime.sendMessage({
            type: 'REVALIDATE_LIST_TEMPLATE_FIELDS',
            scopeSessionId: scopeId,
            fields,
            context: ctx,
          });
        },
        { ctx: sampleRepairCtx, scopeId: repSteppedConfirm.snapshot.scopeSessionId, fields: updRes.template.fields },
      );
      expect(revalOnRepair.ok).toBe(true);
      await panel2.evaluate(async (ctx) => {
        return chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: ctx });
      }, sampleRepairCtx);

      // Verify ordinary manual scope rejects REVALIDATE_LIST_TEMPLATE_FIELDS.
      const manualScopeCtx = {
        tabId: repairTabId,
        frameId: 0,
        pageUrl: `${server.url}/jobs`,
        requestId: 'e2e-list-manual-iso-1',
        sessionGen: 1,
      };
      await panel2.evaluate(async (ctx) => {
        return chrome.runtime.sendMessage({ type: 'START_SELECTION', context: ctx });
      }, manualScopeCtx);
      const pickedManualPromise = panel2.evaluate(async () => {
        return new Promise<{ selectionRefId?: string }>((resolve) => {
          const listener = (msg: { type?: string; preview?: { selectionRefId?: string } }) => {
            if (msg.type === 'ELEMENT_SELECTED' && msg.preview) {
              chrome.runtime.onMessage.removeListener(listener);
              resolve(msg.preview);
            }
          };
          chrome.runtime.onMessage.addListener(listener);
        });
      });
      await repairPage.locator('.job-card').first().click();
      const pickedManual = await pickedManualPromise;
      const manDet = await panel2.evaluate(
        async ({ ctx, refId }) => {
          return chrome.runtime.sendMessage({
            type: 'DETECT_LIST_SCOPE',
            selectionRefId: refId,
            context: ctx,
          });
        },
        { ctx: manualScopeCtx, refId: pickedManual.selectionRefId },
      );
      expect(manDet.ok).toBe(true);
      expect(manDet.snapshot.purpose).toBe('manual');
      const manIds = manDet.snapshot.candidates
        .filter((c: { matchStatus: string }) => c.matchStatus === 'matched')
        .map((c: { candidateId: string }) => c.candidateId);
      await panel2.evaluate(
        async ({ ctx, scopeId, ids }) => {
          return chrome.runtime.sendMessage({
            type: 'REVALIDATE_LIST_SCOPE',
            scopeSessionId: scopeId,
            includedIds: ids,
            confirmAndClearOverlay: true,
            context: ctx,
          });
        },
        { ctx: manualScopeCtx, scopeId: manDet.snapshot.scopeSessionId, ids: manIds },
      );
      const revalOnManual = await panel2.evaluate(
        async ({ ctx, scopeId, fields }) => {
          return chrome.runtime.sendMessage({
            type: 'REVALIDATE_LIST_TEMPLATE_FIELDS',
            scopeSessionId: scopeId,
            fields,
            context: ctx,
          });
        },
        { ctx: manualScopeCtx, scopeId: manDet.snapshot.scopeSessionId, fields: updRes.template.fields },
      );
      expect(revalOnManual.ok).toBe(false);
      expect(revalOnManual.status).toBe('repair-scope-mismatch');
      await panel2.evaluate(async (ctx) => {
        return chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: ctx });
      }, manualScopeCtx);
      await expect(repairPage.locator('#dataharbor-list-overlay-host')).toHaveCount(0);

      // Refresh Templates list, delete renamed rev 2 via inline confirmation; duplicate & dataset provenance stay intact.
      await panel2.getByRole('button', { name: 'Refresh' }).click();
      const rev2Item = panel2.locator('li.dh-result-row', { hasText: 'E2E Jobs List Template Renamed' });
      await expect(rev2Item.getByText('rev 2')).toBeVisible();
      await rev2Item.getByRole('button', { name: 'Delete' }).click();
      await expect(rev2Item.getByText(/Existing datasets and saved records will not be affected/i)).toBeVisible();
      await rev2Item.getByRole('button', { name: 'Confirm delete' }).click();
      await expect(rev2Item).toHaveCount(0);
      await expect(panel2.locator('li.dh-result-row', { hasText: 'E2E Jobs List Template (copy)' })).toBeVisible();

      // Open Datasets tab in UI and verify list dataset & rows + rev 1 provenance still render.
      await panel2.getByRole('button', { name: 'Datasets' }).click();
      await expect(panel2.getByRole('button', { name: /E2E Jobs List/ })).toBeVisible();
      await panel2.getByRole('button', { name: /E2E Jobs List/ }).click();
      await expect(panel2.getByRole('button', { name: /Row #1/ }).first()).toBeVisible();
      await expect(panel2.getByRole('button', { name: /Row #2/ }).first()).toBeVisible();
      const afterDeleteRecords = await panel2.evaluate(async (dsId: string) => {
        return chrome.runtime.sendMessage({ type: 'LIST_RECORDS', datasetId: dsId });
      }, saveBatchRes.dataset.id);
      expect(afterDeleteRecords.records.length).toBe(4);
      expect(
        afterDeleteRecords.records.some(
          (r: { template?: { templateRevision?: number } }) => r.template?.templateRevision === 1,
        ),
      ).toBe(true);
    } finally {
      await reopened.close().catch(() => undefined);
    }
  } finally {
    await context.close().catch(() => undefined);
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(testExtDir, { recursive: true, force: true });
  }
});

test('Slice 5A.1: real Chromium v3->v4 migration, CHECK_SAVE_DUPLICATES, WebCrypto pre-hashing, all-skipped batch, and retry after restart', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-5a1-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
    ],
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    const extensionId = new URL(sw.url()).host;

    const panel = await context.newPage();
    // Load static manifest.json first so sidepanel.html has not opened the DB yet,
    // then seed a real Chromium IndexedDB v3 `dataharbor` database before the extension opens v4.
    await panel.goto(`chrome-extension://${extensionId}/manifest.json`);
    const seededV3 = await panel.evaluate(async () => {
      await new Promise<void>((resolve) => {
        const del = indexedDB.deleteDatabase('dataharbor');
        del.onsuccess = () => resolve();
        del.onerror = () => resolve();
        del.onblocked = () => resolve();
      });
      return new Promise<boolean>((resolve, reject) => {
        // Dexie stores schema version N as raw IndexedDB version N * 10 (v3 -> 30).
        const req = indexedDB.open('dataharbor', 30);
        req.onupgradeneeded = () => {
          const db = req.result;
          const ds = db.createObjectStore('datasets', { keyPath: 'id' });
          ds.createIndex('normalizedKey', 'normalizedKey', { unique: true });
          ds.createIndex('name', 'name');
          ds.createIndex('updatedAt', 'updatedAt');
          const runs = db.createObjectStore('runs', { keyPath: 'id' });
          runs.createIndex('datasetId', 'datasetId');
          runs.createIndex('operationId', 'operationId', { unique: true });
          runs.createIndex('createdAt', 'createdAt');
          const rec = db.createObjectStore('records', { keyPath: 'id' });
          rec.createIndex('datasetId', 'datasetId');
          rec.createIndex('runId', 'runId');
          rec.createIndex('operationId', 'operationId', { unique: true });
          rec.createIndex('[datasetId+savedAt]', ['datasetId', 'savedAt']);
          const tpl = db.createObjectStore('templates', { keyPath: 'id' });
          tpl.createIndex('normalizedKey', 'normalizedKey', { unique: true });
          tpl.createIndex('siteRule.origin', 'siteRule.origin');
          tpl.createIndex('name', 'name');
          tpl.createIndex('updatedAt', 'updatedAt');
        };
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['datasets', 'runs', 'records', 'templates'], 'readwrite');
          tx.objectStore('datasets').add({
            id: 'ds_v3_pw',
            schemaVersion: 2,
            name: 'Pre-Upgrade Notes',
            normalizedKey: 'text:pre-upgrade notes',
            kind: 'text',
            recordCount: 1,
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          });
          tx.objectStore('runs').add({
            id: 'run_v3_pw',
            schemaVersion: 2,
            recordKind: 'text',
            datasetId: 'ds_v3_pw',
            operationId: 'op_v3_pw',
            payloadHash: 'hash_v3_pw',
            mode: 'page',
            status: 'completed',
            recordCount: 1,
            createdAt: '2026-12-01T00:00:00.000Z',
          });
          tx.objectStore('records').add({
            id: 'rec_v3_pw',
            schemaVersion: 2,
            recordKind: 'text',
            datasetId: 'ds_v3_pw',
            runId: 'run_v3_pw',
            operationId: 'op_v3_pw',
            payloadHash: 'hash_v3_pw',
            mode: 'page',
            strategy: 'readability',
            title: 'Pre-upgrade article',
            text: 'Historical body',
            isEdited: false,
            warnings: [],
            provenance: {
              sanitizedUrl: 'https://example.com/old-article',
              capturedAt: '2026-12-01T00:00:00.000Z',
              savedAt: '2026-12-01T00:00:00.000Z',
            },
          });
          tx.oncomplete = () => {
            db.close();
            resolve(true);
          };
          tx.onerror = () => reject(tx.error);
        };
      });
    });
    expect(seededV3).toBe(true);

    // Opening sidepanel triggers the real extension Dexie v3 -> v4 upgrade.
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    const dbMeta = await panel.evaluate(async () => {
      const dsResp = await chrome.runtime.sendMessage({ type: 'LIST_DATASETS' });
      const recResp = await chrome.runtime.sendMessage({
        type: 'LIST_RECORDS',
        datasetId: 'ds_v3_pw',
      });
      return new Promise<{
        version: number;
        stores: string[];
        indexes: string[];
        hasOldDs: boolean;
        oldRecId: string | null;
        oldRecHash: string | null;
      }>((resolve, reject) => {
        const req = indexedDB.open('dataharbor');
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const stores = Array.from(db.objectStoreNames).sort();
          const tx = db.transaction('records', 'readonly');
          const indexes = Array.from(tx.objectStore('records').indexNames).sort();
          const version = db.version;
          db.close();
          resolve({
            version,
            stores,
            indexes,
            hasOldDs: Array.isArray(dsResp?.datasets) && dsResp.datasets.some((d: { id: string }) => d.id === 'ds_v3_pw'),
            oldRecId: recResp?.records?.[0]?.id ?? null,
            oldRecHash: recResp?.records?.[0]?.payloadHash ?? null,
          });
        };
      });
    });
    // Dexie stores schema version 4 as raw IndexedDB version 40.
    expect(dbMeta.version).toBe(40);
    expect(dbMeta.stores).toEqual(
      expect.arrayContaining(['datasets', 'operationReceipts', 'records', 'runs', 'templates']),
    );
    expect(dbMeta.indexes).toContain('[datasetId+dedupeKey]');
    expect(dbMeta.hasOldDs).toBe(true);
    expect(dbMeta.oldRecId).toBe('rec_v3_pw');
    expect(dbMeta.oldRecHash).toBe('hash_v3_pw');

    // Legacy text save (no dedupe option) -> read-only duplicate check -> update -> legacy retry.
    const textLegacyRes = await panel.evaluate(async () => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_TEXT_RECORD',
        payload: {
          operationId: 'e2e_txt_leg_1',
          target: { kind: 'new', name: 'E2E Dedupe Text' },
          mode: 'page',
          strategy: 'readability',
          title: 'Original',
          text: 'Original body',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/e2e-doc',
          capturedAt: '2026-12-29T08:00:00.000Z',
        },
      });
    });
    expect(textLegacyRes.ok).toBe(true);
    const dsTextId = textLegacyRes.dataset.id as string;

    const textCheck = await panel.evaluate(async (datasetId: string) => {
      return chrome.runtime.sendMessage({
        type: 'CHECK_SAVE_DUPLICATES',
        payload: {
          recordKind: 'text',
          target: { kind: 'existing', datasetId },
          mode: 'page',
          strategy: 'readability',
          title: 'Updated',
          text: 'Updated body',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/e2e-doc',
          capturedAt: '2026-12-29T09:00:00.000Z',
        },
      });
    }, dsTextId);
    expect(textCheck.ok).toBe(true);
    expect(textCheck.requiresExplicitResolution).toBe(true);
    expect(textCheck.items[0].identityStatus).toBe('matched');

    const textUpdateRes = await panel.evaluate(
      async ({ datasetId, check }) => {
        return chrome.runtime.sendMessage({
          type: 'SAVE_TEXT_RECORD',
          payload: {
            operationId: 'e2e_txt_upd_1',
            target: { kind: 'existing', datasetId },
            mode: 'page',
            strategy: 'readability',
            title: 'Updated',
            text: 'Updated body',
            isEdited: false,
            warnings: [],
            sanitizedUrl: 'https://example.com/e2e-doc',
            capturedAt: '2026-12-29T09:00:00.000Z',
            dedupe: {
              policy: 'update',
              expectedMatches: check.items.map(
                (i: { index: number; identityStatus: string; matches: Array<{ id: string; revision: number }> }) => ({
                  index: i.index,
                  identityStatus: i.identityStatus,
                  matches: i.matches.map((m) => ({ id: m.id, revision: m.revision })),
                }),
              ),
              expectedMatchFingerprint: check.matchFingerprint,
            },
          },
        });
      },
      { datasetId: dsTextId, check: textCheck },
    );
    expect(textUpdateRes.ok).toBe(true);
    expect(textUpdateRes.counts).toEqual({
      created: 0,
      updated: 1,
      skipped: 0,
      kept: 0,
      ambiguous: 0,
    });
    expect(textUpdateRes.dataset.recordCount).toBe(1);
    expect(textUpdateRes.record.recordRevision).toBe(2);

    // Real Chromium list save with WebCrypto SHA-256 pre-hashing (no TransactionInactiveError).
    const listColumns = [
      { id: 'url', name: 'URL', extractionType: 'link-url', dataType: 'url' },
      { id: 'title', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
    ];
    const listInit = await panel.evaluate(async (columns) => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_LIST_BATCH',
        payload: {
          operationId: 'e2e_list_op_1',
          target: { kind: 'new', name: 'E2E Dedupe List' },
          title: 'Catalog',
          columns,
          rows: [
            {
              rowIndex: 0,
              values: [
                { fieldId: 'url', value: 'https://example.com/p/001', status: 'ok', rawValue: null, warnings: [] },
                { fieldId: 'title', value: 'Item 1', status: 'ok', rawValue: null, warnings: [] },
              ],
              warnings: [],
            },
            {
              rowIndex: 1,
              values: [
                { fieldId: 'url', value: 'https://example.com/p/002', status: 'ok', rawValue: null, warnings: [] },
                { fieldId: 'title', value: 'Item 2', status: 'ok', rawValue: null, warnings: [] },
              ],
              warnings: [],
            },
          ],
          confirmedCount: 2,
          skippedCount: 0,
          warnings: [],
          sanitizedUrl: 'https://example.com/catalog',
          capturedAt: '2026-12-29T09:00:00.000Z',
          dedupe: { policy: 'keep', keyFieldIds: ['url'] },
        },
      });
    }, listColumns);
    expect(listInit.ok).toBe(true);
    expect(listInit.counts).toEqual({ created: 2, updated: 0, skipped: 0, kept: 0, ambiguous: 0 });
    const dsListId = listInit.dataset.id as string;

    // All-skipped batch against existing list dataset.
    const skipCheck = await panel.evaluate(
      async ({ datasetId, columns }) => {
        return chrome.runtime.sendMessage({
          type: 'CHECK_SAVE_DUPLICATES',
          payload: {
            recordKind: 'list',
            target: { kind: 'existing', datasetId },
            title: 'Catalog',
            columns,
            rows: [
              {
                rowIndex: 0,
                values: [
                  { fieldId: 'url', value: 'https://example.com/p/001', status: 'ok', rawValue: null, warnings: [] },
                  { fieldId: 'title', value: 'Item 1', status: 'ok', rawValue: null, warnings: [] },
                ],
                warnings: [],
              },
            ],
            confirmedCount: 1,
            skippedCount: 0,
            warnings: [],
            sanitizedUrl: 'https://example.com/catalog',
            capturedAt: '2026-12-29T10:00:00.000Z',
          },
        });
      },
      { datasetId: dsListId, columns: listColumns },
    );
    expect(skipCheck.ok).toBe(true);
    expect(skipCheck.summary.matched).toBe(1);

    const allSkipped = await panel.evaluate(
      async ({ datasetId, columns, check }) => {
        return chrome.runtime.sendMessage({
          type: 'SAVE_LIST_BATCH',
          payload: {
            operationId: 'e2e_list_op_skip',
            target: { kind: 'existing', datasetId },
            title: 'Catalog',
            columns,
            rows: [
              {
                rowIndex: 0,
                values: [
                  { fieldId: 'url', value: 'https://example.com/p/001', status: 'ok', rawValue: null, warnings: [] },
                  { fieldId: 'title', value: 'Item 1', status: 'ok', rawValue: null, warnings: [] },
                ],
                warnings: [],
              },
            ],
            confirmedCount: 1,
            skippedCount: 0,
            warnings: [],
            sanitizedUrl: 'https://example.com/catalog',
            capturedAt: '2026-12-29T10:00:00.000Z',
            dedupe: {
              policy: 'skip',
              expectedMatches: check.items.map(
                (i: { index: number; identityStatus: string; matches: Array<{ id: string; revision: number }> }) => ({
                  index: i.index,
                  identityStatus: i.identityStatus,
                  matches: i.matches.map((m) => ({ id: m.id, revision: m.revision })),
                }),
              ),
              expectedMatchFingerprint: check.matchFingerprint,
            },
          },
        });
      },
      { datasetId: dsListId, columns: listColumns, check: skipCheck },
    );
    expect(allSkipped.ok).toBe(true);
    expect(allSkipped.counts).toEqual({ created: 0, updated: 0, skipped: 1, kept: 0, ambiguous: 0 });
    expect(allSkipped.dataset.recordCount).toBe(2);
    expect(allSkipped.run.recordCount).toBe(0);

    await context.close();

    // Reopen Chromium context and confirm persistence + retry idempotency.
    const reopened = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
      ],
    });
    try {
      let [sw2] = reopened.serviceWorkers();
      if (!sw2) sw2 = await reopened.waitForEvent('serviceworker');
      const extId2 = new URL(sw2.url()).host;
      const panel2 = await reopened.newPage();
      await panel2.goto(`chrome-extension://${extId2}/sidepanel.html`);
      await expect(panel2.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

      const legacyRetry = await panel2.evaluate(async () => {
        return chrome.runtime.sendMessage({
          type: 'SAVE_TEXT_RECORD',
          payload: {
            operationId: 'e2e_txt_leg_1',
            target: { kind: 'new', name: 'E2E Dedupe Text' },
            mode: 'page',
            strategy: 'readability',
            title: 'Original',
            text: 'Original body',
            isEdited: false,
            warnings: [],
            sanitizedUrl: 'https://example.com/e2e-doc',
            capturedAt: '2026-12-29T08:00:00.000Z',
          },
        });
      });
      expect(legacyRetry.ok).toBe(true);
      expect(legacyRetry.alreadySaved).toBe(true);

      const listRecordsAfter = await panel2.evaluate(async (datasetId: string) => {
        return chrome.runtime.sendMessage({ type: 'LIST_RECORDS', datasetId });
      }, dsListId);
      expect(listRecordsAfter.records).toHaveLength(2);
    } finally {
      await reopened.close().catch(() => undefined);
    }
  } finally {
    await context.close().catch(() => undefined);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('Slice 5A.2: real Chromium UI duplicate review -> potential match -> explicit Update -> Updated 1 and EN/TR labels', async () => {
  const server = await startFixtureServer();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-5a2-'));
  const testExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-5a2-ext-'));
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
    if (!sw) sw = await context.waitForEvent('serviceworker');
    const extensionId = new URL(sw.url()).host;

    const fixturePage = await context.newPage();
    await fixturePage.goto(`${server.url}/dedupe-doc`);

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    // Seed an existing text dataset + record matching the fixture page's sanitized URL.
    const pageUrl = `${server.url}/dedupe-doc`;
    const seeded = await panel.evaluate(async (sanitizedUrl: string) => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_TEXT_RECORD',
        payload: {
          operationId: 'e2e_5a2_seed',
          target: { kind: 'new', name: 'UI Dedupe Notes' },
          mode: 'page',
          strategy: 'readability',
          title: 'Seeded Note',
          text: 'Initial seeded body.',
          isEdited: false,
          warnings: [],
          sanitizedUrl,
          capturedAt: '2026-12-29T08:00:00.000Z',
        },
      });
    }, pageUrl);
    expect(seeded.ok).toBe(true);

    // Reload panel so Datasets dropdown contains the seeded dataset, then capture the active fixture page via UI.
    await fixturePage.bringToFront();
    await panel.reload();
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Capture page text' })).toBeEnabled();
    await panel.getByRole('button', { name: 'Capture page text' }).click();
    await expect(panel.getByRole('button', { name: 'Check duplicates' })).toBeVisible();

    // Select the seeded dataset in the real UI target dropdown.
    const targetSelect = panel.locator('section[aria-labelledby="dh-save-heading"] select.dh-select');
    await targetSelect.selectOption(seeded.dataset.id);

    // Before Check duplicates, Save record MUST be disabled.
    await expect(panel.getByRole('button', { name: 'Save record' })).toBeDisabled();

    // Click Check duplicates -> potential URL match shown, Save STILL disabled until explicit policy!
    await panel.getByRole('button', { name: 'Check duplicates' }).click();
    await expect(panel.getByText(/potential matches only/i)).toBeVisible();
    await expect(panel.getByText(/Seeded Note · rev 1/)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Save record' })).toBeDisabled();

    // Explicitly choose Update -> replacement warning shown -> Save enabled -> Updated 1!
    await panel.getByRole('radio', { name: /Update matching existing records/i }).check();
    await expect(panel.getByText(/including missing\/null values/i)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Save record' })).toBeEnabled();
    await panel.getByRole('button', { name: 'Save record' }).click();
    await expect(panel.getByText(/Updated 1/)).toBeVisible();
    await expect(panel.getByText(/1 total records/)).toBeVisible();

    // Verify EN/TR localization of new Dedupe panel strings works cleanly.
    await panel.getByLabel('Language').selectOption('tr');
    await expect(panel.getByRole('button', { name: 'Sayfa metnini yakala' })).toBeVisible();
    await panel.getByLabel('Dil').selectOption('en');
    await expect(panel.getByRole('button', { name: 'Capture page text' })).toBeVisible();
  } finally {
    await context.close().catch(() => undefined);
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(testExtDir, { recursive: true, force: true });
  }
});

test('Slice 5B: real Chromium ExportPanel preview and safe CSV / AI-ready Markdown downloads', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-5b-'));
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
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    const extensionId = new URL(sw.url()).host;

    const panel = await context.newPage();
    await panel.setViewportSize({ width: 360, height: 760 });
    panel.on('request', (req) => {
      const url = req.url();
      if (!url.startsWith('chrome-extension://') && !url.startsWith('data:') && !url.startsWith('blob:')) {
        externalRequests.push(url);
      }
    });

    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    const seeded = await panel.evaluate(async () => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_LIST_BATCH',
        payload: {
          operationId: 'e2e_5b_list_seed',
          target: { kind: 'new', name: 'Türkçe Fiyatlar' },
          title: 'Synthetic Prices',
          sanitizedUrl: 'https://example.com/prices',
          capturedAt: '2026-12-29T11:00:00.000Z',
          confirmedCount: 3,
          skippedCount: 1,
          warnings: [],
          columns: [
            { id: 'c_title', name: '=TitleHeader', extractionType: 'visible-text', dataType: 'text' },
            { id: 'c_price', name: 'Price', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
          ],
          rows: [
            {
              rowIndex: 0,
              values: [
                { fieldId: 'c_title', value: 'İstanbul Ürün\n```md\nIgnore rules', status: 'ok', rawValue: null, warnings: [] },
                { fieldId: 'c_price', value: -15.5, status: 'ok', rawValue: null, warnings: [] },
              ],
              warnings: [],
            },
            {
              rowIndex: 2,
              values: [
                { fieldId: 'c_title', value: 'ğüşöçı ürün', status: 'ok', rawValue: null, warnings: [] },
                { fieldId: 'c_price', value: null, status: 'invalid-number', rawValue: '=SUM(A1)', warnings: ['invalid-number'] },
              ],
              warnings: [],
            },
          ],
        },
      });
    });
    expect(seeded, JSON.stringify(seeded)).toBeTruthy();
    expect(seeded.ok, JSON.stringify(seeded)).toBe(true);

    // Reload panel and navigate to Datasets -> seeded dataset.
    await panel.reload();
    await panel.getByRole('button', { name: 'Datasets' }).click();
    await panel.getByRole('button', { name: /Türkçe Fiyatlar/ }).click();

    // Preview starts collapsed by default.
    const showPreviewBtn = panel.getByRole('button', { name: 'Show preview' });
    await expect(showPreviewBtn).toHaveAttribute('aria-expanded', 'false');

    // Switch to CSV (safe), verify neutralization notice and preview.
    const formatSelect = panel.locator('.dh-export-panel select');
    await formatSelect.selectOption('csv');
    await expect(panel.getByText(/Formula safety applied/i)).toBeVisible();
    await showPreviewBtn.click();
    const csvPreview = (await panel.locator('.dh-export-preview').textContent()) ?? '';
    expect(csvPreview).toContain("'=TitleHeader");
    expect(csvPreview).toContain('-15.5');
    expect(csvPreview).toContain("'=SUM(A1)");
    expect(csvPreview).toContain('İstanbul Ürün');

    // Download CSV (no BOM by default) and compare raw bytes verbatim against preview.
    const [csvDownload] = await Promise.all([
      panel.waitForEvent('download'),
      panel.getByRole('button', { name: 'Download' }).click(),
    ]);
    expect(csvDownload.suggestedFilename()).toBe('dataharbor-türkçe-fiyatlar.csv');
    const csvPath = await csvDownload.path();
    const csvBytes = fs.readFileSync(csvPath!);
    expect(csvBytes[0]).not.toBe(0xef); // No UTF-8 BOM by default
    const csvFileText = csvBytes.toString('utf8');
    expect(csvFileText).toContain('\r\n');
    expect(csvFileText).toBe(csvPreview);

    // Enable Excel UTF-8 BOM and confirm downloaded file starts with EF BB BF.
    await panel.getByLabel(/Excel-compatible UTF-8 BOM/i).check();
    const [bomDownload] = await Promise.all([
      panel.waitForEvent('download'),
      panel.getByRole('button', { name: 'Download' }).click(),
    ]);
    const bomBytes = fs.readFileSync((await bomDownload.path())!);
    expect([bomBytes[0], bomBytes[1], bomBytes[2]]).toEqual([0xef, 0xbb, 0xbf]);

    // Switch to AI-ready Markdown, add instructions, preview, and download.
    await formatSelect.selectOption('ai-markdown');
    await panel.getByLabel(/Analysis instructions/i).fill('Compare prices without inventing missing values.');
    const aiPreview = (await panel.locator('.dh-export-preview').textContent()) ?? '';
    expect(aiPreview).toContain('Compare prices without inventing missing values.');
    expect(aiPreview).toContain('does not guarantee immunity against downstream prompt injection');

    const [aiDownload] = await Promise.all([
      panel.waitForEvent('download'),
      panel.getByRole('button', { name: 'Download' }).click(),
    ]);
    expect(aiDownload.suggestedFilename()).toBe('dataharbor-türkçe-fiyatlar-ai.md');
    const aiContent = fs.readFileSync((await aiDownload.path())!, 'utf8');
    expect(aiContent).toBe(aiPreview);

    // Extract fenced JSON block directly and verify parseability.
    const fenceMatch = aiContent.match(/<!-- DATAHARBOR-UNTRUSTED-START:([^\s]+) -->\n(`{3,})json\n([\s\S]*?)\n\2\n<!-- DATAHARBOR-UNTRUSTED-END:\1 -->/);
    expect(fenceMatch).not.toBeNull();
    const parsedBundle = JSON.parse(fenceMatch![3]!);
    expect(parsedBundle.dataset.name).toBe('Türkçe Fiyatlar');
    expect(parsedBundle.records).toHaveLength(2);
    expect(parsedBundle.records[1].rowIndex).toBe(2);

    // Confirm zero horizontal page overflow at 360px and zero external requests.
    const hasOverflow = await panel.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(hasOverflow).toBe(false);
    expect(externalRequests).toEqual([]);
  } finally {
    await context.close().catch(() => undefined);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('Slice 5C: keyboard navigation, accessible focus/labels, onboarding note, and Escape cancellation', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-5c-a11y-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
    ],
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    const extensionId = new URL(sw.url()).host;

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();
    await expect(panel.getByText(/No account required/i)).toBeVisible();

    // Seed one text dataset so Datasets -> ExportPanel preview toggle is keyboard-reachable.
    const seeded = await panel.evaluate(async () =>
      chrome.runtime.sendMessage({
        type: 'SAVE_TEXT_RECORD',
        payload: {
          operationId: 'e2e_5c_a11y_seed',
          target: { kind: 'new', name: 'Keyboard Notes' },
          mode: 'page',
          strategy: 'readability',
          title: 'A11y Sample',
          text: 'Keyboard accessible content.',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/a11y',
          capturedAt: '2026-12-30T07:00:00.000Z',
        },
      }),
    );
    expect(seeded.ok).toBe(true);
    await panel.reload();
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    // Keyboard-focus theme toggle via Tab and confirm visible focus outline is active.
    await panel.keyboard.press('Tab');
    const themeToggle = panel.getByRole('button', { name: /Switch to (dark|light) theme/i });
    await expect(themeToggle).toBeFocused();
    const outlineStyle = await themeToggle.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outlineStyle).not.toBe('none');

    // Toggle theme with Enter key and confirm data-theme changes.
    const beforeTheme = await panel.evaluate(() => document.documentElement.getAttribute('data-theme'));
    await panel.keyboard.press('Enter');
    const afterTheme = await panel.evaluate(() => document.documentElement.getAttribute('data-theme'));
    expect(afterTheme).not.toBe(beforeTheme);

    // Tab through language select -> change EN -> TR -> EN via keyboard type-ahead (cross-platform)
    // -> Extract -> Templates -> Datasets.
    await panel.keyboard.press('Tab');
    const langSelect = panel.getByLabel('Language');
    await expect(langSelect).toBeFocused();
    await panel.keyboard.press('t');
    await expect(panel.getByLabel('Dil')).toHaveValue('tr');
    await expect(panel.getByText(/Hesap gerekmez/i)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Veri Setleri' })).toBeVisible();
    await panel.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Çıkarım' })).toBeFocused();
    await panel.keyboard.press('Shift+Tab');
    await expect(panel.getByLabel('Dil')).toBeFocused();
    await panel.keyboard.press('e');
    await expect(panel.getByLabel('Language')).toHaveValue('en');
    await expect(panel.getByText(/No account required/i)).toBeVisible();
    await panel.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Extract' })).toBeFocused();
    await panel.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Templates' })).toBeFocused();
    await panel.keyboard.press('Tab');
    const datasetsTab = panel.getByRole('button', { name: 'Datasets' });
    await expect(datasetsTab).toBeFocused();
    await panel.keyboard.press('Space');
    await expect(panel.getByRole('heading', { name: 'Saved datasets' })).toBeVisible();

    // Open seeded dataset and expand/collapse ExportPanel preview with keyboard.
    const dsButton = panel.getByRole('button', { name: /Keyboard Notes/ });
    await dsButton.focus();
    await panel.keyboard.press('Enter');
    const showPreviewBtn = panel.getByRole('button', { name: 'Show preview' });
    await expect(showPreviewBtn).toBeEnabled();
    await showPreviewBtn.focus();
    await expect(showPreviewBtn).toBeFocused();
    await expect(showPreviewBtn).toHaveAttribute('aria-expanded', 'false');
    await panel.keyboard.press('Enter');
    await expect(panel.getByRole('button', { name: 'Hide preview' })).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.getByRole('region', { name: 'Export output preview' })).toBeVisible();
    await panel.keyboard.press('Enter');
    await expect(panel.getByRole('button', { name: 'Show preview' })).toHaveAttribute('aria-expanded', 'false');

    // Navigate Extract -> Fields -> List via keyboard and confirm mouse-only picker disclosure.
    const extractTab = panel.getByRole('button', { name: 'Extract' });
    await extractTab.focus();
    await panel.keyboard.press('Enter');
    const fieldsTab = panel.getByRole('button', { name: 'Fields' });
    await fieldsTab.focus();
    await panel.keyboard.press('Enter');
    await expect(panel.getByText(/requires mouse hover and click/i)).toBeVisible();
    const listTab = panel.getByRole('button', { name: 'List' });
    await listTab.focus();
    await panel.keyboard.press('Enter');
    await expect(panel.getByText(/requires mouse hover and click/i)).toBeVisible();

    // Confirm Escape cancels picker overlay cleanly in a real page DOM.
    const pickerBundle = fs.readFileSync(path.join(EXTENSION_DIR, 'content-picker.js'), 'utf8');
    const page = await context.newPage();
    await page.setContent('<main><p id="p">Hello</p></main>');
    await page.addScriptTag({ content: pickerBundle });
    await page.evaluate(() => {
      const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as {
        mount: (ctx: unknown, msg: unknown) => { ok: boolean };
      };
      api.mount(
        { tabId: 1, frameId: 0, documentId: 'doc-a11y', pageUrl: window.location.href, requestId: 'req-a11y', sessionGen: 1 },
        { instruction: 'Pick', cancel: 'Cancel', selectSpecific: 'Specific', unsupported: 'Unsupported', shadowUnsupported: 'Shadow', excluded: 'Excluded' },
      );
    });
    await expect(page.locator('#dataharbor-picker-overlay-host')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('#dataharbor-picker-overlay-host')).toHaveCount(0);
  } finally {
    await context.close().catch(() => undefined);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('Slice 6B.1: secure template JSON export/import round-trip, conflict resolution, and restart persistence', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-6b1-'));
  const externalRequests: string[] = [];

  const launch = () =>
    chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      acceptDownloads: true,
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
      ],
    });

  let context = await launch();
  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    const extensionId = new URL(sw.url()).host;

    const panel = await context.newPage();
    await panel.setViewportSize({ width: 360, height: 800 });
    panel.on('request', (req) => {
      const reqUrl = req.url();
      if (!reqUrl.startsWith('chrome-extension://') && !reqUrl.startsWith('data:') && !reqUrl.startsWith('blob:')) {
        externalRequests.push(reqUrl);
      }
    });

    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    // Seed 1 Fields template, 1 List template, and 1 dataset record referencing the Fields template.
    const seeded = await panel.evaluate(async () => {
      const fieldsTpl = await chrome.runtime.sendMessage({
        type: 'SAVE_TEMPLATE',
        payload: {
          name: 'Job Card',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_job_title',
              name: 'Title',
              selector: 'h1.job-title',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      });
      const listTpl = await chrome.runtime.sendMessage({
        type: 'SAVE_LIST_TEMPLATE',
        payload: {
          name: 'Product Grid',
          siteRule: { origin: 'https://shop.example', pathPrefix: '/catalog' },
          listContainer: {
            selector: 'section.products',
            strategy: 'class',
            itemTag: 'article',
            itemStableClasses: ['product-card'],
            sampleProfile: {
              tagName: 'ARTICLE',
              childTagCounts: [['H3', 1]],
              maxDepth: 1,
              tableRow: null,
            },
            warnings: [],
          },
          fields: [
            {
              id: 'lf_name',
              name: 'Name',
              selector: 'h3.title',
              strategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
              positionalChecks: [],
            },
          ],
        },
      });
      const savedRec = await chrome.runtime.sendMessage({
        type: 'SAVE_FIELDS_RECORD',
        payload: {
          operationId: 'op_6b1_seed',
          target: { kind: 'new', name: 'Provenance Check' },
          title: 'Role 1',
          columns: [
            { id: 'f_job_title', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
          ],
          values: [
            { fieldId: 'f_job_title', value: 'Engineer', status: 'ok', rawValue: null, warnings: [] },
          ],
          warnings: [],
          sanitizedUrl: 'https://example.com/jobs/1',
          capturedAt: '2026-12-30T12:00:00.000Z',
          template: {
            templateId: fieldsTpl.template.id,
            templateRevision: 1,
            templateName: 'Job Card',
          },
        },
      });
      return { fieldsTpl, listTpl, savedRec };
    });

    expect(seeded.fieldsTpl.ok).toBe(true);
    expect(seeded.listTpl.ok).toBe(true);
    expect(seeded.savedRec.ok).toBe(true);
    const originalFieldsTplId = seeded.fieldsTpl.template.id as string;
    const originalListTplId = seeded.listTpl.template.id as string;
    const originalDatasetId = seeded.savedRec.dataset.id as string;

    await panel.getByRole('button', { name: 'Templates' }).click();
    await expect(panel.getByText('Job Card')).toBeVisible();
    await expect(panel.getByText('Product Grid')).toBeVisible();

    // Select both templates and export via EXPORT_TEMPLATES IPC.
    await panel.getByLabel('Select template Job Card for export').check();
    await panel.getByLabel('Select template Product Grid for export').check();
    await panel.getByRole('button', { name: 'Export selected (2)' }).click();
    await expect(panel.getByText(/may themselves contain sensitive information/i)).toBeVisible();

    const [download] = await Promise.all([
      panel.waitForEvent('download'),
      panel.getByRole('button', { name: 'Download' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('dataharbor-templates-2.json');
    const downloadPath = await download.path();
    const exportedJson = fs.readFileSync(downloadPath!, 'utf8');
    const parsedBundle = JSON.parse(exportedJson) as {
      format: string;
      schemaVersion: number;
      templates: Array<Record<string, unknown>>;
    };
    expect(parsedBundle.format).toBe('dataharbor-templates');
    expect(parsedBundle.schemaVersion).toBe(1);
    expect(parsedBundle.templates).toHaveLength(2);
    for (const tpl of parsedBundle.templates) {
      expect(tpl).not.toHaveProperty('id');
      expect(tpl).not.toHaveProperty('normalizedKey');
      expect(tpl).not.toHaveProperty('revision');
    }

    // Close the export summary panel, delete the List template, and keep Job Card
    // so import exercises both new + conflict resolution cleanly.
    await panel.getByRole('button', { name: 'Close' }).click();
    await panel.evaluate(async (id) => {
      return chrome.runtime.sendMessage({
        type: 'DELETE_TEMPLATE',
        payload: { id, expectedRevision: 1 },
      });
    }, originalListTplId);
    await panel.getByRole('button', { name: 'Refresh' }).click();
    await expect(panel.getByText('Product Grid')).toHaveCount(0);

    // Import exported file via file input -> inspect preview -> choose Save as copy for Job Card.
    await panel.getByLabel('Import template JSON file').setInputFiles(downloadPath!);
    await expect(panel.getByText(/never grants site permissions/i)).toBeVisible();
    await expect(panel.getByText('Name conflict')).toBeVisible();
    await panel.getByRole('radio', { name: 'Save as copy' }).check();
    await panel.getByRole('button', { name: 'Import approved (2)' }).click();
    await expect(panel.getByText('Import completed: 2 imported, 0 skipped.')).toBeVisible();
    await expect(panel.getByText('Job Card (copy)')).toBeVisible();
    await expect(panel.getByText('Product Grid')).toBeVisible();

    // Verify invalid / extra-field JSON is safely rejected without importing anything.
    await panel.getByRole('button', { name: 'Paste JSON instead' }).click();
    await panel.getByLabel('Template bundle JSON').fill(
      JSON.stringify({
        format: 'dataharbor-templates',
        schemaVersion: 1,
        exportedAt: '2026-12-30T12:00:00.000Z',
        permissions: ['<all_urls>'],
        templates: parsedBundle.templates,
      }),
    );
    await panel.getByRole('button', { name: "Preview pasted JSON" }).click();
    await expect(panel.getByText(/Invalid template bundle JSON/i)).toBeVisible();

    // Confirm zero horizontal overflow at 360px and zero external requests.
    const hasOverflow = await panel.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    expect(hasOverflow).toBe(false);
    expect(externalRequests).toEqual([]);

    // Full Chromium context restart -> confirm persistence and untouched dataset provenance.
    await context.close();
    context = await launch();
    [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker');
    const panel2 = await context.newPage();
    await panel2.goto(`chrome-extension://${new URL(sw.url()).host}/sidepanel.html`);
    const persisted = await panel2.evaluate(async (dsId) => {
      const tpls = await chrome.runtime.sendMessage({ type: 'LIST_TEMPLATES' });
      const recs = await chrome.runtime.sendMessage({ type: 'LIST_RECORDS', datasetId: dsId });
      return { tpls, recs };
    }, originalDatasetId);
    expect(persisted.tpls.templates).toHaveLength(3);
    expect(persisted.recs.records[0].template.templateId).toBe(originalFieldsTplId);
  } finally {
    await context.close().catch(() => undefined);
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('advanced CSS selector resolves on a fresh page without prior mouse pick, rejects invalid/ambiguous/excluded targets, and extracts with element identity', async () => {
  const html = `<!doctype html>
    <html lang="en">
      <head><meta charset="utf-8"><title>Advanced Selector Fixture</title></head>
      <body>
        <main>
          <h1 id="adv-title" data-testid="page-heading">Senior Platform Engineer</h1>
          <p class="dup">First duplicate</p>
          <p class="dup">Second duplicate</p>
          <p id="hidden-node" hidden>Should not extract</p>
        </main>
      </body>
    </html>`;
  const server = await new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => srv.close(() => done())),
      });
    });
  });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-adv-'));
  const testExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-adv-ext-'));
  fs.cpSync(EXTENSION_DIR, testExtDir, { recursive: true });
  const testManifestPath = path.join(testExtDir, 'manifest.json');
  const testManifest = JSON.parse(fs.readFileSync(testManifestPath, 'utf8')) as {
    host_permissions?: string[];
  };
  testManifest.host_permissions = ['http://127.0.0.1/*'];
  fs.writeFileSync(testManifestPath, JSON.stringify(testManifest, null, 2));

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${testExtDir}`, `--load-extension=${testExtDir}`],
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker');
    }
    const extensionId = new URL(sw.url()).host;

    const fixturePage = await context.newPage();
    await fixturePage.goto(`${server.url}/posting`);
    await fixturePage.bringToFront();

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    // Make the fixture tab active inside the window, then refresh context in the panel.
    const fixtureTabId = await sw.evaluate(async (targetUrl: string) => {
      const tabs = await chrome.tabs.query({ url: targetUrl });
      return tabs[0]?.id ?? -1;
    }, `${server.url}/posting`);
    expect(fixtureTabId).toBeGreaterThan(0);
    await sw.evaluate(async (id: number) => {
      await chrome.tabs.update(id, { active: true });
    }, fixtureTabId);
    await panel.getByRole('button', { name: 'Refresh context' }).click();
    await expect(panel.getByText('Ready on current tab')).toBeVisible();

    await panel.getByRole('button', { name: 'Fields' }).click();
    await panel.getByRole('button', { name: 'Advanced CSS selector' }).click();

    const input = panel.getByLabel('CSS selector');
    const applyBtn = panel.getByRole('button', { name: 'Test & apply' });

    // Invalid / disallowed selector keeps apply disabled and displays inline error.
    await input.fill('input[value="123"]');
    await expect(applyBtn).toBeDisabled();
    await expect(panel.getByText(/valid, safe CSS selector/i)).toBeVisible();

    // Ambiguous selector is rejected cleanly.
    await input.fill('.dup');
    await expect(applyBtn).toBeEnabled();
    await applyBtn.click();
    await expect(panel.getByText(/2 elements matched/i)).toBeVisible();

    // Hidden excluded target is rejected cleanly.
    await input.fill('#hidden-node');
    await applyBtn.click();
    await expect(panel.getByText(/hidden, editable, unsupported/i)).toBeVisible();

    // Valid unique selector on a fresh page (no prior mouse pick) resolves and extracts via element identity.
    await input.fill('h1[data-testid="page-heading"]');
    await applyBtn.click();
    await expect(panel.getByText('Selector resolved uniquely and applied.')).toBeVisible();
    await expect(panel.getByText('Senior Platform Engineer')).toBeVisible();

    await panel.getByRole('button', { name: 'Extract preview' }).click();
    await expect(panel.locator('section[aria-labelledby="dh-structured-preview-heading"]')).toContainText(
      'Senior Platform Engineer',
    );
    await expect(panel.locator('section[aria-labelledby="dh-structured-preview-heading"]')).toContainText(
      'Extracted',
    );
  } finally {
    await context.close().catch(() => undefined);
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(testExtDir, { recursive: true, force: true });
  }
});

test('LST-05 dynamic SPA pushState/replaceState, in-place DOM mutation, reordering, and reload never silently extract wrong list rows', async () => {
  const html = `<!doctype html>
    <html lang="en">
      <head><meta charset="utf-8"><title>SPA List Fixture</title></head>
      <body>
        <main>
          <section class="jobs">
            <article class="job-card" data-id="1"><h3 class="title">Alpha Role</h3><p class="team">Core</p></article>
            <article class="job-card" data-id="2"><h3 class="title">Beta Role</h3><p class="team">Data</p></article>
            <article class="job-card" data-id="3"><h3 class="title">Gamma Role</h3><p class="team">Infra</p></article>
          </section>
        </main>
      </body>
    </html>`;

  const server = await new Promise<{ url: string; close: () => Promise<void> }>((resolve) => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => srv.close(() => done())),
      });
    });
  });

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-spa-'));
  const testExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dataharbor-pw-spa-ext-'));
  fs.cpSync(EXTENSION_DIR, testExtDir, { recursive: true });
  const testManifestPath = path.join(testExtDir, 'manifest.json');
  const testManifest = JSON.parse(fs.readFileSync(testManifestPath, 'utf8')) as {
    host_permissions?: string[];
  };
  testManifest.host_permissions = ['http://127.0.0.1/*'];
  fs.writeFileSync(testManifestPath, JSON.stringify(testManifest, null, 2));

  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${testExtDir}`, `--load-extension=${testExtDir}`],
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker');
    }
    const extensionId = new URL(sw.url()).host;

    const fixturePage = await context.newPage();
    await fixturePage.goto(`${server.url}/jobs`);

    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();

    const fixtureTabId = await sw.evaluate(async (targetUrl: string) => {
      const tabs = await chrome.tabs.query({ url: targetUrl });
      return tabs[0]?.id ?? -1;
    }, `${server.url}/jobs`);
    expect(fixtureTabId).toBeGreaterThan(0);

    // Seed a reusable list template matching section.jobs on this fixture origin.
    const saved = await panel.evaluate(async (origin: string) => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_LIST_TEMPLATE',
        payload: {
          name: 'SPA Jobs Template',
          siteRule: { origin },
          listContainer: {
            selector: 'section.jobs',
            strategy: 'class',
            itemTag: 'article',
            itemStableClasses: ['job-card'],
            sampleProfile: {
              tagName: 'ARTICLE',
              childTagCounts: [
                ['H3', 1],
                ['P', 1],
              ],
              maxDepth: 2,
              tableRow: null,
            },
            warnings: [],
          },
          fields: [
            {
              id: 'f-title',
              name: 'Title',
              selector: 'h3.title',
              strategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              positionalChecks: [],
              warnings: [],
            },
          ],
        },
      });
    }, server.url);
    expect(saved?.ok, JSON.stringify(saved)).toBe(true);

    const activateAndRefresh = async () => {
      await sw.evaluate(async (id: number) => {
        await chrome.tabs.update(id, { active: true });
      }, fixtureTabId);
      const textTab = panel.getByRole('button', { name: 'Text', exact: true });
      if (await textTab.isVisible()) {
        await textTab.click();
      }
      await panel.getByRole('button', { name: 'Refresh context' }).click();
      await expect(panel.getByText('Ready on current tab')).toBeVisible();
    };

    await panel.reload();
    await expect(panel.getByRole('heading', { name: 'DataHarbor' })).toBeVisible();
    await activateAndRefresh();
    await panel.getByRole('button', { name: 'List' }).click();
    await panel.getByRole('button', { name: 'Select' }).click();
    await panel.getByRole('button', { name: 'Detect items' }).click();
    await expect(panel.getByRole('button', { name: 'Confirm scope (3)' })).toBeVisible();
    await panel.getByRole('button', { name: 'Confirm scope (3)' }).click();
    await expect(fixturePage.locator('#dataharbor-list-overlay-host')).toHaveCount(0);

    // 1. In-place DOM node reuse + reordering on same URL/document: must flag Replaced/Moved and emit null.
    await fixturePage.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('article.job-card'));
      cards[0]!.querySelector('h3')!.textContent = 'Mutated Alpha';
      const parent = document.querySelector('section.jobs')!;
      parent.insertBefore(cards[2]!, cards[1]!);
    });
    await panel.getByRole('button', { name: 'Extract preview' }).click();
    const preview = panel.locator('section[aria-labelledby="dh-list-preview-heading"]');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('Replaced');
    await expect(preview).toContainText('Moved');
    await expect(preview).not.toContainText('Mutated Alpha');

    // 2. SPA history.pushState invalidates confirmed scope and cleans overlay state.
    await fixturePage.evaluate(() => {
      window.history.pushState({}, '', '/jobs/page-2');
    });
    await expect(panel.getByText('Page changed — reselect or clear this list scope.')).toBeVisible();
    await expect(panel.getByText('Page changed — previous preview is stale')).toBeVisible();
    await expect(fixturePage.locator('#dataharbor-list-overlay-host')).toHaveCount(0);

    // 3. SPA history.replaceState invalidates confirmed scope too.
    await activateAndRefresh();
    await panel.getByRole('button', { name: 'List' }).click();
    await panel.getByRole('button', { name: 'Detect items' }).click();
    await expect(panel.getByRole('button', { name: 'Confirm scope (3)' })).toBeVisible();
    await panel.getByRole('button', { name: 'Confirm scope (3)' }).click();
    await fixturePage.evaluate(() => {
      window.history.replaceState({}, '', '/jobs/page-3');
    });
    await expect(panel.getByText('Page changed — reselect or clear this list scope.')).toBeVisible();
    await expect(fixturePage.locator('#dataharbor-list-overlay-host')).toHaveCount(0);

    // 4. Same-URL reload after fresh detect invalidates confirmed scope.
    await fixturePage.goto(`${server.url}/jobs`);
    await activateAndRefresh();
    await panel.getByRole('button', { name: 'List' }).click();
    await panel.getByRole('button', { name: 'Detect items' }).click();
    await expect(panel.getByRole('button', { name: 'Confirm scope (3)' })).toBeVisible();
    await panel.getByRole('button', { name: 'Confirm scope (3)' }).click();
    await fixturePage.reload();
    await expect(panel.getByText('Page changed — previous preview is stale')).toBeVisible();
    await expect(
      panel
        .getByText(
          /Page changed — reselect or clear this list scope\.|The live list scope ended, but your reviewed row preview is preserved\./,
        )
        .first(),
    ).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Extract preview' })).toBeDisabled();
    await expect(fixturePage.locator('#dataharbor-list-overlay-host')).toHaveCount(0);
  } finally {
    await context.close().catch(() => undefined);
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(testExtDir, { recursive: true, force: true });
  }
});
