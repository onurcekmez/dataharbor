import {
  areKeyFieldIdsEqual,
  buildFieldsIdentityKey,
  buildListRowIdentityKey,
  buildTextIdentityKey,
  canonicalizeMatchSnapshot,
  hashDedupeKey,
  normalizeKeyFieldIds,
  sha256Hex,
  type ComputedIdentityKey,
  type DedupeIdentityStatus,
  type DedupeMatchBasis,
  type DedupeReason,
} from '../../core/contracts/dedupe';
import {
  CheckSaveDuplicatesInputSchema,
  CheckSaveDuplicatesResponseSchema,
  areFieldSchemasCompatible,
  buildFieldsReviewPayload,
  buildListReviewPayload,
  buildTextReviewPayload,
  normalizeFieldColumns,
  sanitizeStoredProvenanceUrl,
  type CheckSaveDuplicatesResponse,
  type Dataset,
  type DatasetDedupeConfig,
  type DedupeCounts,
  type DuplicateCheckItem,
  type DuplicateMatchSummary,
  type ExpectedMatchEntry,
  type FieldColumn,
  type ListDataset,
  type OperationReceiptItem,
  type SaveDedupeOptions,
  type StoredRecord,
  type StoredTextRecord,
} from '../../core/contracts/storage';
import {
  type DataHarborDB,
  getSharedDb,
} from '../db';

export interface PreparedIdentityItem {
  index: number;
  key: ComputedIdentityKey;
  dedupeKey?: string;
}

export interface ResolvedIdentityItem {
  index: number;
  identityStatus: DedupeIdentityStatus;
  matchBasis: DedupeMatchBasis;
  reason?: DedupeReason;
  dedupeKey?: string;
  matchedRecords: StoredRecord[];
}

export function getRecordRevision(record: StoredRecord): number {
  return record.recordRevision ?? 1;
}

export function toDuplicateMatchSummary(record: StoredRecord): DuplicateMatchSummary {
  const summary: DuplicateMatchSummary = {
    id: record.id,
    revision: getRecordRevision(record),
    title: record.title,
    sanitizedUrl: record.provenance.sanitizedUrl,
    capturedAt: record.provenance.capturedAt,
    savedAt: record.provenance.savedAt,
  };
  if (record.updatedAt) {
    summary.updatedAt = record.updatedAt;
  }
  if (
    (record.recordKind === 'fields' || record.recordKind === 'list') &&
    record.template?.templateRevision
  ) {
    summary.templateRevision = record.template.templateRevision;
  }
  return summary;
}

export function buildCanonicalKeyForExistingRecord(
  record: StoredRecord,
  dataset: Dataset,
  options: {
    enableSelectionDedupe?: boolean;
    keyFieldIds?: string[];
  },
): ComputedIdentityKey {
  if (dataset.kind === 'text' && (record.recordKind ?? 'text') === 'text') {
    const textRec = record as StoredTextRecord;
    return buildTextIdentityKey({
      mode: textRec.mode,
      sanitizedUrl: textRec.provenance.sanitizedUrl,
      text: textRec.text,
      enableSelectionDedupe: options.enableSelectionDedupe,
    });
  }
  if (dataset.kind === 'fields' && record.recordKind === 'fields') {
    return buildFieldsIdentityKey({
      sanitizedUrl: record.provenance.sanitizedUrl,
      templateId: record.template?.templateId,
    });
  }
  if (dataset.kind === 'list' && record.recordKind === 'list') {
    return buildListRowIdentityKey({
      keyFieldIds: options.keyFieldIds ?? [],
      columns: dataset.columns,
      values: record.values,
    });
  }
  return {
    status: 'no-key',
    matchBasis: 'none',
    reason: 'no-list-key-configured',
  };
}

/**
 * Pre-computes SHA-256 `dedupeKey` values outside any IndexedDB transaction so
 * Chromium transactions never auto-commit while awaiting WebCrypto.
 */
