import type { PageContextToken } from '../core/contracts/messages';

export function isMatchingOverlayToken(
  activeToken: PageContextToken | null,
  expectedToken?: Partial<Pick<PageContextToken, 'requestId' | 'sessionGen' | 'documentId'>>,
): boolean {
  if (!expectedToken || !activeToken) {
    return true;
  }
  if (expectedToken.requestId !== undefined && expectedToken.requestId !== activeToken.requestId) {
    return false;
  }
  if (expectedToken.sessionGen !== undefined && expectedToken.sessionGen !== activeToken.sessionGen) {
    return false;
  }
  if (expectedToken.documentId !== undefined && expectedToken.documentId !== activeToken.documentId) {
    return false;
  }
  return true;
}

export function createOwnedHost(hostId: string, token: PageContextToken): {
  host: HTMLDivElement;
  shadow: ShadowRoot;
} {
  const host = document.createElement('div');
  host.id = hostId;
  host.setAttribute('data-dataharbor-owned', 'true');
  host.setAttribute('data-dataharbor-request-id', token.requestId);
  const shadow = host.attachShadow({ mode: 'open' });
  return { host, shadow };
}

export function removeOwnedHost(host: HTMLElement | null): boolean {
  // Remove only the exact DOM node created and owned by DataHarbor.
  if (host && host.isConnected && host.getAttribute('data-dataharbor-owned') === 'true') {
    host.remove();
    return true;
  }
  return false;
}
