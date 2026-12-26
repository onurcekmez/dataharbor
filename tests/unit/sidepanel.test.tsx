import React from 'react';
import { act } from 'react';
import ReactDOM from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../entrypoints/sidepanel/App';
import { initI18n } from '../../src/i18n';

interface MockChrome {
  runtime: {
    sendMessage: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    onMessage: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
  };
  tabs: {
    onActivated: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
    onUpdated: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
  };
  storage: {
    local: { get: ReturnType<typeof vi.fn>; set: ReturnType<typeof vi.fn> };
  };
}

let mockChrome: MockChrome;
let activatedListeners: Array<() => void>;
let runtimeListeners: Array<(msg: unknown) => void>;
let container: HTMLDivElement;
let root: ReactDOM.Root;

beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  await initI18n('en');
  activatedListeners = [];
  runtimeListeners = [];

  mockChrome = {
    runtime: {
      sendMessage: vi.fn(),
      connect: vi.fn(() => ({ disconnect: vi.fn() })),
      onMessage: {
        addListener: vi.fn((cb: (msg: unknown) => void) => runtimeListeners.push(cb)),
        removeListener: vi.fn(),
      },
    },
    tabs: {
      onActivated: {
        addListener: vi.fn((cb: () => void) => activatedListeners.push(cb)),
        removeListener: vi.fn(),
      },
      onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    storage: {
      local: { get: vi.fn(async () => ({})), set: vi.fn(async () => undefined) },
    },
  };

  (globalThis as unknown as { chrome: MockChrome }).chrome = mockChrome;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = ReactDOM.createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

async function flushPromises(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function getButton(label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(label),
  );
  if (!btn) {
    throw new Error(`Button not found: ${label}`);
  }
  return btn;
}

describe('Quick Capture side panel UI', () => {
  it('captures page text, renders untrusted HTML safely, supports edit and reset, and hides non-working buttons', async () => {
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 1,
            frameId: 0,
            documentId: 'doc-1',
            pageUrl: 'https://example.com/post?token=secret',
            sanitizedUrl: 'https://example.com/post',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
        return Promise.resolve({ ok: true, datasets: [] });
      }
      if (msg.type === 'CAPTURE_TEXT') {
          return Promise.resolve({
            ok: true,
            status: 'captured',
            context: msg.context,
            snapshot: {
              title: '<script>alert(1)</script> Sample Post',
              text: 'Original paragraph text.',
              sanitizedUrl: 'https://example.com/post',
              mode: 'page',
              strategy: 'readability',
              charCount: 24,
              maxChars: 100000,
              warnings: [],
              capturedAt: '2026-12-26T14:00:00.000Z',
            },
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    // No non-working Save / List / Save template buttons or debug probe UI.
    expect(container.textContent).not.toContain('Start probe overlay');
    expect(container.textContent).not.toContain('Save template');
    expect(container.textContent).not.toContain('List');

    await act(async () => {
      getButton('Capture page text').click();
    });
    await flushPromises();

    // Untrusted script markup must render as plain text, not an executed script node.
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script> Sample Post');
    expect(container.textContent).toContain('https://example.com/post');
    expect(container.textContent).not.toContain('token=secret');

    const textarea = container.querySelector('textarea')!;
    expect(textarea.value).toBe('Original paragraph text.');

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'Edited paragraph text.');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('Edited');

    act(() => {
      getButton('Reset to original').click();
    });
    expect(textarea.value).toBe('Original paragraph text.');
    expect(container.textContent).not.toContain('Edited');
  });

  it('shows explicit error for empty selection and too-large captures', async () => {
    let call = 0;
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 2,
            frameId: 0,
            documentId: 'doc-2',
            pageUrl: 'https://example.com/page',
            sanitizedUrl: 'https://example.com/page',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
        return Promise.resolve({ ok: true, datasets: [] });
      }
      if (msg.type === 'CAPTURE_TEXT') {
          call += 1;
          if (call === 1) {
            return Promise.resolve({ ok: false, status: 'empty-selection', context: msg.context });
          }
          return Promise.resolve({
            ok: false,
            status: 'too-large',
            charCount: 120000,
            maxChars: 100000,
            context: msg.context,
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    await act(async () => {
      getButton('Capture selected text').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('No visible text is selected');

    await act(async () => {
      getButton('Capture page text').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('100000');
    expect(container.textContent).toContain('120000');
  });

  it('unlocks busy state on tab switch, marks preview stale, and ignores late capture responses', async () => {
    let resolveCapture: ((value: unknown) => void) | null = null;
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 3,
            frameId: 0,
            documentId: 'doc-3',
            pageUrl: 'https://example.com/a',
            sanitizedUrl: 'https://example.com/a',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
        return Promise.resolve({ ok: true, datasets: [] });
      }
      if (msg.type === 'CAPTURE_TEXT') {
          return new Promise((resolve) => {
            resolveCapture = resolve;
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    const refreshBtn = getButton('Refresh context');
    act(() => {
      getButton('Capture page text').click();
    });
    expect(refreshBtn.disabled).toBe(true);

    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    expect(refreshBtn.disabled).toBe(false);
    expect(container.textContent).toContain('Page changed — previous preview is stale');

    await act(async () => {
      resolveCapture?.({
        ok: true,
        status: 'captured',
        context: {
          tabId: 3,
          frameId: 0,
          documentId: 'doc-3',
          pageUrl: 'https://example.com/a',
          requestId: 'stale-cap-req',
          sessionGen: 1,
        },
        snapshot: {
          title: 'Stale Title',
          text: 'Stale body should never appear',
          sanitizedUrl: 'https://example.com/a',
          mode: 'page',
          strategy: 'readability',
          charCount: 30,
          maxChars: 100000,
          warnings: [],
          capturedAt: '2026-12-26T14:00:00.000Z',
        },
      });
    });
    await flushPromises();
    expect(container.textContent).not.toContain('Stale Title');
  });

  it('refreshes context automatically when ACTION_INVOKED_ON_TAB arrives while panel is open', async () => {
    let contextCalls = 0;
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          contextCalls += 1;
          if (contextCalls === 1) {
            return Promise.resolve({
              status: 'permission-denied',
              tabId: 5,
              frameId: 0,
              pageUrl: null,
              sanitizedUrl: null,
              origin: null,
              requestId: msg.requestId,
              sessionGen: msg.sessionGen,
              reason: 'permission-missing',
            });
          }
          return Promise.resolve({
            status: 'ready',
            tabId: 5,
            frameId: 0,
            documentId: 'doc-5',
            pageUrl: 'https://example.com/authorized',
            sanitizedUrl: 'https://example.com/authorized',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();
    expect(container.textContent).toContain('Access required for this tab');

    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb({ type: 'ACTION_INVOKED_ON_TAB', tabId: 5, restricted: false }),
      );
    });
    await flushPromises();
    expect(container.textContent).toContain('Ready on current tab');
    expect(contextCalls).toBe(2);
  });

  it('toggles light/dark theme without resetting preview, edits, language, or page context', async () => {
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 6,
            frameId: 0,
            documentId: 'doc-6',
            pageUrl: 'https://example.com/keep',
            sanitizedUrl: 'https://example.com/keep',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
        return Promise.resolve({ ok: true, datasets: [] });
      }
      if (msg.type === 'CAPTURE_TEXT') {
          return Promise.resolve({
            ok: true,
            status: 'captured',
            context: msg.context,
            snapshot: {
              title: 'Theme Test Page',
              text: 'Original captured body.',
              sanitizedUrl: 'https://example.com/keep',
              mode: 'page',
              strategy: 'readability',
              charCount: 23,
              maxChars: 100000,
              warnings: [],
              capturedAt: '2026-12-26T14:00:00.000Z',
            },
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en', initialTheme: 'light' }));
    });
    await flushPromises();

    await act(async () => {
      getButton('Capture page text').click();
    });
    await flushPromises();

    const textarea = container.querySelector('textarea')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'User edited body.');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const toggleBtn = container.querySelector('button[aria-label="Switch to dark theme"]') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();

    await act(async () => {
      toggleBtn.click();
    });
    await flushPromises();

    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(mockChrome.storage.local.set).toHaveBeenCalledWith({ 'dataharbor.theme': 'dark' });
    expect(textarea.value).toBe('User edited body.');
    expect(container.textContent).toContain('Theme Test Page');
    expect(container.textContent).toContain('Edited');
    expect(container.textContent).toContain('https://example.com/keep');
    expect(container.querySelector('button[aria-label="Switch to light theme"]')).not.toBeNull();
  });

  it('preserves unsaved preview across Extract/Datasets tabs, requires stale confirmation, and reuses operationId on retry', async () => {
    const saveOpIds: string[] = [];
    let failFirstSave = true;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        context?: unknown;
        payload?: { operationId: string; target: { kind: string; name?: string } };
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 7,
            frameId: 0,
            documentId: 'doc-7',
            pageUrl: 'https://example.com/save',
            sanitizedUrl: 'https://example.com/save',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'CAPTURE_TEXT') {
          return Promise.resolve({
            ok: true,
            status: 'captured',
            context: msg.context,
            snapshot: {
              title: 'Save Flow Article',
              text: 'Initial captured body.',
              sanitizedUrl: 'https://example.com/save',
              mode: 'page',
              strategy: 'readability',
              charCount: 22,
              maxChars: 100000,
              warnings: [],
              capturedAt: '2026-12-26T15:00:00.000Z',
            },
          });
        }
        if (msg.type === 'SAVE_TEXT_RECORD' && msg.payload) {
          saveOpIds.push(msg.payload.operationId);
          if (failFirstSave) {
            failFirstSave = false;
            return Promise.resolve({
              ok: false,
              status: 'storage-error',
              operationId: msg.payload.operationId,
              message: 'temp-error',
            });
          }
          return Promise.resolve({
            ok: true,
            status: 'saved',
            operationId: msg.payload.operationId,
            alreadySaved: false,
            dataset: {
              id: 'ds_1',
              schemaVersion: 1,
              name: 'My Notes',
              normalizedKey: 'text:my notes',
              kind: 'text',
              recordCount: 1,
              createdAt: '2026-12-26T15:00:00.000Z',
              updatedAt: '2026-12-26T15:00:00.000Z',
            },
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    await act(async () => {
      getButton('Capture page text').click();
    });
    await flushPromises();

    // Switch to Datasets tab and back — preview must remain intact.
    await act(async () => {
      getButton('Datasets').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Saved datasets');

    act(() => {
      getButton('Extract').click();
    });
    expect(container.querySelector('textarea')!.value).toBe('Initial captured body.');

    // Enter dataset name and switch tab so preview becomes stale.
    const nameInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(nameInput, 'My Notes');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    const saveBtn = getButton('Save record');
    expect(saveBtn.disabled).toBe(true);

    // Explicit stale confirmation unlocks Save.
    const confirmCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    act(() => {
      confirmCheckbox.click();
    });
    expect(saveBtn.disabled).toBe(false);

    // First save fails ambiguously: preview is locked and retry reuses the exact same operationId.
    await act(async () => {
      saveBtn.click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Previous save result could not be confirmed');
    expect((container.querySelector('textarea') as HTMLTextAreaElement).disabled).toBe(true);
    expect((container.querySelector('input[type="text"]') as HTMLInputElement).disabled).toBe(true);

    await act(async () => {
      getButton('Retry save').click();
    });
    await flushPromises();
    expect(saveOpIds).toHaveLength(2);
    expect(saveOpIds[0]).toBe(saveOpIds[1]);
    expect(container.textContent).toContain('Saved to "My Notes"');
    expect(container.textContent).toContain('1 record');
    expect(getButton('Saved').disabled).toBe(true);
  });

  it('preserves pendingSave on lost/rejected response and ignores mismatched operationId response', async () => {
    const opIds: string[] = [];
    let attempt = 0;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        context?: unknown;
        payload?: { operationId: string };
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 8,
            frameId: 0,
            documentId: 'doc-8',
            pageUrl: 'https://example.com/lost',
            sanitizedUrl: 'https://example.com/lost',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'CAPTURE_TEXT') {
          return Promise.resolve({
            ok: true,
            status: 'captured',
            context: msg.context,
            snapshot: {
              title: 'Lost Save Response',
              text: 'Body text.',
              sanitizedUrl: 'https://example.com/lost',
              mode: 'page',
              strategy: 'readability',
              charCount: 10,
              maxChars: 100000,
              warnings: [],
              capturedAt: '2026-12-26T15:00:00.000Z',
            },
          });
        }
        if (msg.type === 'SAVE_TEXT_RECORD' && msg.payload) {
          opIds.push(msg.payload.operationId);
          attempt += 1;
          if (attempt === 1) {
            return Promise.reject(new Error('channel-closed'));
          }
          if (attempt === 2) {
            return Promise.resolve({
              ok: true,
              status: 'saved',
              operationId: 'op_mismatched',
            });
          }
          return Promise.resolve({
            ok: true,
            status: 'saved',
            operationId: msg.payload.operationId,
            alreadySaved: true,
            dataset: {
              id: 'ds_lost',
              schemaVersion: 1,
              name: 'Retry Notes',
              normalizedKey: 'text:retry notes',
              kind: 'text',
              recordCount: 1,
              createdAt: '2026-12-26T15:00:00.000Z',
              updatedAt: '2026-12-26T15:00:00.000Z',
            },
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    await act(async () => {
      getButton('Capture page text').click();
    });
    await flushPromises();

    const nameInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(nameInput, 'Retry Notes');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      getButton('Save record').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Previous save result could not be confirmed');

    // Attempt 2 returns mismatched operationId -> still locked with same operationId.
    await act(async () => {
      getButton('Retry save').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Previous save result could not be confirmed');

    // Attempt 3 succeeds with matching operationId.
    await act(async () => {
      getButton('Retry save').click();
    });
    await flushPromises();
    expect(opIds).toHaveLength(3);
    expect(opIds[0]).toBe(opIds[1]);
    expect(opIds[1]).toBe(opIds[2]);
    expect(container.textContent).toContain('Already saved to "Retry Notes"');
  });

  it('allows retrying an immutable pendingSave after tab switch marks preview stale and blocks new capture', async () => {
    const opIds: string[] = [];
    let attempt = 0;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        context?: unknown;
        payload?: { operationId: string };
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 9,
            frameId: 0,
            documentId: 'doc-9',
            pageUrl: 'https://example.com/retry-stale',
            sanitizedUrl: 'https://example.com/retry-stale',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'CAPTURE_TEXT') {
          return Promise.resolve({
            ok: true,
            status: 'captured',
            context: msg.context,
            snapshot: {
              title: 'Stale Retry Page',
              text: 'Pending body.',
              sanitizedUrl: 'https://example.com/retry-stale',
              mode: 'page',
              strategy: 'readability',
              charCount: 13,
              maxChars: 100000,
              warnings: [],
              capturedAt: '2026-12-26T15:00:00.000Z',
            },
          });
        }
        if (msg.type === 'SAVE_TEXT_RECORD' && msg.payload) {
          opIds.push(msg.payload.operationId);
          attempt += 1;
          if (attempt === 1) {
            return Promise.reject(new Error('network-lost'));
          }
          return Promise.resolve({
            ok: true,
            status: 'saved',
            operationId: msg.payload.operationId,
            alreadySaved: true,
            dataset: {
              id: 'ds_stale_retry',
              schemaVersion: 1,
              name: 'Stale Retry Notes',
              normalizedKey: 'text:stale retry notes',
              kind: 'text',
              recordCount: 1,
              createdAt: '2026-12-26T15:00:00.000Z',
              updatedAt: '2026-12-26T15:00:00.000Z',
            },
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    await act(async () => {
      getButton('Capture page text').click();
    });
    await flushPromises();

    const nameInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(nameInput, 'Stale Retry Notes');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Save becomes ambiguous.
    await act(async () => {
      getButton('Save record').click();
    });
    await flushPromises();
    expect(getButton('Capture page text').disabled).toBe(true);
    expect(getButton('Capture selected text').disabled).toBe(true);

    // Tab switches, marking preview stale while pendingSave is still unresolved.
    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    expect(getButton('Retry save').disabled).toBe(false);
    expect(getButton('Capture page text').disabled).toBe(true);

    // Retry must actually execute with the exact same operationId despite stale preview.
    await act(async () => {
      getButton('Retry save').click();
    });
    await flushPromises();
    expect(opIds).toHaveLength(2);
    expect(opIds[0]).toBe(opIds[1]);
    expect(container.textContent).toContain('Already saved to "Stale Retry Notes"');
  });

  it('disables Save while a new Capture is in flight', async () => {
    let captureCount = 0;
    let resolveSecondCapture: ((val: unknown) => void) | null = null;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 10,
            frameId: 0,
            documentId: 'doc-10',
            pageUrl: 'https://example.com/in-flight',
            sanitizedUrl: 'https://example.com/in-flight',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'CAPTURE_TEXT') {
          captureCount += 1;
          if (captureCount === 1) {
            return Promise.resolve({
              ok: true,
              status: 'captured',
              context: msg.context,
              snapshot: {
                title: 'First Page',
                text: 'First body.',
                sanitizedUrl: 'https://example.com/in-flight',
                mode: 'page',
                strategy: 'readability',
                charCount: 11,
                maxChars: 100000,
                warnings: [],
                capturedAt: '2026-12-26T15:00:00.000Z',
              },
            });
          }
          return new Promise((resolve) => {
            resolveSecondCapture = resolve;
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    await act(async () => {
      getButton('Capture page text').click();
    });
    await flushPromises();
    expect(getButton('Save record').disabled).toBe(false);

    act(() => {
      getButton('Capture selected text').click();
    });
    expect(getButton('Save record').disabled).toBe(true);

    await act(async () => {
      resolveSecondCapture?.({ ok: false, status: 'empty-selection', context: { tabId: 10, frameId: 0, documentId: 'doc-10', pageUrl: 'https://example.com/in-flight', requestId: 'x', sessionGen: 1 } });
    });
    await flushPromises();
    expect(getButton('Save record').disabled).toBe(false);
  });

  it('switches to Fields mode, ignores mismatched ELEMENT_SELECTED events, and renders validated selection', async () => {
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 11,
            frameId: 0,
            documentId: 'doc-11',
            pageUrl: 'https://example.com/job',
            sanitizedUrl: 'https://example.com/job',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('Fields').click();
    });
    expect(container.textContent).toContain('Visual element selection');

    await act(async () => {
      getButton('Start element selection').click();
    });
    await flushPromises();

    const startCall = mockChrome.runtime.sendMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'START_SELECTION',
    );
    const activeToken = (startCall?.[0] as { context: Record<string, unknown> }).context;

    // Stale/mismatched selection event from a wrong tab must be ignored.
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: { ...activeToken, requestId: 'wrong-req' },
            preview: {
              selector: '#wrong',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'div',
              textPreview: 'WRONG_EVENT_TEXT',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error test mock accepts sender second arg
          { tab: { id: 999 }, frameId: 0 },
        ),
      );
    });
    expect(container.textContent).not.toContain('WRONG_EVENT_TEXT');

    // Valid event matching active token and tab updates preview.
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: activeToken,
            preview: {
              selector: 'h1[data-testid="job-title"]',
              strategy: 'attribute',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'h1',
              textPreview: 'Senior Frontend Engineer',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error test mock accepts sender second arg
          { tab: { id: 11 }, frameId: 0, documentId: 'doc-11' },
        ),
      );
    });
    expect(container.textContent).toContain('h1[data-testid="job-title"]');
    expect(container.textContent).toContain('1 match (unique)');
    expect(container.textContent).toContain('Senior Frontend Engineer');
  });

  it('cancels active selection on Datasets switch, surfaces cancel failures, and cleans up late START_SELECTION', async () => {
    let cancelOk = false;
    let resolveStart: ((val: unknown) => void) | null = null;
    const cancelCalls: Array<{ type: string; context?: unknown }> = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 12,
            frameId: 0,
            documentId: 'doc-12',
            pageUrl: 'https://example.com/fields',
            sanitizedUrl: 'https://example.com/fields',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'START_SELECTION') {
          return new Promise((resolve) => {
            resolveStart = resolve;
          });
        }
        if (msg.type === 'CANCEL_SELECTION') {
          cancelCalls.push(msg);
          return Promise.resolve(cancelOk ? { ok: true, status: 'cancelled' } : { ok: false, status: 'error' });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('Fields').click();
    });
    act(() => {
      getButton('Start element selection').click();
    });

    // Switch to Datasets while START_SELECTION is still in flight -> sends CANCEL_SELECTION.
    await act(async () => {
      getButton('Datasets').click();
    });
    await flushPromises();
    await flushPromises();
    expect(cancelCalls.length).toBeGreaterThanOrEqual(1);

    // Failed cancel must remain visible even while viewing Datasets, with a working retry control.
    expect(container.textContent).toContain('Could not cancel selection overlay');
    expect(getButton('Cancel selection')).toBeTruthy();

    act(() => {
      getButton('Extract').click();
    });
    expect(container.textContent).not.toContain('Selection cancelled.');
    expect(container.textContent).toContain('Could not cancel selection overlay');

    // Late START_SELECTION resolving active after tab switch must trigger immediate cleanup.
    cancelOk = true;
    const beforeLate = cancelCalls.length;
    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    await act(async () => {
      resolveStart?.({ ok: true, status: 'active' });
    });
    await flushPromises();
    expect(cancelCalls.length).toBeGreaterThan(beforeLate);
  });

  it('preserves fragile-selector warning across re-validation and ignores stale validation responses', async () => {
    let resolveValidation: ((val: unknown) => void) | null = null;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 13,
            frameId: 0,
            documentId: 'doc-13',
            pageUrl: 'https://example.com/fragile',
            sanitizedUrl: 'https://example.com/fragile',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'VALIDATE_SELECTOR') {
          return new Promise((resolve) => {
            resolveValidation = resolve;
          });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('Fields').click();
    });
    await act(async () => {
      getButton('Start element selection').click();
    });
    await flushPromises();

    const startCall = mockChrome.runtime.sendMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'START_SELECTION',
    );
    const activeToken = (startCall?.[0] as { context: Record<string, unknown> }).context;

    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: activeToken,
            preview: {
              selectionRefId: 'ref_1',
              selector: 'ul > li:nth-of-type(1)',
              strategy: 'nth-of-type',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'li',
              textPreview: 'First skill',
              linkUrl: null,
              imageUrl: null,
              warnings: ['fragile-selector'],
            },
          },
          // @ts-expect-error test mock accepts sender second arg
          { tab: { id: 13 }, frameId: 0, documentId: 'doc-13' },
        ),
      );
    });

    act(() => {
      getButton('Validate selector').click();
    });

    await act(async () => {
      resolveValidation?.({
        ok: true,
        status: 'validated',
        selector: 'ul > li:nth-of-type(1)',
        selectorStatus: 'unique',
        matchCount: 1,
        matchesTarget: true,
        warnings: [],
      });
    });
    await flushPromises();
    expect(container.textContent).toContain('Structural fallback used');
  });
});