export async function prepareIdentityItems(
  rawItems: ReadonlyArray<{ index: number; key: ComputedIdentityKey }>,
): Promise<PreparedIdentityItem[]> {
  const prepared: PreparedIdentityItem[] = [];
  for (const item of rawItems) {
    if (item.key.status === 'keyed') {
      prepared.push({
        index: item.index,
        key: item.key,
        dedupeKey: await hashDedupeKey(item.key.canonicalRawKey),
      });
    } else {
      prepared.push({
        index: item.index,
        key: item.key,
      });
    }
  }
  return prepared;
}

/**
 * Matches prepared incoming items against BOTH indexed records (via `[datasetId+dedupeKey]`)
 * AND historical unindexed records (via synchronous canonical raw-key equality).
 * Must contain zero async WebCrypto calls so the active IndexedDB transaction stays open.
 */
export async function resolveMatchesInTransaction(
  db: DataHarborDB,
  dataset: Dataset | undefined,
  preparedItems: ReadonlyArray<PreparedIdentityItem>,
  options: {
    enableSelectionDedupe?: boolean;
    keyFieldIds?: string[];
  },
): Promise<ResolvedIdentityItem[]> {
  const rawKeyCounts = new Map<string, number>();
  for (const item of preparedItems) {
    if (item.key.status === 'keyed') {
      rawKeyCounts.set(
        item.key.canonicalRawKey,
        (rawKeyCounts.get(item.key.canonicalRawKey) ?? 0) + 1,
      );
    }
  }

  const indexedByKey = new Map<string, StoredRecord[]>();
  const unindexedByCanonical = new Map<string, StoredRecord[]>();

  if (dataset) {
    const uniqueHashes = Array.from(
      new Set(
        preparedItems
          .filter((item) => item.key.status === 'keyed' && Boolean(item.dedupeKey))
          .map((item) => item.dedupeKey!),
      ),
    );

    if (uniqueHashes.length > 0) {
      const tuples = uniqueHashes.map((hash) => [dataset.id, hash] as [string, string]);
      const indexedRecords = await db.records.where('[datasetId+dedupeKey]').anyOf(tuples).toArray();
      for (const rec of indexedRecords) {
        if (!rec.dedupeKey) continue;
        const list = indexedByKey.get(rec.dedupeKey) ?? [];
        list.push(rec);
        indexedByKey.set(rec.dedupeKey, list);
      }
    }

    // Always include historical records missing `dedupeKey` using synchronous canonical matching.
    const shouldScanUnindexed = uniqueHashes.length > 0;
    if (shouldScanUnindexed) {
      const unindexedRecords = await db.records
        .where('datasetId')
        .equals(dataset.id)
        .filter((rec) => rec.dedupeKey === undefined)
        .toArray();
      for (const rec of unindexedRecords) {
        const recKey = buildCanonicalKeyForExistingRecord(rec, dataset, options);
        if (recKey.status !== 'keyed') continue;
        const list = unindexedByCanonical.get(recKey.canonicalRawKey) ?? [];
        list.push(rec);
        unindexedByCanonical.set(recKey.canonicalRawKey, list);
      }
    }
  }

  return preparedItems.map((item) => {
    if (item.key.status === 'no-key') {
      return {
        index: item.index,
        identityStatus: 'no-key',
        matchBasis: 'none',
        reason: item.key.reason,
        matchedRecords: [],
      };
    }
    if (item.key.status === 'ambiguous') {
      return {
        index: item.index,
        identityStatus: 'ambiguous',
        matchBasis: 'none',
        reason: item.key.reason,
        matchedRecords: [],
      };
    }

    const byId = new Map<string, StoredRecord>();
    if (item.dedupeKey) {
      for (const rec of indexedByKey.get(item.dedupeKey) ?? []) {
        byId.set(rec.id, rec);
      }
    }
    for (const rec of unindexedByCanonical.get(item.key.canonicalRawKey) ?? []) {
      byId.set(rec.id, rec);
    }
    const matchedRecords = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id));

    if ((rawKeyCounts.get(item.key.canonicalRawKey) ?? 0) > 1) {
      return {
        index: item.index,
        identityStatus: 'ambiguous',
        matchBasis: 'none',
        reason: 'duplicate-key-in-batch',
        dedupeKey: item.dedupeKey,
        matchedRecords,
      };
    }
    if (matchedRecords.length > 1) {
      return {
        index: item.index,
        identityStatus: 'ambiguous',
        matchBasis: 'none',
        reason: 'multiple-existing-matches',
        dedupeKey: item.dedupeKey,
        matchedRecords,
      };
    }
    if (matchedRecords.length === 1) {
      return {
        index: item.index,
        identityStatus: 'matched',
        matchBasis: item.key.matchBasis,
        reason: item.key.matchBasis === 'potential-url' ? 'potential-url-match' : undefined,
        dedupeKey: item.dedupeKey,
        matchedRecords,
      };
    }
    return {
      index: item.index,
      identityStatus: 'unique',
      matchBasis: item.key.matchBasis,
      dedupeKey: item.dedupeKey,
      matchedRecords: [],
    };
  });
}

