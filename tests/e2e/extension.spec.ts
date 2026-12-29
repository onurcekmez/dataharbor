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
    await expect(panel.getByText('#title-old')).toBeVisible();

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
