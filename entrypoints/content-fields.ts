import {
  extractAllFields,
  type FieldExtractionRequestItem,
} from '../src/core/extraction/fieldExtraction';

// Unlisted script: injected only on explicit user action via chrome.scripting.executeScript.
export default defineUnlistedScript(() => {
  const scope = globalThis as Record<string, unknown>;
  if (!scope.__DATAHARBOR_FIELDS__) {
    scope.__DATAHARBOR_FIELDS__ = {
      extract(
        fields: FieldExtractionRequestItem[],
        expectedUrl: string,
        requireElementIdentity = true,
      ) {
        if (window.location.href !== expectedUrl) {
          return { ok: false, status: 'stale-context', message: 'url-changed' };
        }
        const pickerApi = scope.__DATAHARBOR_PICKER__ as
          | { resolveRef?: (selectionRefId: string) => Element | null }
          | undefined;
        return extractAllFields(fields, document, window.location.href, document.title ?? '', {
          resolveElementRef: requireElementIdentity
            ? (selectionRefId) => pickerApi?.resolveRef?.(selectionRefId) ?? null
            : undefined,
          requireElementIdentity,
        });
      },
    };
  }
});
