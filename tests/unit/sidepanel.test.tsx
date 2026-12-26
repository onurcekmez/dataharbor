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

    // No non-working Save / Fields / List buttons or debug probe UI.
    expect(container.textContent).not.toContain('Start probe overlay');
    expect(container.textContent).not.toContain('Save');
    expect(container.textContent).not.toContain('Fields');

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
});
