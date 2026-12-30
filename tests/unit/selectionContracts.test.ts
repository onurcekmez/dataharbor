import { describe, expect, it } from 'vitest';
import { RuntimeRequestSchema } from '../../src/core/contracts/messages';
import { validateResolveAdvancedSelectorResponse } from '../../src/core/contracts/selection';

const validToken = {
  tabId: 1,
  frameId: 0,
  documentId: 'doc-1',
  pageUrl: 'https://example.com/item',
  requestId: 'sel-1',
  sessionGen: 1,
};

describe('selection message contracts', () => {
  it('accepts valid START_SELECTION, ELEMENT_SELECTED, and VALIDATE_SELECTOR messages', () => {
    expect(
      RuntimeRequestSchema.safeParse({ type: 'START_SELECTION', context: validToken }).success,
    ).toBe(true);

    expect(
      RuntimeRequestSchema.safeParse({
        type: 'VALIDATE_SELECTOR',
        selector: 'h1[data-testid="job-title"]',
        context: validToken,
      }).success,
    ).toBe(true);

    expect(
      RuntimeRequestSchema.safeParse({
        type: 'CHECK_SELECTION_LEASE',
        context: validToken,
      }).success,
    ).toBe(true);

    expect(
      RuntimeRequestSchema.safeParse({
        type: 'SELECTION_CANCELLED',
        context: validToken,
        reason: 'panel-closed',
      }).success,
    ).toBe(true);

    expect(
      RuntimeRequestSchema.safeParse({
        type: 'ELEMENT_SELECTED',
        context: validToken,
        preview: {
          selector: 'h1[data-testid="job-title"]',
          strategy: 'attribute',
          status: 'unique',
          matchCount: 1,
          matchesTarget: true,
          tagName: 'h1',
          textPreview: 'Senior Engineer',
          linkUrl: null,
          imageUrl: null,
          warnings: [],
        },
      }).success,
    ).toBe(true);
  });

  it('rejects oversized selectors and malformed selection payloads', () => {
    expect(
      RuntimeRequestSchema.safeParse({
        type: 'VALIDATE_SELECTOR',
        selector: 'a'.repeat(600),
        context: validToken,
      }).success,
    ).toBe(false);

    expect(
      RuntimeRequestSchema.safeParse({
        type: 'ELEMENT_SELECTED',
        context: { ...validToken, tabId: -1 },
        preview: {},
      }).success,
    ).toBe(false);
  });

  it('validates RESOLVE_ADVANCED_SELECTOR response invariants and bindRef semantics strictly', () => {
    const validPreview = {
      selectionRefId: 'ref-1',
      selector: '#title',
      strategy: 'id',
      status: 'unique',
      matchCount: 1,
      matchesTarget: true,
      tagName: 'h1',
      textPreview: 'Title',
      linkUrl: null,
      imageUrl: null,
      warnings: [],
    };
    const unboundPreview = {
      selector: '#title',
      strategy: 'id',
      status: 'unique',
      matchCount: 1,
      matchesTarget: true,
      tagName: 'h1',
      textPreview: 'Title',
      linkUrl: null,
      imageUrl: null,
      warnings: [],
    };

    expect(
      validateResolveAdvancedSelectorResponse(
        { ok: true, status: 'unique', selector: '#title', matchCount: 1, warnings: [], preview: validPreview },
        { selector: '#title', bindRef: true },
      ).ok,
    ).toBe(true);

    expect(
      validateResolveAdvancedSelectorResponse(
        { ok: true, status: 'unique', selector: '#title', matchCount: 1, warnings: [], preview: unboundPreview },
        { selector: '#title', bindRef: false },
      ).ok,
    ).toBe(true);

    // Rejects bindRef:false leaking selectionRefId and surfaces leakedRefId.
    const leaked = validateResolveAdvancedSelectorResponse(
      { ok: true, status: 'unique', selector: '#title', matchCount: 1, warnings: [], preview: validPreview },
      { selector: '#title', bindRef: false },
    );
    expect(leaked.ok).toBe(false);
    if (!leaked.ok) expect(leaked.leakedRefId).toBe('ref-1');

    // Rejects missing selectionRefId when bindRef:true.
    expect(
      validateResolveAdvancedSelectorResponse(
        { ok: true, status: 'unique', selector: '#title', matchCount: 1, warnings: [], preview: unboundPreview },
        { selector: '#title', bindRef: true },
      ).ok,
    ).toBe(false);

    // Rejects contradictory matchCount / ok / status / matchesTarget / non-unique preview.
    expect(
      validateResolveAdvancedSelectorResponse(
        { ok: true, status: 'unique', selector: '#title', matchCount: 2, warnings: [], preview: validPreview },
        { selector: '#title', bindRef: true },
      ).ok,
    ).toBe(false);
    expect(
      validateResolveAdvancedSelectorResponse(
        { ok: false, status: 'ambiguous', selector: '#title', matchCount: 1, warnings: [] },
        { selector: '#title', bindRef: true },
      ).ok,
    ).toBe(false);
    expect(
      validateResolveAdvancedSelectorResponse(
        { ok: false, status: 'ambiguous', selector: '#title', matchCount: 2, preview: validPreview, warnings: [] },
        { selector: '#title', bindRef: true },
      ).ok,
    ).toBe(false);
    expect(
      validateResolveAdvancedSelectorResponse(
        { ok: true, status: 'unique', selector: '#title', matchCount: 1, warnings: [], preview: { ...validPreview, matchesTarget: false } },
        { selector: '#title', bindRef: true },
      ).ok,
    ).toBe(false);
  });
});
