import { describe, expect, it } from 'vitest';
import {
  RuntimeRequestSchema,
  checkContextMatch,
  isSupportedHttpUrl,
  sanitizePageUrl,
  type PageContextToken,
} from '../../src/core/contracts/messages';
import { classifyTabUrl } from '../../src/browser/permissions';

describe('message contracts and temporal context matching', () => {
  const baseToken: PageContextToken = {
    tabId: 12,
    frameId: 0,
    documentId: 'doc-abc',
    pageUrl: 'https://example.com/articles/item?tab=1#top',
    requestId: 'req-1',
    sessionGen: 3,
  };

  it('accepts valid GET_ACTIVE_CONTEXT requests and rejects removed probe messages', () => {
    expect(
      RuntimeRequestSchema.safeParse({
        type: 'GET_ACTIVE_CONTEXT',
        requestId: 'ctx-1',
        sessionGen: 1,
      }).success,
    ).toBe(true);

    expect(
      RuntimeRequestSchema.safeParse({
        type: 'START_PROBE',
        context: baseToken,
      }).success,
    ).toBe(false);
    expect(
      RuntimeRequestSchema.safeParse({
        type: 'CANCEL_PROBE',
        context: baseToken,
      }).success,
    ).toBe(false);
    expect(
      RuntimeRequestSchema.safeParse({
        type: 'PROBE_CANCELLED_BY_USER',
        context: baseToken,
      }).success,
    ).toBe(false);
  });

  it('rejects malformed or unknown runtime messages', () => {
    expect(RuntimeRequestSchema.safeParse({ type: 'EVAL_JS', code: 'alert(1)' }).success).toBe(false);
    expect(
      RuntimeRequestSchema.safeParse({
        type: 'CAPTURE_TEXT',
        mode: 'page',
        context: { ...baseToken, tabId: -1 },
      }).success,
    ).toBe(false);
  });

  it('detects query and fragment changes as different page states', () => {
    expect(
      checkContextMatch(baseToken, {
        ...baseToken,
        pageUrl: 'https://example.com/articles/item?tab=2#top',
      }),
    ).toEqual({ matches: false, reason: 'url-changed' });

    expect(
      checkContextMatch(baseToken, {
        ...baseToken,
        pageUrl: 'https://example.com/articles/item?tab=1#details',
      }),
    ).toEqual({ matches: false, reason: 'url-changed' });
  });

  it('detects documentId changes and rejects missing documentId when expected', () => {
    expect(checkContextMatch(baseToken, baseToken)).toEqual({ matches: true });
    expect(checkContextMatch(baseToken, { ...baseToken, documentId: 'doc-xyz' })).toEqual({
      matches: false,
      reason: 'document-changed',
    });
    expect(checkContextMatch(baseToken, { ...baseToken, documentId: undefined })).toEqual({
      matches: false,
      reason: 'document-missing',
    });
  });

  it('detects tab, frame, session, and requestId mismatches', () => {
    expect(checkContextMatch(baseToken, { ...baseToken, tabId: 99 })).toEqual({
      matches: false,
      reason: 'tab-changed',
    });
    expect(checkContextMatch(baseToken, { ...baseToken, frameId: 2 })).toEqual({
      matches: false,
      reason: 'frame-changed',
    });
    expect(checkContextMatch(baseToken, { ...baseToken, sessionGen: 4 })).toEqual({
      matches: false,
      reason: 'session-changed',
    });
    expect(checkContextMatch(baseToken, { ...baseToken, requestId: 'req-other' })).toEqual({
      matches: false,
      reason: 'request-mismatch',
    });
  });

  it('sanitizes provenance URLs by stripping credentials, query, and fragment', () => {
    expect(sanitizePageUrl('https://user:pass@example.com/page?token=secret#section')).toBe(
      'https://example.com/page',
    );
    expect(sanitizePageUrl('chrome://extensions')).toBeNull();
    expect(sanitizePageUrl('javascript:alert(1)')).toBeNull();
  });

  it('classifies restricted and missing URLs safely', () => {
    expect(isSupportedHttpUrl('https://example.com/list')).toBe(true);
    expect(isSupportedHttpUrl('chrome://settings')).toBe(false);
    expect(classifyTabUrl(undefined)).toMatchObject({
      supported: false,
      reason: 'permission-missing',
    });
    expect(classifyTabUrl('chrome://extensions')).toMatchObject({
      supported: false,
      reason: 'restricted-protocol',
    });
    expect(classifyTabUrl('https://chromewebstore.google.com/detail/example')).toMatchObject({
      supported: false,
      reason: 'restricted-host',
    });
    expect(classifyTabUrl('https://example.com/page?foo=bar#h')).toMatchObject({
      supported: true,
      origin: 'https://example.com',
      sanitizedUrl: 'https://example.com/page',
    });
  });
});
