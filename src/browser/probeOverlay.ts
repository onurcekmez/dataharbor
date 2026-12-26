import type { PageContextToken } from '../core/contracts/messages';

export const OVERLAY_HOST_ID = 'dataharbor-probe-overlay-host';

export interface ProbeController {
  mount: (token: PageContextToken) => { ok: boolean; overlayId: string };
  unmount: (expectedToken?: Partial<Pick<PageContextToken, 'requestId' | 'sessionGen' | 'documentId'>>) => {
    ok: boolean;
    removed: boolean;
    reason?: 'token-mismatch';
  };
  isMounted: () => boolean;
}

export function createProbeController(
  onUserCancel?: (token: PageContextToken) => void,
): ProbeController {
  let activeToken: PageContextToken | null = null;
  let ownedHost: HTMLElement | null = null;
  let keydownHandler: ((event: KeyboardEvent) => void) | null = null;
  let navigationHandler: (() => void) | null = null;

  const detachListeners = (): void => {
    if (keydownHandler) {
      window.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
    if (navigationHandler) {
      window.removeEventListener('pagehide', navigationHandler);
      window.removeEventListener('hashchange', navigationHandler);
      window.removeEventListener('popstate', navigationHandler);
      navigationHandler = null;
    }
  };

  const removeOwnedOverlay = (): boolean => {
    detachListeners();
    let removed = false;
    // Remove only the exact DOM node created and owned by this controller.
    if (ownedHost && ownedHost.isConnected && ownedHost.getAttribute('data-dataharbor-owned') === 'true') {
      ownedHost.remove();
      removed = true;
    }
    ownedHost = null;
    activeToken = null;
    return removed;
  };

  const notifyAndRemove = (): void => {
    const cancelledToken = activeToken;
    removeOwnedOverlay();
    if (cancelledToken && onUserCancel) {
      onUserCancel(cancelledToken);
    }
  };

  return {
    mount(token: PageContextToken) {
      removeOwnedOverlay();
      activeToken = token;

      const host = document.createElement('div');
      host.id = OVERLAY_HOST_ID;
      host.setAttribute('data-dataharbor-owned', 'true');
      host.setAttribute('data-dataharbor-request-id', token.requestId);

      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = `
        :host {
          all: initial;
          position: fixed;
          inset: 0;
          z-index: 2147483647;
          pointer-events: none;
          font-family: system-ui, -apple-system, sans-serif;
        }
        .frame {
          position: fixed;
          inset: 6px;
          border: 2px solid #4338ca;
          border-radius: 6px;
          box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.8) inset;
          pointer-events: none;
        }
        .banner {
          position: fixed;
          top: 14px;
          right: 14px;
          display: flex;
          align-items: center;
          gap: 10px;
          background: #1c1b18;
          color: #ffffff;
          padding: 8px 12px;
          border-radius: 6px;
          font-size: 12px;
          line-height: 1.3;
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
          pointer-events: auto;
        }
        .close {
          background: #4338ca;
          color: #ffffff;
          border: none;
          border-radius: 4px;
          padding: 4px 8px;
          font-size: 11px;
          cursor: pointer;
        }
        .close:focus-visible {
          outline: 2px solid #ffffff;
          outline-offset: 2px;
        }
      `;

      const frame = document.createElement('div');
      frame.className = 'frame';
      frame.setAttribute('aria-hidden', 'true');

      const banner = document.createElement('div');
      banner.className = 'banner';
      banner.setAttribute('role', 'status');

      const label = document.createElement('span');
      label.textContent = 'DataHarbor probe active — press Esc to cancel';

      const closeButton = document.createElement('button');
      closeButton.className = 'close';
      closeButton.type = 'button';
      closeButton.textContent = 'Close';
      closeButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        notifyAndRemove();
      });

      keydownHandler = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          notifyAndRemove();
        }
      };
      navigationHandler = () => {
        notifyAndRemove();
      };

      window.addEventListener('keydown', keydownHandler, true);
      window.addEventListener('pagehide', navigationHandler);
      window.addEventListener('hashchange', navigationHandler);
      window.addEventListener('popstate', navigationHandler);

      banner.append(label, closeButton);
      shadow.append(style, frame, banner);
      document.documentElement.appendChild(host);
      ownedHost = host;

      return { ok: true, overlayId: OVERLAY_HOST_ID };
    },
    unmount(expectedToken) {
      if (expectedToken && activeToken) {
        if (
          (expectedToken.requestId !== undefined && expectedToken.requestId !== activeToken.requestId) ||
          (expectedToken.sessionGen !== undefined && expectedToken.sessionGen !== activeToken.sessionGen) ||
          (expectedToken.documentId !== undefined && expectedToken.documentId !== activeToken.documentId)
        ) {
          return { ok: false, removed: false, reason: 'token-mismatch' };
        }
      }
      const removed = removeOwnedOverlay();
      return { ok: true, removed };
    },
    isMounted() {
      return Boolean(ownedHost && ownedHost.isConnected);
    },
  };
}
