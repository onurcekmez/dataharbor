import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initI18n } from '../../src/i18n';
import {
  DedupeReviewPanel,
  createIdleDedupeReviewState,
  formatDedupeResultSummary,
  isDedupeReviewReadyToSave,
  type DedupeReviewState,
} from '../../src/ui/DedupeReviewPanel';
import {
  validateCheckSaveDuplicatesResponse,
  type CheckSaveDuplicatesResponse,
  type FieldColumn,
} from '../../src/core/contracts/storage';
import { App } from '../../entrypoints/sidepanel/App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockChrome = {
  runtime: {
    sendMessage: vi.fn(),
    onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    connect: vi.fn(() => ({ onDisconnect: { addListener: vi.fn() }, disconnect: vi.fn() })),
  },
  tabs: {
    onActivated: { addListener: vi.fn(), removeListener: vi.fn() },
    onUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
  },
  storage: {
    local: {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined),
    },
  },
};

vi.stubGlobal('chrome', mockChrome);

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await initI18n('en');
  vi.clearAllMocks();
  mockChrome.storage.local.get.mockResolvedValue({});
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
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

describe('DedupeReviewPanel (Slice 5A.2)', () => {
  it('requires explicit policy on potential URL matches, warns on update, and requires ambiguousAction for ambiguous rows', async () => {
    const resp: CheckSaveDuplicatesResponse = {
      ok: true,
      status: 'checked',
      requiresExplicitResolution: true,
      matchFingerprint: `sha256:${'f'.repeat(64)}`,
      summary: { total: 2, unique: 0, matched: 1, ambiguous: 1, noKey: 0 },
      items: [
        {
          index: 0,
          identityStatus: 'matched',
          matchBasis: 'potential-url',
          reason: 'potential-url-match',
          matches: [
            {
              id: 'rec_1',
              revision: 2,
              title: 'Existing Item',
              sanitizedUrl: 'https://example.com/item',
              capturedAt: '2026-12-29T08:00:00.000Z',
              savedAt: '2026-12-29T08:00:00.000Z',
            },
          ],
        },
        {
          index: 1,
          identityStatus: 'ambiguous',
          matchBasis: 'none',
          reason: 'missing-key-field',
          matches: [],
        },
      ],
    };

    const cols: FieldColumn[] = [
      { id: 'c-url', name: 'Link', extractionType: 'link-url', dataType: 'url' },
      { id: 'c-title', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
    ];

    let state: DedupeReviewState = {
      status: 'ready',
      snapshotKey: 'snap-1',
      response: resp,
      error: null,
      policy: null,
      ambiguousAction: null,
    };

    expect(isDedupeReviewReadyToSave(state, 'snap-1')).toBe(false);
    // Changing snapshotKey invalidates immediately.
    expect(isDedupeReviewReadyToSave(state, 'snap-2')).toBe(false);

    const rerender = async () => {
      await act(async () => {
        root.render(
          React.createElement(DedupeReviewPanel, {
            mode: 'list',
            listColumns: cols,
            selectedKeyFieldIds: [],
            onChangeKeyFieldIds: vi.fn(),
            reviewState: state,
            currentSnapshotKey: 'snap-1',
            onCheckDuplicates: vi.fn(),
            onSelectPolicy: (policy) => {
              state = { ...state, policy, ambiguousAction: null };
            },
            onSelectAmbiguousAction: (action) => {
              state = { ...state, ambiguousAction: action };
            },
            disabled: false,
            canCheck: true,
            hasPendingSave: false,
          }),
        );
      });
    };

    await rerender();
    // Shows Recommended badge on URL column without pre-checking it.
    expect(container.textContent).toContain('Recommended');
    const urlCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(urlCheckbox.checked).toBe(false);
    expect(container.textContent).toContain('potential matches only');
    expect(container.textContent).toContain('Existing Item · rev 2');

    // Selecting Update shows replacement warning but STILL blocks save until ambiguousAction chosen.
    const radios = Array.from(container.querySelectorAll('input[type="radio"]')) as HTMLInputElement[];
    act(() => {
      radios[1]!.click();
    });
    await rerender();
    expect(container.textContent).toContain('including missing/null values');
    expect(isDedupeReviewReadyToSave(state, 'snap-1')).toBe(false);

    const allRadios = Array.from(container.querySelectorAll('input[type="radio"]')) as HTMLInputElement[];
    act(() => {
      allRadios[3]!.click(); // keep ambiguous
    });
    await rerender();
    expect(isDedupeReviewReadyToSave(state, 'snap-1')).toBe(true);
  });

  it('shows immutable configured key rule and formats all-skipped & empty-skipped counts separately in EN/TR', async () => {
    const i18n = await initI18n('tr');
    const cols: FieldColumn[] = [
      { id: 'c-url', name: 'Bağlantı', extractionType: 'link-url', dataType: 'url' },
    ];
    await act(async () => {
      root.render(
        React.createElement(DedupeReviewPanel, {
          mode: 'list',
          listColumns: cols,
          existingListDedupeConfig: { mode: 'fields', keyFieldIds: ['c-url'] },
          reviewState: createIdleDedupeReviewState(),
          currentSnapshotKey: 'snap-tr',
          onCheckDuplicates: vi.fn(),
          onSelectPolicy: vi.fn(),
          onSelectAmbiguousAction: vi.fn(),
          disabled: false,
          canCheck: true,
          hasPendingSave: false,
        }),
      );
    });
    expect(container.textContent).toContain('Tanımlı kimlik anahtarı: Bağlantı (değiştirilemez).');

    const msg = formatDedupeResultSummary(
      i18n.t.bind(i18n),
      { created: 0, updated: 0, skipped: 3, kept: 0, ambiguous: 0 },
      'İşler',
      10,
      { skippedEmptyCount: 2 },
    );
    expect(msg).toContain('yeni kayıt eklenmeden tamamlandı');
    expect(msg).toContain('Atlanan 3');
    expect(msg).toContain('Boş atlanan 2');
  });

  it('ignores delayed CHECK_SAVE_DUPLICATES response after edited text invalidates snapshot and resets review on match-changed', async () => {
    let resolveFirstCheck: ((val: unknown) => void) | null = null;
    let checkCalls = 0;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown; payload?: { operationId?: string; dedupe?: Record<string, unknown> } }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 50,
            frameId: 0,
            documentId: 'doc-50',
            pageUrl: 'https://example.com/dedupe-ui',
            sanitizedUrl: 'https://example.com/dedupe-ui',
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
                id: 'ds_txt_1',
                schemaVersion: 2,
                name: 'Existing Notes',
                normalizedKey: 'text:existing notes',
                kind: 'text',
                recordCount: 1,
                createdAt: '2026-12-29T08:00:00.000Z',
                updatedAt: '2026-12-29T08:00:00.000Z',
              },
            ],
          });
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
              title: 'Sample',
              text: 'Initial text',
              sanitizedUrl: 'https://example.com/dedupe-ui',
              mode: 'page',
              strategy: 'readability',
              charCount: 12,
              maxChars: 100000,
              warnings: [],
              capturedAt: '2026-12-29T09:00:00.000Z',
            },
          });
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          checkCalls += 1;
          if (checkCalls === 1) {
            return new Promise((resolve) => {
              resolveFirstCheck = resolve;
            });
          }
          return Promise.resolve({
            ok: true,
            status: 'checked',
            datasetId: 'ds_txt_1',
            datasetRecordCount: 1,
            requiresExplicitResolution: true,
            matchFingerprint: `sha256:${'c'.repeat(64)}`,
            summary: { total: 1, unique: 0, matched: 1, ambiguous: 0, noKey: 0 },
            items: [
              {
                index: 0,
                identityStatus: 'matched',
                matchBasis: 'potential-url',
                reason: 'potential-url-match',
                matches: [
                  {
                    id: 'rec_existing',
                    revision: 1,
                    title: 'Old Note',
                    sanitizedUrl: 'https://example.com/dedupe-ui',
                    capturedAt: '2026-12-29T08:00:00.000Z',
                    savedAt: '2026-12-29T08:00:00.000Z',
                  },
                ],
              },
            ],
          });
        }
        if (msg.type === 'SAVE_TEXT_RECORD') {
          return Promise.resolve({
            ok: false,
            status: 'match-changed',
            operationId: msg.payload?.operationId ?? 'op_unknown',
            message: 'match-set-changed-since-review',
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

    // Select existing dataset.
    const dsSelect = Array.from(container.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'ds_txt_1'),
    )!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
      setter.call(dsSelect, 'ds_txt_1');
      dsSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Start check #1 (stays pending).
    act(() => {
      getButton('Check duplicates').click();
    });

    // Edit text -> invalidates snapshot key before check #1 resolves!
    const ta = container.querySelector('textarea') as HTMLTextAreaElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(ta, 'Edited text after check');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Now delayed check #1 resolves -> MUST be ignored!
    await act(async () => {
      resolveFirstCheck?.({
        ok: true,
        status: 'checked',
        requiresExplicitResolution: false,
        matchFingerprint: `sha256:${'d'.repeat(64)}`,
        summary: { total: 1, unique: 1, matched: 0, ambiguous: 0, noKey: 0 },
        items: [{ index: 0, identityStatus: 'unique', matchBasis: 'potential-url', matches: [] }],
      });
    });
    await flushPromises();
    expect(getButton('Save record').disabled).toBe(true);

    // Run fresh check #2 -> potential match shown -> select Update -> backend returns match-changed!
    await act(async () => {
      getButton('Check duplicates').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Old Note · rev 1');
    expect(getButton('Save record').disabled).toBe(true);

    const radios = Array.from(container.querySelectorAll('input[type="radio"]')) as HTMLInputElement[];
    act(() => {
      radios[1]!.click(); // update
    });
    expect(getButton('Save record').disabled).toBe(false);

    await act(async () => {
      getButton('Save record').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Check duplicates again before saving');
    expect(getButton('Save record').disabled).toBe(true);
  });

  it('hardening regression 1: rejects matched item when requiresExplicitResolution is falsely false', () => {
    const forgedState: DedupeReviewState = {
      status: 'ready',
      snapshotKey: 'snap-forged',
      policy: null,
      ambiguousAction: null,
      error: null,
      response: {
        ok: true,
        status: 'checked',
        requiresExplicitResolution: false,
        matchFingerprint: `sha256:${'a'.repeat(64)}`,
        summary: { total: 1, unique: 0, matched: 1, ambiguous: 0, noKey: 0 },
        items: [
          {
            index: 0,
            identityStatus: 'matched',
            matchBasis: 'potential-url',
            reason: 'potential-url-match',
            matches: [
              {
                id: 'rec_1',
                revision: 1,
                title: 'Existing',
                sanitizedUrl: 'https://example.com/a',
                capturedAt: '2026-12-29T08:00:00.000Z',
                savedAt: '2026-12-29T08:00:00.000Z',
              },
            ],
          },
        ],
      },
    };
    expect(isDedupeReviewReadyToSave(forgedState, 'snap-forged')).toBe(false);
  });

  it('hardening regression 2: A -> New -> A cancels in-flight CHECK_SAVE_DUPLICATES so delayed response never enables Save', async () => {
    let resolveDelayedCheck: ((val: unknown) => void) | null = null;

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: { type: string; requestId?: string; sessionGen?: number; context?: unknown }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 51,
            frameId: 0,
            documentId: 'doc-51',
            pageUrl: 'https://example.com/aba',
            sanitizedUrl: 'https://example.com/aba',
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
                id: 'ds_a',
                schemaVersion: 2,
                name: 'Dataset A',
                normalizedKey: 'text:dataset a',
                kind: 'text',
                recordCount: 1,
                createdAt: '2026-12-29T08:00:00.000Z',
                updatedAt: '2026-12-29T08:00:00.000Z',
              },
            ],
          });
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
              title: 'ABA',
              text: 'ABA body',
              sanitizedUrl: 'https://example.com/aba',
              mode: 'page',
              strategy: 'readability',
              charCount: 8,
              maxChars: 100000,
              warnings: [],
              capturedAt: '2026-12-29T09:00:00.000Z',
            },
          });
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          return new Promise((resolve) => {
            resolveDelayedCheck = resolve;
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

    const dsSelect = Array.from(container.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'ds_a'),
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(dsSelect, 'ds_a');
      dsSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Start delayed check on A.
    act(() => {
      getButton('Check duplicates').click();
    });

    // Switch A -> New -> A while check is pending.
    act(() => {
      setter.call(dsSelect, '__new__');
      dsSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    act(() => {
      setter.call(dsSelect, 'ds_a');
      dsSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // Delayed response for original check resolves -> MUST be ignored!
    await act(async () => {
      resolveDelayedCheck?.({
        ok: true,
        status: 'checked',
        datasetId: 'ds_a',
        datasetRecordCount: 1,
        requiresExplicitResolution: false,
        matchFingerprint: `sha256:${'e'.repeat(64)}`,
        summary: { total: 1, unique: 1, matched: 0, ambiguous: 0, noKey: 0 },
        items: [{ index: 0, identityStatus: 'unique', matchBasis: 'potential-url', matches: [] }],
      });
    });
    await flushPromises();
    expect(getButton('Save record').disabled).toBe(true);
  });

  it('validates CHECK_SAVE_DUPLICATES semantic invariants fail-closed across targets, fingerprints, counts, and list config', () => {
    const base: CheckSaveDuplicatesResponse = {
      ok: true,
      status: 'checked',
      datasetId: 'ds_1',
      requiresExplicitResolution: false,
      matchFingerprint: `sha256:${'a'.repeat(64)}`,
      summary: { total: 1, unique: 1, matched: 0, ambiguous: 0, noKey: 0 },
      items: [{ index: 0, identityStatus: 'unique', matchBasis: 'list-key', matches: [] }],
      dedupeConfig: { mode: 'fields', keyFieldIds: ['url'] },
    };
    const ctx = {
      recordKind: 'list' as const,
      target: { kind: 'existing' as const, datasetId: 'ds_1' },
      expectedItemIndices: [0],
      expectedListDedupeConfig: { mode: 'fields' as const, keyFieldIds: ['url'] },
    };
    expect(validateCheckSaveDuplicatesResponse(base, ctx).ok).toBe(true);
    // Wrong datasetId
    expect(validateCheckSaveDuplicatesResponse({ ...base, datasetId: 'ds_wrong' }, ctx).ok).toBe(false);
    // Invalid SHA-256 fingerprint format
    expect(
      validateCheckSaveDuplicatesResponse({ ...base, matchFingerprint: 'md5:1234' }, ctx).ok,
    ).toBe(false);
    // Wrong expected index
    expect(
      validateCheckSaveDuplicatesResponse(
        { ...base, items: [{ index: 2, identityStatus: 'unique', matchBasis: 'list-key', matches: [] }] },
        ctx,
      ).ok,
    ).toBe(false);
    // Duplicate match ID on ambiguous item
    expect(
      validateCheckSaveDuplicatesResponse(
        {
          ...base,
          requiresExplicitResolution: true,
          summary: { total: 1, unique: 0, matched: 0, ambiguous: 1, noKey: 0 },
          items: [
            {
              index: 0,
              identityStatus: 'ambiguous',
              matchBasis: 'none',
              reason: 'multiple-existing-matches',
              matches: [
                { id: 'rec_dup', revision: 1, title: 'A', sanitizedUrl: null, capturedAt: '2026-12-29T00:00:00Z', savedAt: '2026-12-29T00:00:00Z' },
                { id: 'rec_dup', revision: 1, title: 'B', sanitizedUrl: null, capturedAt: '2026-12-29T00:00:00Z', savedAt: '2026-12-29T00:00:00Z' },
              ],
            },
          ],
        },
        ctx,
      ).ok,
    ).toBe(false);
    // Summary mismatch
    expect(
      validateCheckSaveDuplicatesResponse(
        { ...base, summary: { total: 2, unique: 2, matched: 0, ambiguous: 0, noKey: 0 } },
        ctx,
      ).ok,
    ).toBe(false);
    // Mismatched list dedupeConfig
    expect(
      validateCheckSaveDuplicatesResponse(
        { ...base, dedupeConfig: { mode: 'fields', keyFieldIds: ['other'] } },
        ctx,
      ).ok,
    ).toBe(false);
    // Missing explicit resolution flag when matched item present
    expect(
      validateCheckSaveDuplicatesResponse(
        {
          ...base,
          requiresExplicitResolution: false,
          summary: { total: 1, unique: 0, matched: 1, ambiguous: 0, noKey: 0 },
          items: [
            {
              index: 0,
              identityStatus: 'matched',
              matchBasis: 'list-key',
              matches: [
                { id: 'rec_1', revision: 1, title: 'X', sanitizedUrl: null, capturedAt: '2026-12-29T00:00:00Z', savedAt: '2026-12-29T00:00:00Z' },
              ],
            },
          ],
        },
        ctx,
      ).ok,
    ).toBe(false);
  });

  it('isolates list key-field selection per target and refreshes datasets on dedupe-config-mismatch in App', async () => {
    let listDatasetsCalls = 0;
    const cols: FieldColumn[] = [
      { id: 'col_url', name: 'URL', extractionType: 'link-url', dataType: 'url' },
      { id: 'col_title', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
    ];
    let dsStore: Array<Record<string, unknown>> = [
      {
        id: 'ds_l_a',
        schemaVersion: 1,
        name: 'List A',
        normalizedKey: 'list:list a',
        kind: 'list',
        columns: cols,
        recordCount: 1,
        createdAt: '2026-12-29T08:00:00.000Z',
        updatedAt: '2026-12-29T08:00:00.000Z',
      },
      {
        id: 'ds_l_b',
        schemaVersion: 1,
        name: 'List B',
        normalizedKey: 'list:list b',
        kind: 'list',
        columns: cols,
        recordCount: 1,
        createdAt: '2026-12-29T08:00:00.000Z',
        updatedAt: '2026-12-29T08:00:00.000Z',
      },
    ];
    const listTpl = {
      id: 'ltpl_iso_1',
      schemaVersion: 1,
      revision: 1,
      name: 'Iso List Tpl',
      normalizedKey: 'list|https://example.com|/list-iso|iso list tpl',
      mode: 'list',
      siteRule: { origin: 'https://example.com', pathPrefix: '/list-iso' },
      listContainer: {
        selector: '#items',
        strategy: 'id',
        itemTag: 'article',
        itemStableClasses: ['card'],
        sampleProfile: { tagName: 'ARTICLE', childTagCounts: [['A', 1]], maxDepth: 1, tableRow: null },
        warnings: [],
      },
      fields: [
        { id: 'col_url', name: 'URL', selector: 'a.item-link', strategy: 'class', extractionType: 'link-url', dataType: 'url', warnings: [], positionalChecks: [] },
        { id: 'col_title', name: 'Title', selector: 'h2.item-title', strategy: 'class', extractionType: 'visible-text', dataType: 'text', warnings: [], positionalChecks: [] },
      ],
      createdAt: '2026-12-29T08:00:00.000Z',
      updatedAt: '2026-12-29T08:00:00.000Z',
    };
    const sentChecks: Array<{ targetId?: string; keyFieldIds?: string[] }> = [];

    mockChrome.runtime.sendMessage.mockImplementation(
      (msg: {
        type: string;
        requestId?: string;
        sessionGen?: number;
        context?: unknown;
        payload?: { target?: { datasetId?: string }; keyFieldIds?: string[] };
      }) => {
        if (msg.type === 'GET_ACTIVE_CONTEXT') {
          return Promise.resolve({
            status: 'ready',
            tabId: 52,
            frameId: 0,
            documentId: 'doc-52',
            pageUrl: 'https://example.com/list-iso',
            sanitizedUrl: 'https://example.com/list-iso',
            origin: 'https://example.com',
            requestId: msg.requestId,
            sessionGen: msg.sessionGen,
          });
        }
        if (msg.type === 'LIST_DATASETS') {
          listDatasetsCalls += 1;
          return Promise.resolve({ ok: true, datasets: dsStore });
        }
        if (msg.type === 'LIST_TEMPLATES') {
          return Promise.resolve({ ok: true, templates: [listTpl] });
        }
        if (msg.type === 'DETECT_LIST_WITH_TEMPLATE') {
          return Promise.resolve({
            ok: true,
            status: 'detected',
            snapshot: {
              scopeSessionId: 'lscope_iso',
              pageTitle: 'Iso List',
              sanitizedUrl: 'https://example.com/list-iso',
              parentTag: 'div',
              itemTag: 'article',
              parentSelector: '#items',
              sampleCandidateId: 'lc_1',
              candidates: [{ candidateId: 'lc_1', index: 0, tagName: 'article', textPreview: 'Card 1', matchStatus: 'matched', included: true, score: 1 }],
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
              templateId: 'ltpl_iso_1',
              templateRevision: 1,
              purpose: 'template',
            },
          });
        }
        if (msg.type === 'REVALIDATE_LIST_SCOPE') {
          return Promise.resolve({
            ok: true,
            status: 'validated',
            snapshot: {
              scopeSessionId: 'lscope_iso',
              pageTitle: 'Iso List',
              sanitizedUrl: 'https://example.com/list-iso',
              parentTag: 'div',
              itemTag: 'article',
              parentSelector: '#items',
              sampleCandidateId: 'lc_1',
              candidates: [{ candidateId: 'lc_1', index: 0, tagName: 'article', textPreview: 'Card 1', matchStatus: 'matched', included: true, score: 1 }],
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
              templateId: 'ltpl_iso_1',
              templateRevision: 1,
              purpose: 'template',
            },
          });
        }
        if (msg.type === 'EXTRACT_LIST_WITH_TEMPLATE') {
          return Promise.resolve({
            ok: true,
            status: 'extracted',
            snapshot: {
              scopeSessionId: 'lscope_iso',
              pageTitle: 'Iso List',
              sanitizedUrl: 'https://example.com/list-iso',
              fields: cols.map(({ id, name, extractionType, dataType }) => ({
                id,
                name,
                extractionType,
                dataType,
              })),
              rows: [
                {
                  rowId: 'lc_1',
                  index: 0,
                  status: 'ok',
                  cells: [
                    { fieldId: 'col_url', name: 'URL', extractionType: 'link-url', dataType: 'url', status: 'ok', matchCount: 1, value: 'https://example.com/item/1', rawValue: null, warnings: [] },
                    { fieldId: 'col_title', name: 'Title', extractionType: 'visible-text', dataType: 'text', status: 'ok', matchCount: 1, value: 'Item 1', rawValue: null, warnings: [] },
                  ],
                },
              ],
              confirmedCount: 1,
              extractedRowCount: 1,
              skippedRowCount: 0,
              missingCellCount: 0,
              errorCellCount: 0,
              totalChars: 30,
              maxTotalChars: 100000,
              maxFieldChars: 10000,
              truncated: false,
              warnings: [],
              extractedAt: '2026-12-29T10:00:00.000Z',
              template: { templateId: 'ltpl_iso_1', templateRevision: 1, templateName: 'Iso List Tpl' },
            },
          });
        }
        if (msg.type === 'CHECK_SAVE_DUPLICATES') {
          sentChecks.push({
            targetId: msg.payload?.target?.datasetId,
            keyFieldIds: msg.payload?.keyFieldIds,
          });
          // Simulate concurrent config change on List A -> backend established `col_title`.
          dsStore = dsStore.map((d) =>
            d.id === 'ds_l_a'
              ? { ...d, dedupeConfig: { mode: 'fields', keyFieldIds: ['col_title'] } }
              : d,
          );
          return Promise.resolve({
            ok: false,
            status: 'dedupe-config-mismatch',
            message: 'cannot-change-configured-dedupe-key',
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
    await act(async () => {
      getButton('Extract preview').click();
    });
    await flushPromises();

    // Select List A and check URL key field.
    const dsSelect = Array.from(container.querySelectorAll('select')).find((s) =>
      Array.from(s.options).some((o) => o.value === 'ds_l_a'),
    )!;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(dsSelect, 'ds_l_a');
      dsSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const urlCbA = Array.from(container.querySelectorAll('.dh-dedupe-key-list input[type="checkbox"]'))[0] as HTMLInputElement;
    act(() => {
      urlCbA.click();
    });
    expect(urlCbA.checked).toBe(true);

    // Switch to List B -> A's key-field selection MUST NOT carry over!
    act(() => {
      setter.call(dsSelect, 'ds_l_b');
      dsSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const urlCbB = Array.from(container.querySelectorAll('.dh-dedupe-key-list input[type="checkbox"]'))[0] as HTMLInputElement;
    expect(urlCbB.checked).toBe(false);

    // Switch back to List A and trigger Check duplicates -> dedupe-config-mismatch refreshes datasets!
    act(() => {
      setter.call(dsSelect, 'ds_l_a');
      dsSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const beforeRefreshCalls = listDatasetsCalls;
    await act(async () => {
      getButton('Check duplicates').click();
    });
    await flushPromises();
    expect(sentChecks[0]).toEqual({ targetId: 'ds_l_a', keyFieldIds: ['col_url'] });
    expect(listDatasetsCalls).toBeGreaterThan(beforeRefreshCalls);
    expect(container.textContent).toContain('Configured identity key: Title (immutable).');
  });
});
