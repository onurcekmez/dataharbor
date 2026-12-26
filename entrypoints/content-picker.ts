import { createElementPickerController } from '../src/browser/elementPicker';

// Unlisted script: injected only on explicit user action via chrome.scripting.executeScript.
export default defineUnlistedScript(() => {
  const scope = globalThis as Record<string, unknown>;
  if (!scope.__DATAHARBOR_PICKER__) {
    scope.__DATAHARBOR_PICKER__ = createElementPickerController({
      onSelect(token, preview) {
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          chrome.runtime
            .sendMessage({
              type: 'ELEMENT_SELECTED',
              context: token,
              preview,
            })
            .catch(() => {
              // Side panel or worker may already be closed.
            });
        }
      },
      onCancel(token, reason) {
        if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
          chrome.runtime
            .sendMessage({
              type: 'SELECTION_CANCELLED',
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
          type: 'CHECK_SELECTION_LEASE',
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