export function toExpectedMatchEntries(
  resolved: ReadonlyArray<ResolvedIdentityItem>,
): ExpectedMatchEntry[] {
  return resolved.map((item) => ({
    index: item.index,
    identityStatus: item.identityStatus,
    matches: item.matchedRecords.map((rec) => ({
      id: rec.id,
      revision: getRecordRevision(rec),
    })),
  }));
}

export function buildMatchFingerprintPayload(
  datasetId: string | null,
  dedupeConfig: DatasetDedupeConfig | undefined,
  reviewPayload: Record<string, unknown>,
  entries: ReadonlyArray<ExpectedMatchEntry>,
): string {
  return JSON.stringify({
    v: 2,
    datasetId,
    dedupeConfig: dedupeConfig ?? null,
    reviewPayload,
    matches: JSON.parse(canonicalizeMatchSnapshot(entries)),
  });
}

export async function computeMatchFingerprint(
  datasetId: string | null,
  dedupeConfig: DatasetDedupeConfig | undefined,
  reviewPayload: Record<string, unknown>,
  entries: ReadonlyArray<ExpectedMatchEntry>,
): Promise<string> {
  return `sha256:${await sha256Hex(buildMatchFingerprintPayload(datasetId, dedupeConfig, reviewPayload, entries))}`;
}

export function validateDedupeDecision(
  dedupe: SaveDedupeOptions,
  resolved: ReadonlyArray<ResolvedIdentityItem>,
): { ok: true } | { ok: false; status: 'review-required' | 'match-changed' | 'ambiguous-resolution-required'; message: string } {
  const needsReview = dedupe.policy === 'skip' || dedupe.policy === 'update';
  const hasPartialReview =
    (dedupe.expectedMatches !== undefined) !== (dedupe.expectedMatchFingerprint !== undefined);

  if (needsReview && (!dedupe.expectedMatches || !dedupe.expectedMatchFingerprint)) {
    return {
      ok: false,
      status: 'review-required',
      message: 'expected-matches-and-fingerprint-required',
    };
  }
  if (hasPartialReview) {
    return {
      ok: false,
      status: 'review-required',
      message: 'expected-matches-and-fingerprint-required',
    };
  }

  if (dedupe.expectedMatches) {
    const expectedCanonical = canonicalizeMatchSnapshot(dedupe.expectedMatches);
    const actualCanonical = canonicalizeMatchSnapshot(toExpectedMatchEntries(resolved));
    if (expectedCanonical !== actualCanonical) {
      return {
        ok: false,
        status: 'match-changed',
        message: 'match-set-changed-since-review',
      };
    }
  }

  const hasAmbiguous = resolved.some((item) => item.identityStatus === 'ambiguous');
  if (hasAmbiguous && dedupe.policy !== 'keep' && !dedupe.ambiguousAction) {
    return {
      ok: false,
      status: 'ambiguous-resolution-required',
      message: 'ambiguous-identity-requires-explicit-action',
    };
  }

  return { ok: true };
}

