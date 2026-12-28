import { createListScopeOverlayController } from '../src/browser/listScopeOverlay';

// Unlisted script: injected only on explicit user action via chrome.scripting.executeScript.
export default defineUnlistedScript(() => {
  const scope = globalThis as Record<string, unknown>;
  if (!scope.__DATAHARBOR_LIST__) {
    scope.__DATAHARBOR_LIST__ = createListScopeOverlayController({
      onCancel(token, reason) {
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          chrome.runtime
            .sendMessage({
              type: 'LIST_OVERLAY_CANCELLED',
              context: token,
              reason,
            })
            .catch(() => {
              // Side panel or worker may already be closed.
            });
        }
      },
      async onLeaseCheck(token) {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
          return { active: false, reason: 'panel-closed' };
        }
        const response = (await chrome.runtime.sendMessage({
          type: 'CHECK_LIST_LEASE',
          context: token,
        })) as { active?: boolean; reason?: 'panel-closed' | 'lease-expired' } | undefined;
        if (!response || response.active !== true) {
          return { active: false, reason: response?.reason ?? 'panel-closed' };
        }
        return { active: true };
      },
    });
  }
});
