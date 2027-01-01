import React from 'react';
import { act } from 'react';
import ReactDOM from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../entrypoints/sidepanel/App';
import { computeListBatchDraft } from '../../src/ui/ListScopeView';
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
let updatedListeners: Array<(tabId: number, changeInfo: { url?: string; status?: string }) => void>;
let runtimeListeners: Array<(msg: unknown) => void>;
let container: HTMLDivElement;
let root: ReactDOM.Root;

beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  await initI18n('en');
  activatedListeners = [];
  updatedListeners = [];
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
      onUpdated: {
        addListener: vi.fn((cb: (tabId: number, changeInfo: { url?: string; status?: string }) => void) =>
          updatedListeners.push(cb),
        ),
        removeListener: vi.fn(),
      },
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

function buildMockNoMatchCheck(msg: {
  recordKind?: 'text' | 'fields' | 'list';
  target?: { kind: 'new' } | { kind: 'existing'; datasetId: string };
  rows?: Array<{ rowIndex: number }>;
  keyFieldIds?: string[];
}) {
  const items =
    msg.recordKind === 'list'
      ? (msg.rows ?? []).map((r) => ({
          index: r.rowIndex,
          identityStatus: 'no-key' as const,
          matchBasis: 'none' as const,
          reason: 'no-list-key-configured' as const,
          matches: [],
        }))
      : [
          {
            index: 0,
            identityStatus: 'unique' as const,
            matchBasis: 'potential-url' as const,
            matches: [],
          },
        ];
  const isListWithKey =
    msg.recordKind === 'list' && Array.isArray(msg.keyFieldIds) && msg.keyFieldIds.length > 0;
  const resolvedItems = isListWithKey
    ? (msg.rows ?? []).map((r) => ({
        index: r.rowIndex,
        identityStatus: 'unique' as const,
        matchBasis: 'list-key' as const,
        matches: [],
      }))
    : items;
  return {
    ok: true,
    status: 'checked',
    ...(msg.target?.kind === 'existing' ? { datasetId: msg.target.datasetId } : {}),
    ...(isListWithKey
      ? { dedupeConfig: { mode: 'fields' as const, keyFieldIds: msg.keyFieldIds! } }
      : {}),
    requiresExplicitResolution: false,
    matchFingerprint: `sha256:${'a'.repeat(64)}`,
    summary: {
      total: resolvedItems.length,
      unique: resolvedItems.filter((i) => i.identityStatus === 'unique').length,
      matched: 0,
      ambiguous: 0,
      noKey: resolvedItems.filter((i) => i.identityStatus === 'no-key').length,
    },
    items: resolvedItems,
  };
}

function buildMockSavedSingle(
  kind: 'text' | 'fields',
  payload: {
    operationId: string;
    mode?: string;
    strategy?: string;
    title?: string;
    text?: string;
    isEdited?: boolean;
    warnings?: string[];
    sanitizedUrl?: string | null;
    capturedAt?: string;
    values?: unknown[];
    template?: { templateId: string; templateRevision: number; templateName: string };
    dedupe?: { policy: 'skip' | 'update' | 'keep' };
  },
  dataset: Record<string, unknown>,
  alreadySaved = false,
) {
  const runId = `run_${payload.operationId}`;
  const recId = `rec_${payload.operationId}`;
  const hash = 'b'.repeat(64);
  const counts = { created: 1, updated: 0, skipped: 0, kept: 0, ambiguous: 0 };
  const recordCountAfter = Number(dataset.recordCount ?? 1);
  return {
    ok: true,
    status: 'saved',
    operationId: payload.operationId,
    alreadySaved,
    dataset,
    counts,
    run: {
      id: runId,
      schemaVersion: 2,
      recordKind: kind,
      datasetId: dataset.id,
      operationId: payload.operationId,
      payloadHash: hash,
      mode: kind === 'text' ? payload.mode ?? 'page' : 'fields',
      status: 'completed',
      recordCount: 1,
      createdAt: '2026-12-29T10:00:00.000Z',
      ...(payload.template ? { template: payload.template } : {}),
      dedupeSummary: { mode: payload.dedupe?.policy ?? 'keep', counts },
    },
    record:
      kind === 'text'
        ? {
            id: recId,
            schemaVersion: 2,
            recordKind: 'text',
            datasetId: dataset.id,
            runId,
            operationId: payload.operationId,
            payloadHash: hash,
            mode: payload.mode ?? 'page',
            strategy: payload.strategy ?? 'readability',
            title: payload.title ?? '',
            text: payload.text ?? 'body',
            isEdited: Boolean(payload.isEdited),
            warnings: payload.warnings ?? [],
            provenance: {
              sanitizedUrl: payload.sanitizedUrl ?? null,
              capturedAt: payload.capturedAt ?? '2026-12-29T10:00:00.000Z',
              savedAt: '2026-12-29T10:00:00.000Z',
            },
          }
        : {
            id: recId,
            schemaVersion: 2,
            recordKind: 'fields',
            datasetId: dataset.id,
            runId,
            operationId: payload.operationId,
            payloadHash: hash,
            mode: 'fields',
            title: payload.title ?? '',
            values: payload.values ?? [],
            warnings: payload.warnings ?? [],
            provenance: {
              sanitizedUrl: payload.sanitizedUrl ?? null,
              capturedAt: payload.capturedAt ?? '2026-12-29T10:00:00.000Z',
              savedAt: '2026-12-29T10:00:00.000Z',
            },
            ...(payload.template ? { template: payload.template } : {}),
          },
    receipt: {
      operationId: payload.operationId,
      schemaVersion: 1,
      recordKind: kind,
      datasetId: dataset.id,
      runId,
      payloadHash: hash,
      dedupeMode: payload.dedupe?.policy ?? 'keep',
      counts,
      items: [
        {
          index: 0,
          outcome: 'created',
          isAmbiguous: false,
          recordId: recId,
          resultRevision: 1,
        },
      ],
      datasetRecordCountAfter: recordCountAfter,
      createdAt: '2026-12-29T10:00:00.000Z',
      ...(payload.template ? { template: payload.template } : {}),
    },
  };
}

