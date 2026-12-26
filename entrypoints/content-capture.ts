import { extractReadablePage, extractSelectedText } from '../src/core/extraction/textCapture';
import type { CaptureMode, PageContextToken } from '../src/core/contracts/messages';

interface CaptureApi {
  capture: (mode: CaptureMode, context: PageContextToken) => unknown;
}

// Unlisted script: injected only on explicit user action via chrome.scripting.executeScript.
export default defineUnlistedScript(() => {
  const scope = globalThis as Record<string, unknown>;
  const api: CaptureApi = {
    capture(mode, context) {
      if (window.location.href !== context.pageUrl) {
        return { ok: false, status: 'stale-context', message: 'url-changed' };
      }

      const result =
        mode === 'selection'
          ? extractSelectedText(document, window.location.href)
          : extractReadablePage(document, window.location.href);

      if (!result.ok) {
        return {
          ok: false,
          status: result.error,
          charCount: result.charCount,
          maxChars: result.maxChars,
          message: result.message,
        };
      }

      return {
        ok: true,
        status: 'captured',
        snapshot: {
          title: result.title,
          text: result.text,
          sanitizedUrl: result.sanitizedUrl,
          mode,
          strategy: result.strategy,
          charCount: result.charCount,
          maxChars: result.maxChars,
          warnings: result.warnings,
          capturedAt: new Date().toISOString(),
        },
      };
    },
  };
  scope.__DATAHARBOR_CAPTURE__ = api;
});
