import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageContextToken } from '../../src/core/contracts/messages';
import type { ListTemplate } from '../../src/core/contracts/templates';

const mockGetTemplateById = vi.fn<() => Promise<ListTemplate | null>>();

vi.mock('../../src/storage/repository', () => ({
  getTemplateById: (...args: unknown[]) => (mockGetTemplateById as (...a: unknown[]) => Promise<ListTemplate | null>)(...args),
}));

import {
  runExtractListRowsOnTab,
  runListScopeActionOnTab,
} from '../../src/browser/handlers/listHandlers';
import {
  runBuildListContainerRuleOnTab,
  runDetectListForRepairOnTab,
  runDetectListWithTemplateOnTab,
  runExtractListWithTemplateOnTab,
  runRevalidateListTemplateFieldsOnTab,
} from '../../src/browser/handlers/listTemplateHandlers';

const baseContext: PageContextToken = {
  tabId: 77,
  frameId: 0,
  documentId: 'doc-1',
  pageUrl: 'https://example.com/jobs',
  requestId: 'req-list-1',
  sessionGen: 2,
};

const sampleListTemplate: ListTemplate = {
  id: 'tpl-list-1',
  schemaVersion: 1,
  revision: 1,
  name: 'Jobs List',
  normalizedKey: 'list|jobs list',
  mode: 'list',
  siteRule: { origin: 'https://example.com' },
  listContainer: {
    selector: 'section.jobs',
    strategy: 'class',
    itemTag: 'article',
    itemStableClasses: ['job-card'],
    sampleProfile: {
      tagName: 'article',
      childTagCounts: [['h3', 1]],
      maxDepth: 2,
      tableRow: null,
    },
    warnings: [],
  },
  fields: [
    {
      id: 'f-title',
      name: 'Title',
      selector: 'h3',
      strategy: 'parent-relative',
      extractionType: 'visible-text',
      dataType: 'text',
      positionalChecks: [],
      warnings: [],
    },
  ],
  createdAt: '2026-12-30T00:00:00.000Z',
  updatedAt: '2026-12-30T00:00:00.000Z',
};

