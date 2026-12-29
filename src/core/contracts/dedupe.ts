/**
 * Pure, Zod-free record-identity helpers for deduplication.
 *
 * Hashing uses collision-resistant WebCrypto SHA-256 and MUST be invoked
 * outside IndexedDB read/write transactions to prevent auto-commit
 * (`TransactionInactiveError`) in Chromium. Inside transactions, match
 * historical unindexed records via synchronous canonical raw-key equality.
 */

export type DedupePolicy = 'skip' | 'update' | 'keep';
export type DedupeAmbiguousAction = 'keep' | 'skip';
export type DedupeIdentityStatus = 'unique' | 'matched' | 'ambiguous' | 'no-key';
export type DedupeMatchBasis = 'none' | 'potential-url' | 'list-key';

export type DedupeReason =
  | 'no-sanitized-url'
  | 'selection-dedupe-disabled'
  | 'no-list-key-configured'
  | 'missing-key-field'
  | 'empty-key-field'
  | 'invalid-key-value'
  | 'duplicate-key-in-batch'
  | 'multiple-existing-matches'
  | 'potential-url-match';

export type KeyColumnLike = {
  id: string;
  extractionType: 'visible-text' | 'link-url' | 'image-url';
  dataType: 'text' | 'number' | 'url';
};

export type KeyValueLike = {
  fieldId: string;
  value: string | number | null;
  status: string;
};

export type ComputedIdentityKey =
  | {
      status: 'keyed';
      matchBasis: 'potential-url' | 'list-key';
      canonicalRawKey: string;
    }
  | {
      status: 'no-key';
      matchBasis: 'none';
      reason: 'selection-dedupe-disabled' | 'no-list-key-configured';
    }
  | {
      status: 'ambiguous';
      matchBasis: 'none';
      reason: 'no-sanitized-url' | 'missing-key-field' | 'empty-key-field' | 'invalid-key-value';
    };

/**
 * HTTP/HTTPS-only identity URL normalizer.
 * Lowercases scheme and host (via URL), strips credentials/query/fragment,
 * and preserves path case and leading zeros (e.g. `/item/00123` !== `/item/123`).
 */