export function resolveListDedupeConfig(
  existingDataset: ListDataset | undefined,
  requestedKeyFieldIds: ReadonlyArray<string> | undefined,
  columns: ReadonlyArray<FieldColumn>,
):
  | { ok: true; keyFieldIds: string[]; nextConfig?: DatasetDedupeConfig; shouldUpdateDatasetConfig: boolean }
  | { ok: false; status: 'dedupe-config-mismatch' | 'validation-error'; message: string } {
  const colIds = new Set(columns.map((c) => c.id));
  let normalizedRequested: string[] | undefined;
  if (requestedKeyFieldIds !== undefined) {
    if (requestedKeyFieldIds.some((id) => !colIds.has(id))) {
      return {
        ok: false,
        status: 'validation-error',
        message: 'invalid-key-field-id',
      };
    }
    normalizedRequested = normalizeKeyFieldIds(requestedKeyFieldIds, columns);
  }

  if (existingDataset?.dedupeConfig) {
    const existingCfg = existingDataset.dedupeConfig;
    if (existingCfg.mode === 'fields') {
      if (normalizedRequested && !areKeyFieldIdsEqual(existingCfg.keyFieldIds, normalizedRequested)) {
        return {
          ok: false,
          status: 'dedupe-config-mismatch',
          message: 'cannot-change-configured-dedupe-key',
        };
      }
      return {
        ok: true,
        keyFieldIds: existingCfg.keyFieldIds,
        nextConfig: existingCfg,
        shouldUpdateDatasetConfig: false,
      };
    }
    // Preserve explicit legacy `{ mode: 'none' }` rule immutability.
    if (normalizedRequested && normalizedRequested.length > 0) {
      return {
        ok: false,
        status: 'dedupe-config-mismatch',
        message: 'cannot-change-configured-dedupe-key',
      };
    }
    return {
      ok: true,
      keyFieldIds: [],
      nextConfig: existingCfg,
      shouldUpdateDatasetConfig: false,
    };
  }

  if (normalizedRequested && normalizedRequested.length > 0) {
    return {
      ok: true,
      keyFieldIds: normalizedRequested,
      nextConfig: { mode: 'fields', keyFieldIds: normalizedRequested },
      shouldUpdateDatasetConfig: true,
    };
  }

  // Keep unconfigured datasets uniformly `undefined` for both new and existing datasets
  // so no-key behavior is identical and an explicit key can be configured once later.
  return {
    ok: true,
    keyFieldIds: [],
    nextConfig: undefined,
    shouldUpdateDatasetConfig: false,
  };
}

export function summarizeReceiptItems(items: ReadonlyArray<OperationReceiptItem>): DedupeCounts {
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let kept = 0;
  let ambiguous = 0;
  for (const item of items) {
    if (item.isAmbiguous) ambiguous += 1;
    if (item.outcome === 'created') created += 1;
    else if (item.outcome === 'updated') updated += 1;
    else if (item.outcome === 'skipped' || item.outcome === 'ambiguous-skipped') skipped += 1;
    else kept += 1;
  }
  return { created, updated, skipped, kept, ambiguous };
}

export async function verifyExpectedFingerprintBeforeTx(
  dedupe: SaveDedupeOptions,
  datasetId: string | null,
  dedupeConfig: DatasetDedupeConfig | undefined,
  reviewPayload: Record<string, unknown>,
): Promise<'ok' | 'review-required' | 'match-changed'> {
  const needsReview = dedupe.policy === 'skip' || dedupe.policy === 'update';
  const hasPartialReview =
    (dedupe.expectedMatches !== undefined) !== (dedupe.expectedMatchFingerprint !== undefined);

  if (needsReview && (!dedupe.expectedMatches || !dedupe.expectedMatchFingerprint)) {
    return 'review-required';
  }
  if (hasPartialReview) {
    return 'review-required';
  }
  if (!dedupe.expectedMatchFingerprint || !dedupe.expectedMatches) {
    return 'ok';
  }
  const computed = await computeMatchFingerprint(
    datasetId,
    dedupeConfig,
    reviewPayload,
    dedupe.expectedMatches,
  );
  return computed === dedupe.expectedMatchFingerprint ? 'ok' : 'match-changed';
}

