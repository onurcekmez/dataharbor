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
let container: HTMLDivElement;
let root: ReactDOM.Root;

beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  await initI18n('en');
  activatedListeners = [];

  mockChrome = {
    runtime: {
      sendMessage: vi.fn(),
      connect: vi.fn(() => ({ disconnect: vi.fn() })),
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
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

describe('side panel UI state resilience', () => {
  it('unlocks busy state on tab switch and ignores stale START_PROBE response', async () => {
    let resolveProbe: ((value: unknown) => void) | null = null;
    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string; requestId?: string; sessionGen?: number }) => {
      if (msg.type === 'GET_ACTIVE_CONTEXT') {
        return Promise.resolve({
          status: 'ready',
          tabId: 1,
          frameId: 0,
          documentId: 'doc-1',
          pageUrl: 'https://example.com/a?x=1',
          sanitizedUrl: 'https://example.com/a',
          origin: 'https://example.com',
          requestId: msg.requestId,
          sessionGen: msg.sessionGen,
        });
      }
      if (msg.type === 'START_PROBE') {
        return new Promise((resolve) => {
          resolveProbe = resolve;
        });
      }
      return Promise.resolve({ ok: true, status: 'cancelled' });
    });

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Start probe overlay'),
    )!;
    const refreshBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Refresh context'),
    )!;

    // Start async probe; button becomes busy/disabled.
    act(() => {
      startBtn.click();
    });
    expect(refreshBtn.disabled).toBe(true);

    // Tab switches mid-flight; UI must immediately unlock and mark context stale.
    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    expect(refreshBtn.disabled).toBe(false);
    expect(container.textContent).toContain('Page changed — previous probe is stale');

    // Stale probe response arrives late and must be ignored.
    await act(async () => {
      resolveProbe?.({
        ok: true,
        status: 'active',
        context: {
          tabId: 1,
          frameId: 0,
          documentId: 'doc-1',
          pageUrl: 'https://example.com/a?x=1',
          requestId: 'stale-req',
          sessionGen: 1,
        },
      });
    });
    await flushPromises();
    expect(container.textContent).not.toContain('Overlay active on authorized tab');
  });

  it('shows failure state instead of cleared message when CANCEL_PROBE fails', async () => {
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 2,
            frameId: 0,
            documentId: 'doc-2',
            pageUrl: 'https://example.com/b',
            sanitizedUrl: 'https://example.com/b',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'START_PROBE') {
          return Promise.resolve({ ok: true, status: 'active', context: msg.context });
        }
        if (msg.type === 'CANCEL_PROBE') {
          return Promise.resolve({ ok: false, status: 'error', context: msg.context, message: 'tab-closed' });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Start probe overlay'),
    )!;
    const cancelBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Cancel overlay'),
    )!;

    await act(async () => {
      startBtn.click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Overlay active on authorized tab');

    await act(async () => {
      cancelBtn.click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Could not confirm overlay cleanup');
    expect(container.textContent).not.toContain('Overlay cleared with no persistent page changes');
  });

  it('cleans up an active overlay on Refresh Context and preserves failure state if cleanup fails', async () => {
    let cancelShouldSucceed = false;
    const sendLog: string[] = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        sendLog.push(msg.type);
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 3,
            frameId: 0,
            documentId: 'doc-3',
            pageUrl: 'https://example.com/c',
            sanitizedUrl: 'https://example.com/c',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'START_PROBE') {
          return Promise.resolve({ ok: true, status: 'active', context: msg.context });
        }
        if (msg.type === 'CANCEL_PROBE') {
          return Promise.resolve(
            cancelShouldSucceed
              ? { ok: true, status: 'cancelled', context: msg.context }
              : { ok: false, status: 'error', context: msg.context, message: 'cleanup-denied' },
          );
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Start probe overlay'),
    )!;
    const refreshBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Refresh context'),
    )!;

    await act(async () => {
      startBtn.click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Overlay active on authorized tab');

    // Refresh while cleanup fails: keep cancel-failed state and do not fetch a new context.
    sendLog.length = 0;
    await act(async () => {
      refreshBtn.click();
    });
    await flushPromises();
    expect(sendLog).toEqual(['CANCEL_PROBE']);
    expect(container.textContent).toContain('Could not confirm overlay cleanup');
    expect(container.textContent).toContain('cleanup-denied');

    // Refresh after cleanup succeeds: cancel runs before GET_ACTIVE_CONTEXT.
    cancelShouldSucceed = true;
    sendLog.length = 0;
    await act(async () => {
      refreshBtn.click();
    });
    await flushPromises();
    expect(sendLog).toEqual(['CANCEL_PROBE', 'GET_ACTIVE_CONTEXT']);
    expect(container.textContent).toContain('Overlay cleared with no persistent page changes');
  });

  it('requests cleanup if a late START_PROBE response reports active after tab switch', async () => {
    let resolveProbe: ((value: unknown) => void) | null = null;
    const cancelCalls: Array<{ type: string; context?: unknown }> = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 4,
            frameId: 0,
            documentId: 'doc-4',
            pageUrl: 'https://example.com/d',
            sanitizedUrl: 'https://example.com/d',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'START_PROBE') {
          return new Promise((resolve) => {
            resolveProbe = resolve;
          });
        }
        if (msg.type === 'CANCEL_PROBE') {
          cancelCalls.push(msg);
          return Promise.resolve({ ok: true, status: 'cancelled', context: msg.context });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    const startBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Start probe overlay'),
    )!;

    act(() => {
      startBtn.click();
    });

    // Switch tab while START_PROBE is still in flight.
    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    const callsBeforeLateResponse = cancelCalls.length;

    // Late START_PROBE completes with active overlay; UI must send cleanup for it.
    await act(async () => {
      resolveProbe?.({
        ok: true,
        status: 'active',
        context: {
          tabId: 4,
          frameId: 0,
          documentId: 'doc-4',
          pageUrl: 'https://example.com/d',
          requestId: 'late-probe-req',
          sessionGen: 1,
        },
      });
    });
    await flushPromises();

    expect(cancelCalls.length).toBeGreaterThan(callsBeforeLateResponse);
    expect(container.textContent).not.toContain('Overlay active on authorized tab');
  });

  it('refreshes context automatically when ACTION_INVOKED_ON_TAB arrives while panel is open', async () => {
    let contextCalls = 0;
    const runtimeListeners: Array<(msg: unknown) => void> = [];
    mockChrome.runtime.onMessage.addListener.mockImplementation((cb: (msg: unknown) => void) => {
      runtimeListeners.push(cb);
    });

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
});
