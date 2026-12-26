import { describe, expect, it } from 'vitest';
import { RuntimeRequestSchema } from '../../src/core/contracts/messages';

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
});