export function normalizeUrlForIdentity(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Normalizes a text key value conservatively:
 * NFC normalization + whitespace collapsing + trim, while preserving
 * character casing and leading zeros (e.g. `"00123"` !== `"123"`, `"ABC"` !== `"abc"`).
 */
export function normalizeTextKeyValue(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * Computes a collision-resistant SHA-256 hex digest using WebCrypto.
 * Throws if WebCrypto is unavailable so new identity keys never silently fall back
 * to a weak non-cryptographic hash.
 */
export async function sha256Hex(canonical: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('webcrypto-unavailable');
  }
  const encoded = new TextEncoder().encode(canonical);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export async function hashDedupeKey(canonicalRawKey: string): Promise<string> {
  return `sha256:${await sha256Hex(canonicalRawKey)}`;
}

export function buildTextIdentityKey(params: {
  mode: 'page' | 'selection';
  sanitizedUrl: string | null;
  text: string;
  enableSelectionDedupe?: boolean;
}): ComputedIdentityKey {
  if (params.mode === 'selection' && !params.enableSelectionDedupe) {
    return {
      status: 'no-key',
      matchBasis: 'none',
      reason: 'selection-dedupe-disabled',
    };
  }
  const normalizedUrl = normalizeUrlForIdentity(params.sanitizedUrl);
  if (!normalizedUrl) {
    return {
      status: 'ambiguous',
      matchBasis: 'none',
      reason: 'no-sanitized-url',
    };
  }
  if (params.mode === 'selection') {
    const normalizedText = normalizeTextKeyValue(params.text);
    if (!normalizedText) {
      return {
        status: 'ambiguous',
        matchBasis: 'none',
        reason: 'empty-key-field',
      };
    }
    return {
      status: 'keyed',
      matchBasis: 'potential-url',
      canonicalRawKey: JSON.stringify(['v1', 'text', 'selection', normalizedUrl, normalizedText]),
    };
  }
  return {
    status: 'keyed',
    matchBasis: 'potential-url',
    canonicalRawKey: JSON.stringify(['v1', 'text', 'page', normalizedUrl]),
  };
}

export function buildFieldsIdentityKey(params: {
  sanitizedUrl: string | null;
  templateId?: string;
}): ComputedIdentityKey {
  const normalizedUrl = normalizeUrlForIdentity(params.sanitizedUrl);
  if (!normalizedUrl) {
    return {
      status: 'ambiguous',
      matchBasis: 'none',
      reason: 'no-sanitized-url',
    };
  }
  if (params.templateId) {
    return {
      status: 'keyed',
      matchBasis: 'potential-url',
      canonicalRawKey: JSON.stringify(['v1', 'fields', 'template', params.templateId, normalizedUrl]),
    };
  }
  return {
    status: 'keyed',
    matchBasis: 'potential-url',
    canonicalRawKey: JSON.stringify(['v1', 'fields', 'manual', normalizedUrl]),
  };
}

export function buildListRowIdentityKey(params: {
  keyFieldIds: ReadonlyArray<string>;
  columns: ReadonlyArray<KeyColumnLike>;
  values: ReadonlyArray<KeyValueLike>;
}): ComputedIdentityKey {
  if (params.keyFieldIds.length === 0) {
    return {
      status: 'no-key',
      matchBasis: 'none',
      reason: 'no-list-key-configured',
    };
  }

  const colMap = new Map(params.columns.map((c) => [c.id, c]));
  const valMap = new Map(params.values.map((v) => [v.fieldId, v]));
  const keyParts: Array<[string, string, string]> = [];

  for (const fieldId of params.keyFieldIds) {
    const col = colMap.get(fieldId);
    const val = valMap.get(fieldId);
    if (!col || !val || val.status !== 'ok' || val.value === null) {
      return {
        status: 'ambiguous',
        matchBasis: 'none',
        reason: 'missing-key-field',
      };
    }

    const isUrlSource =
      col.dataType === 'url' ||
      col.extractionType === 'link-url' ||
      col.extractionType === 'image-url';

    if (col.dataType === 'number') {
      if (
        typeof val.value !== 'number' ||
        !Number.isFinite(val.value) ||
        Math.abs(val.value) > Number.MAX_SAFE_INTEGER
      ) {
        return {
          status: 'ambiguous',
          matchBasis: 'none',
          reason: 'invalid-key-value',
        };
      }
      const normalizedNum = Object.is(val.value, -0) ? 0 : val.value;
      keyParts.push([fieldId, 'number', String(normalizedNum)]);
    } else if (isUrlSource) {
      if (typeof val.value !== 'string') {
        return {
          status: 'ambiguous',
          matchBasis: 'none',
          reason: 'invalid-key-value',
        };
      }
      const normalizedUrl = normalizeUrlForIdentity(val.value);
      if (!normalizedUrl) {
        return {
          status: 'ambiguous',
          matchBasis: 'none',
          reason: 'invalid-key-value',
        };
      }
      keyParts.push([fieldId, 'url', normalizedUrl]);
    } else {
      if (typeof val.value !== 'string') {
        return {
          status: 'ambiguous',
          matchBasis: 'none',
          reason: 'invalid-key-value',
        };
      }
      const normalizedText = normalizeTextKeyValue(val.value);
      if (normalizedText.length === 0) {
        return {
          status: 'ambiguous',
          matchBasis: 'none',
          reason: 'empty-key-field',
        };
      }
      keyParts.push([fieldId, 'text', normalizedText]);
    }
  }

  // Note: datasetId is intentionally excluded so keys can be hashed before a new
  // dataset ID is assigned; IndexedDB lookups are scoped via `[datasetId+dedupeKey]`.
  return {
    status: 'keyed',
    matchBasis: 'list-key',
    canonicalRawKey: JSON.stringify(['v1', 'list', keyParts]),
  };
}

export function normalizeKeyFieldIds(
  keyFieldIds: ReadonlyArray<string>,
  columns: ReadonlyArray<KeyColumnLike>,
): string[] {
  const columnOrder = new Map(columns.map((c, idx) => [c.id, idx]));
  const unique = Array.from(new Set(keyFieldIds));
  return unique.sort((a, b) => (columnOrder.get(a) ?? 0) - (columnOrder.get(b) ?? 0));
}

export function areKeyFieldIdsEqual(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

export interface ExpectedMatchEntryLike {
  index: number;
  identityStatus: DedupeIdentityStatus;
  matches: Array<{ id: string; revision: number }>;
}

export function canonicalizeMatchSnapshot(
  entries: ReadonlyArray<ExpectedMatchEntryLike>,
): string {
  const normalized = [...entries]
    .sort((a, b) => a.index - b.index)
    .map((entry) => ({
      index: entry.index,
      identityStatus: entry.identityStatus,
      matches: [...entry.matches]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((m) => ({ id: m.id, revision: m.revision })),
    }));
  return JSON.stringify(normalized);
}