export async function checkSaveDuplicates(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<CheckSaveDuplicatesResponse> {
  const parsed = CheckSaveDuplicatesInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return CheckSaveDuplicatesResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-input',
    });
  }

  const input = parsed.data;

  try {
    // Phase 1: Look up dataset metadata & validate compatibility read-only (no writes).
    let existingDataset: Dataset | undefined;
    let effectiveDedupeConfig: DatasetDedupeConfig | undefined;
    let effectiveListKeyIds: string[] = [];

    if (input.target.kind === 'existing') {
      existingDataset = await db.datasets.get(input.target.datasetId);
      if (!existingDataset) {
        return CheckSaveDuplicatesResponseSchema.parse({
          ok: false,
          status: 'not-found',
          message: 'dataset-not-found',
        });
      }
      if (existingDataset.kind !== input.recordKind) {
        return CheckSaveDuplicatesResponseSchema.parse({
          ok: false,
          status: 'schema-mismatch',
          message: 'dataset-kind-mismatch',
        });
      }
      if (input.recordKind === 'fields' && existingDataset.kind === 'fields') {
        if (!areFieldSchemasCompatible(existingDataset.columns, normalizeFieldColumns(input.columns))) {
          return CheckSaveDuplicatesResponseSchema.parse({
            ok: false,
            status: 'schema-mismatch',
            message: 'schema-incompatible',
          });
        }
      }
      if (input.recordKind === 'list' && existingDataset.kind === 'list') {
        if (!areFieldSchemasCompatible(existingDataset.columns, normalizeFieldColumns(input.columns))) {
          return CheckSaveDuplicatesResponseSchema.parse({
            ok: false,
            status: 'schema-mismatch',
            message: 'schema-incompatible',
          });
        }
        const cfgResult = resolveListDedupeConfig(
          existingDataset,
          input.keyFieldIds,
          existingDataset.columns,
        );
        if (!cfgResult.ok) {
          return CheckSaveDuplicatesResponseSchema.parse({
            ok: false,
            status: cfgResult.status,
            message: cfgResult.message,
          });
        }
        effectiveDedupeConfig = cfgResult.nextConfig;
        effectiveListKeyIds = cfgResult.keyFieldIds;
      }
    } else if (input.recordKind === 'list') {
      const cfgResult = resolveListDedupeConfig(
        undefined,
        input.keyFieldIds,
        normalizeFieldColumns(input.columns),
      );
      if (!cfgResult.ok) {
        return CheckSaveDuplicatesResponseSchema.parse({
          ok: false,
          status: cfgResult.status,
          message: cfgResult.message,
        });
      }
      effectiveDedupeConfig = cfgResult.nextConfig;
      effectiveListKeyIds = cfgResult.keyFieldIds;
    }

    // Phase 2: Pre-compute SHA-256 identity keys strictly OUTSIDE any IndexedDB transaction.
    let rawKeyItems: Array<{ index: number; key: ComputedIdentityKey }> = [];
    if (input.recordKind === 'text') {
      rawKeyItems = [
        {
          index: 0,
          key: buildTextIdentityKey({
            mode: input.mode,
            sanitizedUrl: sanitizeStoredProvenanceUrl(input.sanitizedUrl),
            text: input.text,
            enableSelectionDedupe: input.enableSelectionDedupe,
          }),
        },
      ];
    } else if (input.recordKind === 'fields') {
      rawKeyItems = [
        {
          index: 0,
          key: buildFieldsIdentityKey({
            sanitizedUrl: sanitizeStoredProvenanceUrl(input.sanitizedUrl),
            templateId: input.template?.templateId ?? input.templateId,
          }),
        },
      ];
    } else {
      const normCols = normalizeFieldColumns(input.columns);
      rawKeyItems = input.rows.map((row) => ({
        index: row.rowIndex,
        key: buildListRowIdentityKey({
          keyFieldIds: effectiveListKeyIds,
          columns: normCols,
          values: row.values,
        }),
      }));
    }

    const preparedItems = await prepareIdentityItems(rawKeyItems);

    // Phase 3: Read-only transaction matching BOTH indexed and historical unindexed records.
    const resolvedItems = await db.transaction('r', [db.records], async () => {
      return resolveMatchesInTransaction(db, existingDataset, preparedItems, {
        enableSelectionDedupe:
          input.recordKind === 'text' ? input.enableSelectionDedupe : undefined,
        keyFieldIds: input.recordKind === 'list' ? effectiveListKeyIds : undefined,
      });
    });

    // Phase 4: Compute opaque payload-bound match fingerprint strictly OUTSIDE the IndexedDB transaction.
    let reviewPayload: Record<string, unknown>;
    if (input.recordKind === 'text') {
      reviewPayload = buildTextReviewPayload({
        target: input.target,
        mode: input.mode,
        strategy: input.strategy,
        title: input.title,
        text: input.text,
        isEdited: input.isEdited,
        warnings: input.warnings,
        sanitizedUrl: input.sanitizedUrl,
        capturedAt: input.capturedAt,
        enableSelectionDedupe: input.enableSelectionDedupe,
      });
    } else if (input.recordKind === 'fields') {
      reviewPayload = buildFieldsReviewPayload({
        target: input.target,
        title: input.title,
        columns: input.columns,
        values: input.values,
        warnings: input.warnings,
        sanitizedUrl: input.sanitizedUrl,
        capturedAt: input.capturedAt,
        templateId: input.templateId,
        template: input.template,
      });
    } else {
      reviewPayload = buildListReviewPayload({
        target: input.target,
        title: input.title,
        columns: input.columns,
        rows: input.rows,
        confirmedCount: input.confirmedCount,
        skippedCount: input.skippedCount,
        warnings: input.warnings,
        sanitizedUrl: input.sanitizedUrl,
        capturedAt: input.capturedAt,
        template: input.template,
        keyFieldIds: effectiveListKeyIds.length > 0 ? effectiveListKeyIds : undefined,
      });
    }
    const matchFingerprint = await computeMatchFingerprint(
      existingDataset?.id ?? null,
      effectiveDedupeConfig,
      reviewPayload,
      toExpectedMatchEntries(resolvedItems),
    );

    const items: DuplicateCheckItem[] = resolvedItems.map((item) => ({
      index: item.index,
      identityStatus: item.identityStatus,
      matchBasis: item.matchBasis,
      ...(item.reason ? { reason: item.reason } : {}),
      matches: item.matchedRecords.map(toDuplicateMatchSummary),
    }));

    let unique = 0;
    let matched = 0;
    let ambiguous = 0;
    let noKey = 0;
    for (const item of items) {
      if (item.identityStatus === 'unique') unique += 1;
      else if (item.identityStatus === 'matched') matched += 1;
      else if (item.identityStatus === 'ambiguous') ambiguous += 1;
      else noKey += 1;
    }

    return CheckSaveDuplicatesResponseSchema.parse({
      ok: true,
      status: 'checked',
      ...(existingDataset
        ? {
            datasetId: existingDataset.id,
            datasetRecordCount: existingDataset.recordCount,
          }
        : {}),
      ...(effectiveDedupeConfig ? { dedupeConfig: effectiveDedupeConfig } : {}),
      requiresExplicitResolution: matched > 0 || ambiguous > 0,
      matchFingerprint,
      summary: {
        total: items.length,
        unique,
        matched,
        ambiguous,
        noKey,
      },
      items,
    });
  } catch (error) {
    const err = error as { message?: string };
    return CheckSaveDuplicatesResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}