function buildMockSavedList(
  payload: {
    operationId: string;
    rows: Array<{ rowIndex: number; values: unknown[]; warnings?: string[] }>;
    confirmedCount: number;
    skippedCount: number;
    template?: { templateId: string; templateRevision: number; templateName: string };
    dedupe?: { policy: 'skip' | 'update' | 'keep' };
  },
  dataset: Record<string, unknown>,
  runId: string,
  hash: string,
  alreadySaved = false,
) {
  const counts = {
    created: payload.rows.length,
    updated: 0,
    skipped: 0,
    kept: 0,
    ambiguous: 0,
  };
  return {
    ok: true,
    status: 'saved',
    operationId: payload.operationId,
    alreadySaved,
    savedCount: payload.rows.length,
    skippedCount: payload.skippedCount,
    dataset,
    counts,
    run: {
      id: runId,
      schemaVersion: 1,
      recordKind: 'list',
      datasetId: dataset.id,
      operationId: payload.operationId,
      payloadHash: hash,
      mode: 'list',
      status: 'completed',
      recordCount: payload.rows.length,
      createdAt: '2026-12-28T16:00:00.000Z',
      ...(payload.template ? { template: payload.template } : {}),
      dedupeSummary: { mode: payload.dedupe?.policy ?? 'keep', counts },
    },
    records: payload.rows.map((row, idx) => ({
      id: `rec_${runId}_${idx}`,
      schemaVersion: 1,
      recordKind: 'list',
      datasetId: dataset.id,
      runId,
      operationId: `lrow:${payload.operationId}:${row.rowIndex}`,
      batchOperationId: payload.operationId,
      rowIndex: row.rowIndex,
      payloadHash: hash,
      mode: 'list',
      title: 'Jobs',
      values: row.values,
      warnings: row.warnings ?? [],
      provenance: {
        sanitizedUrl: 'https://example.com/jobs',
        capturedAt: '2026-12-28T16:00:00.000Z',
        savedAt: '2026-12-28T16:00:00.000Z',
      },
      ...(payload.template ? { template: payload.template } : {}),
    })),
    receipt: {
      operationId: payload.operationId,
      schemaVersion: 1,
      recordKind: 'list',
      datasetId: dataset.id,
      runId,
      payloadHash: hash,
      dedupeMode: payload.dedupe?.policy ?? 'keep',
      counts,
      items: payload.rows.map((row, idx) => ({
        index: row.rowIndex,
        rowIndex: row.rowIndex,
        rowOperationId: `lrow:${payload.operationId}:${row.rowIndex}`,
        outcome: 'created',
        isAmbiguous: false,
        recordId: `rec_${runId}_${idx}`,
        resultRevision: 1,
      })),
      datasetRecordCountAfter: Number(dataset.recordCount ?? payload.rows.length),
      createdAt: '2026-12-28T16:00:00.000Z',
      ...(payload.template ? { template: payload.template } : {}),
      confirmedCount: payload.confirmedCount,
      skippedEmptyCount: payload.skippedCount,
    },
  };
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
    expect(getButton('List')).toBeTruthy();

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
          return Promise.resolve(
            buildMockSavedSingle(
              'text',
              msg.payload,
              {
                id: 'ds_1',
                schemaVersion: 1,
                name: 'My Notes',
                normalizedKey: 'text:my notes',
                kind: 'text',
                recordCount: 1,
                createdAt: '2026-12-26T15:00:00.000Z',
                updatedAt: '2026-12-26T15:00:00.000Z',
              },
              false,
            ),
          );
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return Promise.resolve(buildMockNoMatchCheck(msg.payload as never));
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

    // Explicit stale confirmation + duplicate check unlocks Save.
    const confirmCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    act(() => {
      confirmCheckbox.click();
    });
    await act(async () => {
      getButton('Check duplicates').click();
    });
    await flushPromises();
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
    expect(container.textContent).toContain('1 total records');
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
          return Promise.resolve(
            buildMockSavedSingle(
              'text',
              msg.payload,
              {
                id: 'ds_lost',
                schemaVersion: 1,
                name: 'Retry Notes',
                normalizedKey: 'text:retry notes',
                kind: 'text',
                recordCount: 1,
                createdAt: '2026-12-26T15:00:00.000Z',
                updatedAt: '2026-12-26T15:00:00.000Z',
              },
              true,
            ),
          );
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return Promise.resolve(buildMockNoMatchCheck(msg.payload as never));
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
      getButton('Check duplicates').click();
    });
    await flushPromises();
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
          return Promise.resolve(
            buildMockSavedSingle(
              'text',
              msg.payload,
              {
                id: 'ds_stale_retry',
                schemaVersion: 1,
                name: 'Stale Retry Notes',
                normalizedKey: 'text:stale retry notes',
                kind: 'text',
                recordCount: 1,
                createdAt: '2026-12-26T15:00:00.000Z',
                updatedAt: '2026-12-26T15:00:00.000Z',
              },
              true,
            ),
          );
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return Promise.resolve(buildMockNoMatchCheck(msg.payload as never));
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
      getButton('Check duplicates').click();
    });
    await flushPromises();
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
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return Promise.resolve(buildMockNoMatchCheck((msg as { payload?: never }).payload ?? {}));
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
    const dsIn = container.querySelector('input[placeholder="e.g. Reading notes"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(dsIn, 'In Flight Notes');
      dsIn.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton('Check duplicates').click();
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
    expect(container.textContent).toContain('Structured fields');

    await act(async () => {
      getButton('Pick element').click();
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
      getButton('Pick element').click();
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
      getButton('Pick element').click();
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

  it('supports adding, renaming, duplicate check, reordering, removing, and explicit structured preview extraction', async () => {
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown; fields?: Array<{ id: string; name: string }> }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 14,
            frameId: 0,
            documentId: 'doc-14',
            pageUrl: 'https://example.com/product',
            sanitizedUrl: 'https://example.com/product',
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
        if (msg.type === 'EXTRACT_FIELDS') {
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            context: msg.context,
            snapshot: {
              pageTitle: 'Desk Lamp',
              sanitizedUrl: 'https://example.com/product',
              totalChars: 21,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              maxFields: 25,
              warnings: [],
              extractedAt: '2026-12-27T13:00:00.000Z',
              fields: [
                {
                  fieldId: msg.fields?.[0]?.id ?? 'f1',
                  name: msg.fields?.[0]?.name ?? 'Price',
                  extractionType: 'visible-text',
                  dataType: 'number',
                  numberLocale: 'en',
                  selector: '#price',
                  status: 'invalid-number',
                  matchCount: 1,
                  value: null,
                  rawValue: '$49.99',
                  warnings: ['invalid-number'],
                },
                {
                  fieldId: msg.fields?.[1]?.id ?? 'f2',
                  name: 'Title',
                  extractionType: 'visible-text',
                  dataType: 'text',
                  selector: '#title',
                  status: 'ok',
                  matchCount: 1,
                  value: 'Wireless Desk Lamp',
                  rawValue: null,
                  warnings: ['fragile-selector'],
                },
              ],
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

    act(() => {
      getButton('Fields').click();
    });

    // Ensure no fake template/dataset save buttons exist in Fields mode.
    expect(container.textContent).not.toContain('Save template');

    // Add second field and check duplicate name validation blocks extraction.
    act(() => {
      getButton('Add field').click();
    });
    const getFieldCards = () => Array.from(container.querySelectorAll('[data-field-id]')) as HTMLLIElement[];
    expect(getFieldCards()).toHaveLength(2);
    const id1 = getFieldCards()[0]!.getAttribute('data-field-id')!;
    const id2 = getFieldCards()[1]!.getAttribute('data-field-id')!;
    expect(id1).not.toBe(id2);

    const setNativeValue = (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    const nameInputs = () => Array.from(container.querySelectorAll('input[aria-label="Field name"]')) as HTMLInputElement[];
    act(() => {
      setNativeValue(nameInputs()[0]!, 'Title');
      setNativeValue(nameInputs()[1]!, 'title');
    });
    expect(container.textContent).toContain('Field name must be unique');
    expect(getButton('Extract preview').disabled).toBe(true);

    // Fix duplicate name -> Rename second to Price and pick both elements.
    act(() => {
      setNativeValue(nameInputs()[1]!, 'Price');
    });
    const pickButtons = () =>
      Array.from(container.querySelectorAll('button')).filter((b) => b.textContent === 'Pick element');
    await act(async () => {
      pickButtons()[0]!.click();
    });
    const start1 = mockChrome.runtime.sendMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'START_SELECTION',
    );
    const tok1 = (start1?.[0] as { context: Record<string, unknown> }).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tok1,
            preview: {
              selectionRefId: 'ref_title',
              selector: '#title',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'h1',
              textPreview: 'Wireless Desk Lamp',
              linkUrl: null,
              imageUrl: null,
              warnings: ['fragile-selector'],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 14 }, frameId: 0, documentId: 'doc-14' },
        ),
      );
    });

    await act(async () => {
      pickButtons()[0]!.click();
    });
    const startCalls = mockChrome.runtime.sendMessage.mock.calls.filter(
      (call) => (call[0] as { type: string }).type === 'START_SELECTION',
    );
    const tok2 = (startCalls[startCalls.length - 1]?.[0] as { context: Record<string, unknown> }).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tok2,
            preview: {
              selectionRefId: 'ref_price',
              selector: '#price',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'span',
              textPreview: '$49.99',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 14 }, frameId: 0, documentId: 'doc-14' },
        ),
      );
    });

    // Reorder: move second field ("Price") up -> immutable UUIDs follow their fields.
    const moveUpBtn = getFieldCards()[1]!.querySelector('button[title="Move up"]') as HTMLButtonElement;
    act(() => {
      moveUpBtn.click();
    });
    expect(getFieldCards()[0]!.getAttribute('data-field-id')).toBe(id2);
    expect(getFieldCards()[1]!.getAttribute('data-field-id')).toBe(id1);

    // Run explicit structured preview extraction.
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();

    expect(container.textContent).toContain('Invalid number');
    expect(container.textContent).toContain('$49.99');
    expect(container.textContent).toContain('null');
    expect(container.textContent).toContain('Wireless Desk Lamp');
    expect(container.textContent).toContain('Fragile selector');

    // Tab change marks structured preview stale.
    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    expect(container.textContent).toContain('Page changed — previous preview is stale');

    // Remove one field cleanly.
    const removeBtn = getFieldCards()[0]!.querySelector('button[title="Remove"]') as HTMLButtonElement;
    act(() => {
      removeBtn.click();
    });
    expect(getFieldCards()).toHaveLength(1);
    expect(getFieldCards()[0]!.getAttribute('data-field-id')).toBe(id1);
  });

  it('blocks Extract preview for unselected fields, shows fields-changed message on add, and marks selections stale after Refresh Context onto a new page', async () => {
    let activeUrl = 'https://example.com/page-1';
    let activeDoc = 'doc-1';

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown; fields?: Array<{ id: string; name: string }> }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 16,
            frameId: 0,
            documentId: activeDoc,
            pageUrl: activeUrl,
            sanitizedUrl: activeUrl,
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
        if (msg.type === 'EXTRACT_FIELDS') {
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            context: msg.context,
            snapshot: {
              pageTitle: 'Page 1',
              sanitizedUrl: activeUrl,
              totalChars: 5,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              maxFields: 25,
              warnings: [],
              extractedAt: '2026-12-27T14:00:00.000Z',
              fields: (msg.fields ?? []).map((f) => ({
                fieldId: f.id,
                name: f.name,
                extractionType: 'visible-text',
                dataType: 'text',
                selector: '#el',
                status: 'ok',
                matchCount: 1,
                value: 'Hello',
                rawValue: null,
                warnings: [],
              })),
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

    act(() => {
      getButton('Fields').click();
    });
    await act(async () => {
      getButton('Pick element').click();
    });
    const start1 = mockChrome.runtime.sendMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'START_SELECTION',
    );
    const tok1 = (start1?.[0] as { context: Record<string, unknown> }).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tok1,
            preview: {
              selectionRefId: 'ref_page1',
              selector: '#el',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'div',
              textPreview: 'Hello',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 16 }, frameId: 0, documentId: 'doc-1' },
        ),
      );
    });

    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Hello');

    // Adding an unselected field must mark preview outdated due to fields-changed (NOT page changed)
    // and block Extract preview until all fields are selected.
    act(() => {
      getButton('Add field').click();
    });
    expect(container.textContent).toContain('Fields changed — extract preview again to refresh.');
    expect(container.textContent).not.toContain('Page changed — previous preview is stale');
    expect(container.textContent).toContain('Select an element for every field before extracting.');
    expect(getButton('Extract preview').disabled).toBe(true);

    // Refreshing context onto a new page keeps field names/settings but marks old selection stale.
    activeUrl = 'https://example.com/page-2';
    activeDoc = 'doc-2';
    act(() => {
      getButton('Text').click();
    });
    await act(async () => {
      getButton('Refresh context').click();
    });
    await flushPromises();
    act(() => {
      getButton('Fields').click();
    });
    expect(container.textContent).toContain('Stale');
    expect(getButton('Extract preview').disabled).toBe(true);
  });

  it('rejects EXTRACT_FIELDS response when returned field IDs do not match requested snapshot', async () => {
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 17,
            frameId: 0,
            documentId: 'doc-17',
            pageUrl: 'https://example.com/mismatch',
            sanitizedUrl: 'https://example.com/mismatch',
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
        if (msg.type === 'EXTRACT_FIELDS') {
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            context: msg.context,
            snapshot: {
              pageTitle: 'Mismatch',
              sanitizedUrl: 'https://example.com/mismatch',
              totalChars: 5,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              maxFields: 25,
              warnings: [],
              extractedAt: '2026-12-27T14:05:00.000Z',
              fields: [
                {
                  fieldId: 'WRONG_FIELD_ID',
                  name: 'Wrong',
                  extractionType: 'visible-text',
                  dataType: 'text',
                  selector: '#el',
                  status: 'ok',
                  matchCount: 1,
                  value: 'WRONG_VALUE',
                  rawValue: null,
                  warnings: [],
                },
              ],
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

    act(() => {
      getButton('Fields').click();
    });
    await act(async () => {
      getButton('Pick element').click();
    });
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
              selectionRefId: 'ref_el_mismatch',
              selector: '#el',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'div',
              textPreview: 'Right',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 17 }, frameId: 0, documentId: 'doc-17' },
        ),
      );
    });

    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Extraction response did not match the requested fields.');
    expect(container.textContent).not.toContain('WRONG_VALUE');
  });

  it('ignores late EXTRACT_FIELDS response after tab switch', async () => {
    let resolveExtract: ((val: unknown) => void) | null = null;
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 15,
            frameId: 0,
            documentId: 'doc-15',
            pageUrl: 'https://example.com/slow',
            sanitizedUrl: 'https://example.com/slow',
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
        if (msg.type === 'EXTRACT_FIELDS') {
          return new Promise((resolve) => {
            resolveExtract = resolve;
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
      getButton('Pick element').click();
    });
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
              selector: '#slow-title',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'h1',
              textPreview: 'Slow Title',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 15 }, frameId: 0, documentId: 'doc-15' },
        ),
      );
    });

    act(() => {
      getButton('Extract preview').click();
    });
    // Switch tabs while extraction is still in flight.
    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    await act(async () => {
      resolveExtract?.({
        ok: true,
        status: 'extracted',
        context: activeToken,
        snapshot: {
          pageTitle: 'STALE_PAGE',
          sanitizedUrl: 'https://example.com/slow',
          totalChars: 10,
          maxTotalChars: 100000,
          maxFieldChars: 10000,
          maxFields: 25,
          warnings: [],
          extractedAt: '2026-12-27T13:05:00.000Z',
          fields: [
            {
              fieldId: 'f1',
              name: 'Field 1',
              extractionType: 'visible-text',
              dataType: 'text',
              selector: '#slow-title',
              status: 'ok',
              matchCount: 1,
              value: 'STALE_EXTRACTED_VALUE',
              rawValue: null,
              warnings: [],
            },
          ],
        },
      });
    });
    await flushPromises();
    expect(container.textContent).not.toContain('STALE_EXTRACTED_VALUE');
  });

  it('releases superseded refs only after successful reselect or remove, never on cancelled reselect', async () => {
    const releasedCalls: Array<{ type: string; selectionRefId: string; context: Record<string, unknown> }> = [];
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; selectionRefId?: string; context?: Record<string, unknown> }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 18,
            frameId: 0,
            documentId: 'doc-18',
            pageUrl: 'https://example.com/refs',
            sanitizedUrl: 'https://example.com/refs',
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
        if (msg.type === 'CANCEL_SELECTION') {
          return Promise.resolve({ ok: true, status: 'cancelled' });
        }
        if (msg.type === 'RELEASE_SELECTION_REF') {
          releasedCalls.push(msg as { type: string; selectionRefId: string; context: Record<string, unknown> });
          return Promise.resolve({ ok: true });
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

    // Initial pick -> ref_1
    await act(async () => {
      getButton('Pick element').click();
    });
    const getLastStartToken = () => {
      const starts = mockChrome.runtime.sendMessage.mock.calls.filter(
        (call) => (call[0] as { type: string }).type === 'START_SELECTION',
      );
      return (starts[starts.length - 1]?.[0] as { context: Record<string, unknown> }).context;
    };
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: getLastStartToken(),
            preview: {
              selectionRefId: 'ref_1',
              selector: '#a',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'div',
              textPreview: 'A',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 18 }, frameId: 0, documentId: 'doc-18' },
        ),
      );
    });
    expect(releasedCalls).toHaveLength(0);

    // Cancelled reselection must NOT release ref_1.
    await act(async () => {
      getButton('Reselect element').click();
    });
    await act(async () => {
      getButton('Cancel selection').click();
    });
    await flushPromises();
    expect(releasedCalls).toHaveLength(0);

    // Successful reselection -> ref_2 must release ONLY ref_1.
    await act(async () => {
      getButton('Reselect element').click();
    });
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: getLastStartToken(),
            preview: {
              selectionRefId: 'ref_2',
              selector: '#b',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'div',
              textPreview: 'B',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 18 }, frameId: 0, documentId: 'doc-18' },
        ),
      );
    });
    expect(releasedCalls).toHaveLength(1);
    expect(releasedCalls[0]?.selectionRefId).toBe('ref_1');

    // Removing the field must release ref_2.
    act(() => {
      (container.querySelector('button[title="Remove"]') as HTMLButtonElement).click();
    });
    expect(releasedCalls).toHaveLength(2);
    expect(releasedCalls[1]?.selectionRefId).toBe('ref_2');
  });

  it('enforces fields-changed block (even when pageChanged), partial/stale confirmations, immutable retry, and cross-kind filtering', async () => {
    let saveAttempt = 0;
    const savedOps: string[] = [];

    const existingTextDs = {
      id: 'ds_text_only',
      schemaVersion: 2,
      name: 'Only Text Dataset',
      normalizedKey: 'text:only text dataset',
      kind: 'text',
      recordCount: 1,
      createdAt: '2026-12-27T10:00:00.000Z',
      updatedAt: '2026-12-27T10:00:00.000Z',
    };

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        context?: unknown;
        fields?: Array<{ id: string; name: string }>;
        payload?: { operationId: string };
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 19,
            frameId: 0,
            documentId: 'doc-19',
            pageUrl: 'https://example.com/item?secret=1',
            sanitizedUrl: 'https://example.com/item',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [existingTextDs] });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'EXTRACT_FIELDS') {
          const fs = msg.fields ?? [];
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            context: msg.context,
            snapshot: {
              pageTitle: 'Item Page',
              sanitizedUrl: 'https://example.com/item',
              totalChars: 12,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              maxFields: 25,
              warnings: [],
              extractedAt: '2026-12-27T14:30:00.000Z',
              fields: [
                {
                  fieldId: fs[0]!.id,
                  name: fs[0]!.name,
                  extractionType: 'visible-text',
                  dataType: 'text',
                  selector: '#title',
                  status: 'ok',
                  matchCount: 1,
                  value: 'Desk Lamp',
                  rawValue: null,
                  warnings: [],
                },
                {
                  fieldId: fs[1]!.id,
                  name: fs[1]!.name,
                  extractionType: 'visible-text',
                  dataType: 'number',
                  numberLocale: 'en',
                  selector: '#price',
                  status: 'missing',
                  matchCount: 0,
                  value: null,
                  rawValue: null,
                  warnings: ['missing-match'],
                },
              ],
            },
          });
        }
        if (msg.type === 'SAVE_FIELDS_RECORD') {
          saveAttempt += 1;
          savedOps.push(msg.payload!.operationId);
          if (saveAttempt === 1) {
            // Simulate lost/ambiguous response on first attempt.
            return Promise.reject(new Error('port-closed'));
          }
          return Promise.resolve(
            buildMockSavedSingle('fields', msg.payload!, {
              id: 'ds_fields_saved',
              schemaVersion: 2,
              name: 'Products',
              normalizedKey: 'fields:products',
              kind: 'fields',
              columns: (msg.payload as unknown as { columns: unknown[] }).columns,
              recordCount: 1,
              createdAt: '2026-12-27T14:31:00.000Z',
              updatedAt: '2026-12-27T14:31:00.000Z',
            }),
          );
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return Promise.resolve(buildMockNoMatchCheck(msg.payload as never));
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
      getButton('Add field').click();
    });

    const pickField = async (idx: number, sel: string, refId: string) => {
      const picks = Array.from(container.querySelectorAll('button')).filter(
        (b) => b.textContent === 'Pick element',
      );
      await act(async () => {
        picks[idx]!.click();
      });
      const starts = mockChrome.runtime.sendMessage.mock.calls.filter(
        (call) => (call[0] as { type: string }).type === 'START_SELECTION',
      );
      const tok = (starts[starts.length - 1]?.[0] as { context: Record<string, unknown> }).context;
      await act(async () => {
        runtimeListeners.forEach((cb) =>
          cb(
            {
              type: 'ELEMENT_SELECTED',
              context: tok,
              preview: {
                selectionRefId: refId,
                selector: sel,
                strategy: 'id',
                status: 'unique',
                matchCount: 1,
                matchesTarget: true,
                tagName: 'div',
                textPreview: 'X',
                linkUrl: null,
                imageUrl: null,
                warnings: [],
              },
            },
            // @ts-expect-error mock sender
            { tab: { id: 19 }, frameId: 0, documentId: 'doc-19' },
          ),
        );
      });
    };

    await pickField(0, '#title', 'ref_t');
    await pickField(0, '#price', 'ref_p');
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();

    // Text dataset must NOT appear in Fields target dropdown.
    expect(container.textContent).not.toContain('Only Text Dataset');

    // Enter dataset name and verify partial confirmation is required.
    const dsInput = container.querySelector('input[placeholder="e.g. Reading notes"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(dsInput, 'Products');
      dsInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(getButton('Save structured record').disabled).toBe(true);

    // Check partial confirmation + duplicate review -> save enabled.
    const partialBox = Array.from(container.querySelectorAll('input[type="checkbox"]'))[0] as HTMLInputElement;
    act(() => {
      partialBox.click();
    });
    await act(async () => {
      getButton('Check duplicates').click();
    });
    await flushPromises();
    expect(getButton('Save structured record').disabled).toBe(false);

    // First rename a field -> fieldsChanged blocks save!
    const firstFieldName = container.querySelector('input[aria-label="Field name"]') as HTMLInputElement;
    act(() => {
      setter?.call(firstFieldName, 'Product Title');
      firstFieldName.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('Fields changed — extract preview again before saving.');
    expect(getButton('Save structured record').disabled).toBe(true);

    // Tab switch (pageChanged) must NOT bypass fieldsChanged block!
    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    expect(getButton('Save structured record').disabled).toBe(true);

    // Refresh back to same page, reselect both fields, re-extract, confirm partial, trigger ambiguous save -> Retry reuses same operationId!
    await act(async () => {
      getButton('Text').click();
    });
    await act(async () => {
      getButton('Refresh context').click();
    });
    await flushPromises();
    act(() => {
      getButton('Fields').click();
    });
    const reselectButtons = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent === 'Reselect element',
    );
    const reselectField = async (btnIdx: number, sel: string, refId: string) => {
      await act(async () => {
        reselectButtons[btnIdx]!.click();
      });
      const starts = mockChrome.runtime.sendMessage.mock.calls.filter(
        (call) => (call[0] as { type: string }).type === 'START_SELECTION',
      );
      const tok = (starts[starts.length - 1]?.[0] as { context: Record<string, unknown> }).context;
      await act(async () => {
        runtimeListeners.forEach((cb) =>
          cb(
            {
              type: 'ELEMENT_SELECTED',
              context: tok,
              preview: {
                selectionRefId: refId,
                selector: sel,
                strategy: 'id',
                status: 'unique',
                matchCount: 1,
                matchesTarget: true,
                tagName: 'div',
                textPreview: 'X',
                linkUrl: null,
                imageUrl: null,
                warnings: [],
              },
            },
            // @ts-expect-error mock sender
            { tab: { id: 19 }, frameId: 0, documentId: 'doc-19' },
          ),
        );
      });
    };
    await reselectField(0, '#title', 'ref_t2');
    await reselectField(1, '#price', 'ref_p2');
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    const partialBox2 = Array.from(container.querySelectorAll('input[type="checkbox"]'))[0] as HTMLInputElement;
    act(() => {
      partialBox2.click();
    });
    // Now simulate pageChanged WITHOUT fieldsChanged: original source URL must be shown and confirmation required.
    act(() => {
      activatedListeners.forEach((cb) => cb());
    });
    expect(container.textContent).toContain('https://example.com/item');
    expect(getButton('Save structured record').disabled).toBe(true);
    const staleBoxes = Array.from(container.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    act(() => {
      staleBoxes[staleBoxes.length - 1]!.click();
    });
    await act(async () => {
      getButton('Check duplicates').click();
    });
    await flushPromises();
    expect(getButton('Save structured record').disabled).toBe(false);

    await act(async () => {
      getButton('Save structured record').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Previous save result could not be confirmed');

    await act(async () => {
      getButton('Retry save').click();
    });
    await flushPromises();
    expect(savedOps).toHaveLength(2);
    expect(savedOps[0]).toBe(savedOps[1]);
    expect(container.textContent).toContain('Saved to "Products" (1 total records).');
  });

  it('suggests matching templates without auto-extraction, preserves manual draft, and locks snapshot provenance', async () => {
    const tpl1 = {
      id: 'tpl_1',
      schemaVersion: 1,
      revision: 1,
      name: 'Jobs Template A',
      normalizedKey: 'https://example.com|/jobs|jobs template a',
      mode: 'fields',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      fields: [
        { id: 'f_title', name: 'Title', selector: 'h1', selectorStrategy: 'id', extractionType: 'visible-text', dataType: 'text', warnings: [] },
      ],
      createdAt: '2026-12-27T14:00:00.000Z',
      updatedAt: '2026-12-27T14:00:00.000Z',
    };
    const tpl2 = {
      ...tpl1,
      id: 'tpl_2',
      name: 'Jobs Template B',
      normalizedKey: 'https://example.com|/jobs|jobs template b',
    };
    const templateExtractCalls: Array<{ templateId: string; templateRevision: number }> = [];
    const captured: { payload: { template?: { templateId: string; templateName: string; templateRevision: number } } | null } = {
      payload: null,
    };

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown; templateId?: string; templateRevision?: number; payload?: { operationId: string; template?: { templateId: string; templateName: string; templateRevision: number } } }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 20,
            frameId: 0,
            documentId: 'doc-20',
            pageUrl: 'https://example.com/jobs/42',
            sanitizedUrl: 'https://example.com/jobs/42',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [tpl1, tpl2] });
        }
        if (msg.type === 'EXTRACT_WITH_TEMPLATE') {
          templateExtractCalls.push({
            templateId: msg.templateId!,
            templateRevision: msg.templateRevision!,
          });
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            context: msg.context,
            snapshot: {
              pageTitle: 'Job 42',
              sanitizedUrl: 'https://example.com/jobs/42',
              totalChars: 17,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              maxFields: 25,
              warnings: [],
              extractedAt: '2026-12-27T15:00:00.000Z',
              template: { templateId: 'tpl_1', templateRevision: 1, templateName: 'Jobs Template A' },
              fields: [
                { fieldId: 'f_title', name: 'Title', extractionType: 'visible-text', dataType: 'text', selector: 'h1', status: 'ok', matchCount: 1, value: 'Frontend Engineer', rawValue: null, warnings: [] },
              ],
            },
          });
        }
        if (msg.type === 'SAVE_FIELDS_RECORD') {
          captured.payload = msg.payload ?? null;
          return Promise.resolve(
            buildMockSavedSingle('fields', msg.payload!, {
              id: 'ds_tpl_saved',
              schemaVersion: 2,
              name: 'Saved',
              normalizedKey: 'fields:saved',
              kind: 'fields',
              columns: [{ id: 'f_title', name: 'Title', extractionType: 'visible-text', dataType: 'text' }],
              recordCount: 1,
              createdAt: '2026-12-27T15:01:00.000Z',
              updatedAt: '2026-12-27T15:01:00.000Z',
            }),
          );
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return Promise.resolve(buildMockNoMatchCheck(msg.payload as never));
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
    // Suggestions shown without auto-extraction.
    expect(container.textContent).toContain('Jobs Template A');
    expect(templateExtractCalls).toHaveLength(0);

    // Select template A and explicitly extract preview.
    const selectBtns = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent === 'Select',
    );
    act(() => {
      selectBtns[0]!.click();
    });
    expect(templateExtractCalls).toHaveLength(0);

    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    expect(templateExtractCalls).toEqual([{ templateId: 'tpl_1', templateRevision: 1 }]);
    expect(container.textContent).toContain('Frontend Engineer');

    // Selecting Template B afterwards must NOT mutate the extracted snapshot's provenance.
    const selectB = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent === 'Select',
    )[0]!;
    act(() => {
      selectB.click();
    });
    const dsInput = container.querySelector('input[placeholder="e.g. Reading notes"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    act(() => {
      setter?.call(dsInput, 'Saved');
      dsInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton('Check duplicates').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Save structured record').click();
    });
    await flushPromises();
    expect(captured.payload?.template).toEqual({
      templateId: 'tpl_1',
      templateRevision: 1,
      templateName: 'Jobs Template A',
    });

    // Returning to manual fields preserves manual draft.
    act(() => {
      getButton('Back to manual fields').click();
    });
    expect(container.querySelector('input[aria-label="Field name"]')).toBeTruthy();
  });

  it('rejects EXTRACT_WITH_TEMPLATE response when returned template identity or revision mismatches', async () => {
    const tpl = {
      id: 'tpl_expected',
      schemaVersion: 1,
      revision: 1,
      name: 'Expected Template',
      normalizedKey: 'https://example.com|/jobs|expected template',
      mode: 'fields',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      fields: [
        { id: 'f_title', name: 'Title', selector: 'h1', selectorStrategy: 'id', extractionType: 'visible-text', dataType: 'text', warnings: [] },
      ],
      createdAt: '2026-12-27T14:00:00.000Z',
      updatedAt: '2026-12-27T14:00:00.000Z',
    };

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 21,
            frameId: 0,
            documentId: 'doc-21',
            pageUrl: 'https://example.com/jobs/99',
            sanitizedUrl: 'https://example.com/jobs/99',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [tpl] });
        }
        if (msg.type === 'EXTRACT_WITH_TEMPLATE') {
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            context: msg.context,
            snapshot: {
              pageTitle: 'Job 99',
              sanitizedUrl: 'https://example.com/jobs/99',
              totalChars: 10,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              maxFields: 25,
              warnings: [],
              extractedAt: '2026-12-27T15:10:00.000Z',
              template: { templateId: 'tpl_expected', templateRevision: 2, templateName: 'Expected Template' },
              fields: [
                { fieldId: 'f_title', name: 'Title', extractionType: 'visible-text', dataType: 'text', selector: 'h1', status: 'ok', matchCount: 1, value: 'WRONG_REV_VALUE', rawValue: null, warnings: [] },
              ],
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

    act(() => {
      getButton('Fields').click();
    });
    act(() => {
      getButton('Select').click();
    });
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Extraction response did not match the requested fields.');
    expect(container.textContent).not.toContain('WRONG_REV_VALUE');
  });

  it('manages templates independently of activeTab, guards unsaved edits, isolates selector repair, and blocks outdated new saves while keeping pendingSave retries', async () => {
    let tplStore: Array<{
      id: string;
      schemaVersion: number;
      revision: number;
      name: string;
      normalizedKey: string;
      mode: string;
      siteRule: { origin: string; pathPrefix?: string };
      fields: Array<{
        id: string;
        name: string;
        selector: string;
        selectorStrategy: string;
        extractionType: string;
        dataType: string;
        warnings: string[];
      }>;
      createdAt: string;
      updatedAt: string;
    }> = [
      {
        id: 'tpl_m1',
        schemaVersion: 1,
        revision: 1,
        name: 'Job Rules',
        normalizedKey: 'https://example.com|/jobs|job rules',
        mode: 'fields',
        siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
        fields: [
          {
            id: 'fld_stable_1',
            name: 'Title',
            selector: 'h1.old-title',
            selectorStrategy: 'class',
            extractionType: 'visible-text',
            dataType: 'text',
            warnings: [],
          },
        ],
        createdAt: '2026-12-27T14:00:00.000Z',
        updatedAt: '2026-12-27T14:00:00.000Z',
      },
    ];
    let contextStatus: 'ready' | 'permission-denied' = 'permission-denied';
    let saveAttempt = 0;
    const savedOps: string[] = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        context?: unknown;
        payload?: { id?: string; expectedRevision?: number; name?: string; pathPrefix?: string; fields?: typeof tplStore[0]['fields']; operationId?: string };
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: contextStatus,
            tabId: 30,
            frameId: 0,
            documentId: 'doc-30',
            pageUrl: contextStatus === 'ready' ? 'https://example.com/jobs/7' : null,
            sanitizedUrl: contextStatus === 'ready' ? 'https://example.com/jobs/7' : null,
            origin: contextStatus === 'ready' ? 'https://example.com' : null,
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: tplStore });
        }
        if (msg.type === 'DUPLICATE_TEMPLATE') {
          const copy = {
            ...tplStore[0]!,
            id: 'tpl_m1_copy',
            revision: 1,
            name: 'Job Rules (copy)',
            normalizedKey: 'https://example.com|/jobs|job rules (copy)',
          };
          tplStore = [copy, ...tplStore];
          return Promise.resolve({ ok: true, status: 'saved', template: copy });
        }
        if (msg.type === 'UPDATE_TEMPLATE') {
          const existing = tplStore.find((t) => t.id === msg.payload?.id);
          if (!existing || existing.revision !== msg.payload?.expectedRevision) {
            return Promise.resolve({ ok: false, status: 'revision-conflict' });
          }
          const updated = {
            ...existing,
            revision: existing.revision + 1,
            name: msg.payload!.name!,
            siteRule: {
              origin: existing.siteRule.origin,
              ...(msg.payload!.pathPrefix ? { pathPrefix: msg.payload!.pathPrefix } : {}),
            },
            fields: msg.payload!.fields!,
            updatedAt: '2026-12-27T16:30:00.000Z',
          };
          tplStore = tplStore.map((t) => (t.id === updated.id ? updated : t));
          return Promise.resolve({ ok: true, status: 'saved', template: updated });
        }
        if (msg.type === 'DELETE_TEMPLATE') {
          tplStore = tplStore.filter((t) => t.id !== msg.payload?.id);
          return Promise.resolve({ ok: true, status: 'deleted', id: msg.payload?.id });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'RELEASE_SELECTION_REF') {
          return Promise.resolve({ ok: true });
        }
        if (msg.type === 'EXTRACT_WITH_TEMPLATE') {
          const cur = tplStore[0]!;
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            context: msg.context,
            snapshot: {
              pageTitle: 'Job 7',
              sanitizedUrl: 'https://example.com/jobs/7',
              totalChars: 8,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              maxFields: 25,
              warnings: [],
              extractedAt: '2026-12-27T16:40:00.000Z',
              template: { templateId: cur.id, templateRevision: cur.revision, templateName: cur.name },
              fields: [
                { fieldId: 'fld_stable_1', name: 'Title', extractionType: 'visible-text', dataType: 'text', selector: cur.fields[0]!.selector, status: 'ok', matchCount: 1, value: 'Engineer', rawValue: null, warnings: [] },
              ],
            },
          });
        }
        if (msg.type === 'SAVE_FIELDS_RECORD') {
          saveAttempt += 1;
          savedOps.push(msg.payload!.operationId!);
          if (saveAttempt === 1) {
            return Promise.reject(new Error('response-lost'));
          }
          return Promise.resolve(
            buildMockSavedSingle(
              'fields',
              msg.payload! as never,
              {
                id: 'ds_retry_ok',
                schemaVersion: 2,
                name: 'Retry Set',
                normalizedKey: 'fields:retry set',
                kind: 'fields',
                columns: [{ id: 'fld_stable_1', name: 'Title', extractionType: 'visible-text', dataType: 'text' }],
                recordCount: 1,
                createdAt: '2026-12-27T16:41:00.000Z',
                updatedAt: '2026-12-27T16:41:00.000Z',
              },
              true,
            ),
          );
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return Promise.resolve(buildMockNoMatchCheck(msg.payload as never));
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    // Templates tab works even when activeTab is permission-denied.
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Job Rules');

    // Duplicate works without activeTab permission.
    await act(async () => {
      getButton('Duplicate').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Job Rules (copy)');

    // Delete requires explicit confirmation noting datasets are unaffected.
    const deleteButtons = Array.from(container.querySelectorAll('button')).filter((b) => b.textContent === 'Delete');
    act(() => {
      deleteButtons[0]!.click();
    });
    expect(container.textContent).toContain('Existing datasets and saved records will not be affected.');
    await act(async () => {
      getButton('Confirm delete').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Deleted template "Job Rules (copy)".');
    expect(container.querySelector('ul.dh-list')?.textContent ?? '').not.toContain('Job Rules (copy)');

    // Edit draft dirty guard prevents silent loss on tab switch.
    act(() => {
      getButton('Edit').click();
    });
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    const nameInput = container.querySelector('section[aria-labelledby="dh-template-edit-heading"] input[type="text"]') as HTMLInputElement;
    act(() => {
      setter?.call(nameInput, 'Job Rules Edited');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // Repair selector is disabled while permission-denied.
    expect(getButton('Repair selector').disabled).toBe(true);

    act(() => {
      getButton('Datasets').click();
    });
    expect(container.textContent).toContain('You have unsaved template changes.');
    act(() => {
      getButton('Keep editing').click();
    });
    expect(container.textContent).toContain('Edit template');

    // Discard switches to the requested tab cleanly.
    act(() => {
      getButton('Datasets').click();
    });
    act(() => {
      getButton('Discard changes').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Saved datasets');

    // Now grant compatible page access and visually repair the selector in draft only.
    contextStatus = 'ready';
    act(() => {
      getButton('Extract').click();
    });
    await act(async () => {
      getButton('Refresh context').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });
    await act(async () => {
      getButton('Repair selector').click();
    });
    await flushPromises();

    const repairStart = mockChrome.runtime.sendMessage.mock.calls.filter(
      (call) => (call[0] as { type: string }).type === 'START_SELECTION',
    );
    const repairToken = (repairStart[repairStart.length - 1]?.[0] as { context: Record<string, unknown> }).context;

    // Wrong-token event must be ignored.
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: { ...repairToken, requestId: 'stale-repair' },
            preview: {
              selectionRefId: 'ref_wrong',
              selector: '#wrong',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'h1',
              textPreview: 'Wrong',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 30 }, frameId: 0, documentId: 'doc-30' },
        ),
      );
    });
    expect(
      (container.querySelector('input[aria-label="CSS selector"]') as HTMLInputElement).value,
    ).toBe('h1.old-title');

    // Valid repair event updates draft ONLY (preserving stable field ID, not persisting yet).
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: repairToken,
            preview: {
              selectionRefId: 'ref_repair_ok',
              selector: 'h1[data-testid="job-title"]',
              strategy: 'attribute',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'h1',
              textPreview: 'Engineer',
              linkUrl: null,
              imageUrl: null,
              warnings: ['fragile-selector'],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 30 }, frameId: 0, documentId: 'doc-30' },
        ),
      );
    });
    expect(
      (container.querySelector('input[aria-label="CSS selector"]') as HTMLInputElement).value,
    ).toBe('h1[data-testid="job-title"]');
    expect(tplStore[0]!.revision).toBe(1);

    // Save changes bumps template to rev 2.
    await act(async () => {
      getButton('Save changes').click();
    });
    await flushPromises();
    expect(tplStore[0]!.revision).toBe(2);
    expect(container.textContent).toContain('Saved "Job Rules" (rev 2).');

    // Extract preview with rev 2, trigger ambiguous save -> pendingSave retry STILL succeeds even if template is deleted!
    act(() => {
      getButton('Extract').click();
    });
    act(() => {
      getButton('Fields').click();
    });
    act(() => {
      getButton('Select').click();
    });
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();

    // First verify NEW save is blocked if template is revised before save starts.
    tplStore = [{ ...tplStore[0]!, revision: 3 }];
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Extract').click();
    });
    expect(container.textContent).toContain('updated to a newer revision');
    expect(getButton('Save structured record').disabled).toBe(true);

    // Restore rev 2, start save (response lost -> pendingSave), then delete template -> Retry save MUST stay enabled with same operationId.
    tplStore = [{ ...tplStore[0]!, revision: 2 }];
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Extract').click();
    });
    const dsInput = container.querySelector('input[placeholder="e.g. Reading notes"]') as HTMLInputElement;
    act(() => {
      setter?.call(dsInput, 'Retry Set');
      dsInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton('Check duplicates').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Save structured record').click();
    });
    await flushPromises();

    tplStore = [];
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Extract').click();
    });
    expect(getButton('Retry save').disabled).toBe(false);
    await act(async () => {
      getButton('Retry save').click();
    });
    await flushPromises();
    expect(savedOps).toHaveLength(2);
    expect(savedOps[0]).toBe(savedOps[1]);
    expect(container.textContent).toContain('Already saved to "Retry Set".');
  });

  it('cancels active and pending repair sessions on Discard changes, supports cancel retry, and isolates late responses', async () => {
    const cancelCalls: Array<{ type: string; context?: { requestId?: string } }> = [];
    const releasedRefs: string[] = [];
    let cancelShouldSucceed = false;
    let resolvePendingStart: ((val: unknown) => void) | null = null;
    let startCount = 0;

    const tpl = {
      id: 'tpl_repair_discard',
      schemaVersion: 1,
      revision: 1,
      name: 'Repair Template',
      normalizedKey: 'https://example.com|/jobs|repair template',
      mode: 'fields',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      fields: [
        {
          id: 'fld_r1',
          name: 'Title',
          selector: 'h1.old-title',
          selectorStrategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
        },
      ],
      createdAt: '2026-12-27T14:00:00.000Z',
      updatedAt: '2026-12-27T14:00:00.000Z',
    };

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: { requestId?: string }; selectionRefId?: string }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 40,
            frameId: 0,
            documentId: 'doc-40',
            pageUrl: 'https://example.com/jobs/10',
            sanitizedUrl: 'https://example.com/jobs/10',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [tpl] });
        }
        if (msg.type === 'START_SELECTION') {
          startCount += 1;
          if (startCount === 1) {
            return Promise.resolve({ ok: true, status: 'active' });
          }
          return new Promise((resolve) => {
            resolvePendingStart = resolve;
          });
        }
        if (msg.type === 'CANCEL_SELECTION') {
          cancelCalls.push(msg);
          return Promise.resolve(
            cancelShouldSucceed ? { ok: true, status: 'cancelled' } : { ok: false, status: 'error' },
          );
        }
        if (msg.type === 'RELEASE_SELECTION_REF') {
          if (msg.selectionRefId) {
            releasedRefs.push(msg.selectionRefId);
          }
          return Promise.resolve({ ok: true });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    // 1. Active repair session -> Discard changes on Datasets tab switch must cancel picker.
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    const nameInput = container.querySelector(
      'section[aria-labelledby="dh-template-edit-heading"] input[type="text"]',
    ) as HTMLInputElement;
    act(() => {
      setter?.call(nameInput, 'Renamed Dirty Draft');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      getButton('Repair selector').click();
    });
    await flushPromises();

    const start1 = mockChrome.runtime.sendMessage.mock.calls.find(
      (call) => (call[0] as { type: string }).type === 'START_SELECTION',
    );
    const token1 = (start1?.[0] as { context: { requestId: string } }).context;

    act(() => {
      getButton('Datasets').click();
    });
    expect(container.textContent).toContain('You have unsaved template changes.');

    await act(async () => {
      getButton('Discard changes').click();
    });
    await flushPromises();
    await flushPromises();

    // Must have sent CANCEL_SELECTION with the exact repair token.
    expect(cancelCalls.length).toBeGreaterThanOrEqual(1);
    expect(cancelCalls[0]?.context?.requestId).toBe(token1.requestId);
    // Cancel failed -> retry banner must remain visible on Datasets tab.
    expect(container.textContent).toContain('Could not cancel selection overlay');

    // Late ELEMENT_SELECTED arriving before cancel retry completes releases ref and clears stale error.
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: token1,
            preview: {
              selectionRefId: 'ref_late_after_discard',
              selector: '#late',
              strategy: 'id',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'h1',
              textPreview: 'Late',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 40 }, frameId: 0, documentId: 'doc-40' },
        ),
      );
    });
    expect(releasedRefs).toContain('ref_late_after_discard');
    expect(container.textContent).not.toContain('Could not cancel selection overlay');

    // Retry cancel now succeeds cleanly as well.
    cancelShouldSucceed = true;
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });
    const nameInputRetry = container.querySelector(
      'section[aria-labelledby="dh-template-edit-heading"] input[type="text"]',
    ) as HTMLInputElement;
    act(() => {
      setter?.call(nameInputRetry, 'Retry Cancel Draft');
      nameInputRetry.dispatchEvent(new Event('input', { bubbles: true }));
    });
    cancelShouldSucceed = false;
    await act(async () => {
      getButton('Repair selector').click();
    });
    await flushPromises();
    const startRetryCalls = mockChrome.runtime.sendMessage.mock.calls.filter(
      (call) => (call[0] as { type: string }).type === 'START_SELECTION',
    );
    const tokenRetry = (startRetryCalls[startRetryCalls.length - 1]?.[0] as { context: { requestId: string } }).context;
    act(() => {
      getButton('Datasets').click();
    });
    await act(async () => {
      getButton('Discard changes').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Could not cancel selection overlay');
    cancelShouldSucceed = true;
    const cancelsBeforeRetry = cancelCalls.length;
    await act(async () => {
      getButton('Cancel selection').click();
    });
    await flushPromises();
    expect(cancelCalls.length).toBe(cancelsBeforeRetry + 1);
    expect(cancelCalls[cancelCalls.length - 1]?.context?.requestId).toBe(tokenRetry.requestId);
    expect(container.textContent).not.toContain('Could not cancel selection overlay');

    // 2. Pending START_SELECTION -> Discard changes before START_SELECTION resolves must cancel late mount.
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });
    const nameInput2 = container.querySelector(
      'section[aria-labelledby="dh-template-edit-heading"] input[type="text"]',
    ) as HTMLInputElement;
    act(() => {
      setter?.call(nameInput2, 'Pending Repair Draft');
      nameInput2.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      getButton('Repair selector').click();
    });
    const startCalls = mockChrome.runtime.sendMessage.mock.calls.filter(
      (call) => (call[0] as { type: string }).type === 'START_SELECTION',
    );
    const token2 = (startCalls[startCalls.length - 1]?.[0] as { context: { requestId: string } }).context;

    act(() => {
      getButton('Datasets').click();
    });
    const cancelsBeforeDiscard = cancelCalls.length;
    await act(async () => {
      getButton('Discard changes').click();
    });
    await flushPromises();
    expect(cancelCalls.length).toBeGreaterThan(cancelsBeforeDiscard);

    const cancelsBeforeLateResolve = cancelCalls.length;
    await act(async () => {
      resolvePendingStart?.({ ok: true, status: 'active' });
    });
    await flushPromises();
    expect(cancelCalls.length).toBeGreaterThan(cancelsBeforeLateResolve);
    expect(cancelCalls[cancelCalls.length - 1]?.context?.requestId).toBe(token2.requestId);
  });

  it('preserves unsaved dirty draft and old expectedRevision on Refresh after revision conflict until explicitly discarded', async () => {
    let storedTemplate = {
      id: 'tpl_rev_conflict',
      schemaVersion: 1,
      revision: 1,
      name: 'Conflict Template',
      normalizedKey: 'https://example.com|/jobs|conflict template',
      mode: 'fields',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      fields: [
        {
          id: 'fld_c1',
          name: 'Title',
          selector: 'h1.title',
          selectorStrategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
        },
      ],
      createdAt: '2026-12-27T14:00:00.000Z',
      updatedAt: '2026-12-27T14:00:00.000Z',
    };
    const expectedRevisionsSent: number[] = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; payload?: { expectedRevision?: number } }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 41,
            frameId: 0,
            documentId: 'doc-41',
            pageUrl: 'https://example.com/jobs/11',
            sanitizedUrl: 'https://example.com/jobs/11',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [storedTemplate] });
        }
        if (msg.type === 'UPDATE_TEMPLATE') {
          const exp = msg.payload?.expectedRevision ?? -1;
          expectedRevisionsSent.push(exp);
          if (exp !== storedTemplate.revision) {
            return Promise.resolve({ ok: false, status: 'revision-conflict' });
          }
          return Promise.resolve({ ok: true, status: 'saved', template: storedTemplate });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    const nameInput = container.querySelector(
      'section[aria-labelledby="dh-template-edit-heading"] input[type="text"]',
    ) as HTMLInputElement;
    act(() => {
      setter?.call(nameInput, 'My Unsaved Local Edit');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Remote/another tab updates the template to rev 2 while draft is open.
    storedTemplate = { ...storedTemplate, revision: 2, name: 'Remote Rev 2' };

    await act(async () => {
      getButton('Save changes').click();
    });
    await flushPromises();
    expect(expectedRevisionsSent).toEqual([1]);
    expect(container.textContent).toContain('This template changed elsewhere.');
    expect(getButton('Refresh')).toBeTruthy();

    const editSection = () =>
      container.querySelector('section[aria-labelledby="dh-template-edit-heading"]')!;
    const refreshBtn = Array.from(editSection().querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Refresh',
    );
    expect(refreshBtn).toBeTruthy();

    // Clicking Refresh must NOT silently wipe the dirty draft; it must ask explicitly.
    await act(async () => {
      refreshBtn!.click();
    });
    await flushPromises();

    const inputAfterRefresh = container.querySelector(
      'section[aria-labelledby="dh-template-edit-heading"] input[type="text"]',
    ) as HTMLInputElement | null;
    expect(inputAfterRefresh).not.toBeNull();
    expect(inputAfterRefresh?.value).toBe('My Unsaved Local Edit');
    expect(container.textContent).toContain('You have unsaved template changes.');
    expect(container.textContent).toContain('rev 1');

    // Keep editing preserves draft and old expectedRevision (never silently targets rev 2).
    act(() => {
      getButton('Keep editing').click();
    });
    await act(async () => {
      getButton('Save changes').click();
    });
    await flushPromises();
    expect(expectedRevisionsSent).toEqual([1, 1]);
    expect(container.textContent).toContain('This template changed elsewhere.');

    // Explicit Discard returns to refreshed list showing rev 2.
    act(() => {
      getButton('Close').click();
    });
    act(() => {
      getButton('Discard changes').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Remote Rev 2');
    expect(container.textContent).toContain('rev 2');
  });

  it('supports List mode scope detection, default-excluded ambiguous toggle, partial-limit confirmation, and clear retry without disturbing Text/Fields drafts', async () => {
    const clearCalls: Array<{ requestId?: string }> = [];
    let allowClear = true;
    const baseSnapshot = {
      scopeSessionId: 'lscope_1',
      parentSelector: '#jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_1',
      candidates: [
        { candidateId: 'lc_1', index: 0, tagName: 'article', textPreview: 'Frontend Engineer', matchStatus: 'matched', included: true, score: 1 },
        { candidateId: 'lc_2', index: 1, tagName: 'article', textPreview: 'Backend Engineer', matchStatus: 'matched', included: true, score: 0.92 },
        { candidateId: 'lc_3', index: 2, tagName: 'article', textPreview: 'Sponsored Promo', matchStatus: 'ambiguous', included: false, score: 0.35 },
      ],
      candidateCount: 3,
      includedCount: 2,
      ambiguousCount: 1,
      hiddenSkippedCount: 2,
      scannedSiblingCount: 5,
      truncated: true,
      scanLimitReason: 'candidates',
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: true,
      canStepDown: false,
      warnings: ['candidate-limit-reached', 'ambiguous-candidates-found', 'hidden-candidates-skipped'],
    };
    let currentSnapshot = baseSnapshot;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: { requestId?: string }; excludedIds?: string[]; includedAmbiguousIds?: string[]; confirmAndClearOverlay?: boolean }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 50,
            frameId: 0,
            documentId: 'doc-50',
            pageUrl: 'https://example.com/jobs',
            sanitizedUrl: 'https://example.com/jobs',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [] });
        }
        if (msg.type === 'CAPTURE_TEXT') {
          return Promise.resolve({
            ok: true,
            status: 'captured',
            context: msg.context,
            snapshot: {
              title: 'Jobs',
              text: 'Kept text preview.',
              sanitizedUrl: 'https://example.com/jobs',
              mode: 'page',
              strategy: 'readability',
              charCount: 18,
              maxChars: 100000,
              warnings: [],
              capturedAt: '2026-12-28T10:00:00.000Z',
            },
          });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: currentSnapshot });
        }
        if (msg.type === 'UPDATE_LIST_OVERLAY') {
          const inclAmb = new Set(msg.includedAmbiguousIds ?? []);
          const excl = new Set(msg.excludedIds ?? []);
          const nextCands = currentSnapshot.candidates.map((c) => ({
            ...c,
            included: c.matchStatus === 'ambiguous' ? inclAmb.has(c.candidateId) : !excl.has(c.candidateId),
          }));
          currentSnapshot = {
            ...currentSnapshot,
            candidates: nextCands,
            includedCount: nextCands.filter((c) => c.included).length,
          };
          return Promise.resolve({ ok: true, status: 'updated', snapshot: currentSnapshot });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot: currentSnapshot });
        }
        if (msg.type === 'CLEAR_LIST_OVERLAY') {
          clearCalls.push({ requestId: msg.context?.requestId });
          return Promise.resolve(
            allowClear ? { ok: true, status: 'cleared' } : { ok: false, status: 'error' },
          );
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    // Capture Text preview first so we confirm List mode does not disturb it.
    await act(async () => {
      getButton('Capture page text').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Kept text preview.');

    // Switch to List mode and verify zero fake 4B/4C/4D buttons exist.
    act(() => {
      getButton('List').click();
    });
    expect(container.textContent).toContain('Repeated list scope');
    expect(container.textContent).not.toContain('Extract rows');
    expect(container.textContent).not.toContain('Define fields');

    await act(async () => {
      getButton('Pick sample item').click();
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
              selectionRefId: 'ref_list_sample',
              selector: '.job-card',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'article',
              textPreview: 'Frontend Engineer',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 50 }, frameId: 0, documentId: 'doc-50' },
        ),
      );
    });
    await flushPromises();

    // Counts show 3+ (truncated), 2 included, 1 ambiguous, 2 hidden skipped.
    expect(container.textContent).toContain('3+');
    expect(container.textContent).toContain('Ambiguous siblings are excluded by default.');
    // Truncated scan blocks Confirm scope until partial confirmation checkbox is checked.
    expect(getButton('Confirm scope (2)').disabled).toBe(true);

    // Clear failure keeps retry banner visible.
    allowClear = false;
    await act(async () => {
      getButton('Clear scope').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Could not clear list overlay on the page.');
    allowClear = true;

    // Opt in ambiguous promo candidate -> included count becomes 3.
    const checkboxes = Array.from(container.querySelectorAll('ul.dh-list-candidates input[type="checkbox"]')) as HTMLInputElement[];
    expect(checkboxes[2]!.checked).toBe(false);
    await act(async () => {
      checkboxes[2]!.click();
    });
    await flushPromises();
    expect(getButton('Confirm scope (3)').disabled).toBe(true);

    // Check partial scope confirmation -> Confirm scope enables and confirms 3 records.
    const partialCheckbox = Array.from(container.querySelectorAll('input[type="checkbox"]')).find(
      (el) => !el.closest('ul.dh-list-candidates'),
    ) as HTMLInputElement;
    act(() => {
      partialCheckbox.click();
    });
    expect(getButton('Confirm scope (3)').disabled).toBe(false);

    await act(async () => {
      getButton('Confirm scope (3)').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Confirmed 3 visible records in this temporary session.');
    // Confirming clears only the overlay; switching away afterwards must still send CLEAR_LIST_OVERLAY
    // with the confirmed session token so the content-script registry is released!
    const clearsAfterConfirm = clearCalls.length;
    act(() => {
      getButton('Text').click();
    });
    await flushPromises();
    expect(clearCalls.length).toBeGreaterThan(clearsAfterConfirm);
    const textArea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(textArea.value).toBe('Kept text preview.');
  });

  it('handles confirmed-scope lease-expired events and cleans up on malformed DETECT_LIST_SCOPE responses', async () => {
    const clearCalls: Array<{ requestId?: string }> = [];
    let detectMode: 'valid' | 'malformed' = 'valid';
    const snapshot = {
      scopeSessionId: 'lscope_lease_1',
      parentSelector: '#jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_1',
      candidates: [
        { candidateId: 'lc_1', index: 0, tagName: 'article', textPreview: 'Role 1', matchStatus: 'matched', included: true, score: 1 },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
    };

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: { requestId?: string } }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 55,
            frameId: 0,
            documentId: 'doc-55',
            pageUrl: 'https://example.com/list',
            sanitizedUrl: 'https://example.com/list',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
        if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [] });
        if (msg.type === 'START_SELECTION') return Promise.resolve({ ok: true, status: 'active' });
        if (msg.type === 'DETECT_LIST_SCOPE') {
          return detectMode === 'valid'
            ? Promise.resolve({ ok: true, status: 'detected', snapshot })
            : Promise.resolve({ bad: true });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot });
        }
        if (msg.type === 'CLEAR_LIST_OVERLAY') {
          clearCalls.push({ requestId: msg.context?.requestId });
          return Promise.resolve({ ok: true, status: 'cleared' });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('List').click();
    });
    await act(async () => {
      getButton('Pick sample item').click();
    });
    const start1 = mockChrome.runtime.sendMessage.mock.calls.find(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    );
    const tok1 = (start1?.[0] as { context: Record<string, unknown> }).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tok1,
            preview: {
              selectionRefId: 'ref_s1',
              selector: '.card',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'article',
              textPreview: 'Role 1',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 55 }, frameId: 0, documentId: 'doc-55' },
        ),
      );
    });
    await flushPromises();

    await act(async () => {
      getButton('Confirm scope (1)').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Confirmed 1 visible record in this temporary session.');

    // Real lease-expired event must clear even a confirmed scope cleanly in UI.
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'LIST_OVERLAY_CANCELLED',
            context: tok1,
            reason: 'lease-expired',
          },
          // @ts-expect-error mock sender
          { tab: { id: 55 }, frameId: 0, documentId: 'doc-55' },
        ),
      );
    });
    expect(container.textContent).toContain('List scope timed out and was cleaned up.');
    expect(container.textContent).not.toContain('Confirmed 1 visible record');

    // Malformed DETECT_LIST_SCOPE response must trigger token-scoped CLEAR_LIST_OVERLAY.
    detectMode = 'malformed';
    await act(async () => {
      getButton('Pick sample item').click();
    });
    const starts = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    );
    const tok2 = (starts[starts.length - 1]?.[0] as { context: { requestId: string } }).context;
    const clearsBeforeMalformed = clearCalls.length;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tok2,
            preview: {
              selectionRefId: 'ref_s2',
              selector: '.card',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'article',
              textPreview: 'Role 2',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 55 }, frameId: 0, documentId: 'doc-55' },
        ),
      );
    });
    await flushPromises();
    expect(clearCalls.length).toBeGreaterThan(clearsBeforeMalformed);
    expect(clearCalls[clearCalls.length - 1]?.requestId).toBe(tok2.requestId);
  });

  it('supports List field editor, rejects outside-card picks, extracts safe row preview, and preserves fields when scope expires', async () => {
    const snapshot = {
      scopeSessionId: 'lscope_4b',
      parentSelector: '#jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_1',
      candidates: [
        { candidateId: 'lc_1', index: 0, tagName: 'article', textPreview: 'Card 1', matchStatus: 'matched', included: true, score: 1 },
        { candidateId: 'lc_2', index: 1, tagName: 'article', textPreview: 'Card 2', matchStatus: 'matched', included: true, score: 0.95 },
      ],
      candidateCount: 2,
      includedCount: 2,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 2,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
    };
    let allowFieldInside = false;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; fields?: Array<{ id: string; name: string }> }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 60,
            frameId: 0,
            documentId: 'doc-60',
            pageUrl: 'https://example.com/jobs',
            sanitizedUrl: 'https://example.com/jobs',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
        if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [] });
        if (msg.type === 'START_SELECTION') return Promise.resolve({ ok: true, status: 'active' });
        if (msg.type === 'DETECT_LIST_SCOPE') return Promise.resolve({ ok: true, status: 'detected', snapshot });
        if (msg.type === 'REVALIDATE_LIST_SCOPE') return Promise.resolve({ ok: true, status: 'validated', snapshot });
        if (msg.type === 'RESOLVE_LIST_FIELD') {
          if (!allowFieldInside) {
            return Promise.resolve({ ok: false, status: 'outside-sample-card' });
          }
          return Promise.resolve({
            ok: true,
            status: 'selected',
            selector: 'h3.title',
            strategy: 'class',
            tagName: 'h3',
            textPreview: 'Frontend',
            linkUrl: null,
            imageUrl: null,
            warnings: ['fragile-selector'],
            positionalChecks: [],
          });
        }
        if (msg.type === 'EXTRACT_LIST_ROWS') {
          const fid = msg.fields?.[0]?.id ?? 'f1';
          const fname = msg.fields?.[0]?.name ?? 'Title';
          return Promise.resolve({
            ok: true,
            status: 'partial-limit',
            snapshot: {
              scopeSessionId: 'lscope_4b',
              pageTitle: 'Jobs',
              sanitizedUrl: 'https://example.com/jobs',
              fields: [{ id: fid, name: fname, extractionType: 'visible-text', dataType: 'text' }],
              rows: [
                {
                  rowId: 'lc_1',
                  index: 0,
                  status: 'ok',
                  cells: [{ fieldId: fid, name: fname, extractionType: 'visible-text', dataType: 'text', status: 'ok', matchCount: 1, value: '<script>alert(1)</script> Frontend', rawValue: null, warnings: [] }],
                },
                {
                  rowId: 'lc_2',
                  index: 1,
                  status: 'limit-exceeded',
                  cells: [{ fieldId: fid, name: fname, extractionType: 'visible-text', dataType: 'text', status: 'limit-exceeded', matchCount: 1, value: null, rawValue: '$99', warnings: ['total-size-limit-exceeded'] }],
                },
              ],
              confirmedCount: 2,
              extractedRowCount: 2,
              skippedRowCount: 0,
              missingCellCount: 0,
              errorCellCount: 1,
              totalChars: 100000,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              truncated: true,
              warnings: ['total-size-limit-exceeded'],
              extractedAt: '2026-12-28T14:00:00.000Z',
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

    act(() => {
      getButton('List').click();
    });
    await act(async () => {
      getButton('Pick sample item').click();
    });
    const startSample = mockChrome.runtime.sendMessage.mock.calls.find(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    );
    const tokSample = (startSample?.[0] as { context: Record<string, unknown> }).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tokSample,
            preview: { selectionRefId: 'ref_ls', selector: '.job', strategy: 'class', status: 'unique', matchCount: 1, matchesTarget: true, tagName: 'article', textPreview: 'Card 1', linkUrl: null, imageUrl: null, warnings: [] },
          },
          // @ts-expect-error mock sender
          { tab: { id: 60 }, frameId: 0, documentId: 'doc-60' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (2)').click();
    });
    await flushPromises();

    // Add a list field and attempt picking outside sample card.
    act(() => {
      getButton('Add field').click();
    });
    expect(container.textContent).not.toContain('Save list');
    expect(container.textContent).not.toContain('Export CSV');

    await act(async () => {
      getButton('Pick element').click();
    });
    const starts1 = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    );
    const tokField1 = (starts1[starts1.length - 1]?.[0] as { context: Record<string, unknown> }).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tokField1,
            preview: { selectionRefId: 'ref_out', selector: '.other', strategy: 'class', status: 'unique', matchCount: 1, matchesTarget: true, tagName: 'div', textPreview: 'Out', linkUrl: null, imageUrl: null, warnings: [] },
          },
          // @ts-expect-error mock sender
          { tab: { id: 60 }, frameId: 0, documentId: 'doc-60' },
        ),
      );
    });
    await flushPromises();
    expect(container.textContent).toContain('Pick an element inside the sample card');

    // Now pick inside sample card and run Extract preview.
    allowFieldInside = true;
    await act(async () => {
      getButton('Pick element').click();
    });
    const starts2 = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    );
    const tokField2 = (starts2[starts2.length - 1]?.[0] as { context: Record<string, unknown> }).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tokField2,
            preview: { selectionRefId: 'ref_in', selector: 'h3.title', strategy: 'class', status: 'unique', matchCount: 1, matchesTarget: true, tagName: 'h3', textPreview: 'Frontend', linkUrl: null, imageUrl: null, warnings: [] },
          },
          // @ts-expect-error mock sender
          { tab: { id: 60 }, frameId: 0, documentId: 'doc-60' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();

    // Untrusted script string must render as plain text, never execute.
    expect(container.querySelector('script')).toBeNull();
    expect(container.textContent).toContain('<script>alert(1)</script> Frontend');
    expect(container.textContent).toContain('Total list character limit (100,000) reached.');
    expect(container.textContent).toContain('$99');

    // Lease expiry preserves BOTH list field definitions AND the reviewed row preview with stale warning.
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          { type: 'LIST_OVERLAY_CANCELLED', context: tokSample, reason: 'lease-expired' },
          // @ts-expect-error mock sender
          { tab: { id: 60 }, frameId: 0, documentId: 'doc-60' },
        ),
      );
    });
    expect(container.textContent).toContain('Your field definitions were preserved');
    expect(container.textContent).toContain('The live list scope ended, but your reviewed row preview is preserved.');
    expect(container.querySelector('table.dh-preview-table')).not.toBeNull();
    expect(container.querySelector('[data-list-field-id]')).not.toBeNull();
  });

  it('rejects EXTRACT_LIST_ROWS response when scopeSessionId, field order, or row IDs mismatch', async () => {
    const scopeSnap = {
      scopeSessionId: 'lscope_chk',
      parentSelector: 'section.jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_1',
      candidates: [
        { candidateId: 'lc_1', index: 0, tagName: 'article', textPreview: 'Card 1', matchStatus: 'matched', included: true, score: 1 },
        { candidateId: 'lc_2', index: 1, tagName: 'article', textPreview: 'Card 2', matchStatus: 'matched', included: true, score: 1 },
      ],
      candidateCount: 2,
      includedCount: 2,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 2,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
    };
    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; fields?: Array<{ id: string; name: string }> }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 61,
            frameId: 0,
            documentId: 'doc-61',
            pageUrl: 'https://example.com/jobs',
            sanitizedUrl: 'https://example.com/jobs',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: scopeSnap });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot: scopeSnap });
        }
        if (msg.type === 'RESOLVE_LIST_FIELD') {
          return Promise.resolve({
            ok: true,
            status: 'selected',
            selector: 'h3.title',
            strategy: 'class',
            tagName: 'h3',
            textPreview: 'Frontend',
            linkUrl: null,
            imageUrl: null,
            warnings: [],
            positionalChecks: [],
          });
        }
        if (msg.type === 'EXTRACT_LIST_ROWS') {
          const fid = msg.fields?.[0]?.id ?? 'f1';
          const fname = msg.fields?.[0]?.name ?? 'Title';
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            snapshot: {
              scopeSessionId: 'WRONG_SCOPE',
              pageTitle: 'Jobs',
              sanitizedUrl: 'https://example.com/jobs',
              fields: [{ id: fid, name: fname, extractionType: 'visible-text', dataType: 'text' }],
              rows: [
                {
                  rowId: 'lc_1',
                  index: 0,
                  status: 'ok',
                  cells: [{ fieldId: fid, name: fname, extractionType: 'visible-text', dataType: 'text', status: 'ok', matchCount: 1, value: 'SHOULD_NOT_RENDER', rawValue: null, warnings: [] }],
                },
                {
                  rowId: 'lc_2',
                  index: 1,
                  status: 'ok',
                  cells: [{ fieldId: fid, name: fname, extractionType: 'visible-text', dataType: 'text', status: 'ok', matchCount: 1, value: 'ALSO_BAD', rawValue: null, warnings: [] }],
                },
              ],
              confirmedCount: 2,
              extractedRowCount: 2,
              skippedRowCount: 0,
              missingCellCount: 0,
              errorCellCount: 0,
              totalChars: 17,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              truncated: false,
              warnings: [],
              extractedAt: '2026-12-28T14:00:00.000Z',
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
    act(() => {
      getButton('List').click();
    });
    await act(async () => {
      getButton('Pick sample item').click();
    });
    const tokSample = (
      mockChrome.runtime.sendMessage.mock.calls.find(
        (c) => (c[0] as { type: string }).type === 'START_SELECTION',
      )?.[0] as { context: Record<string, unknown> }
    ).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tokSample,
            preview: { selectionRefId: 'ref_ls61', selector: '.job', strategy: 'class', status: 'unique', matchCount: 1, matchesTarget: true, tagName: 'article', textPreview: 'Card 1', linkUrl: null, imageUrl: null, warnings: [] },
          },
          // @ts-expect-error mock sender
          { tab: { id: 61 }, frameId: 0, documentId: 'doc-61' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (2)').click();
    });
    await flushPromises();
    act(() => {
      getButton('Add field').click();
    });
    await act(async () => {
      getButton('Pick element').click();
    });
    const starts = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    );
    const tokField = (starts[starts.length - 1]?.[0] as { context: Record<string, unknown> }).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tokField,
            preview: { selectionRefId: 'ref_in61', selector: 'h3.title', strategy: 'class', status: 'unique', matchCount: 1, matchesTarget: true, tagName: 'h3', textPreview: 'Frontend', linkUrl: null, imageUrl: null, warnings: [] },
          },
          // @ts-expect-error mock sender
          { tab: { id: 61 }, frameId: 0, documentId: 'doc-61' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();

    expect(container.querySelector('table.dh-preview-table')).toBeNull();
    expect(container.textContent).not.toContain('SHOULD_NOT_RENDER');
    expect(container.textContent).toContain(
      'List extraction response did not match the requested scope, fields, or rows.',
    );
  });

  it('saves reviewed list batch with partial/stale confirmations, preserves pendingSave across lease expiry, and retries same operationId', async () => {
    const scopeSnap = {
      scopeSessionId: 'lscope_save_4c',
      parentSelector: 'section.jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_1',
      candidates: [
        { candidateId: 'lc_1', index: 0, tagName: 'article', textPreview: 'Card 1', matchStatus: 'matched', included: true, score: 1 },
        { candidateId: 'lc_2', index: 1, tagName: 'article', textPreview: 'Card 2', matchStatus: 'matched', included: true, score: 1 },
        { candidateId: 'lc_3', index: 2, tagName: 'article', textPreview: 'Card 3', matchStatus: 'matched', included: true, score: 1 },
      ],
      candidateCount: 3,
      includedCount: 3,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 3,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
    };
    const savePayloads: Array<{
      operationId: string;
      columns: Array<{ id: string; name: string; extractionType: string; dataType: string; numberLocale?: string }>;
      rows: Array<{ rowIndex: number; values: Array<{ fieldId: string; value: string | number | null; status: string; rawValue: string | null; warnings: string[] }>; warnings: string[] }>;
      skippedCount: number;
      target: { kind: 'new'; name: string } | { kind: 'existing'; datasetId: string };
    }> = [];
    let saveAttempt = 0;
    const savedDatasets: Array<Record<string, unknown>> = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        fields?: Array<{ id: string; name: string }>;
        payload?: (typeof savePayloads)[number];
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 62,
            frameId: 0,
            documentId: 'doc-62',
            pageUrl: 'https://example.com/jobs',
            sanitizedUrl: 'https://example.com/jobs',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({
            ok: true,
            datasets: [
              {
                id: 'ds_text_only',
                schemaVersion: 2,
                name: 'Wrong Text DS',
                normalizedKey: 'text:wrong text ds',
                kind: 'text',
                recordCount: 1,
                createdAt: '2026-12-28T10:00:00.000Z',
                updatedAt: '2026-12-28T10:00:00.000Z',
              },
              ...savedDatasets,
            ],
          });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: scopeSnap });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot: scopeSnap });
        }
        if (msg.type === 'RESOLVE_LIST_FIELD') {
          return Promise.resolve({
            ok: true,
            status: 'selected',
            selector: 'span.price',
            strategy: 'class',
            tagName: 'span',
            textPreview: '$10',
            linkUrl: null,
            imageUrl: null,
            warnings: [],
            positionalChecks: [],
          });
        }
        if (msg.type === 'EXTRACT_LIST_ROWS') {
          const fid = msg.fields?.[0]?.id ?? 'f1';
          const fname = msg.fields?.[0]?.name ?? 'Price';
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            snapshot: {
              scopeSessionId: 'lscope_save_4c',
              pageTitle: 'Jobs',
              sanitizedUrl: 'https://example.com/jobs',
              fields: [{ id: fid, name: fname, extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' }],
              rows: [
                {
                  rowId: 'lc_1',
                  index: 0,
                  status: 'ok',
                  cells: [{ fieldId: fid, name: fname, extractionType: 'visible-text', dataType: 'number', numberLocale: 'en', status: 'ok', matchCount: 1, value: 100, rawValue: null, warnings: [] }],
                },
                {
                  rowId: 'lc_2',
                  index: 1,
                  status: 'removed',
                  cells: [{ fieldId: fid, name: fname, extractionType: 'visible-text', dataType: 'number', numberLocale: 'en', status: 'missing', matchCount: 0, value: null, rawValue: null, warnings: ['row-removed'] }],
                },
                {
                  rowId: 'lc_3',
                  index: 2,
                  status: 'partial',
                  cells: [{ fieldId: fid, name: fname, extractionType: 'visible-text', dataType: 'number', numberLocale: 'en', status: 'invalid-number', matchCount: 1, value: null, rawValue: '$99', warnings: ['invalid-number'] }],
                },
              ],
              confirmedCount: 3,
              extractedRowCount: 2,
              skippedRowCount: 1,
              missingCellCount: 1,
              errorCellCount: 1,
              totalChars: 6,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              truncated: false,
              warnings: [],
              extractedAt: '2026-12-28T16:00:00.000Z',
            },
          });
        }
        if (msg.type === 'SAVE_LIST_BATCH' && msg.payload) {
          saveAttempt += 1;
          savePayloads.push(msg.payload);
          if (saveAttempt === 1) {
            return Promise.reject(new Error('ipc-lost'));
          }
          // Attempt 2: return an incomplete response missing `run` and `records` -> MUST preserve pendingSave!
          if (saveAttempt === 2) {
            return Promise.resolve({
              ok: true,
              status: 'saved',
              operationId: msg.payload.operationId,
              alreadySaved: false,
              savedCount: msg.payload.rows.length,
              skippedCount: msg.payload.skippedCount,
              dataset: {
                id: 'ds_list_saved',
                schemaVersion: 1,
                name: 'My Jobs',
                normalizedKey: 'list:my jobs',
                kind: 'list',
                columns: msg.payload.columns,
                recordCount: 2,
                createdAt: '2026-12-28T16:00:00.000Z',
                updatedAt: '2026-12-28T16:00:00.000Z',
              },
            });
          }
          // Attempt 3: return a complete, consistent response matching payload columns/target/rows/run.
          const dsId =
            msg.payload.target.kind === 'existing' ? msg.payload.target.datasetId : 'ds_list_saved';
          const dsName =
            msg.payload.target.kind === 'new' ? msg.payload.target.name : 'Dataset B';
          const dsObj = {
            id: dsId,
            schemaVersion: 1,
            name: dsName,
            normalizedKey: `list:${dsName.toLowerCase()}`,
            kind: 'list',
            columns: msg.payload.columns,
            recordCount: 2,
            createdAt: '2026-12-28T16:00:00.000Z',
            updatedAt: '2026-12-28T16:00:00.000Z',
          };
          const existingIdx = savedDatasets.findIndex((d) => d.id === dsId);
          if (existingIdx === -1) savedDatasets.push(dsObj);
          const runId = `run_${saveAttempt}`;
          const hash = `hash_${saveAttempt}`;
          return Promise.resolve(
            buildMockSavedList(
              { ...msg.payload, confirmedCount: msg.payload.rows.length + msg.payload.skippedCount },
              dsObj,
              runId,
              hash,
              false,
            ),
          );
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return Promise.resolve(buildMockNoMatchCheck(msg.payload as never));
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();
    act(() => {
      getButton('List').click();
    });
    await act(async () => {
      getButton('Pick sample item').click();
    });
    const tokSample = (
      mockChrome.runtime.sendMessage.mock.calls.find(
        (c) => (c[0] as { type: string }).type === 'START_SELECTION',
      )?.[0] as { context: Record<string, unknown> }
    ).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tokSample,
            preview: { selectionRefId: 'ref_ls62', selector: '.job', strategy: 'class', status: 'unique', matchCount: 1, matchesTarget: true, tagName: 'article', textPreview: 'Card 1', linkUrl: null, imageUrl: null, warnings: [] },
          },
          // @ts-expect-error mock sender
          { tab: { id: 62 }, frameId: 0, documentId: 'doc-62' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (3)').click();
    });
    await flushPromises();
    act(() => {
      getButton('Add field').click();
    });
    // Switch data type to Number so invalid-number-only row is kept.
    const dataTypeSelect = Array.from(container.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'number'),
    )!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(dataTypeSelect, 'number');
      dataTypeSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      getButton('Pick element').click();
    });
    const starts = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    );
    const tokField = (starts[starts.length - 1]?.[0] as { context: Record<string, unknown> }).context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: tokField,
            preview: { selectionRefId: 'ref_in62', selector: 'span.price', strategy: 'class', status: 'unique', matchCount: 1, matchesTarget: true, tagName: 'span', textPreview: '$10', linkUrl: null, imageUrl: null, warnings: [] },
          },
          // @ts-expect-error mock sender
          { tab: { id: 62 }, frameId: 0, documentId: 'doc-62' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();

    // Verify EN localization uses real existing save.* keys (no raw keys visible).
    expect(container.textContent).toContain('+ New dataset');
    expect(container.textContent).toContain('New dataset name');
    expect(container.textContent).not.toContain('save.newDatasetOption');
    expect(container.textContent).not.toContain('save.newDatasetNameLabel');
    expect(container.textContent).not.toContain('save.newDatasetPlaceholder');

    // Switch to TR and verify localized save.* labels without raw keys.
    const langSelect = Array.from(container.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'tr'),
    ) as HTMLSelectElement;
    expect(langSelect).toBeDefined();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(langSelect, 'tr');
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushPromises();
    expect(container.textContent).toContain('+ Yeni veri seti');
    expect(container.textContent).toContain('Yeni veri seti adı');
    expect(container.textContent).not.toContain('save.newDataset');
    const trInput = Array.from(container.querySelectorAll('input[type="text"]')).pop() as HTMLInputElement;
    expect(trInput.placeholder).toBe('ör. Okuma notları');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(langSelect, 'en');
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushPromises();

    // Cross-kind Text dataset must NOT appear in List save target dropdown.
    expect(container.textContent).not.toContain('Wrong Text DS');
    // Saveable = 2 (row 0 ok + row 2 invalid-number with $99), skipped = 1 (row 1 removed).
    expect(container.textContent).toContain(
      'Submitted rows: 2 · Empty/unavailable skipped: 1 (of 3 confirmed).',
    );

    // Enter new dataset name and confirm partial batch.
    const targetInput = Array.from(container.querySelectorAll('input[type="text"]')).pop() as HTMLInputElement;
    expect(targetInput.placeholder).toBe('e.g. Reading notes');
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(targetInput, 'My Jobs');
      targetInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(getButton('Save list batch (2)').disabled).toBe(true);

    const partialCb = Array.from(container.querySelectorAll('input[type="checkbox"]'))[0] as HTMLInputElement;
    act(() => {
      partialCb.click();
    });
    await act(async () => {
      getButton('Check duplicates').click();
    });
    await flushPromises();
    expect(getButton('Save list batch (2)').disabled).toBe(false);

    // First save fails ambiguously -> pendingSave MUST remain and preserve original rowIndex [0, 2].
    await act(async () => {
      getButton('Save list batch (2)').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Retry safely with the same operation ID');
    expect(savePayloads[0]!.rows.map((r) => r.rowIndex)).toEqual([0, 2]);
    expect(savePayloads[0]!.skippedCount).toBe(1);

    // Attempt 2: incomplete response missing run/records -> MUST preserve pendingSave and NOT mark saved!
    await act(async () => {
      getButton('Retry save').click();
    });
    await flushPromises();
    expect(savePayloads.length).toBe(2);
    expect(savePayloads[1]!.operationId).toBe(savePayloads[0]!.operationId);
    expect(getButton('Retry save')).toBeDefined();
    expect(container.textContent).not.toContain('Saved 2 rows to "My Jobs".');

    // Lease expiry DURING pendingSave must NOT lose pendingSave or the preview.
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          { type: 'LIST_OVERLAY_CANCELLED', context: tokSample, reason: 'lease-expired' },
          // @ts-expect-error mock sender
          { tab: { id: 62 }, frameId: 0, documentId: 'doc-62' },
        ),
      );
    });
    expect(container.textContent).toContain('Retry save');
    expect(container.querySelector('table.dh-preview-table')).not.toBeNull();

    // Attempt 3: valid full response resolves, switches target to real dataset ID, and locks as Saved!
    await act(async () => {
      getButton('Retry save').click();
    });
    await flushPromises();
    expect(savePayloads.length).toBe(3);
    expect(savePayloads[2]!.operationId).toBe(savePayloads[0]!.operationId);
    expect(container.textContent).toContain('Saved to "My Jobs" (2 total records).');
    const savedBtn = getButton('Saved');
    expect(savedBtn.disabled).toBe(true);
    // Attempting to click Saved sends zero additional SAVE_LIST_BATCH requests.
    await act(async () => {
      savedBtn.click();
    });
    expect(savePayloads.length).toBe(3);

    // Target switching A -> B (new) -> A keeps A locked as Saved (no duplicate save!).
    const targetSelect = Array.from(container.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === '__new_list__'),
    )!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(targetSelect, '__new_list__');
      targetSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(getButton('Save list batch (2)')).toBeDefined();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(targetSelect, 'ds_list_saved');
      targetSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(getButton('Saved').disabled).toBe(true);
  });

  it('isolates Fields and List templates across Extract and Templates views with no broken 4D.2 buttons', async () => {
    const fieldsTpl = {
      id: 'tpl_fields_only',
      schemaVersion: 1,
      revision: 1,
      name: 'Detail Template',
      normalizedKey: 'https://example.com|/jobs|detail template',
      mode: 'fields',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      fields: [
        {
          id: 'ft-1',
          name: 'Title',
          selector: 'h1.title',
          selectorStrategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
        },
      ],
      createdAt: '2026-12-28T17:00:00.000Z',
      updatedAt: '2026-12-28T17:00:00.000Z',
    };
    const listTpl = {
      id: 'ltpl_list_only',
      schemaVersion: 1,
      revision: 1,
      name: 'List Jobs Template',
      normalizedKey: 'list|https://example.com|/jobs|list jobs template',
      mode: 'list',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      listContainer: {
        selector: '#jobs',
        strategy: 'id',
        itemTag: 'article',
        itemStableClasses: ['job-card'],
        sampleProfile: { tagName: 'ARTICLE', childTagCounts: [['H3', 1]], maxDepth: 1, tableRow: null },
        warnings: [],
      },
      fields: [
        {
          id: 'lt-1',
          name: 'Role',
          selector: 'h3.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
          positionalChecks: [],
        },
      ],
      createdAt: '2026-12-28T17:00:00.000Z',
      updatedAt: '2026-12-28T17:00:00.000Z',
    };

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 70,
            frameId: 0,
            documentId: 'doc-70',
            pageUrl: 'https://example.com/jobs/list',
            sanitizedUrl: 'https://example.com/jobs/list',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [fieldsTpl, listTpl] });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    // Fields mode shows ONLY Fields template.
    act(() => {
      getButton('Fields').click();
    });
    expect(container.textContent).toContain('Detail Template');
    expect(container.textContent).not.toContain('List Jobs Template');

    // List mode shows ONLY List template as suggestion (does not auto-detect/extract).
    act(() => {
      getButton('List').click();
    });
    expect(container.textContent).toContain('List Jobs Template');
    expect(container.textContent).not.toContain('Detail Template');
    expect(
      mockChrome.runtime.sendMessage.mock.calls.some(
        (c) => (c[0] as { type: string }).type === 'DETECT_LIST_WITH_TEMPLATE',
      ),
    ).toBe(false);

    // Templates tab shows management buttons for both Fields and List templates.
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    const templatesSection = container.querySelector('section[aria-labelledby="dh-templates-heading"]')!;
    const listItems = Array.from(templatesSection.querySelectorAll('li.dh-result-row'));
    const fieldsCard = listItems.find((li) => li.textContent?.includes('Detail Template'))!;
    const listCard = listItems.find((li) => li.textContent?.includes('List Jobs Template'))!;
    expect(fieldsCard.textContent).toContain('Edit');
    expect(fieldsCard.textContent).toContain('Duplicate');
    expect(fieldsCard.textContent).toContain('Delete');
    expect(listCard.textContent).toContain('List');
    expect(listCard.textContent).toContain('Edit');
    expect(listCard.textContent).toContain('Duplicate');
    expect(listCard.textContent).toContain('Delete');
  });

  it('supports fresh-panel list template Detect -> Confirm -> Extract -> Save with zero manual fields', async () => {
    const listTpl = {
      id: 'ltpl_fresh_1',
      schemaVersion: 1,
      revision: 1,
      name: 'Fresh Jobs Template',
      normalizedKey: 'list|https://example.com|/jobs|fresh jobs template',
      mode: 'list',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      listContainer: {
        selector: '#jobs',
        strategy: 'id',
        itemTag: 'article',
        itemStableClasses: ['job-card'],
        sampleProfile: { tagName: 'ARTICLE', childTagCounts: [['H3', 1]], maxDepth: 1, tableRow: null },
        warnings: [],
      },
      fields: [
        {
          id: 'lt-fresh-1',
          name: 'Role',
          selector: 'h3.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
          positionalChecks: [],
        },
      ],
      createdAt: '2026-12-28T17:00:00.000Z',
      updatedAt: '2026-12-28T17:00:00.000Z',
    };

    const detectedSnapshot = {
      scopeSessionId: 'lscope_fresh_1',
      parentSelector: '#jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_f1',
      candidates: [
        {
          candidateId: 'lc_f1',
          index: 0,
          tagName: 'article',
          textPreview: 'Frontend',
          matchStatus: 'matched',
          included: true,
          score: 1,
        },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
      templateId: 'ltpl_fresh_1',
      templateRevision: 1,
    };

    const extractedSnapshot = {
      scopeSessionId: 'lscope_fresh_1',
      pageTitle: 'Jobs Page',
      sanitizedUrl: 'https://example.com/jobs/list',
      fields: [
        {
          id: 'lt-fresh-1',
          name: 'Role',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      rows: [
        {
          rowId: 'lc_f1',
          index: 0,
          status: 'ok',
          cells: [
            {
              fieldId: 'lt-fresh-1',
              name: 'Role',
              extractionType: 'visible-text',
              dataType: 'text',
              status: 'ok',
              matchCount: 1,
              value: 'Frontend Engineer',
              rawValue: null,
              warnings: [],
            },
          ],
        },
      ],
      confirmedCount: 1,
      extractedRowCount: 1,
      skippedRowCount: 0,
      missingCellCount: 0,
      errorCellCount: 0,
      totalChars: 17,
      maxTotalChars: 100000,
      maxFieldChars: 10000,
      truncated: false,
      warnings: [],
      extractedAt: '2026-12-28T17:10:00.000Z',
      template: {
        templateId: 'ltpl_fresh_1',
        templateRevision: 1,
        templateName: 'Fresh Jobs Template',
      },
    };

    let extractCalled = false;
    let savedPayload: { operationId: string; target: { kind: string; name?: string }; template?: unknown } | null = null;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        payload?: { operationId: string; target: { kind: string; name?: string }; template?: unknown; columns?: unknown[]; rows?: Array<{ rowIndex: number; values: unknown[] }> };
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 80,
            frameId: 0,
            documentId: 'doc-80',
            pageUrl: 'https://example.com/jobs/list',
            sanitizedUrl: 'https://example.com/jobs/list',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [listTpl] });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'DETECT_LIST_WITH_TEMPLATE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: detectedSnapshot });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot: detectedSnapshot });
        }
        if (msg.type === 'EXTRACT_LIST_WITH_TEMPLATE') {
          extractCalled = true;
          return Promise.resolve({ ok: true, status: 'extracted', snapshot: extractedSnapshot });
        }
        if (msg.type === 'SAVE_LIST_BATCH' && msg.payload) {
          savedPayload = msg.payload;
          const ds = {
            id: 'ds_fresh_list',
            schemaVersion: 2,
            kind: 'list',
            name: 'Fresh Saved',
            normalizedKey: 'list|fresh saved',
            columns: msg.payload.columns,
            recordCount: 1,
            createdAt: '2026-12-28T17:11:00.000Z',
            updatedAt: '2026-12-28T17:11:00.000Z',
          };
          return Promise.resolve(
            buildMockSavedList(msg.payload as never, ds, 'run_fresh_list', '0'.repeat(64), false),
          );
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return Promise.resolve(buildMockNoMatchCheck(msg.payload as never));
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('List').click();
    });
    act(() => {
      getButton('Select').click();
    });
    await act(async () => {
      getButton('Detect items').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (1)').click();
    });
    await flushPromises();

    // Zero manual fields defined; template Extract preview MUST call EXTRACT_LIST_WITH_TEMPLATE.
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    expect(extractCalled).toBe(true);
    expect(container.textContent).toContain('Frontend Engineer');

    // Fill dataset name and save batch with template provenance.
    const nameInput = container.querySelector(
      'input[placeholder="e.g. Reading notes"]',
    ) as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(nameInput, 'Fresh Saved');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      nameInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      getButton('Check duplicates').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Save list batch (1)').click();
    });
    await flushPromises();
    expect(savedPayload).not.toBeNull();
    expect(savedPayload!.template).toEqual({
      templateId: 'ltpl_fresh_1',
      templateRevision: 1,
      templateName: 'Fresh Jobs Template',
    });
  });

  it('cleans up delayed, malformed, and rejected DETECT_LIST_WITH_TEMPLATE calls without affecting newer scopes', async () => {
    const listTpl = {
      id: 'ltpl_delay_1',
      schemaVersion: 1,
      revision: 1,
      name: 'Delayed Jobs Template',
      normalizedKey: 'list|https://example.com|/jobs|delayed jobs template',
      mode: 'list',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      listContainer: {
        selector: '#jobs',
        strategy: 'id',
        itemTag: 'article',
        itemStableClasses: ['job-card'],
        sampleProfile: { tagName: 'ARTICLE', childTagCounts: [['H3', 1]], maxDepth: 1, tableRow: null },
        warnings: [],
      },
      fields: [
        {
          id: 'lt-d1',
          name: 'Role',
          selector: 'h3.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
          positionalChecks: [],
        },
      ],
      createdAt: '2026-12-28T17:00:00.000Z',
      updatedAt: '2026-12-28T17:00:00.000Z',
    };

    const makeSnapshot = (scopeSessionId: string) => ({
      scopeSessionId,
      parentSelector: '#jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_d1',
      candidates: [
        {
          candidateId: 'lc_d1',
          index: 0,
          tagName: 'article',
          textPreview: 'Job 1',
          matchStatus: 'matched',
          included: true,
          score: 1,
        },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
      templateId: 'ltpl_delay_1',
      templateRevision: 1,
    });

    let resolveDelayed!: (value: unknown) => void;
    let rejectDelayed!: (reason?: unknown) => void;
    let detectCall = 0;
    const clearedTokens: Array<{ requestId?: string }> = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: { requestId?: string } }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 81,
            frameId: 0,
            documentId: 'doc-81',
            pageUrl: 'https://example.com/jobs/list',
            sanitizedUrl: 'https://example.com/jobs/list',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [listTpl] });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'CLEAR_LIST_OVERLAY') {
          if (msg.context) {
            clearedTokens.push(msg.context);
          }
          return Promise.resolve({ ok: true, status: 'cleared' });
        }
        if (msg.type === 'DETECT_LIST_WITH_TEMPLATE') {
          detectCall += 1;
          if (detectCall === 1) {
            return new Promise((resolve) => {
              resolveDelayed = resolve;
            });
          }
          if (detectCall === 2) {
            // Malformed response
            return Promise.resolve({ ok: true, status: 'detected', snapshot: { broken: true } });
          }
          if (detectCall === 3) {
            return new Promise((_, reject) => {
              rejectDelayed = reject;
            });
          }
          return Promise.resolve({ ok: true, status: 'detected', snapshot: makeSnapshot('lscope_fresh_new') });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('List').click();
    });
    act(() => {
      getButton('Select').click();
    });

    // 1. Start delayed detection, switch to Fields mode before response arrives -> must cleanup old token!
    act(() => {
      getButton('Detect items').click();
    });
    const firstDetectCall = mockChrome.runtime.sendMessage.mock.calls.find(
      (c) => (c[0] as { type: string }).type === 'DETECT_LIST_WITH_TEMPLATE',
    )![0] as { context: { requestId: string } };
    act(() => {
      getButton('Fields').click();
    });
    await act(async () => {
      resolveDelayed({ ok: true, status: 'detected', snapshot: makeSnapshot('lscope_late_1') });
    });
    await flushPromises();
    expect(clearedTokens.some((tok) => tok.requestId === firstDetectCall.context.requestId)).toBe(true);

    // 2. Malformed response triggers token-scoped cleanup.
    act(() => {
      getButton('List').click();
    });
    await act(async () => {
      getButton('Detect items').click();
    });
    await flushPromises();
    const secondDetectCall = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'DETECT_LIST_WITH_TEMPLATE',
    )[1]![0] as { context: { requestId: string } };
    expect(clearedTokens.some((tok) => tok.requestId === secondDetectCall.context.requestId)).toBe(true);

    // 3. Rejected detection triggers token-scoped cleanup.
    act(() => {
      getButton('Detect items').click();
    });
    const thirdDetectCall = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'DETECT_LIST_WITH_TEMPLATE',
    )[2]![0] as { context: { requestId: string } };
    await act(async () => {
      rejectDelayed(new Error('ipc-lost'));
    });
    await flushPromises();
    expect(clearedTokens.some((tok) => tok.requestId === thirdDetectCall.context.requestId)).toBe(true);

    // 4. Starting a new detection clears nothing from the new scope when an earlier delayed call finishes late.
    await act(async () => {
      getButton('Detect items').click();
    });
    await flushPromises();
    const fourthDetectCall = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'DETECT_LIST_WITH_TEMPLATE',
    )[3]![0] as { context: { requestId: string } };
    expect(clearedTokens.some((tok) => tok.requestId === fourthDetectCall.context.requestId)).toBe(false);
    expect(container.textContent).toContain('Confirm scope (1)');
  });

  it('renders only a single Save as list template button in ListScopeView', async () => {
    const detectedSnapshot = {
      scopeSessionId: 'lscope_single_btn',
      parentSelector: '#jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_sb1',
      candidates: [
        {
          candidateId: 'lc_sb1',
          index: 0,
          tagName: 'article',
          textPreview: 'Card 1',
          matchStatus: 'matched',
          included: true,
          score: 1,
        },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
    };

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 82,
            frameId: 0,
            documentId: 'doc-82',
            pageUrl: 'https://example.com/jobs/list',
            sanitizedUrl: 'https://example.com/jobs/list',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [] });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: detectedSnapshot });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot: detectedSnapshot });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('List').click();
    });
    await act(async () => {
      getButton('Pick sample item').click();
    });
    const startCall = mockChrome.runtime.sendMessage.mock.calls.find(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    )![0] as { context: Record<string, unknown> };
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: startCall.context,
            preview: {
              selectionRefId: 'ref_sb1',
              selector: 'article.job-card',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'article',
              textPreview: 'Card 1',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 82 }, frameId: 0, documentId: 'doc-82' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (1)').click();
    });
    await flushPromises();

    const saveTplButtons = Array.from(container.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.trim() === 'Save as list template',
    );
    expect(saveTplButtons).toHaveLength(1);
  });

  it('repairs list template container and field selectors in draft only, blocks save until revalidated, preserves IDs, and guards discard/conflicts', async () => {
    const listTpl = {
      id: 'ltpl_repair_1',
      schemaVersion: 1,
      revision: 1,
      name: 'Repairable List',
      normalizedKey: 'list|https://example.com|/jobs|repairable list',
      mode: 'list',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      listContainer: {
        selector: '#old-jobs',
        strategy: 'id',
        itemTag: 'article',
        itemStableClasses: ['job-card'],
        sampleProfile: { tagName: 'ARTICLE', childTagCounts: [['H3', 1]], maxDepth: 1, tableRow: null },
        warnings: [],
      },
      fields: [
        {
          id: 'lt-role',
          name: 'Role',
          selector: 'h3.old-title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
          positionalChecks: [],
        },
        {
          id: 'lt-pay',
          name: 'Pay',
          selector: 'span.pay',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'number',
          numberLocale: 'en',
          warnings: [],
          positionalChecks: [],
        },
      ],
      createdAt: '2026-12-29T07:00:00.000Z',
      updatedAt: '2026-12-29T07:00:00.000Z',
    };

    const newContainerRule = {
      selector: '#new-jobs',
      strategy: 'id',
      itemTag: 'article',
      itemStableClasses: ['job-card'],
      sampleProfile: { tagName: 'ARTICLE', childTagCounts: [['H3', 1]], maxDepth: 1, tableRow: null },
      warnings: [],
    };

    const repairScopeSnapshot = {
      scopeSessionId: 'lscope_rep_1',
      parentSelector: '#new-jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_rep_1',
      candidates: [
        {
          candidateId: 'lc_rep_1',
          index: 0,
          tagName: 'article',
          textPreview: 'Engineer',
          matchStatus: 'matched',
          included: true,
          score: 1,
        },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
    };

    let updateCalls = 0;
    let lastUpdatePayload: {
      id: string;
      expectedRevision: number;
      listContainer: { selector: string };
      fields: Array<{ id: string; selector: string; positionalChecks: unknown[] }>;
    } | null = null;
    let updateStatus: 'revision-conflict' | 'saved' = 'revision-conflict';
    const clearedTokens: Array<{ requestId?: string }> = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        context?: { requestId?: string };
        payload?: typeof lastUpdatePayload;
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 90,
            frameId: 0,
            documentId: 'doc-90',
            pageUrl: 'https://example.com/jobs/list',
            sanitizedUrl: 'https://example.com/jobs/list',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [listTpl] });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: repairScopeSnapshot });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot: repairScopeSnapshot });
        }
        if (msg.type === 'BUILD_LIST_CONTAINER_RULE') {
          return Promise.resolve({ ok: true, rule: newContainerRule });
        }
        if (msg.type === 'REVALIDATE_LIST_TEMPLATE_FIELDS') {
          return Promise.resolve({
            ok: true,
            status: 'validated',
            scopeSessionId: 'lscope_rep_1',
            results: [
              {
                fieldId: 'lt-role',
                status: 'missing',
                matchCount: 0,
                textPreview: '',
                linkUrl: null,
                imageUrl: null,
                warnings: ['missing-match'],
              },
              {
                fieldId: 'lt-pay',
                status: 'ok',
                matchCount: 1,
                textPreview: '120000',
                linkUrl: null,
                imageUrl: null,
                warnings: [],
              },
            ],
          });
        }
        if (msg.type === 'RESOLVE_LIST_FIELD') {
          return Promise.resolve({
            ok: true,
            status: 'selected',
            selector: 'h3 > a',
            strategy: 'nth-of-type',
            tagName: 'a',
            textPreview: 'Engineer',
            linkUrl: null,
            imageUrl: null,
            warnings: ['fragile-selector'],
            positionalChecks: [
              { parentSelector: ':self', childTagPattern: 'H3', parentChildIndices: [] },
            ],
          });
        }
        if (msg.type === 'CLEAR_LIST_OVERLAY') {
          if (msg.context) {
            clearedTokens.push(msg.context);
          }
          return Promise.resolve({ ok: true, status: 'cleared' });
        }
        if (msg.type === 'UPDATE_LIST_TEMPLATE' && msg.payload) {
          updateCalls += 1;
          lastUpdatePayload = msg.payload;
          if (updateStatus === 'revision-conflict') {
            return Promise.resolve({
              ok: false,
              status: 'revision-conflict',
              template: { ...listTpl, revision: 2 },
            });
          }
          return Promise.resolve({
            ok: true,
            status: 'saved',
            template: {
              ...listTpl,
              revision: 2,
              listContainer: newContainerRule,
              fields: msg.payload.fields,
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
      getButton('Templates').click();
    });
    await flushPromises();

    // Open List template editor.
    act(() => {
      getButton('Edit').click();
    });
    expect(container.textContent).toContain('Edit list template');
    expect(container.textContent).toContain('#old-jobs');

    // Start container repair -> pick sample -> detect -> confirm container.
    await act(async () => {
      getButton('Repair container').click();
    });
    const startContainer = mockChrome.runtime.sendMessage.mock.calls.find(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    )![0] as { context: Record<string, unknown> };
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: startContainer.context,
            preview: {
              selectionRefId: 'ref_c1',
              selector: 'article.job-card',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'article',
              textPreview: 'Engineer',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 90 }, frameId: 0, documentId: 'doc-90' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm container (1)').click();
    });
    await flushPromises();

    // Container updated in draft ONLY (zero UPDATE_LIST_TEMPLATE calls yet).
    expect(updateCalls).toBe(0);
    expect(container.textContent).toContain('#new-jobs');
    expect(container.textContent).toContain('Container updated in draft');
    // Sample validation explicitly disclaims guaranteeing all rows.
    expect(container.textContent).toContain('does not guarantee extraction success across every row');
    expect(container.textContent).toContain('Not found in this sample card');
    expect(container.textContent).toContain('Valid on sample card');
    // Save MUST stay blocked while any field fails revalidation!
    expect(getButton('Save changes').disabled).toBe(true);

    // Repair failing field 'Role' inside confirmed sample card (preserves field ID 'lt-role' & regenerates positionalChecks!).
    const roleCard = container.querySelector('[data-list-template-field-id="lt-role"]')!;
    const repairRoleBtn = Array.from(roleCard.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Repair selector',
    )!;
    await act(async () => {
      repairRoleBtn.click();
    });
    const startFieldCalls = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    );
    const fieldStart = startFieldCalls[1]![0] as { context: Record<string, unknown> };
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: fieldStart.context,
            preview: {
              selectionRefId: 'ref_f1',
              selector: 'h3 > a',
              strategy: 'nth-of-type',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'a',
              textPreview: 'Engineer',
              linkUrl: null,
              imageUrl: null,
              warnings: ['fragile-selector'],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 90 }, frameId: 0, documentId: 'doc-90' },
        ),
      );
    });
    await flushPromises();

    // Now all fields pass sample validation -> Save changes enabled!
    expect(getButton('Save changes').disabled).toBe(false);

    // Trigger revision-conflict: dirty draft and original expectedRevision MUST be preserved on Refresh!
    await act(async () => {
      getButton('Save changes').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('This template changed elsewhere. Refresh before saving your edits.');
    act(() => {
      const refreshBtn = Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Refresh',
      )!;
      refreshBtn.click();
    });
    expect(container.textContent).toContain('Discard changes');
    act(() => {
      getButton('Keep editing').click();
    });
    expect(container.textContent).toContain('#new-jobs');

    // Now simulate successful save -> UPDATE_LIST_TEMPLATE keeps stable field ID 'lt-role' & positionalChecks!
    updateStatus = 'saved';
    await act(async () => {
      getButton('Save changes').click();
    });
    await flushPromises();
    expect(lastUpdatePayload).not.toBeNull();
    expect(lastUpdatePayload!.expectedRevision).toBe(1);
    expect(lastUpdatePayload!.listContainer.selector).toBe('#new-jobs');
    expect(lastUpdatePayload!.fields[0]!.id).toBe('lt-role');
    expect(lastUpdatePayload!.fields[0]!.positionalChecks.length).toBe(1);
    // Repair overlay was cleaned up after save.
    expect(clearedTokens.length).toBeGreaterThanOrEqual(1);
  });

  it('clears list template repair overlay on dirty discard and renders Turkish localization without raw keys', async () => {
    const listTpl = {
      id: 'ltpl_tr_1',
      schemaVersion: 1,
      revision: 1,
      name: 'TR Liste',
      normalizedKey: 'list|https://example.com|/jobs|tr liste',
      mode: 'list',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      listContainer: {
        selector: '#jobs',
        strategy: 'id',
        itemTag: 'article',
        itemStableClasses: ['job-card'],
        sampleProfile: { tagName: 'ARTICLE', childTagCounts: [['H3', 1]], maxDepth: 1, tableRow: null },
        warnings: [],
      },
      fields: [
        {
          id: 'lt-1',
          name: 'Role',
          selector: 'h3.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
          positionalChecks: [],
        },
      ],
      createdAt: '2026-12-29T07:00:00.000Z',
      updatedAt: '2026-12-29T07:00:00.000Z',
    };
    const cleared: Array<{ requestId?: string }> = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: { requestId?: string } }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 91,
            frameId: 0,
            documentId: 'doc-91',
            pageUrl: 'https://example.com/jobs/1',
            sanitizedUrl: 'https://example.com/jobs/1',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [listTpl] });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'DETECT_LIST_FOR_REPAIR') {
          return Promise.resolve({
            ok: true,
            status: 'detected',
            snapshot: {
              scopeSessionId: 'lscope_tr_1',
              parentSelector: '#jobs',
              parentTag: 'section',
              itemTag: 'article',
              sampleCandidateId: 'lc_tr_1',
              candidates: [
                {
                  candidateId: 'lc_tr_1',
                  index: 0,
                  tagName: 'article',
                  textPreview: 'Dev',
                  matchStatus: 'matched',
                  included: true,
                  score: 1,
                },
              ],
              candidateCount: 1,
              includedCount: 1,
              ambiguousCount: 0,
              hiddenSkippedCount: 0,
              scannedSiblingCount: 1,
              truncated: false,
              scanLimitReason: null,
              maxCandidates: 100,
              maxSiblingsScanned: 500,
              canStepUp: false,
              canStepDown: false,
              warnings: [],
            },
          });
        }
        if (msg.type === 'CLEAR_LIST_OVERLAY') {
          if (msg.context) cleared.push(msg.context);
          return Promise.resolve({ ok: true, status: 'cleared' });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      await initI18n('tr');
      root.render(React.createElement(App, { initialLocale: 'tr' }));
    });
    await flushPromises();

    await act(async () => {
      getButton('Şablonlar').click();
    });
    await flushPromises();
    act(() => {
      getButton('Düzenle').click();
    });
    expect(container.textContent).toContain('Liste şablonunu düzenle');
    expect(container.textContent).not.toContain('listTemplates.');

    // Detect current container, dirty the draft by adding a field, switch tabs -> Discard must clear overlay.
    await act(async () => {
      getButton('Mevcut kapsayıcıyı tespit et').click();
    });
    await flushPromises();
    act(() => {
      getButton('Alan ekle').click();
    });
    expect(container.textContent).toContain('Sütun değişiklikleri');
    await act(async () => {
      getButton('Veri Setleri').click();
    });
    await act(async () => {
      getButton('Değişiklikleri at').click();
    });
    await flushPromises();
    expect(cleared.length).toBeGreaterThanOrEqual(1);
    await act(async () => {
      await initI18n('en');
    });
  });

  it('sends purpose=repair on sample repair, invalidates previous validations on equal-rule container reconfirm, rejects mismatched/duplicate/missing/unexpected validation responses, and keeps metadata-only edits working offline', async () => {
    const listTpl = {
      id: 'ltpl_hard_1',
      schemaVersion: 1,
      revision: 1,
      name: 'Hardened List',
      normalizedKey: 'list|https://example.com|/jobs|hardened list',
      mode: 'list',
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      listContainer: {
        selector: '#jobs',
        strategy: 'id',
        itemTag: 'article',
        itemStableClasses: ['job-card'],
        sampleProfile: { tagName: 'ARTICLE', childTagCounts: [['H3', 1]], maxDepth: 1, tableRow: null },
        warnings: [],
      },
      fields: [
        {
          id: 'lt-h1',
          name: 'Role',
          selector: 'h3.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
          positionalChecks: [],
        },
        {
          id: 'lt-h2',
          name: 'Pay',
          selector: 'span.pay',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
          positionalChecks: [],
        },
      ],
      createdAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T08:00:00.000Z',
    };

    const snap = {
      scopeSessionId: 'lscope_hard_1',
      parentSelector: '#jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc_h1',
      candidates: [
        {
          candidateId: 'lc_h1',
          index: 0,
          tagName: 'article',
          textPreview: 'Dev',
          matchStatus: 'matched',
          included: true,
          score: 1,
        },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
    };

    let contextStatus: 'ready' | 'permission-denied' = 'ready';
    let revalMode: 'ok' | 'bad-scope' | 'dup' | 'missing' | 'unexpected' | 'fail' = 'ok';
    const detectPayloads: Array<{ purpose?: string }> = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; purpose?: string }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: contextStatus,
            tabId: contextStatus === 'ready' ? 92 : null,
            frameId: 0,
            documentId: contextStatus === 'ready' ? 'doc-92' : undefined,
            pageUrl: contextStatus === 'ready' ? 'https://example.com/jobs/1' : null,
            sanitizedUrl: contextStatus === 'ready' ? 'https://example.com/jobs/1' : null,
            origin: contextStatus === 'ready' ? 'https://example.com' : null,
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [listTpl] });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          detectPayloads.push({ purpose: msg.purpose });
          return Promise.resolve({ ok: true, status: 'detected', snapshot: snap });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot: snap });
        }
        if (msg.type === 'BUILD_LIST_CONTAINER_RULE') {
          // Return the EXACT same rule as before!
          return Promise.resolve({ ok: true, rule: listTpl.listContainer });
        }
        if (msg.type === 'REVALIDATE_LIST_TEMPLATE_FIELDS') {
          if (revalMode === 'fail') {
            return Promise.resolve({ ok: false, status: 'error' });
          }
          if (revalMode === 'bad-scope') {
            return Promise.resolve({
              ok: true,
              status: 'validated',
              scopeSessionId: 'WRONG_SCOPE',
              results: [
                { fieldId: 'lt-h1', status: 'ok', matchCount: 1, textPreview: 'A', linkUrl: null, imageUrl: null, warnings: [] },
                { fieldId: 'lt-h2', status: 'ok', matchCount: 1, textPreview: 'B', linkUrl: null, imageUrl: null, warnings: [] },
              ],
            });
          }
          if (revalMode === 'dup') {
            return Promise.resolve({
              ok: true,
              status: 'validated',
              scopeSessionId: 'lscope_hard_1',
              results: [
                { fieldId: 'lt-h1', status: 'ok', matchCount: 1, textPreview: 'A', linkUrl: null, imageUrl: null, warnings: [] },
                { fieldId: 'lt-h1', status: 'ok', matchCount: 1, textPreview: 'A', linkUrl: null, imageUrl: null, warnings: [] },
              ],
            });
          }
          if (revalMode === 'missing') {
            return Promise.resolve({
              ok: true,
              status: 'validated',
              scopeSessionId: 'lscope_hard_1',
              results: [
                { fieldId: 'lt-h1', status: 'ok', matchCount: 1, textPreview: 'A', linkUrl: null, imageUrl: null, warnings: [] },
              ],
            });
          }
          if (revalMode === 'unexpected') {
            return Promise.resolve({
              ok: true,
              status: 'validated',
              scopeSessionId: 'lscope_hard_1',
              results: [
                { fieldId: 'lt-h1', status: 'ok', matchCount: 1, textPreview: 'A', linkUrl: null, imageUrl: null, warnings: [] },
                { fieldId: 'lt-h2', status: 'ok', matchCount: 1, textPreview: 'B', linkUrl: null, imageUrl: null, warnings: [] },
                { fieldId: 'lt-extra', status: 'ok', matchCount: 1, textPreview: 'X', linkUrl: null, imageUrl: null, warnings: [] },
              ],
            });
          }
          return Promise.resolve({
            ok: true,
            status: 'validated',
            scopeSessionId: 'lscope_hard_1',
            results: [
              { fieldId: 'lt-h1', status: 'ok', matchCount: 1, textPreview: 'A', linkUrl: null, imageUrl: null, warnings: [] },
              { fieldId: 'lt-h2', status: 'ok', matchCount: 1, textPreview: 'B', linkUrl: null, imageUrl: null, warnings: [] },
            ],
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
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });

    // Rename template (makes draft dirty).
    const nameInput = container.querySelector('input.dh-input') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(nameInput, 'Hardened List Renamed');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
      nameInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // 1. Sample-based container repair must pass purpose='repair' in DETECT_LIST_SCOPE.
    await act(async () => {
      getButton('Repair container').click();
    });
    const startCall = mockChrome.runtime.sendMessage.mock.calls.find(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    )![0] as { context: Record<string, unknown> };
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: startCall.context,
            preview: {
              selectionRefId: 'ref_h1',
              selector: 'article.job-card',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'article',
              textPreview: 'Dev',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 92 }, frameId: 0, documentId: 'doc-92' },
        ),
      );
    });
    await flushPromises();
    expect(detectPayloads[0]?.purpose).toBe('repair');

    // 2. Confirm container with identical rule & failing validation -> Save MUST be blocked!
    revalMode = 'fail';
    await act(async () => {
      getButton('Confirm container (1)').click();
    });
    await flushPromises();
    expect(getButton('Save changes').disabled).toBe(true);

    // 3. Valid revalidation enables Save changes.
    revalMode = 'ok';
    await act(async () => {
      getButton('Verify fields on sample').click();
    });
    await flushPromises();
    expect(getButton('Save changes').disabled).toBe(false);

    // 4. Each invalid response shape (bad-scope, dup, missing, unexpected) MUST clear previous ok validations and block Save!
    for (const mode of ['bad-scope', 'dup', 'missing', 'unexpected'] as const) {
      revalMode = 'ok';
      await act(async () => {
        getButton('Verify fields on sample').click();
      });
      await flushPromises();
      expect(getButton('Save changes').disabled).toBe(false);

      revalMode = mode;
      await act(async () => {
        getButton('Verify fields on sample').click();
      });
      await flushPromises();
      expect(getButton('Save changes').disabled).toBe(true);
    }

    // 5. Metadata-only edit works even when page permission is denied (no container repair).
    contextStatus = 'permission-denied';
    await act(async () => {
      getButton('Close').click();
    });
    await act(async () => {
      getButton('Discard changes').click();
    });
    await flushPromises();
    const editBtn = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Edit',
    )!;
    act(() => {
      editBtn.click();
    });
    const metaInput = container.querySelector('input.dh-input') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(metaInput, 'Offline Rename');
      metaInput.dispatchEvent(new Event('input', { bubbles: true }));
      metaInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(getButton('Save changes').disabled).toBe(false);
  });

  it('sends purpose=manual in manual List flow (detect -> step -> confirm -> field pick -> extract) and clears prior ok validation when field repair IPC rejects', async () => {
    const manualSnap = {
      scopeSessionId: 'lscope_man_reg_1',
      parentSelector: 'ol.catalog_grid',
      parentTag: 'ol',
      itemTag: 'article',
      sampleCandidateId: 'lc_mr1',
      candidates: [
        {
          candidateId: 'lc_mr1',
          index: 0,
          tagName: 'article',
          textPreview: 'Book 1',
          matchStatus: 'matched',
          included: true,
          score: 1,
        },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: true,
      canStepDown: false,
      warnings: [],
      purpose: 'manual',
    };

    const listTpl = {
      id: 'ltpl_rej_1',
      schemaVersion: 1,
      revision: 1,
      name: 'Reject Check Template',
      normalizedKey: 'list|https://example.com|/catalog|reject check template',
      mode: 'list',
      siteRule: { origin: 'https://example.com', pathPrefix: '/catalog' },
      listContainer: {
        selector: 'ol.catalog_grid',
        strategy: 'class',
        itemTag: 'article',
        itemStableClasses: ['product_pod'],
        sampleProfile: { tagName: 'ARTICLE', childTagCounts: [['P', 1]], maxDepth: 1, tableRow: null },
        warnings: [],
      },
      fields: [
        {
          id: 'lt-price',
          name: 'Price',
          selector: 'p.price_color',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
          positionalChecks: [],
        },
      ],
      createdAt: '2026-12-29T10:00:00.000Z',
      updatedAt: '2026-12-29T10:00:00.000Z',
    };

    let rejectResolve = false;
    let extractedManual = false;
    const detectPurposes: Array<{ purpose?: string; context?: { requestId?: string } }> = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        purpose?: string;
        scopeSessionId?: string;
        context?: { requestId?: string };
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 95,
            frameId: 0,
            documentId: 'doc-95',
            pageUrl: 'https://example.com/catalog/page-1',
            sanitizedUrl: 'https://example.com/catalog/page-1',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [listTpl] });
        }
        if (msg.type === 'LIST_DATASETS') {
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active' });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          detectPurposes.push({ purpose: msg.purpose, context: msg.context });
          return Promise.resolve({ ok: true, status: 'detected', snapshot: manualSnap });
        }
        if (msg.type === 'STEP_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: { ...manualSnap, canStepUp: false } });
        }
        if (msg.type === 'DETECT_LIST_FOR_REPAIR') {
          return Promise.resolve({
            ok: true,
            status: 'detected',
            snapshot: { ...manualSnap, scopeSessionId: 'lscope_rep_rej_1', purpose: 'repair' },
          });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          const scopeSessionId = msg.scopeSessionId ?? 'lscope_man_reg_1';
          return Promise.resolve({
            ok: true,
            status: 'validated',
            snapshot: {
              ...manualSnap,
              scopeSessionId,
              purpose: scopeSessionId === 'lscope_rep_rej_1' ? 'repair' : 'manual',
            },
          });
        }
        if (msg.type === 'BUILD_LIST_CONTAINER_RULE') {
          return Promise.resolve({ ok: true, rule: listTpl.listContainer });
        }
        if (msg.type === 'REVALIDATE_LIST_TEMPLATE_FIELDS') {
          return Promise.resolve({
            ok: true,
            status: 'validated',
            scopeSessionId: 'lscope_rep_rej_1',
            results: [
              {
                fieldId: 'lt-price',
                status: 'ok',
                matchCount: 1,
                textPreview: '19.99',
                linkUrl: null,
                imageUrl: null,
                warnings: [],
              },
            ],
          });
        }
        if (msg.type === 'RESOLVE_LIST_FIELD') {
          if (rejectResolve) {
            return Promise.reject(new Error('ipc-disconnected'));
          }
          return Promise.resolve({
            ok: true,
            status: 'selected',
            selector: 'p.price_color',
            strategy: 'class',
            tagName: 'p',
            textPreview: '19.99',
            linkUrl: null,
            imageUrl: null,
            warnings: [],
            positionalChecks: [],
          });
        }
        if (msg.type === 'EXTRACT_LIST_ROWS') {
          extractedManual = true;
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            snapshot: {
              scopeSessionId: 'lscope_man_reg_1',
              pageTitle: 'Catalog',
              sanitizedUrl: 'https://example.com/catalog/page-1',
              fields: [{ id: 'f1', name: 'Field 1', extractionType: 'visible-text', dataType: 'text' }],
              rows: [
                {
                  rowId: 'lc_mr1',
                  index: 0,
                  status: 'ok',
                  cells: [
                    {
                      fieldId: 'f1',
                      name: 'Field 1',
                      extractionType: 'visible-text',
                      dataType: 'text',
                      status: 'ok',
                      matchCount: 1,
                      value: '19.99',
                      rawValue: null,
                      warnings: [],
                    },
                  ],
                },
              ],
              confirmedCount: 1,
              extractedRowCount: 1,
              skippedRowCount: 0,
              missingCellCount: 0,
              errorCellCount: 0,
              totalChars: 5,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              truncated: false,
              warnings: [],
              extractedAt: '2026-12-29T10:05:00.000Z',
            },
          });
        }
        if (msg.type === 'CLEAR_LIST_OVERLAY') {
          return Promise.resolve({ ok: true, status: 'cleared' });
        }
        return Promise.resolve({ ok: false, status: 'error' });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    // 1. Manual List flow: detect MUST send purpose='manual', and step -> confirm -> pick -> extract succeeds.
    await act(async () => {
      getButton('List').click();
    });
    await act(async () => {
      getButton('Pick sample item').click();
    });
    const manStart = mockChrome.runtime.sendMessage.mock.calls.find(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    )![0] as { context: Record<string, unknown> };
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: manStart.context,
            preview: {
              selectionRefId: 'ref_mr1',
              selector: 'p.price_color',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'p',
              textPreview: '19.99',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 95 }, frameId: 0, documentId: 'doc-95' },
        ),
      );
    });
    await flushPromises();
    expect(detectPurposes[0]?.purpose).toBe('manual');

    await act(async () => {
      getButton('Parent level ↑').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (1)').click();
    });
    await flushPromises();
    act(() => {
      getButton('Add field').click();
    });
    await act(async () => {
      getButton('Pick element').click();
    });
    const fieldStart = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    )[1]![0] as { context: Record<string, unknown> };
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: fieldStart.context,
            preview: {
              selectionRefId: 'ref_mf1',
              selector: 'p.price_color',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'p',
              textPreview: '19.99',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 95 }, frameId: 0, documentId: 'doc-95' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    expect(extractedManual).toBe(true);

    // 2. Template field repair IPC rejection clears previous ok validation and blocks Save changes.
    await act(async () => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });
    // Make draft dirty so Save changes is enabled once all fields pass sample validation.
    const editNameInput = container.querySelector(
      'section[aria-labelledby="dh-list-template-edit-heading"] input.dh-input',
    ) as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(editNameInput, 'Reject Check Template v2');
      editNameInput.dispatchEvent(new Event('input', { bubbles: true }));
      editNameInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      getButton('Detect current container').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm container (1)').click();
    });
    await flushPromises();
    expect(getButton('Save changes').disabled).toBe(false);

    rejectResolve = true;
    await act(async () => {
      getButton('Repair selector').click();
    });
    const repFieldStart = mockChrome.runtime.sendMessage.mock.calls.filter(
      (c) => (c[0] as { type: string }).type === 'START_SELECTION',
    )[2]![0] as { context: Record<string, unknown> };
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: repFieldStart.context,
            preview: {
              selectionRefId: 'ref_rf1',
              selector: 'p.price_color',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'p',
              textPreview: '19.99',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 95 }, frameId: 0, documentId: 'doc-95' },
        ),
      );
    });
    await flushPromises();
    expect(getButton('Save changes').disabled).toBe(true);
    // Also confirm manual flow sent no repair purpose.
    expect(detectPurposes).toHaveLength(1);
    expect(detectPurposes[0]?.purpose).toBe('manual');
  });

  it('cancels active Fields manual picker via side-panel Escape without discarding field drafts', async () => {
    const startCalls: Array<{ type: string; context: Record<string, unknown> }> = [];
    const cancelCalls: Array<{ type: string; context: Record<string, unknown> }> = [];

    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string; requestId?: string; sessionGen?: number; context?: Record<string, unknown> }) => {
      if (msg.type === 'GET_ACTIVE_CONTEXT') {
        return Promise.resolve({
          status: 'ready',
          tabId: 101,
          frameId: 0,
          documentId: 'doc-101',
          pageUrl: 'https://example.com/fields',
          sanitizedUrl: 'https://example.com/fields',
          origin: 'https://example.com',
          requestId: msg.requestId,
          sessionGen: msg.sessionGen,
        });
      }
      if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
      if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [] });
      if (msg.type === 'START_SELECTION') {
        startCalls.push(msg as { type: string; context: Record<string, unknown> });
        return Promise.resolve({ ok: true, status: 'active', context: msg.context });
      }
      if (msg.type === 'CANCEL_SELECTION') {
        cancelCalls.push(msg as { type: string; context: Record<string, unknown> });
        return Promise.resolve({ ok: true, status: 'cancelled', context: msg.context });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('Fields').click();
    });
    act(() => {
      getButton('Add field').click();
    });
    const nameInput = container.querySelector('section[aria-labelledby="dh-fields-heading"] input.dh-input') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, 'Price Field');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton('Pick element').click();
    });
    await flushPromises();
    expect(startCalls).toHaveLength(1);
    expect(cancelCalls).toHaveLength(0);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flushPromises();

    expect(cancelCalls).toHaveLength(1);
    expect(cancelCalls[0]?.context.requestId).toBe(startCalls[0]?.context.requestId);
    expect(container.textContent).toContain('Selection cancelled.');
    expect((container.querySelector('section[aria-labelledby="dh-fields-heading"] input.dh-input') as HTMLInputElement).value).toBe('Price Field');
  });

  it('cancels pending/active List sample and list-field pickers via Escape while preserving confirmed scope', async () => {
    const startCalls: Array<{ type: string; context: Record<string, unknown> }> = [];
    const cancelCalls: Array<{ type: string; context: Record<string, unknown> }> = [];
    let resolvePendingStart: ((value: unknown) => void) | null = null;
    let startCount = 0;
    const listSnapshot = {
      scopeSessionId: 'scope_esc_1',
      parentSelector: 'ul.items',
      parentTag: 'ul',
      itemTag: 'li',
      sampleCandidateId: 'cand_1',
      candidates: [
        { candidateId: 'cand_1', index: 0, tagName: 'li', textPreview: 'Item 1', matchStatus: 'matched', included: true, score: 1 },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
    };

    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string; requestId?: string; sessionGen?: number; context?: Record<string, unknown> }) => {
      if (msg.type === 'GET_ACTIVE_CONTEXT') {
        return Promise.resolve({
          status: 'ready',
          tabId: 102,
          frameId: 0,
          documentId: 'doc-102',
          pageUrl: 'https://example.com/list',
          sanitizedUrl: 'https://example.com/list',
          origin: 'https://example.com',
          requestId: msg.requestId,
          sessionGen: msg.sessionGen,
        });
      }
      if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
      if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [] });
      if (msg.type === 'START_SELECTION') {
        startCount += 1;
        startCalls.push(msg as { type: string; context: Record<string, unknown> });
        if (startCount === 1) {
          return new Promise((resolve) => {
            resolvePendingStart = resolve;
          });
        }
        return Promise.resolve({ ok: true, status: 'active', context: msg.context });
      }
      if (msg.type === 'CANCEL_SELECTION') {
        cancelCalls.push(msg as { type: string; context: Record<string, unknown> });
        return Promise.resolve({ ok: true, status: 'cancelled', context: msg.context });
      }
      if (msg.type === 'DETECT_LIST_SCOPE') {
        return Promise.resolve({
          ok: true,
          status: 'detected',
          snapshot: listSnapshot,
        });
      }
      if (msg.type === 'UPDATE_LIST_OVERLAY') {
        return Promise.resolve({ ok: true, status: 'updated', snapshot: listSnapshot });
      }
      if (msg.type === 'REVALIDATE_LIST_SCOPE') {
        return Promise.resolve({ ok: true, status: 'validated', snapshot: listSnapshot });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('List').click();
    });

    // 1. Escape while START_SELECTION for list-sample is still pending.
    await act(async () => {
      getButton('Pick sample item').click();
    });
    expect(startCalls).toHaveLength(1);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flushPromises();
    expect(cancelCalls).toHaveLength(1);
    expect(cancelCalls[0]?.context.requestId).toBe(startCalls[0]?.context.requestId);

    // Late resolution of the cancelled START_SELECTION triggers cleanup cancel and stays inactive.
    await act(async () => {
      resolvePendingStart?.({ ok: true, status: 'active', context: startCalls[0]?.context });
    });
    await flushPromises();
    expect(cancelCalls.length).toBeGreaterThanOrEqual(2);

    // 2. Start list-sample again, detect, confirm scope, add field, pick list-field, press Escape.
    await act(async () => {
      getButton('Pick sample item').click();
    });
    await flushPromises();
    const secondStart = startCalls[1]!;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: secondStart.context,
            preview: {
              selectionRefId: 'ref_sample_esc',
              selector: 'li.item',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'li',
              textPreview: 'Item 1',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 102 }, frameId: 0, documentId: 'doc-102' },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (1)').click();
    });
    await flushPromises();
    expect(container.textContent).toMatch(/Confirmed 1 visible record/);

    act(() => {
      getButton('Add field').click();
    });
    await act(async () => {
      getButton('Pick element').click();
    });
    await flushPromises();
    const fieldStart = startCalls[2]!;
    const cancelsBeforeFieldEsc = cancelCalls.length;

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flushPromises();

    expect(cancelCalls).toHaveLength(cancelsBeforeFieldEsc + 1);
    expect(cancelCalls.at(-1)?.context.requestId).toBe(fieldStart.context.requestId);
    // Confirmed scope must stay intact after cancelling the field picker.
    expect(container.textContent).toMatch(/Confirmed 1 visible record/);
  });

  it('cancels shared template-repair picker via side-panel Escape without discarding unsaved draft', async () => {
    const startCalls: Array<{ type: string; context: Record<string, unknown> }> = [];
    const cancelCalls: Array<{ type: string; context: Record<string, unknown> }> = [];
    const savedTpl = {
      id: 'tpl_esc_repair',
      schemaVersion: 1,
      revision: 1,
      name: 'Original Template',
      normalizedKey: 'https://example.com||original template',
      mode: 'fields',
      siteRule: { origin: 'https://example.com' },
      fields: [
        {
          id: 'f_esc_1',
          name: 'Title',
          selector: 'h1.title',
          selectorStrategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
        },
      ],
      createdAt: '2026-12-30T07:00:00.000Z',
      updatedAt: '2026-12-30T07:00:00.000Z',
    };

    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string; requestId?: string; sessionGen?: number; context?: Record<string, unknown> }) => {
      if (msg.type === 'GET_ACTIVE_CONTEXT') {
        return Promise.resolve({
          status: 'ready',
          tabId: 103,
          frameId: 0,
          documentId: 'doc-103',
          pageUrl: 'https://example.com/detail',
          sanitizedUrl: 'https://example.com/detail',
          origin: 'https://example.com',
          requestId: msg.requestId,
          sessionGen: msg.sessionGen,
        });
      }
      if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
      if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [savedTpl] });
      if (msg.type === 'START_SELECTION') {
        startCalls.push(msg as { type: string; context: Record<string, unknown> });
        return Promise.resolve({ ok: true, status: 'active', context: msg.context });
      }
      if (msg.type === 'CANCEL_SELECTION') {
        cancelCalls.push(msg as { type: string; context: Record<string, unknown> });
        return Promise.resolve({ ok: true, status: 'cancelled', context: msg.context });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });
    const draftNameInput = container.querySelector('section[aria-labelledby="dh-template-edit-heading"] input.dh-input') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(draftNameInput, 'Unsaved Draft Name');
      draftNameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton('Repair selector').click();
    });
    await flushPromises();
    expect(startCalls).toHaveLength(1);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await flushPromises();

    expect(cancelCalls).toHaveLength(1);
    expect(cancelCalls[0]?.context.requestId).toBe(startCalls[0]?.context.requestId);
    // Unsaved draft edit must remain untouched.
    expect((container.querySelector('section[aria-labelledby="dh-template-edit-heading"] input.dh-input') as HTMLInputElement).value).toBe('Unsaved Draft Name');
  });

  it('resolves advanced CSS selectors on a fresh page, preserves old refs on failure, swaps/releases on success, and releases stale late refs', async () => {
    const releasedRefs: string[] = [];
    const resolveCalls: Array<{ selector: string; bindRef?: boolean; requestId: string }> = [];
    const extractCalls: Array<Record<string, unknown>> = [];
    let deferredResolve:
      | {
          resolve: (val: unknown) => void;
          selector: string;
        }
      | null = null;
    let resolveMode: 'unique-1' | 'ambiguous' | 'unique-2' | 'deferred' = 'unique-1';

    mockChrome.runtime.sendMessage.mockImplementation((raw: unknown) => {
      const msg = raw as { type: string; requestId?: string; sessionGen?: number; selector?: string; bindRef?: boolean; selectionRefId?: string; context?: Record<string, unknown>; fields?: Array<Record<string, unknown>> };
      if (msg.type === 'GET_ACTIVE_CONTEXT') {
        return Promise.resolve({
          status: 'ready',
          tabId: 110,
          frameId: 0,
          documentId: 'doc-110',
          pageUrl: 'https://example.com/item',
          sanitizedUrl: 'https://example.com/item',
          origin: 'https://example.com',
          requestId: msg.requestId,
          sessionGen: msg.sessionGen,
        });
      }
      if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
      if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [] });
      if (msg.type === 'RELEASE_SELECTION_REF') {
        if (msg.selectionRefId) releasedRefs.push(msg.selectionRefId);
        return Promise.resolve({ ok: true });
      }
      if (msg.type === 'RESOLVE_ADVANCED_SELECTOR') {
        resolveCalls.push({
          selector: msg.selector ?? '',
          bindRef: msg.bindRef,
          requestId: String((msg as { context?: { requestId?: string } }).context?.requestId ?? ''),
        });
        if (resolveMode === 'deferred') {
          return new Promise((resolve) => {
            deferredResolve = { resolve, selector: msg.selector ?? '' };
          });
        }
        if (resolveMode === 'ambiguous') {
          return Promise.resolve({
            ok: false,
            status: 'ambiguous',
            selector: msg.selector ?? '',
            matchCount: 3,
            warnings: ['multiple-matches'],
          });
        }
        const refId = resolveMode === 'unique-1' ? 'ref-adv-1' : 'ref-adv-2';
        return Promise.resolve({
          ok: true,
          status: 'unique',
          selector: msg.selector ?? '',
          matchCount: 1,
          warnings: [],
          preview: {
            selectionRefId: refId,
            selector: msg.selector ?? '',
            strategy: 'id',
            status: 'unique',
            matchCount: 1,
            matchesTarget: true,
            tagName: 'h1',
            textPreview: resolveMode === 'unique-1' ? 'Alpha Title' : 'Beta Title',
            linkUrl: null,
            imageUrl: null,
            warnings: [],
          },
        });
      }
      if (msg.type === 'EXTRACT_FIELDS') {
        extractCalls.push(msg as Record<string, unknown>);
        return Promise.resolve({
          ok: true,
          status: 'extracted',
          context: msg.context,
          snapshot: {
            pageTitle: 'Item Page',
            sanitizedUrl: 'https://example.com/item',
            extractedAt: '2026-12-30T12:00:00.000Z',
            totalChars: 11,
            maxTotalChars: 100000,
            maxFieldChars: 20000,
            maxFields: 25,
            warnings: [],
            fields: [
              {
                fieldId: String(msg.fields?.[0]?.id ?? 'f1'),
                name: 'Field 1',
                selector: String(msg.fields?.[0]?.selector ?? '#title'),
                extractionType: 'visible-text',
                dataType: 'text',
                status: 'ok',
                value: 'Alpha Title',
                rawValue: null,
                matchCount: 1,
                warnings: [],
              },
            ],
          },
        });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    // Switch to Fields mode (starts with 1 default field) without any mouse pick.
    act(() => {
      getButton('Fields').click();
    });
    await flushPromises();

    // Expand Advanced CSS selector and apply #title.
    act(() => {
      getButton('Advanced CSS selector').click();
    });
    const setAdvInput = (val: string) => {
      const input = container.querySelector('.dh-advanced-selector input') as HTMLInputElement;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, val);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    setAdvInput('#title');
    await act(async () => {
      getButton('Test & apply').click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await flushPromises();
    expect(resolveCalls[0]).toMatchObject({ selector: '#title', bindRef: true });
    expect(container.textContent).toContain('Alpha Title');

    // Extract preview uses bound ref (requireElementIdentity preserved on background).
    expect(container.textContent).toContain('Selector resolved uniquely and applied.');
    expect(getButton('Test & apply').textContent).toBe('Test & apply');
    expect(getButton('Extract preview').disabled).toBe(false);
    await act(async () => {
      getButton('Extract preview').click();
      await Promise.resolve();
      await Promise.resolve();
    });
    await flushPromises();
    expect(extractCalls).toHaveLength(1);
    expect((extractCalls[0]?.fields as Array<{ selectionRefId?: string }>)[0]?.selectionRefId).toBe('ref-adv-1');

    // Ambiguous attempt keeps ref-adv-1 intact and does not release it.
    resolveMode = 'ambiguous';
    setAdvInput('.multi');
    await act(async () => {
      getButton('Test & apply').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('3 elements matched');
    expect(container.textContent).toContain('Alpha Title');
    expect(releasedRefs).toEqual([]);

    // Successful replacement swaps to ref-adv-2 and releases ref-adv-1 strictly after swap.
    resolveMode = 'unique-2';
    setAdvInput('#title-v2');
    await act(async () => {
      getButton('Test & apply').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Beta Title');
    expect(container.textContent).toContain('Fields changed');
    expect(releasedRefs).toEqual(['ref-adv-1']);

    // While advanced resolve is in flight, conflicting actions (Remove, Pick, Extract) are disabled.
    resolveMode = 'deferred';
    setAdvInput('#late');
    await act(async () => {
      getButton('Test & apply').click();
    });
    expect(getButton('Remove').disabled).toBe(true);
    expect(getButton('Extract preview').disabled).toBe(true);

    // Context change mid-flight invalidates the op; when the late response arrives with a bound ref,
    // App immediately releases that discarded ref without applying it.
    await act(async () => {
      activatedListeners.forEach((cb) => cb());
    });
    await flushPromises();
    await act(async () => {
      deferredResolve!.resolve({
        ok: true,
        status: 'unique',
        selector: '#late',
        matchCount: 1,
        warnings: [],
        preview: {
          selectionRefId: 'ref-adv-stale',
          selector: '#late',
          strategy: 'id',
          status: 'unique',
          matchCount: 1,
          matchesTarget: true,
          tagName: 'h1',
          textPreview: 'Late Superseded Value',
          linkUrl: null,
          imageUrl: null,
          warnings: [],
        },
      });
    });
    await flushPromises();
    expect(releasedRefs).toContain('ref-adv-stale');
    expect(container.textContent).not.toContain('Late Superseded Value');
    expect(container.textContent).toContain('Beta Title');
  });

  it('requires live validation (bindRef:false) for changed Fields template selectors while preserving offline metadata-only edits', async () => {
    const savedTpl = {
      id: 'tpl-adv-edit',
      schemaVersion: 1 as const,
      revision: 1,
      name: 'Job Detail',
      normalizedKey: 'https://example.com/jobs::job detail',
      mode: 'fields' as const,
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      fields: [
        {
          id: 'f-title',
          name: 'Title',
          selector: '#old-title',
          selectorStrategy: 'id' as const,
          extractionType: 'visible-text' as const,
          dataType: 'text' as const,
          warnings: [],
        },
      ],
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    };

    let pageUrl = 'chrome://settings';
    let contextStatus: 'ready' | 'unsupported-page' = 'unsupported-page';
    const resolveCalls: Array<{ selector: string; bindRef?: boolean }> = [];
    const updateCalls: Array<Record<string, unknown>> = [];
    let testStatus: 'unique' | 'missing' = 'missing';

    mockChrome.runtime.sendMessage.mockImplementation((raw: unknown) => {
      const msg = raw as { type: string; requestId?: string; sessionGen?: number; selector?: string; bindRef?: boolean; payload?: Record<string, unknown> };
      if (msg.type === 'GET_ACTIVE_CONTEXT') {
        return Promise.resolve({
          status: contextStatus,
          tabId: contextStatus === 'ready' ? 111 : null,
          frameId: 0,
          documentId: contextStatus === 'ready' ? 'doc-111' : undefined,
          pageUrl: contextStatus === 'ready' ? pageUrl : null,
          sanitizedUrl: contextStatus === 'ready' ? pageUrl : null,
          origin: contextStatus === 'ready' ? 'https://example.com' : null,
          requestId: msg.requestId,
          sessionGen: msg.sessionGen,
        });
      }
      if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
      if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [savedTpl] });
      if (msg.type === 'RESOLVE_ADVANCED_SELECTOR') {
        resolveCalls.push({ selector: msg.selector ?? '', bindRef: msg.bindRef });
        if (testStatus === 'missing') {
          return Promise.resolve({
            ok: false,
            status: 'missing',
            selector: msg.selector ?? '',
            matchCount: 0,
            warnings: ['no-match'],
          });
        }
        return Promise.resolve({
          ok: true,
          status: 'unique',
          selector: msg.selector ?? '',
          matchCount: 1,
          warnings: [],
          preview: {
            selector: msg.selector ?? '',
            strategy: 'id',
            status: 'unique',
            matchCount: 1,
            matchesTarget: true,
            tagName: 'h1',
            textPreview: 'New Title',
            linkUrl: null,
            imageUrl: null,
            warnings: [],
          },
        });
      }
      if (msg.type === 'UPDATE_TEMPLATE') {
        updateCalls.push(msg.payload ?? {});
        return Promise.resolve({
          ok: true,
          status: 'saved',
          template: {
            ...savedTpl,
            revision: 2,
            name: String(msg.payload?.name ?? savedTpl.name),
            fields: msg.payload?.fields ?? savedTpl.fields,
          },
        });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    // Offline metadata-only rename on unsupported page must remain savable without selector testing.
    act(() => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });
    const nameInput = container.querySelector('section[aria-labelledby="dh-template-edit-heading"] input.dh-input') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameInput, 'Job Detail Renamed');
      nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(getButton('Save changes').disabled).toBe(false);
    await act(async () => {
      getButton('Save changes').click();
    });
    await flushPromises();
    expect(updateCalls).toHaveLength(1);
    expect(resolveCalls).toHaveLength(0);

    // Switch to compatible authorized page and edit selector -> save blocked until Test selector passes.
    contextStatus = 'ready';
    pageUrl = 'https://example.com/jobs/123';
    await act(async () => {
      getButton('Refresh context').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });
    const selInput = container.querySelector('input[aria-label="CSS selector"]') as HTMLInputElement;
    const setSel = (val: string) => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(selInput, val);
        selInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    setSel('#new-title');
    expect(getButton('Save changes').disabled).toBe(true);
    expect(container.textContent).toContain('Test changed selectors');

    // Failed test keeps save blocked.
    testStatus = 'missing';
    await act(async () => {
      getButton('Test selector').click();
    });
    await flushPromises();
    expect(resolveCalls[0]).toEqual({ selector: '#new-title', bindRef: false });
    expect(getButton('Save changes').disabled).toBe(true);
    expect(container.textContent).toContain('No element matched');

    // Passing test unblocks save.
    testStatus = 'unique';
    await act(async () => {
      getButton('Test selector').click();
    });
    await flushPromises();
    expect(getButton('Save changes').disabled).toBe(false);

    // Editing selector again invalidates validation and re-blocks save.
    setSel('#new-title-2');
    expect(getButton('Save changes').disabled).toBe(true);

    // Reverting to the original persisted selector matches baseline (no changes -> disabled because unchanged).
    setSel('#old-title');
    expect(container.textContent).not.toContain('Test changed selectors');
  });

  it('invalidates pending advanced-selector ops on Fields->Text->Fields and A->B->A tab switches and keeps newer op lock scoped to opId', async () => {
    const releasedRefs: string[] = [];
    const deferreds: Array<{ selector: string; resolve: (val: unknown) => void }> = [];

    mockChrome.runtime.sendMessage.mockImplementation((raw: unknown) => {
      const msg = raw as {
        type: string;
        requestId?: string;
        sessionGen?: number;
        selector?: string;
        selectionRefId?: string;
      };
      if (msg.type === 'GET_ACTIVE_CONTEXT') {
        return Promise.resolve({
          status: 'ready',
          tabId: 120,
          frameId: 0,
          documentId: 'doc-120',
          pageUrl: 'https://example.com/item',
          sanitizedUrl: 'https://example.com/item',
          origin: 'https://example.com',
          requestId: msg.requestId,
          sessionGen: msg.sessionGen,
        });
      }
      if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
      if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [] });
      if (msg.type === 'RELEASE_SELECTION_REF') {
        if (msg.selectionRefId) releasedRefs.push(msg.selectionRefId);
        return Promise.resolve({ ok: true });
      }
      if (msg.type === 'RESOLVE_ADVANCED_SELECTOR') {
        return new Promise((resolve) => {
          deferreds.push({ selector: msg.selector ?? '', resolve });
        });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('Fields').click();
    });
    await flushPromises();
    act(() => {
      getButton('Advanced CSS selector').click();
    });

    const setAdvInput = (val: string) => {
      const input = container.querySelector('.dh-advanced-selector input') as HTMLInputElement;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, val);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    // 1. Start op1 on field, leave Fields -> Text -> Fields, start op2 on same field.
    setAdvInput('#op1');
    await act(async () => {
      getButton('Test & apply').click();
    });
    expect(deferreds).toHaveLength(1);

    await act(async () => {
      getButton('Text').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Fields').click();
    });
    await flushPromises();

    // After leaving Fields, op2 must be startable on the same field.
    act(() => {
      getButton('Advanced CSS selector').click();
    });
    setAdvInput('#op2');
    expect(getButton('Test & apply').disabled).toBe(false);
    await act(async () => {
      getButton('Test & apply').click();
    });
    expect(deferreds).toHaveLength(2);
    expect(getButton('Remove').disabled).toBe(true);

    // Resolving op1 MUST release op1's ref, MUST NOT apply op1, and MUST NOT unlock op2!
    await act(async () => {
      deferreds[0]!.resolve({
        ok: true,
        status: 'unique',
        selector: '#op1',
        matchCount: 1,
        warnings: [],
        preview: {
          selectionRefId: 'ref-op1-discarded',
          selector: '#op1',
          strategy: 'id',
          status: 'unique',
          matchCount: 1,
          matchesTarget: true,
          tagName: 'h1',
          textPreview: 'Op1 Value',
          linkUrl: null,
          imageUrl: null,
          warnings: [],
        },
      });
    });
    await flushPromises();
    expect(releasedRefs).toContain('ref-op1-discarded');
    expect(container.textContent).not.toContain('Op1 Value');
    expect(getButton('Remove').disabled).toBe(true);

    // Resolving op2 applies op2 cleanly and unlocks controls.
    await act(async () => {
      deferreds[1]!.resolve({
        ok: true,
        status: 'unique',
        selector: '#op2',
        matchCount: 1,
        warnings: [],
        preview: {
          selectionRefId: 'ref-op2-active',
          selector: '#op2',
          strategy: 'id',
          status: 'unique',
          matchCount: 1,
          matchesTarget: true,
          tagName: 'h1',
          textPreview: 'Op2 Value',
          linkUrl: null,
          imageUrl: null,
          warnings: [],
        },
      });
    });
    await flushPromises();
    expect(container.textContent).toContain('Op2 Value');
    expect(getButton('Remove').disabled).toBe(false);

    // 2. Start op3, switch tab Extract -> Datasets -> Extract, resolve op3 -> discarded & released.
    setAdvInput('#op3');
    await act(async () => {
      getButton('Test & apply').click();
    });
    expect(deferreds).toHaveLength(3);
    await act(async () => {
      getButton('Datasets').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Extract').click();
    });
    await flushPromises();
    await act(async () => {
      deferreds[2]!.resolve({
        ok: true,
        status: 'unique',
        selector: '#op3',
        matchCount: 1,
        warnings: [],
        preview: {
          selectionRefId: 'ref-op3-discarded',
          selector: '#op3',
          strategy: 'id',
          status: 'unique',
          matchCount: 1,
          matchesTarget: true,
          tagName: 'h1',
          textPreview: 'Op3 Value',
          linkUrl: null,
          imageUrl: null,
          warnings: [],
        },
      });
    });
    await flushPromises();
    expect(releasedRefs).toContain('ref-op3-discarded');
    expect(container.textContent).not.toContain('Op3 Value');

    // 3. Contradictory response at UI boundary is rejected and releases leaked ref.
    setAdvInput('#bad');
    await act(async () => {
      getButton('Test & apply').click();
    });
    expect(deferreds).toHaveLength(4);
    await act(async () => {
      deferreds[3]!.resolve({
        ok: true,
        status: 'unique',
        selector: '#bad',
        matchCount: 2,
        warnings: [],
        preview: {
          selectionRefId: 'ref-contradictory',
          selector: '#bad',
          strategy: 'id',
          status: 'unique',
          matchCount: 1,
          matchesTarget: true,
          tagName: 'h1',
          textPreview: 'Contradictory',
          linkUrl: null,
          imageUrl: null,
          warnings: [],
        },
      });
    });
    await flushPromises();
    expect(releasedRefs).toContain('ref-contradictory');
    expect(container.textContent).not.toContain('Contradictory');
    expect(container.textContent).toContain('Op2 Value');
  });

  it('binds Fields template selector validation to pathPrefix, guards in-flight pathPrefix changes and opId lock, and rejects leaked refs', async () => {
    const savedTpl = {
      id: 'tpl-scope-bind',
      schemaVersion: 1 as const,
      revision: 1,
      name: 'Scoped Job',
      normalizedKey: 'https://example.com/jobs::scoped job',
      mode: 'fields' as const,
      siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
      fields: [
        {
          id: 'f-title',
          name: 'Title',
          selector: '#old-title',
          selectorStrategy: 'id' as const,
          extractionType: 'visible-text' as const,
          dataType: 'text' as const,
          warnings: [],
        },
      ],
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    };

    const releasedRefs: string[] = [];
    const deferreds: Array<{ selector: string; resolve: (val: unknown) => void }> = [];

    mockChrome.runtime.sendMessage.mockImplementation((raw: unknown) => {
      const msg = raw as {
        type: string;
        requestId?: string;
        sessionGen?: number;
        selector?: string;
        selectionRefId?: string;
      };
      if (msg.type === 'GET_ACTIVE_CONTEXT') {
        return Promise.resolve({
          status: 'ready',
          tabId: 121,
          frameId: 0,
          documentId: 'doc-121',
          pageUrl: 'https://example.com/jobs/1',
          sanitizedUrl: 'https://example.com/jobs/1',
          origin: 'https://example.com',
          requestId: msg.requestId,
          sessionGen: msg.sessionGen,
        });
      }
      if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
      if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [savedTpl] });
      if (msg.type === 'RELEASE_SELECTION_REF') {
        if (msg.selectionRefId) releasedRefs.push(msg.selectionRefId);
        return Promise.resolve({ ok: true });
      }
      if (msg.type === 'RESOLVE_ADVANCED_SELECTOR') {
        return new Promise((resolve) => {
          deferreds.push({ selector: msg.selector ?? '', resolve });
        });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    act(() => {
      getButton('Templates').click();
    });
    await flushPromises();
    act(() => {
      getButton('Edit').click();
    });

    const getSelInput = () =>
      container.querySelector('input[aria-label="CSS selector"]') as HTMLInputElement;
    const getPathInput = () =>
      container.querySelector('input[placeholder="/jobs"], input[placeholder*="jobs"]') as HTMLInputElement;
    const setInputValue = (el: HTMLInputElement, val: string) => {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, val);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    // Change selector and validate under /jobs.
    setInputValue(getSelInput(), '#new-title');
    await act(async () => {
      getButton('Test selector').click();
    });
    await act(async () => {
      deferreds[0]!.resolve({
        ok: true,
        status: 'unique',
        selector: '#new-title',
        matchCount: 1,
        warnings: [],
        preview: {
          selector: '#new-title',
          strategy: 'id',
          status: 'unique',
          matchCount: 1,
          matchesTarget: true,
          tagName: 'h1',
          textPreview: 'Title',
          linkUrl: null,
          imageUrl: null,
          warnings: [],
        },
      });
    });
    await flushPromises();
    expect(getButton('Save changes').disabled).toBe(false);

    // Changing pathPrefix to another compatible scope invalidates prior validation for changed selector.
    setInputValue(getPathInput(), '/jobs/1');
    const confirmCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    act(() => {
      confirmCheckbox.click();
    });
    expect(getButton('Save changes').disabled).toBe(true);
    expect(container.textContent).toContain('Test changed selectors');

    // Start test1 on /jobs/1, change pathPrefix while in flight -> stale test1 must NOT unlock Save.
    expect(getButton('Test selector').disabled).toBe(false);
    await act(async () => {
      getButton('Test selector').click();
    });
    expect(deferreds).toHaveLength(2);
    // Unlocking via pathPrefix change while test1 is in flight must invalidate test1 and allow test2 on same field.
    setInputValue(getPathInput(), '/jobs');
    expect(getButton('Test selector').disabled).toBe(false);

    // Start test2 on same field while test1 is still pending.
    await act(async () => {
      getButton('Test selector').click();
    });
    expect(deferreds).toHaveLength(3);
    expect(getButton('Testing...').disabled).toBe(true);

    // Resolving test1 MUST NOT validate selector or unlock test2!
    await act(async () => {
      deferreds[1]!.resolve({
        ok: true,
        status: 'unique',
        selector: '#new-title',
        matchCount: 1,
        warnings: [],
        preview: {
          selector: '#new-title',
          strategy: 'id',
          status: 'unique',
          matchCount: 1,
          matchesTarget: true,
          tagName: 'h1',
          textPreview: 'Old Scope',
          linkUrl: null,
          imageUrl: null,
          warnings: [],
        },
      });
    });
    await flushPromises();
    expect(getButton('Testing...').disabled).toBe(true);
    expect(getButton('Save changes').disabled).toBe(true);

    // Contradictory bindRef:false response leaking selectionRefId is rejected and released.
    await act(async () => {
      deferreds[2]!.resolve({
        ok: true,
        status: 'unique',
        selector: '#new-title',
        matchCount: 1,
        warnings: [],
        preview: {
          selectionRefId: 'ref-tpl-leak',
          selector: '#new-title',
          strategy: 'id',
          status: 'unique',
          matchCount: 1,
          matchesTarget: true,
          tagName: 'h1',
          textPreview: 'Leaked Ref',
          linkUrl: null,
          imageUrl: null,
          warnings: [],
        },
      });
    });
    await flushPromises();
    expect(releasedRefs).toContain('ref-tpl-leak');
    expect(getButton('Save changes').disabled).toBe(true);
  });

  it('skips replaced rows from saveable list batches and renders localized EN/TR labels', () => {
    const draft = computeListBatchDraft({
      scopeSessionId: 'lscope-1',
      pageTitle: 'SPA',
      sanitizedUrl: 'https://example.com/jobs',
      fields: [
        { id: 'f-1', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
      ],
      rows: [
        {
          rowId: 'lc-1',
          index: 0,
          status: 'ok',
          cells: [
            {
              fieldId: 'f-1',
              name: 'Title',
              extractionType: 'visible-text',
              dataType: 'text',
              status: 'ok',
              matchCount: 1,
              value: 'Engineer',
              rawValue: null,
              warnings: [],
            },
          ],
        },
        {
          rowId: 'lc-2',
          index: 1,
          status: 'replaced',
          cells: [
            {
              fieldId: 'f-1',
              name: 'Title',
              extractionType: 'visible-text',
              dataType: 'text',
              status: 'missing',
              matchCount: 0,
              value: null,
              rawValue: null,
              warnings: ['row-replaced'],
            },
          ],
        },
      ],
      confirmedCount: 2,
      extractedRowCount: 1,
      skippedRowCount: 1,
      missingCellCount: 1,
      errorCellCount: 0,
      totalChars: 8,
      maxTotalChars: 100000,
      maxFieldChars: 10000,
      truncated: false,
      warnings: [],
      extractedAt: '2027-01-01T00:00:00.000Z',
    });
    expect(draft.saveableRows).toHaveLength(1);
    expect(draft.saveableRows[0]!.rowIndex).toBe(0);
    expect(draft.skippedStatusCount).toBe(1);
    expect(draft.skippedCount).toBe(1);
    expect(draft.isPartial).toBe(true);
  });

  it('invalidates confirmed list scope on SPA A->B->A tab URL updates, rejects stale extraction responses, and preserves failed preview state on container-mismatch', async () => {
    const baseCtx = {
      tabId: 12,
      frameId: 0,
      documentId: 'doc-spa-1',
      pageUrl: 'https://example.com/jobs',
      requestId: 'req-spa-1',
      sessionGen: 1,
    };
    const clearedContexts: unknown[] = [];
    let resolveDelayedExtract: ((val: unknown) => void) | null = null;
    let templateExtractCount = 0;

    const listTpl = {
      id: 'tpl-spa-list',
      schemaVersion: 1,
      revision: 1,
      name: 'SPA Jobs',
      normalizedKey: 'list|https://example.com||spa jobs',
      mode: 'list' as const,
      siteRule: { origin: 'https://example.com' },
      listContainer: {
        selector: 'section.jobs',
        strategy: 'class' as const,
        itemTag: 'article',
        itemStableClasses: ['job-card'],
        sampleProfile: {
          tagName: 'ARTICLE',
          childTagCounts: [['H3', 1]] as Array<[string, number]>,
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
          strategy: 'class' as const,
          extractionType: 'visible-text' as const,
          dataType: 'text' as const,
          positionalChecks: [],
          warnings: [],
        },
      ],
      createdAt: '2027-01-01T00:00:00.000Z',
      updatedAt: '2027-01-01T00:00:00.000Z',
    };

    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown; confirmAndClearOverlay?: boolean }) => {
      if (msg.type === 'GET_ACTIVE_CONTEXT') {
        return Promise.resolve({
          status: 'ready',
          tabId: baseCtx.tabId,
          frameId: 0,
          documentId: baseCtx.documentId,
          pageUrl: baseCtx.pageUrl,
          sanitizedUrl: baseCtx.pageUrl,
          origin: 'https://example.com',
          requestId: msg.requestId,
          sessionGen: msg.sessionGen,
        });
      }
      if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
      if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [listTpl] });
      if (msg.type === 'CLEAR_LIST_OVERLAY') {
        clearedContexts.push(msg.context);
        return Promise.resolve({ ok: true, status: 'cleared' });
      }
      if (msg.type === 'DETECT_LIST_WITH_TEMPLATE') {
        return Promise.resolve({
          ok: true,
          status: 'detected',
          snapshot: {
            scopeSessionId: 'lscope-spa-1',
            parentSelector: 'section.jobs',
            parentTag: 'section',
            itemTag: 'article',
            sampleCandidateId: 'lc-1',
            candidates: [
              {
                candidateId: 'lc-1',
                index: 0,
                tagName: 'article',
                textPreview: 'Job A',
                matchStatus: 'matched',
                included: true,
                score: 1,
              },
            ],
            candidateCount: 1,
            includedCount: 1,
            ambiguousCount: 0,
            hiddenSkippedCount: 0,
            scannedSiblingCount: 1,
            truncated: false,
            scanLimitReason: null,
            maxCandidates: 100,
            maxSiblingsScanned: 500,
            canStepUp: false,
            canStepDown: false,
            warnings: [],
            purpose: 'template',
            templateId: listTpl.id,
            templateRevision: listTpl.revision,
          },
        });
      }
      if (msg.type === 'REVALIDATE_LIST_SCOPE') {
        return Promise.resolve({
          ok: true,
          status: 'validated',
          snapshot: {
            scopeSessionId: 'lscope-spa-1',
            parentSelector: 'section.jobs',
            parentTag: 'section',
            itemTag: 'article',
            sampleCandidateId: 'lc-1',
            candidates: [
              {
                candidateId: 'lc-1',
                index: 0,
                tagName: 'article',
                textPreview: 'Job A',
                matchStatus: 'matched',
                included: true,
                score: 1,
              },
            ],
            candidateCount: 1,
            includedCount: 1,
            ambiguousCount: 0,
            hiddenSkippedCount: 0,
            scannedSiblingCount: 1,
            truncated: false,
            scanLimitReason: null,
            maxCandidates: 100,
            maxSiblingsScanned: 500,
            canStepUp: false,
            canStepDown: false,
            warnings: [],
            purpose: 'template',
            templateId: listTpl.id,
            templateRevision: listTpl.revision,
          },
        });
      }
      if (msg.type === 'EXTRACT_LIST_WITH_TEMPLATE') {
        templateExtractCount += 1;
        if (templateExtractCount === 1) {
          return new Promise((resolve) => {
            resolveDelayedExtract = resolve;
          });
        }
        return Promise.resolve({
          ok: false,
          status: 'container-mismatch',
          message: 'container-structure-mismatch',
        });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();

    // Switch to List mode, select & apply template, confirm scope.
    act(() => {
      getButton('List').click();
    });
    await flushPromises();
    act(() => {
      getButton('Select').click();
    });
    await flushPromises();
    act(() => {
      getButton('Detect items').click();
    });
    await flushPromises();
    act(() => {
      getButton('Confirm scope (1)').click();
    });
    await flushPromises();

    // Start extraction, then fire observed A -> B -> A SPA navigation before it resolves.
    await act(async () => {
      getButton('Extract preview').click();
    });
    expect(resolveDelayedExtract).not.toBeNull();
    act(() => {
      updatedListeners.forEach((cb) => cb(12, { url: 'https://example.com/other' }));
      updatedListeners.forEach((cb) => cb(12, { url: 'https://example.com/jobs' }));
    });
    await flushPromises();
    expect(clearedContexts.length).toBeGreaterThanOrEqual(1);
    expect(getButton('Extract preview').disabled).toBe(true);

    // Late response from pre-navigation extraction must be ignored (no preview rendered).
    await act(async () => {
      resolveDelayedExtract!({
        ok: true,
        status: 'extracted',
        snapshot: {
          scopeSessionId: 'lscope-spa-1',
          pageTitle: 'Old SPA Page',
          sanitizedUrl: 'https://example.com/jobs',
          fields: [
            { id: 'f-title', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
          ],
          rows: [
            {
              rowId: 'lc-1',
              index: 0,
              status: 'ok',
              cells: [
                {
                  fieldId: 'f-title',
                  name: 'Title',
                  extractionType: 'visible-text',
                  dataType: 'text',
                  status: 'ok',
                  matchCount: 1,
                  value: 'Stale Pre-Nav Job',
                  rawValue: null,
                  warnings: [],
                },
              ],
            },
          ],
          confirmedCount: 1,
          extractedRowCount: 1,
          skippedRowCount: 0,
          missingCellCount: 0,
          errorCellCount: 0,
          totalChars: 17,
          maxTotalChars: 100000,
          maxFieldChars: 10000,
          truncated: false,
          warnings: [],
          extractedAt: '2027-01-01T00:00:00.000Z',
          template: {
            templateId: listTpl.id,
            templateRevision: listTpl.revision,
            templateName: listTpl.name,
          },
        },
      });
    });
    await flushPromises();
    expect(container.textContent).not.toContain('Stale Pre-Nav Job');

    // Refresh context, re-detect, confirm, then return container-mismatch -> must invalidate scope and show error.
    await act(async () => {
      getButton('Refresh context').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Detect items').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (1)').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();

    expect(container.textContent).toContain('list container changed');
    expect(getButton('Extract preview').disabled).toBe(true);
    expect(container.querySelector('section[aria-labelledby="dh-list-preview-heading"]')).toBeNull();
  });

  it('disables Confirm scope and displays EN/TR guidance when the original sample is excluded in manual List mode (LST-05)', async () => {
    const manualSnapshot = {
      scopeSessionId: 'lscope-sample-guard',
      parentSelector: 'section.jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc-sample',
      candidates: [
        {
          candidateId: 'lc-sample',
          index: 0,
          tagName: 'article',
          textPreview: 'Alpha',
          matchStatus: 'matched' as const,
          included: true,
          score: 1,
        },
        {
          candidateId: 'lc-other',
          index: 1,
          tagName: 'article',
          textPreview: 'Beta',
          matchStatus: 'matched' as const,
          included: true,
          score: 1,
        },
      ],
      candidateCount: 2,
      includedCount: 2,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 2,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
      purpose: 'manual' as const,
    };

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown; excludedIds?: string[] }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 19,
            frameId: 0,
            documentId: 'doc-19',
            pageUrl: 'https://example.com/jobs',
            sanitizedUrl: 'https://example.com/jobs',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
        if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [] });
        if (msg.type === 'START_SELECTION') {
          return Promise.resolve({ ok: true, status: 'active', context: msg.context });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: manualSnapshot });
        }
        if (msg.type === 'UPDATE_LIST_INCLUDED' || msg.type === 'UPDATE_LIST_OVERLAY') {
          const excluded = new Set(msg.excludedIds ?? []);
          const nextCandidates = manualSnapshot.candidates.map((c) => ({
            ...c,
            included: !excluded.has(c.candidateId),
          }));
          return Promise.resolve({
            ok: true,
            status: 'updated',
            snapshot: {
              ...manualSnapshot,
              candidates: nextCandidates,
              includedCount: nextCandidates.filter((c) => c.included).length,
            },
          });
        }
        return Promise.resolve({ ok: true });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();
    act(() => {
      getButton('List').click();
    });
    await flushPromises();
    act(() => {
      getButton('Pick sample item').click();
    });
    await flushPromises();

    const startSelCtx = (mockChrome.runtime.sendMessage.mock.calls.find(
      (c) => (c[0] as { type?: string })?.type === 'START_SELECTION',
    )?.[0] as { context?: { requestId?: string; sessionGen?: number } } | undefined)?.context;
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: {
              tabId: 19,
              frameId: 0,
              documentId: 'doc-19',
              pageUrl: 'https://example.com/jobs',
              requestId: startSelCtx?.requestId ?? '',
              sessionGen: startSelCtx?.sessionGen ?? 1,
            },
            preview: {
              selectionRefId: 'ref-s1',
              selector: 'article.job-card',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'article',
              textPreview: 'Alpha',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: 19 }, frameId: 0, documentId: 'doc-19' },
        ),
      );
    });
    await flushPromises();

    expect(getButton('Confirm scope (2)').disabled).toBe(false);

    // Uncheck original sample card -> Confirm scope MUST disable and display explicit guidance.
    const checkboxes = Array.from(container.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    expect(checkboxes.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      checkboxes[0]!.click();
    });
    await flushPromises();

    expect(getButton('Confirm scope (1)').disabled).toBe(true);
    expect(container.textContent).toContain('original sample item is excluded');
    expect(getButton('Reselect sample').disabled).toBe(false);

    // Switch to Turkish and verify localized warning + Reselect sample label.
    const langSelect = container.querySelector('select[aria-label="Language"]') as HTMLSelectElement;
    await act(async () => {
      langSelect.value = 'tr';
      langSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushPromises();
    expect(container.textContent).toContain('Örnek öğe hariç tutuldu');
  });

  it('preserves port, context, confirmed list scope, and fresh Turkish runtime translations across EN<->TR switches', async () => {
    const disconnect = vi.fn();
    mockChrome.runtime.connect.mockReturnValue({ disconnect });
    const ctx = {
      tabId: 55,
      frameId: 0,
      documentId: 'doc-55',
      pageUrl: 'https://example.com/jobs',
      requestId: 'req-lang-1',
      sessionGen: 1,
    };
    const confirmedSnap = {
      scopeSessionId: 'lscope-lang-1',
      parentSelector: 'section.jobs',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc-lang-1',
      candidates: [
        {
          candidateId: 'lc-lang-1',
          index: 0,
          tagName: 'article',
          textPreview: 'Engineer',
          matchStatus: 'matched' as const,
          included: true,
          score: 1,
        },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
      purpose: 'manual' as const,
    };
    let getContextCalls = 0;
    let listDatasetsCalls = 0;
    let listTemplatesCalls = 0;
    let lastStartCtx: Record<string, unknown> | null = null;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: Record<string, unknown> }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          getContextCalls += 1;
          return Promise.resolve({
            status: 'ready',
            tabId: ctx.tabId,
            frameId: 0,
            documentId: ctx.documentId,
            pageUrl: ctx.pageUrl,
            sanitizedUrl: ctx.pageUrl,
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          listDatasetsCalls += 1;
          return Promise.resolve({ ok: true, datasets: [] });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          listTemplatesCalls += 1;
          return Promise.resolve({ ok: true, templates: [] });
        }
        if (msg.type === 'START_SELECTION') {
          lastStartCtx = msg.context ?? null;
          return Promise.resolve({ ok: true, status: 'active', context: msg.context });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: confirmedSnap });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot: confirmedSnap });
        }
        return Promise.resolve({ ok: true });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();
    expect(mockChrome.runtime.connect).toHaveBeenCalledTimes(1);
    expect(getContextCalls).toBe(1);
    expect(listDatasetsCalls).toBe(1);
    expect(listTemplatesCalls).toBe(1);

    act(() => {
      getButton('List').click();
    });
    await act(async () => {
      getButton('Pick sample item').click();
    });
    await flushPromises();
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: lastStartCtx,
            preview: {
              selectionRefId: 'ref-lang-1',
              selector: 'article.job-card',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'article',
              textPreview: 'Engineer',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: ctx.tabId }, frameId: 0, documentId: ctx.documentId },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (1)').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Confirmed 1 visible record');

    // Switch EN -> TR -> EN -> TR; port, context, and confirmed scope must stay completely intact.
    const switchLang = async (next: 'en' | 'tr', ariaLabel: string) => {
      const select = container.querySelector(`select[aria-label="${ariaLabel}"]`) as HTMLSelectElement;
      await act(async () => {
        select.value = next;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await flushPromises();
    };
    await switchLang('tr', 'Language');
    expect(container.textContent).toContain('1 görünür kayıt onaylandı');
    await switchLang('en', 'Dil');
    expect(container.textContent).toContain('Confirmed 1 visible record');
    await switchLang('tr', 'Language');
    expect(container.textContent).toContain('1 görünür kayıt onaylandı');

    expect(mockChrome.runtime.connect).toHaveBeenCalledTimes(1);
    expect(disconnect).not.toHaveBeenCalled();
    expect(getContextCalls).toBe(1);
    expect(listDatasetsCalls).toBe(1);
    expect(listTemplatesCalls).toBe(1);
    expect(container.textContent).not.toContain('Sayfa değişti');

    // Runtime lease-expired event while in Turkish must use FRESH Turkish translation (no stale EN closure).
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'LIST_OVERLAY_CANCELLED',
            context: lastStartCtx,
            reason: 'lease-expired',
          },
          // @ts-expect-error mock sender
          { tab: { id: ctx.tabId }, frameId: 0, documentId: ctx.documentId },
        ),
      );
    });
    await flushPromises();
    expect(container.textContent).toContain('zaman aşımına uğradı');
  });

  it('marks existing list preview stale when re-extraction fails with error, malformed payload, or rejection (LST-05)', async () => {
    const ctx = {
      tabId: 66,
      frameId: 0,
      documentId: 'doc-66',
      pageUrl: 'https://example.com/items',
      requestId: 'req-fail-stale',
      sessionGen: 1,
    };
    const snap = {
      scopeSessionId: 'lscope-fail-1',
      parentSelector: 'section.items',
      parentTag: 'section',
      itemTag: 'article',
      sampleCandidateId: 'lc-fail-1',
      candidates: [
        {
          candidateId: 'lc-fail-1',
          index: 0,
          tagName: 'article',
          textPreview: 'Alpha',
          matchStatus: 'matched' as const,
          included: true,
          score: 1,
        },
      ],
      candidateCount: 1,
      includedCount: 1,
      ambiguousCount: 0,
      hiddenSkippedCount: 0,
      scannedSiblingCount: 1,
      truncated: false,
      scanLimitReason: null,
      maxCandidates: 100,
      maxSiblingsScanned: 500,
      canStepUp: false,
      canStepDown: false,
      warnings: [],
      purpose: 'manual' as const,
    };
    let lastStartCtx: Record<string, unknown> | null = null;
    let extractCall = 0;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        context?: Record<string, unknown>;
        fields?: Array<{ id: string; name: string; extractionType: string; dataType: string }>;
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: ctx.tabId,
            frameId: 0,
            documentId: ctx.documentId,
            pageUrl: ctx.pageUrl,
            sanitizedUrl: ctx.pageUrl,
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') return Promise.resolve({ ok: true, datasets: [] });
        if (msg.type === 'LIST_TEMPLATES') return Promise.resolve({ ok: true, templates: [] });
        if (msg.type === 'START_SELECTION') {
          lastStartCtx = msg.context ?? null;
          return Promise.resolve({ ok: true, status: 'active', context: msg.context });
        }
        if (msg.type === 'DETECT_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'detected', snapshot: snap });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({ ok: true, status: 'validated', snapshot: snap });
        }
        if (msg.type === 'RESOLVE_LIST_FIELD') {
          return Promise.resolve({
            ok: true,
            status: 'selected',
            selector: 'span.title',
            strategy: 'class',
            tagName: 'span',
            textPreview: 'Alpha',
            linkUrl: null,
            imageUrl: null,
            warnings: [],
            positionalChecks: [],
          });
        }
        if (msg.type === 'EXTRACT_LIST_ROWS') {
          extractCall += 1;
          if (extractCall === 1) {
            const f = msg.fields![0]!;
            return Promise.resolve({
              ok: true,
              status: 'extracted',
              snapshot: {
                scopeSessionId: snap.scopeSessionId,
                pageTitle: 'Items',
                sanitizedUrl: ctx.pageUrl,
                fields: [{ id: f.id, name: f.name, extractionType: f.extractionType, dataType: f.dataType }],
                rows: [
                  {
                    rowId: 'lc-fail-1',
                    index: 0,
                    status: 'ok',
                    cells: [
                      {
                        fieldId: f.id,
                        name: f.name,
                        extractionType: f.extractionType,
                        dataType: f.dataType,
                        status: 'ok',
                        matchCount: 1,
                        value: 'Alpha',
                        rawValue: null,
                        warnings: [],
                      },
                    ],
                  },
                ],
                confirmedCount: 1,
                extractedRowCount: 1,
                skippedRowCount: 0,
                missingCellCount: 0,
                errorCellCount: 0,
                totalChars: 5,
                maxTotalChars: 100000,
                maxFieldChars: 10000,
                truncated: false,
                warnings: [],
                extractedAt: '2027-01-01T00:00:00.000Z',
              },
            });
          }
          if (extractCall === 2) {
            return Promise.resolve({ ok: false, status: 'error', message: 'schema-mismatch' });
          }
          if (extractCall === 3) {
            return Promise.resolve({ bogus: true });
          }
          return Promise.reject(new Error('ipc-failed'));
        }
        return Promise.resolve({ ok: true });
      },
    );

    await act(async () => {
      root.render(React.createElement(App, { initialLocale: 'en' }));
    });
    await flushPromises();
    act(() => {
      getButton('List').click();
    });
    await act(async () => {
      getButton('Pick sample item').click();
    });
    await flushPromises();
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: lastStartCtx,
            preview: {
              selectionRefId: 'ref-fail-sample',
              selector: 'article.item',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'article',
              textPreview: 'Alpha',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: ctx.tabId }, frameId: 0, documentId: ctx.documentId },
        ),
      );
    });
    await flushPromises();
    await act(async () => {
      getButton('Confirm scope (1)').click();
    });
    await flushPromises();
    act(() => {
      getButton('Add field').click();
    });
    await act(async () => {
      getButton('Pick element').click();
    });
    await flushPromises();
    await act(async () => {
      runtimeListeners.forEach((cb) =>
        cb(
          {
            type: 'ELEMENT_SELECTED',
            context: lastStartCtx,
            preview: {
              selectionRefId: 'ref-fail-field',
              selector: 'span.title',
              strategy: 'class',
              status: 'unique',
              matchCount: 1,
              matchesTarget: true,
              tagName: 'span',
              textPreview: 'Alpha',
              linkUrl: null,
              imageUrl: null,
              warnings: [],
            },
          },
          // @ts-expect-error mock sender
          { tab: { id: ctx.tabId }, frameId: 0, documentId: ctx.documentId },
        ),
      );
    });
    await flushPromises();

    // First extraction succeeds cleanly without stale confirmation requirement.
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    const dsNameInput = container.querySelector('input[placeholder*="Jobs"]') as HTMLInputElement;
    if (dsNameInput) {
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(dsNameInput, 'Items');
        dsNameInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    expect(container.textContent).toContain('Alpha');
    expect(container.textContent).not.toContain('Page or scope changed — I confirm saving');
    expect(container.textContent).not.toContain('The live list scope ended, but your reviewed row preview is preserved.');

    // Second extraction returns status:'error' -> error shown, preview marked stale, Check duplicates disabled!
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Could not extract list rows.');
    expect(container.textContent).toContain('Page or scope changed — I confirm saving');
    expect(getButton('Check duplicates').disabled).toBe(true);

    // Third extraction returns malformed payload -> still stale & error.
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Could not extract list rows.');
    expect(container.textContent).toContain('Page or scope changed — I confirm saving');
    expect(getButton('Check duplicates').disabled).toBe(true);

    // Fourth extraction rejects -> still stale & error.
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Could not extract list rows.');
    expect(container.textContent).toContain('Page or scope changed — I confirm saving');
    expect(getButton('Check duplicates').disabled).toBe(true);
  });
});