function makeFakeDetectedSnapshot() {
  return {
    scopeSessionId: 'lscope-1',
    parentSelector: 'section.jobs',
    parentTag: 'section',
    itemTag: 'article',
    sampleCandidateId: 'lc-1',
    candidates: [
      {
        candidateId: 'lc-1',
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
  };
}

describe('listHandlers & listTemplateHandlers live document/URL verification (LST-05)', () => {
  let tabsGet: ReturnType<typeof vi.fn>;
  let executeScript: ReturnType<typeof vi.fn>;
  let tabGetCalls: number;
  let postTabUrl: string;
  let dispatchDocumentId: string;
  let probeDocumentId: string;
  let probeHref: string;
  let clearedTargets: Array<{ target: { tabId: number; documentIds?: string[]; frameIds?: number[] }; args: unknown[] }>;
  let probeTargets: Array<{ tabId: number; documentIds?: string[]; frameIds?: number[] }>;

  beforeEach(() => {
    tabGetCalls = 0;
    postTabUrl = baseContext.pageUrl;
    dispatchDocumentId = 'doc-1';
    probeDocumentId = 'doc-1';
    probeHref = baseContext.pageUrl;
    clearedTargets = [];
    probeTargets = [];
    mockGetTemplateById.mockResolvedValue(sampleListTemplate);

    tabsGet = vi.fn(async () => {
      tabGetCalls += 1;
      return {
        id: baseContext.tabId,
        active: true,
        url: tabGetCalls === 1 ? baseContext.pageUrl : postTabUrl,
      };
    });

    executeScript = vi.fn(
      async (details: {
        target: { tabId: number; documentIds?: string[]; frameIds?: number[] };
        files?: string[];
        func?: (...args: unknown[]) => unknown;
        args?: unknown[];
      }) => {
        if (details.files) {
          return [{ frameId: 0, documentId: 'doc-1', result: undefined }];
        }
        const src = details.func?.toString() ?? '';
        // Cleanup helper injected strictly on original documentId.
        if (src.includes('listApi?.clear?.(')) {
          clearedTargets.push({ target: details.target, args: details.args ?? [] });
          return [{ frameId: 0, documentId: 'doc-1', result: undefined }];
        }
        // Live document probe from verifyLiveDocumentContext (must not pin documentIds).
        if (!src.includes('__DATAHARBOR_LIST__')) {
          probeTargets.push(details.target);
          return [{ frameId: 0, documentId: probeDocumentId, result: { href: probeHref } }];
        }
        if (src.includes('detectByRule') || src.includes('listApi.detect(')) {
          return [
            {
              frameId: 0,
              documentId: dispatchDocumentId,
              result: { ok: true, status: 'detected', snapshot: makeFakeDetectedSnapshot() },
            },
          ];
        }
        if (src.includes('extractRowsForTemplate') || src.includes('extractRows(')) {
          return [
            {
              frameId: 0,
              documentId: dispatchDocumentId,
              result: { ok: true, status: 'extracted', snapshot: { scopeSessionId: 'lscope-1' } },
            },
          ];
        }
        if (src.includes('buildContainerRule')) {
          return [
            {
              frameId: 0,
              documentId: dispatchDocumentId,
              result: { ok: true, status: 'built', rule: {} },
            },
          ];
        }
        if (src.includes('revalidateFields')) {
          return [
            {
              frameId: 0,
              documentId: dispatchDocumentId,
              result: { ok: true, status: 'validated', scopeSessionId: 'lscope-1', results: [] },
            },
          ];
        }
        return [{ frameId: 0, documentId: dispatchDocumentId, result: { ok: true } }];
      },
    );

    (globalThis as unknown as { chrome: unknown }).chrome = {
      tabs: { get: tabsGet },
      scripting: { executeScript },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects same-URL document replacement on manual detect and clears only on original documentId', async () => {
    probeDocumentId = 'doc-2';
    const res = await runListScopeActionOnTab(
      { kind: 'detect', selectionRefId: 'ref-1', messages: null, purpose: 'manual' },
      baseContext,
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe('stale-context');
    expect(res.message).toBe('document-changed');
    expect(probeTargets).toHaveLength(1);
    expect(probeTargets[0]!.documentIds).toBeUndefined();
    expect(clearedTargets).toHaveLength(1);
    expect(clearedTargets[0]!.target).toMatchObject({ tabId: baseContext.tabId, documentIds: ['doc-1'] });
  });

  it('rejects redirect after manual detect and clears only on original documentId', async () => {
    postTabUrl = 'https://example.com/redirected';
    const res = await runListScopeActionOnTab(
      { kind: 'detect', selectionRefId: 'ref-1', messages: null, purpose: 'manual' },
      baseContext,
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe('stale-context');
    expect(res.message).toBe('url-changed');
    expect(clearedTargets).toHaveLength(1);
    expect(clearedTargets[0]!.target).toMatchObject({ tabId: baseContext.tabId, documentIds: ['doc-1'] });
  });

  it('rejects same-URL document replacement and SPA URL change on runExtractListRowsOnTab', async () => {
    probeDocumentId = 'doc-2';
    const resDoc = await runExtractListRowsOnTab(
      'lscope-1',
      ['lc-1'],
      [
        {
          id: 'f-1',
          name: 'Title',
          selector: 'h3',
          strategy: 'parent-relative',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      baseContext,
    );
    expect(resDoc.ok).toBe(false);
    expect(resDoc.status).toBe('stale-context');
    expect(resDoc.message).toBe('document-changed');
    expect(probeTargets[0]!.documentIds).toBeUndefined();

    // SPA pushState / replaceState URL change detected via live frame probe href.
    tabGetCalls = 0;
    probeDocumentId = 'doc-1';
    probeHref = 'https://example.com/jobs?page=2';
    const resUrl = await runExtractListRowsOnTab(
      'lscope-1',
      ['lc-1'],
      [
        {
          id: 'f-1',
          name: 'Title',
          selector: 'h3',
          strategy: 'parent-relative',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      baseContext,
    );
    expect(resUrl.ok).toBe(false);
    expect(resUrl.status).toBe('stale-context');
    expect(resUrl.message).toBe('url-changed');
  });

  it('rejects same-URL document replacement on template detect, repair detect, template extract, build rule, and revalidate fields', async () => {
    probeDocumentId = 'doc-2';

    const detTpl = await runDetectListWithTemplateOnTab('tpl-list-1', 1, baseContext, null);
    expect(detTpl.ok).toBe(false);
    expect(detTpl.status).toBe('stale-context');
    expect(detTpl.message).toBe('document-changed');
    expect(clearedTargets[0]!.target).toMatchObject({ documentIds: ['doc-1'] });

    tabGetCalls = 0;
    const detRepair = await runDetectListForRepairOnTab(
      sampleListTemplate.listContainer,
      baseContext,
      null,
    );
    expect(detRepair.ok).toBe(false);
    expect(detRepair.status).toBe('stale-context');
    expect(detRepair.message).toBe('document-changed');
    expect(clearedTargets[1]!.target).toMatchObject({ documentIds: ['doc-1'] });

    tabGetCalls = 0;
    const extTpl = await runExtractListWithTemplateOnTab('tpl-list-1', 1, 'lscope-1', ['lc-1'], baseContext);
    expect(extTpl.ok).toBe(false);
    expect(extTpl.status).toBe('stale-context');
    expect(extTpl.message).toBe('document-changed');

    tabGetCalls = 0;
    const buildRule = await runBuildListContainerRuleOnTab('lscope-1', baseContext);
    expect(buildRule.ok).toBe(false);
    expect(buildRule.status).toBe('stale-context');
    expect(buildRule.message).toBe('document-changed');

    tabGetCalls = 0;
    const revalFields = await runRevalidateListTemplateFieldsOnTab(
      'lscope-1',
      sampleListTemplate.fields,
      baseContext,
    );
    expect(revalFields.ok).toBe(false);
    expect(revalFields.status).toBe('stale-context');
    expect(revalFields.message).toBe('document-changed');
  });

  it('rejects mismatched dispatch injection documentId on template detect and clears only on original documentId', async () => {
    dispatchDocumentId = 'doc-new';
    const res = await runDetectListWithTemplateOnTab('tpl-list-1', 1, baseContext, null);
    expect(res.ok).toBe(false);
    expect(res.status).toBe('stale-context');
    expect(res.message).toBe('document-changed');
    expect(clearedTargets).toHaveLength(1);
    expect(clearedTargets[0]!.target).toMatchObject({ documentIds: ['doc-1'] });
  });

  it('passes replaced row/candidate statuses cleanly through schemas and strips undefined parentChildIndices', async () => {
    let capturedArgs: unknown[] = [];
    executeScript.mockImplementation(
      async (details: {
        target: { tabId: number; documentIds?: string[]; frameIds?: number[] };
        files?: string[];
        func?: (...args: unknown[]) => unknown;
        args?: unknown[];
      }) => {
        if (details.files) {
          return [{ frameId: 0, documentId: 'doc-1', result: undefined }];
        }
        const src = details.func?.toString() ?? '';
        if (!src.includes('__DATAHARBOR_LIST__')) {
          return [{ frameId: 0, documentId: 'doc-1', result: { href: baseContext.pageUrl } }];
        }
        capturedArgs = details.args ?? [];
        if (src.includes('extractRows(')) {
          return [
            {
              frameId: 0,
              documentId: 'doc-1',
              result: {
                ok: true,
                status: 'extracted',
                snapshot: {
                  scopeSessionId: 'lscope-1',
                  pageTitle: 'Jobs',
                  sanitizedUrl: baseContext.pageUrl,
                  fields: [
                    { id: 'f-1', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
                  ],
                  rows: [
                    {
                      rowId: 'lc-1',
                      index: 0,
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
                  confirmedCount: 1,
                  extractedRowCount: 0,
                  skippedRowCount: 1,
                  missingCellCount: 1,
                  errorCellCount: 0,
                  totalChars: 0,
                  maxTotalChars: 100000,
                  maxFieldChars: 10000,
                  truncated: false,
                  warnings: [],
                  extractedAt: '2027-01-01T00:00:00.000Z',
                },
              },
            },
          ];
        }
        // revalidate returning stale-candidates with issue: 'replaced' and identity-fingerprint-incomplete
        return [
          {
            frameId: 0,
            documentId: 'doc-1',
            result: {
              ok: false,
              status: 'stale-candidates',
              invalidCandidateIds: ['lc-1'],
              message: 'stale-candidates',
              snapshot: {
                ...makeFakeDetectedSnapshot(),
                warnings: ['identity-fingerprint-incomplete'],
                candidates: [
                  {
                    ...makeFakeDetectedSnapshot().candidates[0]!,
                    included: false,
                    issue: 'replaced',
                  },
                ],
                includedCount: 0,
              },
            },
          },
        ];
      },
    );

    const extRes = await runExtractListRowsOnTab(
      'lscope-1',
      ['lc-1'],
      [
        {
          id: 'f-1',
          name: 'Title',
          selector: 'span:nth-of-type(1)',
          strategy: 'nth-of-type',
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: [
            { parentSelector: ':self', childTagPattern: 'SPAN|SPAN', parentChildIndices: undefined },
          ],
        },
      ],
      baseContext,
    );
    expect(extRes.ok).toBe(true);
    expect(extRes.snapshot?.rows[0]?.status).toBe('replaced');
    const serializedFields = capturedArgs[2] as Array<{
      positionalChecks: Array<{ parentChildIndices: unknown }>;
    }>;
    expect(serializedFields[0]!.positionalChecks[0]!.parentChildIndices).toBeNull();

    tabGetCalls = 0;
    const revalRes = await runListScopeActionOnTab(
      {
        kind: 'revalidate',
        scopeSessionId: 'lscope-1',
        includedIds: ['lc-1'],
        confirmAndClearOverlay: true,
      },
      baseContext,
    );
    expect(revalRes.ok).toBe(false);
    expect(revalRes.status).toBe('stale-candidates');
    expect(revalRes.invalidCandidateIds).toEqual(['lc-1']);
    expect(revalRes.snapshot?.candidates[0]?.issue).toBe('replaced');
  });
});
