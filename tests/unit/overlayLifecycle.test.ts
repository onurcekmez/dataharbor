import { afterEach, describe, expect, it } from 'vitest';
import {
  createOwnedHost,
  isMatchingOverlayToken,
  removeOwnedHost,
} from '../../src/browser/overlayLifecycle';
import type { PageContextToken } from '../../src/core/contracts/messages';

const makeToken = (
  requestId: string,
  sessionGen = 1,
  documentId = 'doc-1',
): PageContextToken => ({
  tabId: 1,
  frameId: 0,
  documentId,
  pageUrl: 'https://example.com/page',
  requestId,
  sessionGen,
});

afterEach(() => {
  document.querySelectorAll('#dh-test-overlay-host').forEach((el) => el.remove());
});

describe('shared overlay lifecycle and ownership', () => {
  it('never removes a pre-existing foreign host element sharing the same ID', () => {
    const foreign = document.createElement('div');
    foreign.id = 'dh-test-overlay-host';
    foreign.setAttribute('data-foreign', 'true');
    document.body.appendChild(foreign);

    expect(removeOwnedHost(foreign)).toBe(false);
    expect(foreign.isConnected).toBe(true);

    const { host, shadow } = createOwnedHost('dh-test-overlay-host', makeToken('req-1'));
    expect(shadow.mode).toBe('open');
    expect(host.getAttribute('data-dataharbor-owned')).toBe('true');
    expect(host.getAttribute('data-dataharbor-request-id')).toBe('req-1');
    document.body.appendChild(host);

    expect(removeOwnedHost(host)).toBe(true);
    expect(host.isConnected).toBe(false);
    expect(foreign.isConnected).toBe(true);
    expect(foreign.getAttribute('data-foreign')).toBe('true');
  });

  it('rejects mismatched requestId, sessionGen, or documentId tokens', () => {
    const active = makeToken('req-active', 2, 'doc-active');

    expect(isMatchingOverlayToken(active, { requestId: 'req-stale', sessionGen: 2, documentId: 'doc-active' })).toBe(false);
    expect(isMatchingOverlayToken(active, { requestId: 'req-active', sessionGen: 1, documentId: 'doc-active' })).toBe(false);
    expect(isMatchingOverlayToken(active, { requestId: 'req-active', sessionGen: 2, documentId: 'doc-other' })).toBe(false);
    expect(isMatchingOverlayToken(active, { requestId: 'req-active', sessionGen: 2, documentId: 'doc-active' })).toBe(true);
    expect(isMatchingOverlayToken(null, { requestId: 'req-active' })).toBe(true);
  });
});
