import { createProbeController } from '../src/browser/probeOverlay';

// Unlisted script: injected only on explicit user action via chrome.scripting.executeScript.
export default defineUnlistedScript(() => {
  const scope = globalThis as Record<string, unknown>;
  if (!scope.__DATAHARBOR_PROBE__) {
    scope.__DATAHARBOR_PROBE__ = createProbeController((cancelledToken) => {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        chrome.runtime
          .sendMessage({
            type: 'PROBE_CANCELLED_BY_USER',
            context: cancelledToken,
          })
          .catch(() => {
            // Side panel may already be closed.
          });
      }
    });
  }
});
