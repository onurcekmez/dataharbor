import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runResolveAdvancedSelectorOnTab } from '../../src/browser/handlers/pickerHandlers';
import type { PageContextToken } from '../../src/core/contracts/messages';

const baseContext: PageContextToken = {
  tabId: 42,
  frameId: 0,
  documentId: 'doc-1',
  pageUrl: 'https://example.com/jobs/1',
  requestId: 'req-adv-1',
  sessionGen: 1,
};

function makeUniqueRawResult(overrides: Record<string, unknown> = {}, previewOverrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: 'unique',
    selector: '#title',
    matchCount: 1,
    warnings: [],
    preview: {
      selectionRefId: 'ref-created-1',
      selector: '#title',
      strategy: 'id',
      status: 'unique',
      matchCount: 1,
      matchesTarget: true,
      tagName: 'h1',
      textPreview: 'Engineer',
      linkUrl: null,
      imageUrl: null,
      warnings: [],
      ...previewOverrides,
    },
    ...overrides,
  };
}

describe('pickerHandlers runResolveAdvancedSelectorOnTab', () => {
  let tabsGet: ReturnType<typeof vi.fn>;
  let executeScript: ReturnType<typeof vi.fn>;
  let releasedOnTargets: Array<{ target: unknown; args: unknown[] }>;
  let probeDocumentId: string;
  let probeHref: string;
  let dispatchDocumentId: string;
  let dispatchResult: unknown;

  beforeEach(() => {
    releasedOnTargets = [];
    probeDocumentId = 'doc-1';
    probeHref = baseContext.pageUrl;
    dispatchDocumentId = 'doc-1';
    dispatchResult = makeUniqueRawResult();

    tabsGet = vi.fn(async () => ({
      id: baseContext.tabId,
      active: true,
      url: baseContext.pageUrl,
    }));

    executeScript = vi.fn(async (details: { target: { tabId: number; documentIds?: string[]; frameIds?: number[] }; files?: string[]; func?: (...args: unknown[]) => unknown; args?: unknown[] }) => {
      if (details.files) {
        return [{ frameId: 0, documentId: 'doc-1', result: undefined }];
      }
      const fnSource = details.func?.toString() ?? '';
      // Distinguish release helper from resolve dispatch and post-resolution probe.
      if (fnSource.includes('releaseRef') && !fnSource.includes('resolveSelector')) {
        releasedOnTargets.push({ target: details.target, args: details.args ?? [] });
        return [{ frameId: 0, documentId: 'doc-1', result: undefined }];
      }
      if (fnSource.includes('resolveSelector')) {
        return [{ frameId: 0, documentId: dispatchDocumentId, result: dispatchResult }];
      }
      // Post-resolution document probe (must inspect live document without pinning expected documentId).
      return [{ frameId: 0, documentId: probeDocumentId, result: { href: probeHref } }];
    });

    (globalThis as unknown as { chrome: unknown }).chrome = {
      tabs: { get: tabsGet },
      scripting: { executeScript },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects same-URL document replacement after resolution and cleans up only on the original document', async () => {
    probeDocumentId = 'doc-2';
    probeHref = baseContext.pageUrl;

    const res = await runResolveAdvancedSelectorOnTab('#title', baseContext, true);

    expect(res.ok).toBe(false);
    expect(res.status).toBe('stale-context');
    expect(res.preview).toBeUndefined();
    expect(res.message).toBe('document-changed');

    // Probe must NOT pin documentIds to the expected documentId, otherwise doc-2 cannot be detected.
    const probeCall = executeScript.mock.calls.find((call) => {
      const arg = call[0] as { files?: string[]; func?: (...args: unknown[]) => unknown };
      const src = arg.func?.toString() ?? '';
      return !arg.files && !src.includes('resolveSelector') && !src.includes('releaseRef');
    });
    expect(probeCall).toBeDefined();
    expect((probeCall![0] as { target: { documentIds?: string[] } }).target.documentIds).toBeUndefined();

    // Cleanup of discarded ref must stay strictly scoped to the original document (doc-1), never doc-2.
    expect(releasedOnTargets).toHaveLength(1);
    expect(releasedOnTargets[0]!.target).toMatchObject({
      tabId: baseContext.tabId,
      documentIds: ['doc-1'],
    });
    expect(releasedOnTargets[0]!.args).toEqual(['ref-created-1', baseContext.pageUrl]);
  });

  it('enforces strict response integrity on contradictory or malformed resolver results and releases leaked refs', async () => {
    const cases: Array<{ name: string; raw: unknown; bindRef: boolean; expectRelease: boolean }> = [
      {
        name: 'top-level matchCount !== 1 on unique',
        raw: makeUniqueRawResult({ matchCount: 2 }),
        bindRef: true,
        expectRelease: true,
      },
      {
        name: 'preview matchCount !== 1 on unique',
        raw: makeUniqueRawResult({}, { matchCount: 2 }),
        bindRef: true,
        expectRelease: true,
      },
      {
        name: 'ok false with status unique',
        raw: makeUniqueRawResult({ ok: false }),
        bindRef: true,
        expectRelease: true,
      },
      {
        name: 'ok true with status ambiguous',
        raw: makeUniqueRawResult({ ok: true, status: 'ambiguous', matchCount: 2 }),
        bindRef: true,
        expectRelease: true,
      },
      {
        name: 'mismatched selector',
        raw: makeUniqueRawResult({ selector: '#other' }, { selector: '#other' }),
        bindRef: true,
        expectRelease: true,
      },
      {
        name: 'bindRef true missing selectionRefId',
        raw: makeUniqueRawResult({}, { selectionRefId: undefined }),
        bindRef: true,
        expectRelease: false,
      },
      {
        name: 'bindRef false leaking selectionRefId',
        raw: makeUniqueRawResult({}, { selectionRefId: 'ref-leaked' }),
        bindRef: false,
        expectRelease: true,
      },
      {
        name: 'non-unique status carrying preview with selectionRefId',
        raw: {
          ok: false,
          status: 'ambiguous',
          selector: '#title',
          matchCount: 2,
          preview: makeUniqueRawResult().preview,
          warnings: ['multiple-matches'],
        },
        bindRef: true,
        expectRelease: true,
      },
    ];

    for (const testCase of cases) {
      releasedOnTargets = [];
      dispatchResult = testCase.raw;
      const res = await runResolveAdvancedSelectorOnTab('#title', baseContext, testCase.bindRef);
      expect(res.ok, testCase.name).toBe(false);
      expect(res.status, testCase.name).toBe('error');
      expect(res.preview, testCase.name).toBeUndefined();
      if (testCase.expectRelease) {
        expect(releasedOnTargets.length, testCase.name).toBeGreaterThanOrEqual(1);
      } else {
        expect(releasedOnTargets.length, testCase.name).toBe(0);
      }
    }
  });
});
