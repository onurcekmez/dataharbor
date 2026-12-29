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
} from '../core/contracts/dedupe';
import {
  CheckSaveDuplicatesInputSchema,
  CheckSaveDuplicatesResponseSchema,
  LIST_ENTITY_SCHEMA_VERSION,
  OPERATION_RECEIPT_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION,
  SaveFieldsRecordInputSchema,
  SaveFieldsRecordResponseSchema,
  SaveListBatchInputSchema,
  SaveListBatchResponseSchema,
  SaveTextRecordInputSchema,
  SaveTextRecordResponseSchema,
  areFieldSchemasCompatible,
  buildDatasetNormalizedKey,
  buildFieldsReviewPayload,
  buildListReviewPayload,
  buildTextReviewPayload,
  computeFieldsSavePayloadHash,
  computeListSavePayloadHash,
  computeSavePayloadHash,
  deriveListRowOperationId,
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
  type FieldsDataset,
  type ListDataset,
  type OperationReceipt,
  type OperationReceiptItem,
  type RecordKind,
  type Run,
  type SaveDedupeOptions,
  type SaveFieldsRecordInput,
  type SaveFieldsRecordResponse,
  type SaveListBatchInput,
  type SaveListBatchResponse,
  type SaveTextRecordInput,
  type SaveTextRecordResponse,
  type StoredFieldsRecord,
  type StoredListRecord,
  type StoredRecord,
  type StoredTextRecord,
  type TextDataset,
} from '../core/contracts/storage';
import {
  DeleteTemplateInputSchema,
  DeleteTemplateResponseSchema,
  DuplicateTemplateInputSchema,
  DuplicateTemplateResponseSchema,
  MAX_TEMPLATE_NAME_CHARS,
  SaveListTemplateInputSchema,
  SaveTemplateInputSchema,
  SaveTemplateResponseSchema,
  TEMPLATE_SCHEMA_VERSION,
  UpdateListTemplateInputSchema,
  UpdateTemplateInputSchema,
  UpdateTemplateResponseSchema,
  buildTemplateNormalizedKey,
  hasListTemplateContentChanged,
  hasTemplateContentChanged,
  matchesSiteRule,
  normalizePathPrefix,
  normalizeTemplateFieldName,
  normalizeTemplateName,
  type DeleteTemplateResponse,
  type DuplicateTemplateResponse,
  type FieldsTemplate,
  type ListTemplate,
  type ListTemplateFieldDefinition,
  type SaveTemplateResponse,
  type SiteRule,
  type Template,
  type TemplateFieldDefinition,
  type UpdateTemplateResponse,
} from '../core/contracts/templates';
import { type DataHarborDB, getSharedDb } from './db';

function generateId(prefix: string): string {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function getRecordKind(record: StoredRecord | undefined): RecordKind | undefined {
  if (!record) {
    return undefined;
  }
  return record.recordKind ?? 'text';
}

function getRunKind(run: Run | undefined): RecordKind | undefined {
  if (!run) {
    return undefined;
  }
  return (
    run.recordKind ??
    (run.mode === 'list' ? 'list' : run.mode === 'fields' ? 'fields' : 'text')
  );
}

interface PreparedIdentityItem {
  index: number;
  key: ComputedIdentityKey;
  dedupeKey?: string;
}

interface ResolvedIdentityItem {
  index: number;
  identityStatus: DedupeIdentityStatus;
  matchBasis: DedupeMatchBasis;
  reason?: DedupeReason;
  dedupeKey?: string;
  matchedRecords: StoredRecord[];
}

function getRecordRevision(record: StoredRecord): number {
  return record.recordRevision ?? 1;
}

function toDuplicateMatchSummary(record: StoredRecord): DuplicateMatchSummary {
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

function buildCanonicalKeyForExistingRecord(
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
async function prepareIdentityItems(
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
async function resolveMatchesInTransaction(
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

function toExpectedMatchEntries(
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

function buildMatchFingerprintPayload(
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

async function computeMatchFingerprint(
  datasetId: string | null,
  dedupeConfig: DatasetDedupeConfig | undefined,
  reviewPayload: Record<string, unknown>,
  entries: ReadonlyArray<ExpectedMatchEntry>,
): Promise<string> {
  return `sha256:${await sha256Hex(buildMatchFingerprintPayload(datasetId, dedupeConfig, reviewPayload, entries))}`;
}

function validateDedupeDecision(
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

function resolveListDedupeConfig(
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

function summarizeReceiptItems(items: ReadonlyArray<OperationReceiptItem>): DedupeCounts {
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

async function verifyExpectedFingerprintBeforeTx(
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

export async function saveTextRecord(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<SaveTextRecordResponse> {
  const parsed = SaveTextRecordInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fallbackOp =
      rawInput &&
      typeof rawInput === 'object' &&
      typeof (rawInput as { operationId?: unknown }).operationId === 'string'
        ? (rawInput as { operationId: string }).operationId
        : 'unknown';
    return SaveTextRecordResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      operationId: fallbackOp || 'unknown',
      message: parsed.error.issues[0]?.message ?? 'invalid-input',
    });
  }

  const input: SaveTextRecordInput = parsed.data;
  const payloadHash = await computeSavePayloadHash(input);
  const safeUrl = sanitizeStoredProvenanceUrl(input.sanitizedUrl);

  // Strict idempotency precedence: check immutable receipt / legacy record BEFORE any
  // mutable dataset configuration, fingerprint, matching, or template validation.
  try {
    const preRetry = await db.transaction(
      'r',
      [db.datasets, db.runs, db.records, db.operationReceipts],
      async () => {
        const existingReceipt = await db.operationReceipts.get(input.operationId);
        if (existingReceipt) {
          if (
            existingReceipt.recordKind !== 'text' ||
            existingReceipt.payloadHash !== payloadHash
          ) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          if (
            input.target.kind === 'existing' &&
            existingReceipt.datasetId !== input.target.datasetId
          ) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-target-mismatch',
            });
          }
          const existingRun = await db.runs.where('operationId').equals(input.operationId).first();
          const existingDataset = await db.datasets.get(existingReceipt.datasetId);
          if (
            !existingRun ||
            existingRun.id !== existingReceipt.runId ||
            existingRun.payloadHash !== existingReceipt.payloadHash ||
            !existingDataset ||
            existingDataset.kind !== 'text'
          ) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'incomplete-or-inconsistent-receipt',
            });
          }
          return SaveTextRecordResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            run: existingRun,
            receipt: existingReceipt,
            counts: existingReceipt.counts,
          });
        }
        return null;
      },
    );
    if (preRetry) {
      return preRetry;
    }
  } catch {
    // Proceed to main transaction so storage failures surface uniformly.
  }

  // Pre-compute identity hashes and payload-bound fingerprint check strictly outside the IDB transaction.
  let preparedTextItems: PreparedIdentityItem[] = [];
  let preTxTextDatasetId: string | null = null;
  if (input.dedupe) {
    preparedTextItems = await prepareIdentityItems([
      {
        index: 0,
        key: buildTextIdentityKey({
          mode: input.mode,
          sanitizedUrl: safeUrl,
          text: input.text,
          enableSelectionDedupe: input.dedupe.enableSelectionDedupe,
        }),
      },
    ]);
    if (input.target.kind === 'existing') {
      preTxTextDatasetId = input.target.datasetId;
    }
    const textReviewPayload = buildTextReviewPayload({
      target: input.target,
      mode: input.mode,
      strategy: input.strategy,
      title: input.title,
      text: input.text,
      isEdited: input.isEdited,
      warnings: input.warnings,
      sanitizedUrl: safeUrl,
      capturedAt: input.capturedAt,
      enableSelectionDedupe: input.dedupe.enableSelectionDedupe,
    });
    const fpStatus = await verifyExpectedFingerprintBeforeTx(
      input.dedupe,
      preTxTextDatasetId,
      undefined,
      textReviewPayload,
    );
    if (fpStatus !== 'ok') {
      return SaveTextRecordResponseSchema.parse({
        ok: false,
        status: fpStatus,
        operationId: input.operationId,
        message:
          fpStatus === 'review-required'
            ? 'expected-matches-and-fingerprint-required'
            : 'match-fingerprint-mismatch',
      });
    }
  }

  try {
    return await db.transaction(
      'rw',
      [db.datasets, db.runs, db.records, db.operationReceipts],
      async () => {
        // 1. Immutable receipt retry check (never depends on mutable live record content).
        const existingReceipt = await db.operationReceipts.get(input.operationId);
        if (existingReceipt) {
          if (
            existingReceipt.recordKind !== 'text' ||
            existingReceipt.payloadHash !== payloadHash
          ) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          if (
            input.target.kind === 'existing' &&
            existingReceipt.datasetId !== input.target.datasetId
          ) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-target-mismatch',
            });
          }
          const existingRun = await db.runs.where('operationId').equals(input.operationId).first();
          const existingDataset = await db.datasets.get(existingReceipt.datasetId);
          if (
            !existingRun ||
            existingRun.id !== existingReceipt.runId ||
            existingRun.payloadHash !== existingReceipt.payloadHash ||
            !existingDataset ||
            existingDataset.kind !== 'text'
          ) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'incomplete-or-inconsistent-receipt',
            });
          }
          return SaveTextRecordResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            run: existingRun,
            receipt: existingReceipt,
            counts: existingReceipt.counts,
          });
        }

        // 2. Legacy idempotency check: same operationId with identical payload & kind returns saved result;
        // different payload or record kind returns conflict.
        const existingRecord = await db.records.where('operationId').equals(input.operationId).first();
        const existingRun = await db.runs.where('operationId').equals(input.operationId).first();

        if (existingRecord || existingRun) {
          const storedHash = existingRecord?.payloadHash ?? existingRun?.payloadHash;
          const storedKind = getRecordKind(existingRecord) ?? getRunKind(existingRun);
          if (storedKind !== 'text' || storedHash !== payloadHash) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          const existingDataset = existingRecord
            ? await db.datasets.get(existingRecord.datasetId)
            : existingRun
              ? await db.datasets.get(existingRun.datasetId)
              : undefined;
          return SaveTextRecordResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            record: existingRecord,
            run: existingRun,
          });
        }

        const now = new Date().toISOString();
        let existingFound: Dataset | undefined;
        if (input.target.kind === 'existing') {
          existingFound = await db.datasets.get(input.target.datasetId);
          if (!existingFound) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'not-found',
              operationId: input.operationId,
              message: 'dataset-not-found',
            });
          }
          if (existingFound.kind !== 'text') {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'schema-mismatch',
              operationId: input.operationId,
              message: 'dataset-kind-mismatch',
            });
          }
        }

        // 3. Dedupe-aware save path (writes immutable OperationReceipt).
        if (input.dedupe) {
          const resolved = await resolveMatchesInTransaction(
            db,
            existingFound,
            preparedTextItems,
            { enableSelectionDedupe: input.dedupe.enableSelectionDedupe },
          );
          const decision = validateDedupeDecision(input.dedupe, resolved);
          if (!decision.ok) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: decision.status,
              operationId: input.operationId,
              message: decision.message,
            });
          }

          const item = resolved[0]!;
          let dataset: TextDataset;
          if (existingFound && existingFound.kind === 'text') {
            dataset = existingFound;
          } else if (input.target.kind === 'new') {
            const normalizedKey = buildDatasetNormalizedKey('text', input.target.name);
            const duplicate = await db.datasets.where('normalizedKey').equals(normalizedKey).first();
            if (duplicate) {
              return SaveTextRecordResponseSchema.parse({
                ok: false,
                status: 'name-conflict',
                operationId: input.operationId,
                existingDatasetId: duplicate.id,
                message: 'dataset-name-exists',
              });
            }
            dataset = {
              id: generateId('ds'),
              schemaVersion: STORAGE_SCHEMA_VERSION,
              name: input.target.name,
              normalizedKey,
              kind: 'text',
              recordCount: 0,
              createdAt: now,
              updatedAt: now,
            };
          } else {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'not-found',
              operationId: input.operationId,
              message: 'dataset-not-found',
            });
          }

          const runId = generateId('run');
          const receiptItems: OperationReceiptItem[] = [];
          let resultRecord: StoredTextRecord | undefined;
          let recordCountDelta = 0;

          if (item.identityStatus === 'ambiguous') {
            const action = input.dedupe.policy === 'keep' ? 'keep' : input.dedupe.ambiguousAction!;
            if (action === 'skip') {
              receiptItems.push({
                index: 0,
                outcome: 'ambiguous-skipped',
                isAmbiguous: true,
                ...(item.reason ? { reason: item.reason } : {}),
                ...(item.matchedRecords.length > 0
                  ? { matchedRecordIds: item.matchedRecords.map((r) => r.id) }
                  : {}),
              });
            } else {
              resultRecord = {
                id: generateId('rec'),
                schemaVersion: STORAGE_SCHEMA_VERSION,
                recordKind: 'text',
                datasetId: dataset.id,
                runId,
                operationId: input.operationId,
                payloadHash,
                mode: input.mode,
                strategy: input.strategy,
                title: input.title,
                text: input.text,
                isEdited: input.isEdited,
                warnings: [...input.warnings],
                provenance: { sanitizedUrl: safeUrl, capturedAt: input.capturedAt, savedAt: now },
                ...(item.dedupeKey ? { dedupeKey: item.dedupeKey } : {}),
                recordRevision: 1,
                updatedAt: now,
                lastOperationId: input.operationId,
              };
              await db.records.add(resultRecord);
              recordCountDelta = 1;
              receiptItems.push({
                index: 0,
                outcome: 'ambiguous-kept',
                isAmbiguous: true,
                ...(item.reason ? { reason: item.reason } : {}),
                recordId: resultRecord.id,
                resultRevision: 1,
                ...(item.matchedRecords.length > 0
                  ? { matchedRecordIds: item.matchedRecords.map((r) => r.id) }
                  : {}),
              });
            }
          } else if (item.identityStatus === 'matched') {
            const targetPrev = item.matchedRecords[0] as StoredTextRecord;
            const prevRev = getRecordRevision(targetPrev);
            if (input.dedupe.policy === 'skip') {
              receiptItems.push({
                index: 0,
                outcome: 'skipped',
                isAmbiguous: false,
                ...(item.reason ? { reason: item.reason } : {}),
                matchedRecordIds: [targetPrev.id],
              });
            } else if (input.dedupe.policy === 'update') {
              // Preserve immutable creation/operation metadata while updating current content & provenance.
              const nextRev = prevRev + 1;
              resultRecord = {
                ...targetPrev,
                mode: input.mode,
                strategy: input.strategy,
                title: input.title,
                text: input.text,
                isEdited: input.isEdited,
                warnings: [...input.warnings],
                provenance: { sanitizedUrl: safeUrl, capturedAt: input.capturedAt, savedAt: now },
                ...(item.dedupeKey ? { dedupeKey: item.dedupeKey } : {}),
                recordRevision: nextRev,
                updatedAt: now,
                lastOperationId: input.operationId,
              };
              await db.records.put(resultRecord);
              receiptItems.push({
                index: 0,
                outcome: 'updated',
                isAmbiguous: false,
                ...(item.reason ? { reason: item.reason } : {}),
                recordId: resultRecord.id,
                previousRevision: prevRev,
                resultRevision: nextRev,
                matchedRecordIds: [targetPrev.id],
              });
            } else {
              resultRecord = {
                id: generateId('rec'),
                schemaVersion: STORAGE_SCHEMA_VERSION,
                recordKind: 'text',
                datasetId: dataset.id,
                runId,
                operationId: input.operationId,
                payloadHash,
                mode: input.mode,
                strategy: input.strategy,
                title: input.title,
                text: input.text,
                isEdited: input.isEdited,
                warnings: [...input.warnings],
                provenance: { sanitizedUrl: safeUrl, capturedAt: input.capturedAt, savedAt: now },
                ...(item.dedupeKey ? { dedupeKey: item.dedupeKey } : {}),
                recordRevision: 1,
                updatedAt: now,
                lastOperationId: input.operationId,
              };
              await db.records.add(resultRecord);
              recordCountDelta = 1;
              receiptItems.push({
                index: 0,
                outcome: 'kept',
                isAmbiguous: false,
                ...(item.reason ? { reason: item.reason } : {}),
                recordId: resultRecord.id,
                resultRevision: 1,
                matchedRecordIds: [targetPrev.id],
              });
            }
          } else {
            resultRecord = {
              id: generateId('rec'),
              schemaVersion: STORAGE_SCHEMA_VERSION,
              recordKind: 'text',
              datasetId: dataset.id,
              runId,
              operationId: input.operationId,
              payloadHash,
              mode: input.mode,
              strategy: input.strategy,
              title: input.title,
              text: input.text,
              isEdited: input.isEdited,
              warnings: [...input.warnings],
              provenance: { sanitizedUrl: safeUrl, capturedAt: input.capturedAt, savedAt: now },
              ...(item.dedupeKey ? { dedupeKey: item.dedupeKey } : {}),
              recordRevision: 1,
              updatedAt: now,
              lastOperationId: input.operationId,
            };
            await db.records.add(resultRecord);
            recordCountDelta = 1;
            receiptItems.push({
              index: 0,
              outcome: 'created',
              isAmbiguous: false,
              ...(item.reason ? { reason: item.reason } : {}),
              recordId: resultRecord.id,
              resultRevision: 1,
            });
          }

          const counts = summarizeReceiptItems(receiptItems);
          const nextDataset: TextDataset = {
            ...dataset,
            recordCount: dataset.recordCount + recordCountDelta,
            updatedAt: now,
          };
          if (existingFound) {
            await db.datasets.put(nextDataset);
          } else {
            await db.datasets.add(nextDataset);
          }

          const run: Run = {
            id: runId,
            schemaVersion: STORAGE_SCHEMA_VERSION,
            recordKind: 'text',
            datasetId: nextDataset.id,
            operationId: input.operationId,
            payloadHash,
            mode: input.mode,
            status: 'completed',
            recordCount: recordCountDelta,
            createdAt: now,
            dedupeSummary: { mode: input.dedupe.policy, counts },
          };
          const receipt: OperationReceipt = {
            operationId: input.operationId,
            schemaVersion: OPERATION_RECEIPT_SCHEMA_VERSION,
            recordKind: 'text',
            datasetId: nextDataset.id,
            runId,
            payloadHash,
            dedupeMode: input.dedupe.policy,
            ...(input.dedupe.ambiguousAction ? { ambiguousAction: input.dedupe.ambiguousAction } : {}),
            counts,
            items: receiptItems,
            datasetRecordCountAfter: nextDataset.recordCount,
            createdAt: now,
          };

          await db.runs.add(run);
          await db.operationReceipts.add(receipt);

          return SaveTextRecordResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: false,
            dataset: nextDataset,
            ...(resultRecord ? { record: resultRecord } : {}),
            run,
            receipt,
            counts,
          });
        }

        // 4. Legacy non-dedupe save path (exact pre-5A.1 behavior).
        let dataset: TextDataset;
        if (existingFound && existingFound.kind === 'text') {
          dataset = {
            ...existingFound,
            recordCount: existingFound.recordCount + 1,
            updatedAt: now,
          };
          await db.datasets.put(dataset);
        } else if (input.target.kind === 'new') {
          const normalizedKey = buildDatasetNormalizedKey('text', input.target.name);
          const duplicate = await db.datasets.where('normalizedKey').equals(normalizedKey).first();
          if (duplicate) {
            return SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'name-conflict',
              operationId: input.operationId,
              existingDatasetId: duplicate.id,
              message: 'dataset-name-exists',
            });
          }
          dataset = {
            id: generateId('ds'),
            schemaVersion: STORAGE_SCHEMA_VERSION,
            name: input.target.name,
            normalizedKey,
            kind: 'text',
            recordCount: 1,
            createdAt: now,
            updatedAt: now,
          };
          await db.datasets.add(dataset);
        } else {
          return SaveTextRecordResponseSchema.parse({
            ok: false,
            status: 'not-found',
            operationId: input.operationId,
            message: 'dataset-not-found',
          });
        }

        const run: Run = {
          id: generateId('run'),
          schemaVersion: STORAGE_SCHEMA_VERSION,
          recordKind: 'text',
          datasetId: dataset.id,
          operationId: input.operationId,
          payloadHash,
          mode: input.mode,
          status: 'completed',
          recordCount: 1,
          createdAt: now,
        };

        const record: StoredTextRecord = {
          id: generateId('rec'),
          schemaVersion: STORAGE_SCHEMA_VERSION,
          recordKind: 'text',
          datasetId: dataset.id,
          runId: run.id,
          operationId: input.operationId,
          payloadHash,
          mode: input.mode,
          strategy: input.strategy,
          title: input.title,
          text: input.text,
          isEdited: input.isEdited,
          warnings: [...input.warnings],
          provenance: {
            sanitizedUrl: safeUrl,
            capturedAt: input.capturedAt,
            savedAt: now,
          },
        };

        await db.runs.add(run);
        await db.records.add(record);

        return SaveTextRecordResponseSchema.parse({
          ok: true,
          status: 'saved',
          operationId: input.operationId,
          alreadySaved: false,
          dataset,
          record,
          run,
        });
      },
    );
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return SaveTextRecordResponseSchema.parse({
        ok: false,
        status: 'conflict',
        operationId: input.operationId,
        message: 'storage-constraint-conflict',
      });
    }
    return SaveTextRecordResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      operationId: input.operationId,
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function saveFieldsRecord(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<SaveFieldsRecordResponse> {
  const parsed = SaveFieldsRecordInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fallbackOp =
      rawInput &&
      typeof rawInput === 'object' &&
      typeof (rawInput as { operationId?: unknown }).operationId === 'string'
        ? (rawInput as { operationId: string }).operationId
        : 'unknown';
    return SaveFieldsRecordResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      operationId: fallbackOp || 'unknown',
      message: parsed.error.issues[0]?.message ?? 'invalid-input',
    });
  }

  const normalizedColumns = normalizeFieldColumns(parsed.data.columns);
  const input: SaveFieldsRecordInput = {
    ...parsed.data,
    columns: normalizedColumns,
  };
  const payloadHash = await computeFieldsSavePayloadHash(input);
  const safeUrl = sanitizeStoredProvenanceUrl(input.sanitizedUrl);

  // Strict idempotency precedence: check immutable receipt BEFORE any mutable checks.
  try {
    const preRetry = await db.transaction(
      'r',
      [db.datasets, db.runs, db.operationReceipts],
      async () => {
        const existingReceipt = await db.operationReceipts.get(input.operationId);
        if (existingReceipt) {
          if (
            existingReceipt.recordKind !== 'fields' ||
            existingReceipt.payloadHash !== payloadHash
          ) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          if (
            input.target.kind === 'existing' &&
            existingReceipt.datasetId !== input.target.datasetId
          ) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-target-mismatch',
            });
          }
          const existingRun = await db.runs.where('operationId').equals(input.operationId).first();
          const existingDataset = await db.datasets.get(existingReceipt.datasetId);
          if (
            !existingRun ||
            existingRun.id !== existingReceipt.runId ||
            existingRun.payloadHash !== existingReceipt.payloadHash ||
            !existingDataset ||
            existingDataset.kind !== 'fields'
          ) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'incomplete-or-inconsistent-receipt',
            });
          }
          return SaveFieldsRecordResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            run: existingRun,
            receipt: existingReceipt,
            counts: existingReceipt.counts,
          });
        }
        return null;
      },
    );
    if (preRetry) {
      return preRetry;
    }
  } catch {
    // Proceed to main transaction so storage failures surface uniformly.
  }

  // Pre-compute identity hashes and payload-bound fingerprint check strictly outside the IDB transaction.
  let preparedFieldsItems: PreparedIdentityItem[] = [];
  if (input.dedupe) {
    preparedFieldsItems = await prepareIdentityItems([
      {
        index: 0,
        key: buildFieldsIdentityKey({
          sanitizedUrl: safeUrl,
          templateId: input.template?.templateId,
        }),
      },
    ]);
    const preTxDatasetId = input.target.kind === 'existing' ? input.target.datasetId : null;
    const fieldsReviewPayload = buildFieldsReviewPayload({
      target: input.target,
      title: input.title,
      columns: input.columns,
      values: input.values,
      warnings: input.warnings,
      sanitizedUrl: safeUrl,
      capturedAt: input.capturedAt,
      template: input.template,
    });
    const fpStatus = await verifyExpectedFingerprintBeforeTx(
      input.dedupe,
      preTxDatasetId,
      undefined,
      fieldsReviewPayload,
    );
    if (fpStatus !== 'ok') {
      return SaveFieldsRecordResponseSchema.parse({
        ok: false,
        status: fpStatus,
        operationId: input.operationId,
        message:
          fpStatus === 'review-required'
            ? 'expected-matches-and-fingerprint-required'
            : 'match-fingerprint-mismatch',
      });
    }
  }

  try {
    return await db.transaction(
      'rw',
      [db.datasets, db.runs, db.records, db.templates, db.operationReceipts],
      async () => {
        // 1. Immutable receipt retry check (never depends on mutable live record content).
        const existingReceipt = await db.operationReceipts.get(input.operationId);
        if (existingReceipt) {
          if (
            existingReceipt.recordKind !== 'fields' ||
            existingReceipt.payloadHash !== payloadHash
          ) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          if (
            input.target.kind === 'existing' &&
            existingReceipt.datasetId !== input.target.datasetId
          ) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-target-mismatch',
            });
          }
          const existingRun = await db.runs.where('operationId').equals(input.operationId).first();
          const existingDataset = await db.datasets.get(existingReceipt.datasetId);
          if (
            !existingRun ||
            existingRun.id !== existingReceipt.runId ||
            existingRun.payloadHash !== existingReceipt.payloadHash ||
            !existingDataset ||
            existingDataset.kind !== 'fields'
          ) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'incomplete-or-inconsistent-receipt',
            });
          }
          return SaveFieldsRecordResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            run: existingRun,
            receipt: existingReceipt,
            counts: existingReceipt.counts,
          });
        }

        // 2. Legacy idempotency check.
        const existingRecord = await db.records.where('operationId').equals(input.operationId).first();
        const existingRun = await db.runs.where('operationId').equals(input.operationId).first();

        if (existingRecord || existingRun) {
          const storedHash = existingRecord?.payloadHash ?? existingRun?.payloadHash;
          const storedKind = getRecordKind(existingRecord) ?? getRunKind(existingRun);
          if (storedKind !== 'fields' || storedHash !== payloadHash) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          const existingDataset = existingRecord
            ? await db.datasets.get(existingRecord.datasetId)
            : existingRun
              ? await db.datasets.get(existingRun.datasetId)
              : undefined;
          return SaveFieldsRecordResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            record: existingRecord,
            run: existingRun,
          });
        }

        // Validate template provenance strictly for NEW operations so past records remain idempotent
        // even if templates are revised or deleted in future releases.
        if (input.template) {
          const tpl = await db.templates.get(input.template.templateId);
          if (!tpl) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'validation-error',
              operationId: input.operationId,
              message: 'template-not-found',
            });
          }
          if (tpl.mode !== 'fields') {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'validation-error',
              operationId: input.operationId,
              message: 'template-mode-mismatch',
            });
          }
          if (
            tpl.revision !== input.template.templateRevision ||
            tpl.name !== input.template.templateName
          ) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'validation-error',
              operationId: input.operationId,
              message: 'template-provenance-mismatch',
            });
          }
          const expectedCols = normalizeFieldColumns(
            tpl.fields.map((f) => ({
              id: f.id,
              name: f.name,
              extractionType: f.extractionType,
              dataType: f.dataType,
              ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
            })),
          );
          if (!areFieldSchemasCompatible(expectedCols, input.columns)) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'schema-mismatch',
              operationId: input.operationId,
              message: 'template-schema-mismatch',
            });
          }
          if (!safeUrl || !matchesSiteRule(tpl.siteRule, safeUrl)) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'validation-error',
              operationId: input.operationId,
              message: 'template-site-mismatch',
            });
          }
        }

        const now = new Date().toISOString();
        let existingFound: Dataset | undefined;
        if (input.target.kind === 'existing') {
          existingFound = await db.datasets.get(input.target.datasetId);
          if (!existingFound) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'not-found',
              operationId: input.operationId,
              message: 'dataset-not-found',
            });
          }
          if (existingFound.kind !== 'fields') {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'schema-mismatch',
              operationId: input.operationId,
              message: 'dataset-kind-mismatch',
            });
          }
          if (!areFieldSchemasCompatible(existingFound.columns, input.columns)) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'schema-mismatch',
              operationId: input.operationId,
              message: 'schema-incompatible',
            });
          }
        }

        // 3. Dedupe-aware save path.
        if (input.dedupe) {
          const resolved = await resolveMatchesInTransaction(
            db,
            existingFound,
            preparedFieldsItems,
            {},
          );
          const decision = validateDedupeDecision(input.dedupe, resolved);
          if (!decision.ok) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: decision.status,
              operationId: input.operationId,
              message: decision.message,
            });
          }

          let dataset: FieldsDataset;
          if (existingFound && existingFound.kind === 'fields') {
            dataset = existingFound;
          } else if (input.target.kind === 'new') {
            const normalizedKey = buildDatasetNormalizedKey('fields', input.target.name);
            const duplicate = await db.datasets.where('normalizedKey').equals(normalizedKey).first();
            if (duplicate) {
              return SaveFieldsRecordResponseSchema.parse({
                ok: false,
                status: 'name-conflict',
                operationId: input.operationId,
                existingDatasetId: duplicate.id,
                message: 'dataset-name-exists',
              });
            }
            dataset = {
              id: generateId('ds'),
              schemaVersion: STORAGE_SCHEMA_VERSION,
              name: input.target.name,
              normalizedKey,
              kind: 'fields',
              columns: input.columns,
              recordCount: 0,
              createdAt: now,
              updatedAt: now,
            };
          } else {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'not-found',
              operationId: input.operationId,
              message: 'dataset-not-found',
            });
          }

          const item = resolved[0]!;
          const runId = generateId('run');
          const receiptItems: OperationReceiptItem[] = [];
          let resultRecord: StoredFieldsRecord | undefined;
          let recordCountDelta = 0;

          const makeNewFieldsRecord = (): StoredFieldsRecord => ({
            id: generateId('rec'),
            schemaVersion: STORAGE_SCHEMA_VERSION,
            recordKind: 'fields',
            datasetId: dataset.id,
            runId,
            operationId: input.operationId,
            payloadHash,
            mode: 'fields',
            title: input.title,
            values: input.values.map((v) => ({
              fieldId: v.fieldId,
              value: v.value,
              status: v.status,
              rawValue: v.rawValue,
              warnings: [...v.warnings],
            })),
            warnings: [...input.warnings],
            provenance: { sanitizedUrl: safeUrl, capturedAt: input.capturedAt, savedAt: now },
            ...(input.template ? { template: { ...input.template } } : {}),
            ...(item.dedupeKey ? { dedupeKey: item.dedupeKey } : {}),
            recordRevision: 1,
            updatedAt: now,
            lastOperationId: input.operationId,
          });

          if (item.identityStatus === 'ambiguous') {
            const action = input.dedupe.policy === 'keep' ? 'keep' : input.dedupe.ambiguousAction!;
            if (action === 'skip') {
              receiptItems.push({
                index: 0,
                outcome: 'ambiguous-skipped',
                isAmbiguous: true,
                ...(item.reason ? { reason: item.reason } : {}),
                ...(item.matchedRecords.length > 0
                  ? { matchedRecordIds: item.matchedRecords.map((r) => r.id) }
                  : {}),
              });
            } else {
              resultRecord = makeNewFieldsRecord();
              await db.records.add(resultRecord);
              recordCountDelta = 1;
              receiptItems.push({
                index: 0,
                outcome: 'ambiguous-kept',
                isAmbiguous: true,
                ...(item.reason ? { reason: item.reason } : {}),
                recordId: resultRecord.id,
                resultRevision: 1,
                ...(item.matchedRecords.length > 0
                  ? { matchedRecordIds: item.matchedRecords.map((r) => r.id) }
                  : {}),
              });
            }
          } else if (item.identityStatus === 'matched') {
            const targetPrev = item.matchedRecords[0] as StoredFieldsRecord;
            const prevRev = getRecordRevision(targetPrev);
            if (input.dedupe.policy === 'skip') {
              receiptItems.push({
                index: 0,
                outcome: 'skipped',
                isAmbiguous: false,
                ...(item.reason ? { reason: item.reason } : {}),
                matchedRecordIds: [targetPrev.id],
              });
            } else if (input.dedupe.policy === 'update') {
              // Preserve immutable creation/operation metadata while updating current values & provenance.
              const nextRev = prevRev + 1;
              const updatedBase: StoredFieldsRecord = {
                ...targetPrev,
                title: input.title,
                values: input.values.map((v) => ({
                  fieldId: v.fieldId,
                  value: v.value,
                  status: v.status,
                  rawValue: v.rawValue,
                  warnings: [...v.warnings],
                })),
                warnings: [...input.warnings],
                provenance: { sanitizedUrl: safeUrl, capturedAt: input.capturedAt, savedAt: now },
                ...(item.dedupeKey ? { dedupeKey: item.dedupeKey } : {}),
                recordRevision: nextRev,
                updatedAt: now,
                lastOperationId: input.operationId,
              };
              if (input.template) {
                updatedBase.template = { ...input.template };
              } else {
                delete updatedBase.template;
              }
              resultRecord = updatedBase;
              await db.records.put(resultRecord);
              receiptItems.push({
                index: 0,
                outcome: 'updated',
                isAmbiguous: false,
                ...(item.reason ? { reason: item.reason } : {}),
                recordId: resultRecord.id,
                previousRevision: prevRev,
                resultRevision: nextRev,
                matchedRecordIds: [targetPrev.id],
              });
            } else {
              resultRecord = makeNewFieldsRecord();
              await db.records.add(resultRecord);
              recordCountDelta = 1;
              receiptItems.push({
                index: 0,
                outcome: 'kept',
                isAmbiguous: false,
                ...(item.reason ? { reason: item.reason } : {}),
                recordId: resultRecord.id,
                resultRevision: 1,
                matchedRecordIds: [targetPrev.id],
              });
            }
          } else {
            resultRecord = makeNewFieldsRecord();
            await db.records.add(resultRecord);
            recordCountDelta = 1;
            receiptItems.push({
              index: 0,
              outcome: 'created',
              isAmbiguous: false,
              ...(item.reason ? { reason: item.reason } : {}),
              recordId: resultRecord.id,
              resultRevision: 1,
            });
          }

          const counts = summarizeReceiptItems(receiptItems);
          const nextDataset: FieldsDataset = {
            ...dataset,
            recordCount: dataset.recordCount + recordCountDelta,
            updatedAt: now,
          };
          if (existingFound) {
            await db.datasets.put(nextDataset);
          } else {
            await db.datasets.add(nextDataset);
          }

          const run: Run = {
            id: runId,
            schemaVersion: STORAGE_SCHEMA_VERSION,
            recordKind: 'fields',
            datasetId: nextDataset.id,
            operationId: input.operationId,
            payloadHash,
            mode: 'fields',
            status: 'completed',
            recordCount: recordCountDelta,
            createdAt: now,
            ...(input.template ? { template: { ...input.template } } : {}),
            dedupeSummary: { mode: input.dedupe.policy, counts },
          };
          const receipt: OperationReceipt = {
            operationId: input.operationId,
            schemaVersion: OPERATION_RECEIPT_SCHEMA_VERSION,
            recordKind: 'fields',
            datasetId: nextDataset.id,
            runId,
            payloadHash,
            dedupeMode: input.dedupe.policy,
            ...(input.dedupe.ambiguousAction ? { ambiguousAction: input.dedupe.ambiguousAction } : {}),
            counts,
            items: receiptItems,
            datasetRecordCountAfter: nextDataset.recordCount,
            createdAt: now,
            ...(input.template ? { template: { ...input.template } } : {}),
          };

          await db.runs.add(run);
          await db.operationReceipts.add(receipt);

          return SaveFieldsRecordResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: false,
            dataset: nextDataset,
            ...(resultRecord ? { record: resultRecord } : {}),
            run,
            receipt,
            counts,
          });
        }

        // 4. Legacy non-dedupe save path (exact pre-5A.1 behavior).
        let dataset: FieldsDataset;
        if (existingFound && existingFound.kind === 'fields') {
          dataset = {
            ...existingFound,
            recordCount: existingFound.recordCount + 1,
            updatedAt: now,
          };
          await db.datasets.put(dataset);
        } else if (input.target.kind === 'new') {
          const normalizedKey = buildDatasetNormalizedKey('fields', input.target.name);
          const duplicate = await db.datasets.where('normalizedKey').equals(normalizedKey).first();
          if (duplicate) {
            return SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'name-conflict',
              operationId: input.operationId,
              existingDatasetId: duplicate.id,
              message: 'dataset-name-exists',
            });
          }
          dataset = {
            id: generateId('ds'),
            schemaVersion: STORAGE_SCHEMA_VERSION,
            name: input.target.name,
            normalizedKey,
            kind: 'fields',
            columns: input.columns,
            recordCount: 1,
            createdAt: now,
            updatedAt: now,
          };
          await db.datasets.add(dataset);
        } else {
          return SaveFieldsRecordResponseSchema.parse({
            ok: false,
            status: 'not-found',
            operationId: input.operationId,
            message: 'dataset-not-found',
          });
        }

        const run: Run = {
          id: generateId('run'),
          schemaVersion: STORAGE_SCHEMA_VERSION,
          recordKind: 'fields',
          datasetId: dataset.id,
          operationId: input.operationId,
          payloadHash,
          mode: 'fields',
          status: 'completed',
          recordCount: 1,
          createdAt: now,
          ...(input.template ? { template: { ...input.template } } : {}),
        };

        const record: StoredFieldsRecord = {
          id: generateId('rec'),
          schemaVersion: STORAGE_SCHEMA_VERSION,
          recordKind: 'fields',
          datasetId: dataset.id,
          runId: run.id,
          operationId: input.operationId,
          payloadHash,
          mode: 'fields',
          title: input.title,
          values: input.values.map((v) => ({
            fieldId: v.fieldId,
            value: v.value,
            status: v.status,
            rawValue: v.rawValue,
            warnings: [...v.warnings],
          })),
          warnings: [...input.warnings],
          provenance: {
            sanitizedUrl: safeUrl,
            capturedAt: input.capturedAt,
            savedAt: now,
          },
          ...(input.template ? { template: { ...input.template } } : {}),
        };

        await db.runs.add(run);
        await db.records.add(record);

        return SaveFieldsRecordResponseSchema.parse({
          ok: true,
          status: 'saved',
          operationId: input.operationId,
          alreadySaved: false,
          dataset,
          record,
          run,
        });
      },
    );
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return SaveFieldsRecordResponseSchema.parse({
        ok: false,
        status: 'conflict',
        operationId: input.operationId,
        message: 'storage-constraint-conflict',
      });
    }
    return SaveFieldsRecordResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      operationId: input.operationId,
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function saveListBatch(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<SaveListBatchResponse> {
  const parsed = SaveListBatchInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fallbackOp =
      rawInput &&
      typeof rawInput === 'object' &&
      typeof (rawInput as { operationId?: unknown }).operationId === 'string'
        ? (rawInput as { operationId: string }).operationId
        : 'unknown';
    return SaveListBatchResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      operationId: fallbackOp || 'unknown',
      message: parsed.error.issues[0]?.message ?? 'invalid-input',
    });
  }

  const normalizedColumns = normalizeFieldColumns(parsed.data.columns);
  const input: SaveListBatchInput = {
    ...parsed.data,
    columns: normalizedColumns,
  };
  const payloadHash = await computeListSavePayloadHash(input);
  const safeUrl = sanitizeStoredProvenanceUrl(input.sanitizedUrl);
  const expectedRowKeys = input.rows.map((row) => ({
    rowIndex: row.rowIndex,
    operationId: deriveListRowOperationId(input.operationId, row.rowIndex),
  }));

  // Strict idempotency precedence: resolve completed immutable receipt OR legacy operation
  // BEFORE mutable dataset dedupeConfig, fingerprint, matching, or template validation.
  try {
    const preRetry = await db.transaction(
      'r',
      [db.datasets, db.runs, db.records, db.operationReceipts],
      async () => {
        const existingReceipt = await db.operationReceipts.get(input.operationId);
        if (existingReceipt) {
          if (
            existingReceipt.recordKind !== 'list' ||
            existingReceipt.payloadHash !== payloadHash
          ) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          if (
            input.target.kind === 'existing' &&
            existingReceipt.datasetId !== input.target.datasetId
          ) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-target-mismatch',
            });
          }
          const existingRun = await db.runs.where('operationId').equals(input.operationId).first();
          const existingDataset = await db.datasets.get(existingReceipt.datasetId);
          if (
            !existingRun ||
            existingRun.id !== existingReceipt.runId ||
            existingRun.payloadHash !== existingReceipt.payloadHash ||
            !existingDataset ||
            existingDataset.kind !== 'list'
          ) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'incomplete-or-inconsistent-receipt',
            });
          }
          return SaveListBatchResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            run: existingRun,
            receipt: existingReceipt,
            counts: existingReceipt.counts,
            savedCount: existingReceipt.counts.created + existingReceipt.counts.kept,
            skippedCount: input.skippedCount,
          });
        }

        const existingRun = await db.runs.where('operationId').equals(input.operationId).first();
        if (existingRun) {
          if (getRunKind(existingRun) !== 'list' || existingRun.payloadHash !== payloadHash) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          if (input.target.kind === 'existing' && existingRun.datasetId !== input.target.datasetId) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-target-mismatch',
            });
          }
          const existingDataset = await db.datasets.get(existingRun.datasetId);
          const existingRecords = await db.records.where('runId').equals(existingRun.id).toArray();
          const sortedExisting = existingRecords
            .filter((rec): rec is StoredListRecord => getRecordKind(rec) === 'list')
            .sort((a, b) => a.rowIndex - b.rowIndex);
          const isConsistent =
            Boolean(existingDataset) &&
            existingDataset!.kind === 'list' &&
            existingRun.recordCount === input.rows.length &&
            existingRecords.length === input.rows.length &&
            sortedExisting.length === input.rows.length &&
            sortedExisting.every((rec, idx) => {
              const expected = expectedRowKeys[idx]!;
              return (
                rec.datasetId === existingRun.datasetId &&
                rec.runId === existingRun.id &&
                rec.recordKind === 'list' &&
                rec.payloadHash === payloadHash &&
                rec.batchOperationId === input.operationId &&
                rec.rowIndex === expected.rowIndex &&
                rec.operationId === expected.operationId
              );
            });
          if (!isConsistent) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'incomplete-or-inconsistent-batch',
            });
          }
          return SaveListBatchResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            run: existingRun,
            records: sortedExisting,
            savedCount: sortedExisting.length,
            skippedCount: input.skippedCount,
          });
        }
        return null;
      },
    );
    if (preRetry) {
      return preRetry;
    }
  } catch {
    // Proceed to main transaction so storage failures surface uniformly.
  }

  // Pre-compute list identity keys & payload-bound fingerprint check strictly outside any IDB transaction.
  let preparedListItems: PreparedIdentityItem[] = [];
  let preTxListConfigSnapshot: string | null = null;
  let preTxListKeyFieldIds: string[] = [];
  if (input.dedupe) {
    let preTxExistingList: ListDataset | undefined;
    if (input.target.kind === 'existing') {
      const found = await db.datasets.get(input.target.datasetId);
      if (found && found.kind === 'list') {
        preTxExistingList = found;
      }
    }
    const preCfg = resolveListDedupeConfig(
      preTxExistingList,
      input.dedupe.keyFieldIds,
      preTxExistingList ? preTxExistingList.columns : input.columns,
    );
    if (!preCfg.ok) {
      return SaveListBatchResponseSchema.parse({
        ok: false,
        status: preCfg.status,
        operationId: input.operationId,
        message: preCfg.message,
      });
    }
    preTxListKeyFieldIds = preCfg.keyFieldIds;
    preTxListConfigSnapshot = JSON.stringify(preCfg.nextConfig ?? null);
    preparedListItems = await prepareIdentityItems(
      input.rows.map((row) => ({
        index: row.rowIndex,
        key: buildListRowIdentityKey({
          keyFieldIds: preCfg.keyFieldIds,
          columns: input.columns,
          values: row.values,
        }),
      })),
    );
    const listReviewPayload = buildListReviewPayload({
      target: input.target,
      title: input.title,
      columns: input.columns,
      rows: input.rows,
      confirmedCount: input.confirmedCount,
      skippedCount: input.skippedCount,
      warnings: input.warnings,
      sanitizedUrl: safeUrl,
      capturedAt: input.capturedAt,
      template: input.template,
      keyFieldIds: preCfg.keyFieldIds.length > 0 ? preCfg.keyFieldIds : undefined,
    });
    const fpStatus = await verifyExpectedFingerprintBeforeTx(
      input.dedupe,
      preTxExistingList?.id ?? null,
      preCfg.nextConfig,
      listReviewPayload,
    );
    if (fpStatus !== 'ok') {
      return SaveListBatchResponseSchema.parse({
        ok: false,
        status: fpStatus,
        operationId: input.operationId,
        message:
          fpStatus === 'review-required'
            ? 'expected-matches-and-fingerprint-required'
            : 'match-fingerprint-mismatch',
      });
    }
  }

  try {
    return await db.transaction(
      'rw',
      [db.datasets, db.runs, db.records, db.templates, db.operationReceipts],
      async () => {
        // 1. Immutable receipt retry check (handles all-skipped & mixed batches without reading mutable records).
        const existingReceipt = await db.operationReceipts.get(input.operationId);
        if (existingReceipt) {
          if (
            existingReceipt.recordKind !== 'list' ||
            existingReceipt.payloadHash !== payloadHash
          ) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          if (
            input.target.kind === 'existing' &&
            existingReceipt.datasetId !== input.target.datasetId
          ) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-target-mismatch',
            });
          }
          const existingRun = await db.runs.where('operationId').equals(input.operationId).first();
          const existingDataset = await db.datasets.get(existingReceipt.datasetId);
          if (
            !existingRun ||
            existingRun.id !== existingReceipt.runId ||
            existingRun.payloadHash !== existingReceipt.payloadHash ||
            !existingDataset ||
            existingDataset.kind !== 'list'
          ) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'incomplete-or-inconsistent-receipt',
            });
          }
          return SaveListBatchResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            run: existingRun,
            receipt: existingReceipt,
            counts: existingReceipt.counts,
            savedCount: existingReceipt.counts.created + existingReceipt.counts.kept,
            skippedCount: input.skippedCount,
          });
        }

        // 2. Legacy idempotency check.
        const existingRun = await db.runs.where('operationId').equals(input.operationId).first();
        const existingBatchRecord = await db.records.where('operationId').equals(input.operationId).first();

        if (existingRun) {
          if (getRunKind(existingRun) !== 'list' || existingRun.payloadHash !== payloadHash) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-payload-mismatch',
            });
          }
          if (input.target.kind === 'existing' && existingRun.datasetId !== input.target.datasetId) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'operation-target-mismatch',
            });
          }

          const existingDataset = await db.datasets.get(existingRun.datasetId);
          const existingRecords = await db.records.where('runId').equals(existingRun.id).toArray();
          const sortedExisting = existingRecords
            .filter((rec): rec is StoredListRecord => getRecordKind(rec) === 'list')
            .sort((a, b) => a.rowIndex - b.rowIndex);

          // Verify immutable structural identity (not mutable values/provenance) so later updates
          // to a row never invalidate legacy creation retries.
          const isConsistent =
            Boolean(existingDataset) &&
            existingDataset!.kind === 'list' &&
            existingRun.recordCount === input.rows.length &&
            existingRecords.length === input.rows.length &&
            sortedExisting.length === input.rows.length &&
            sortedExisting.every((rec, idx) => {
              const expected = expectedRowKeys[idx]!;
              return (
                rec.datasetId === existingRun.datasetId &&
                rec.runId === existingRun.id &&
                rec.recordKind === 'list' &&
                rec.payloadHash === payloadHash &&
                rec.batchOperationId === input.operationId &&
                rec.rowIndex === expected.rowIndex &&
                rec.operationId === expected.operationId
              );
            });

          if (!isConsistent) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'incomplete-or-inconsistent-batch',
            });
          }

          return SaveListBatchResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: true,
            dataset: existingDataset,
            run: existingRun,
            records: sortedExisting,
            savedCount: sortedExisting.length,
            skippedCount: input.skippedCount,
          });
        }

        // Cross-kind collision: batch operationId already used as a record operationId.
        if (existingBatchRecord) {
          return SaveListBatchResponseSchema.parse({
            ok: false,
            status: 'conflict',
            operationId: input.operationId,
            message: 'operation-payload-mismatch',
          });
        }

        // Derived row operationId collision check across BOTH runs and records tables.
        for (const expected of expectedRowKeys) {
          const dupRec = await db.records.where('operationId').equals(expected.operationId).first();
          const dupRun = await db.runs.where('operationId').equals(expected.operationId).first();
          if (dupRec || dupRun) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'conflict',
              operationId: input.operationId,
              message: 'row-operation-id-conflict',
            });
          }
        }

        // Validate list template provenance strictly for NEW batches so past records remain
        // idempotent even if templates are revised or deleted later.
        if (input.template) {
          const tpl = await db.templates.get(input.template.templateId);
          if (!tpl) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'validation-error',
              operationId: input.operationId,
              message: 'template-not-found',
            });
          }
          if (tpl.mode !== 'list') {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'validation-error',
              operationId: input.operationId,
              message: 'template-mode-mismatch',
            });
          }
          if (
            tpl.revision !== input.template.templateRevision ||
            tpl.name !== input.template.templateName
          ) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'validation-error',
              operationId: input.operationId,
              message: 'template-provenance-mismatch',
            });
          }
          const expectedCols = normalizeFieldColumns(
            tpl.fields.map((f) => ({
              id: f.id,
              name: f.name,
              extractionType: f.extractionType,
              dataType: f.dataType,
              ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
            })),
          );
          if (!areFieldSchemasCompatible(expectedCols, input.columns)) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'schema-mismatch',
              operationId: input.operationId,
              message: 'template-schema-mismatch',
            });
          }
          if (!safeUrl || !matchesSiteRule(tpl.siteRule, safeUrl)) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'validation-error',
              operationId: input.operationId,
              message: 'template-site-mismatch',
            });
          }
        }

        const now = new Date().toISOString();
        let existingFound: Dataset | undefined;
        if (input.target.kind === 'existing') {
          existingFound = await db.datasets.get(input.target.datasetId);
          if (!existingFound) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'not-found',
              operationId: input.operationId,
              message: 'dataset-not-found',
            });
          }
          if (existingFound.kind !== 'list') {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'schema-mismatch',
              operationId: input.operationId,
              message: 'dataset-kind-mismatch',
            });
          }
          if (!areFieldSchemasCompatible(existingFound.columns, input.columns)) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'schema-mismatch',
              operationId: input.operationId,
              message: 'schema-incompatible',
            });
          }
        }

        // 3. Dedupe-aware list batch path (mixed/all-skipped/update/keep supported atomically).
        if (input.dedupe) {
          const existingList = existingFound?.kind === 'list' ? existingFound : undefined;
          const liveCfg = resolveListDedupeConfig(
            existingList,
            input.dedupe.keyFieldIds,
            existingList ? existingList.columns : input.columns,
          );
          if (!liveCfg.ok) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: liveCfg.status,
              operationId: input.operationId,
              message: liveCfg.message,
            });
          }
          if (
            JSON.stringify(liveCfg.nextConfig ?? null) !== preTxListConfigSnapshot ||
            !areKeyFieldIdsEqual(liveCfg.keyFieldIds, preTxListKeyFieldIds)
          ) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'match-changed',
              operationId: input.operationId,
              message: 'dedupe-config-changed-since-review',
            });
          }

          const resolved = await resolveMatchesInTransaction(
            db,
            existingList,
            preparedListItems,
            { keyFieldIds: liveCfg.keyFieldIds },
          );
          const decision = validateDedupeDecision(input.dedupe, resolved);
          if (!decision.ok) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: decision.status,
              operationId: input.operationId,
              message: decision.message,
            });
          }

          let dataset: ListDataset;
          if (existingList) {
            dataset = existingList;
          } else if (input.target.kind === 'new') {
            const normalizedKey = buildDatasetNormalizedKey('list', input.target.name);
            const duplicate = await db.datasets.where('normalizedKey').equals(normalizedKey).first();
            if (duplicate) {
              return SaveListBatchResponseSchema.parse({
                ok: false,
                status: 'name-conflict',
                operationId: input.operationId,
                existingDatasetId: duplicate.id,
                message: 'dataset-name-exists',
              });
            }
            dataset = {
              id: generateId('ds'),
              schemaVersion: LIST_ENTITY_SCHEMA_VERSION,
              name: input.target.name,
              normalizedKey,
              kind: 'list',
              columns: input.columns,
              recordCount: 0,
              createdAt: now,
              updatedAt: now,
              ...(liveCfg.nextConfig ? { dedupeConfig: liveCfg.nextConfig } : {}),
            };
          } else {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'not-found',
              operationId: input.operationId,
              message: 'dataset-not-found',
            });
          }

          const runId = generateId('run');
          const receiptItems: OperationReceiptItem[] = [];
          const recordsToAdd: StoredListRecord[] = [];
          const recordsToPut: StoredListRecord[] = [];
          const returnedRecords: StoredListRecord[] = [];
          let recordCountDelta = 0;

          for (let i = 0; i < input.rows.length; i += 1) {
            const row = input.rows[i]!;
            const item = resolved[i]!;
            const rowOpId = deriveListRowOperationId(input.operationId, row.rowIndex);

            const makeNewRowRecord = (): StoredListRecord => ({
              id: generateId('rec'),
              schemaVersion: LIST_ENTITY_SCHEMA_VERSION,
              recordKind: 'list',
              datasetId: dataset.id,
              runId,
              operationId: rowOpId,
              batchOperationId: input.operationId,
              rowIndex: row.rowIndex,
              payloadHash,
              mode: 'list',
              title: input.title,
              values: row.values.map((v) => ({
                fieldId: v.fieldId,
                value: v.value,
                status: v.status,
                rawValue: v.rawValue,
                warnings: [...v.warnings],
              })),
              warnings: [...row.warnings],
              provenance: { sanitizedUrl: safeUrl, capturedAt: input.capturedAt, savedAt: now },
              ...(input.template ? { template: { ...input.template } } : {}),
              ...(item.dedupeKey ? { dedupeKey: item.dedupeKey } : {}),
              recordRevision: 1,
              updatedAt: now,
              lastOperationId: input.operationId,
            });

            if (item.identityStatus === 'ambiguous') {
              const action = input.dedupe.policy === 'keep' ? 'keep' : input.dedupe.ambiguousAction!;
              if (action === 'skip') {
                receiptItems.push({
                  index: row.rowIndex,
                  rowIndex: row.rowIndex,
                  rowOperationId: rowOpId,
                  outcome: 'ambiguous-skipped',
                  isAmbiguous: true,
                  ...(item.reason ? { reason: item.reason } : {}),
                  ...(item.matchedRecords.length > 0
                    ? { matchedRecordIds: item.matchedRecords.map((r) => r.id) }
                    : {}),
                });
              } else {
                const rec = makeNewRowRecord();
                recordsToAdd.push(rec);
                returnedRecords.push(rec);
                recordCountDelta += 1;
                receiptItems.push({
                  index: row.rowIndex,
                  rowIndex: row.rowIndex,
                  rowOperationId: rowOpId,
                  outcome: 'ambiguous-kept',
                  isAmbiguous: true,
                  ...(item.reason ? { reason: item.reason } : {}),
                  recordId: rec.id,
                  resultRevision: 1,
                  ...(item.matchedRecords.length > 0
                    ? { matchedRecordIds: item.matchedRecords.map((r) => r.id) }
                    : {}),
                });
              }
            } else if (item.identityStatus === 'matched') {
              const targetPrev = item.matchedRecords[0] as StoredListRecord;
              const prevRev = getRecordRevision(targetPrev);
              if (input.dedupe.policy === 'skip') {
                receiptItems.push({
                  index: row.rowIndex,
                  rowIndex: row.rowIndex,
                  rowOperationId: rowOpId,
                  outcome: 'skipped',
                  isAmbiguous: false,
                  ...(item.reason ? { reason: item.reason } : {}),
                  matchedRecordIds: [targetPrev.id],
                });
              } else if (input.dedupe.policy === 'update') {
                // Preserve immutable creation/operation/row metadata while updating current values & provenance.
                const nextRev = prevRev + 1;
                const updated: StoredListRecord = {
                  ...targetPrev,
                  title: input.title,
                  values: row.values.map((v) => ({
                    fieldId: v.fieldId,
                    value: v.value,
                    status: v.status,
                    rawValue: v.rawValue,
                    warnings: [...v.warnings],
                  })),
                  warnings: [...row.warnings],
                  provenance: { sanitizedUrl: safeUrl, capturedAt: input.capturedAt, savedAt: now },
                  ...(item.dedupeKey ? { dedupeKey: item.dedupeKey } : {}),
                  recordRevision: nextRev,
                  updatedAt: now,
                  lastOperationId: input.operationId,
                };
                if (input.template) {
                  updated.template = { ...input.template };
                } else {
                  delete updated.template;
                }
                recordsToPut.push(updated);
                returnedRecords.push(updated);
                receiptItems.push({
                  index: row.rowIndex,
                  rowIndex: row.rowIndex,
                  rowOperationId: rowOpId,
                  outcome: 'updated',
                  isAmbiguous: false,
                  ...(item.reason ? { reason: item.reason } : {}),
                  recordId: updated.id,
                  previousRevision: prevRev,
                  resultRevision: nextRev,
                  matchedRecordIds: [targetPrev.id],
                });
              } else {
                const rec = makeNewRowRecord();
                recordsToAdd.push(rec);
                returnedRecords.push(rec);
                recordCountDelta += 1;
                receiptItems.push({
                  index: row.rowIndex,
                  rowIndex: row.rowIndex,
                  rowOperationId: rowOpId,
                  outcome: 'kept',
                  isAmbiguous: false,
                  ...(item.reason ? { reason: item.reason } : {}),
                  recordId: rec.id,
                  resultRevision: 1,
                  matchedRecordIds: [targetPrev.id],
                });
              }
            } else {
              const rec = makeNewRowRecord();
              recordsToAdd.push(rec);
              returnedRecords.push(rec);
              recordCountDelta += 1;
              receiptItems.push({
                index: row.rowIndex,
                rowIndex: row.rowIndex,
                rowOperationId: rowOpId,
                outcome: 'created',
                isAmbiguous: false,
                ...(item.reason ? { reason: item.reason } : {}),
                recordId: rec.id,
                resultRevision: 1,
              });
            }
          }

          if (recordsToAdd.length > 0) {
            await db.records.bulkAdd(recordsToAdd);
          }
          if (recordsToPut.length > 0) {
            await db.records.bulkPut(recordsToPut);
          }

          const counts = summarizeReceiptItems(receiptItems);
          const nextDataset: ListDataset = {
            ...dataset,
            recordCount: dataset.recordCount + recordCountDelta,
            updatedAt: now,
            ...(liveCfg.nextConfig && (liveCfg.shouldUpdateDatasetConfig || !existingList)
              ? { dedupeConfig: liveCfg.nextConfig }
              : {}),
          };
          if (existingList) {
            await db.datasets.put(nextDataset);
          } else {
            await db.datasets.add(nextDataset);
          }

          const run: Run = {
            id: runId,
            schemaVersion: LIST_ENTITY_SCHEMA_VERSION,
            recordKind: 'list',
            datasetId: nextDataset.id,
            operationId: input.operationId,
            payloadHash,
            mode: 'list',
            status: 'completed',
            recordCount: recordCountDelta,
            createdAt: now,
            ...(input.template ? { template: { ...input.template } } : {}),
            dedupeSummary: { mode: input.dedupe.policy, counts },
          };
          const receipt: OperationReceipt = {
            operationId: input.operationId,
            schemaVersion: OPERATION_RECEIPT_SCHEMA_VERSION,
            recordKind: 'list',
            datasetId: nextDataset.id,
            runId,
            payloadHash,
            dedupeMode: input.dedupe.policy,
            ...(input.dedupe.ambiguousAction ? { ambiguousAction: input.dedupe.ambiguousAction } : {}),
            counts,
            items: receiptItems,
            datasetRecordCountAfter: nextDataset.recordCount,
            createdAt: now,
            ...(input.template ? { template: { ...input.template } } : {}),
            confirmedCount: input.confirmedCount,
            skippedEmptyCount: input.skippedCount,
          };

          await db.runs.add(run);
          await db.operationReceipts.add(receipt);

          return SaveListBatchResponseSchema.parse({
            ok: true,
            status: 'saved',
            operationId: input.operationId,
            alreadySaved: false,
            dataset: nextDataset,
            run,
            records: returnedRecords,
            receipt,
            counts,
            savedCount: recordCountDelta,
            skippedCount: input.skippedCount,
          });
        }

        // 4. Legacy non-dedupe save path (exact pre-5A.1 behavior).
        let dataset: ListDataset;
        if (existingFound && existingFound.kind === 'list') {
          dataset = {
            ...existingFound,
            recordCount: existingFound.recordCount + input.rows.length,
            updatedAt: now,
          };
          await db.datasets.put(dataset);
        } else if (input.target.kind === 'new') {
          const normalizedKey = buildDatasetNormalizedKey('list', input.target.name);
          const duplicate = await db.datasets.where('normalizedKey').equals(normalizedKey).first();
          if (duplicate) {
            return SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'name-conflict',
              operationId: input.operationId,
              existingDatasetId: duplicate.id,
              message: 'dataset-name-exists',
            });
          }
          dataset = {
            id: generateId('ds'),
            schemaVersion: LIST_ENTITY_SCHEMA_VERSION,
            name: input.target.name,
            normalizedKey,
            kind: 'list',
            columns: input.columns,
            recordCount: input.rows.length,
            createdAt: now,
            updatedAt: now,
          };
          await db.datasets.add(dataset);
        } else {
          return SaveListBatchResponseSchema.parse({
            ok: false,
            status: 'not-found',
            operationId: input.operationId,
            message: 'dataset-not-found',
          });
        }

        const run: Run = {
          id: generateId('run'),
          schemaVersion: LIST_ENTITY_SCHEMA_VERSION,
          recordKind: 'list',
          datasetId: dataset.id,
          operationId: input.operationId,
          payloadHash,
          mode: 'list',
          status: 'completed',
          recordCount: input.rows.length,
          createdAt: now,
          ...(input.template ? { template: { ...input.template } } : {}),
        };

        const records: StoredListRecord[] = input.rows.map((row) => ({
          id: generateId('rec'),
          schemaVersion: LIST_ENTITY_SCHEMA_VERSION,
          recordKind: 'list',
          datasetId: dataset.id,
          runId: run.id,
          operationId: deriveListRowOperationId(input.operationId, row.rowIndex),
          batchOperationId: input.operationId,
          rowIndex: row.rowIndex,
          payloadHash,
          mode: 'list',
          title: input.title,
          values: row.values.map((v) => ({
            fieldId: v.fieldId,
            value: v.value,
            status: v.status,
            rawValue: v.rawValue,
            warnings: [...v.warnings],
          })),
          warnings: [...row.warnings],
          provenance: {
            sanitizedUrl: safeUrl,
            capturedAt: input.capturedAt,
            savedAt: now,
          },
          ...(input.template ? { template: { ...input.template } } : {}),
        }));

        await db.runs.add(run);
        await db.records.bulkAdd(records);

        return SaveListBatchResponseSchema.parse({
          ok: true,
          status: 'saved',
          operationId: input.operationId,
          alreadySaved: false,
          dataset,
          run,
          records,
          savedCount: records.length,
          skippedCount: input.skippedCount,
        });
      },
    );
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError' || err?.name === 'BulkError') {
      return SaveListBatchResponseSchema.parse({
        ok: false,
        status: 'conflict',
        operationId: input.operationId,
        message: 'storage-constraint-conflict',
      });
    }
    return SaveListBatchResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      operationId: input.operationId,
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function listDatasets(db: DataHarborDB = getSharedDb()): Promise<Dataset[]> {
  return db.datasets.orderBy('updatedAt').reverse().toArray();
}

export async function listRecordsByDataset(
  datasetId: string,
  db: DataHarborDB = getSharedDb(),
): Promise<StoredRecord[]> {
  const records = await db.records.where('datasetId').equals(datasetId).toArray();
  const hasListRecords = records.some((rec) => getRecordKind(rec) === 'list');
  if (!hasListRecords) {
    return records.sort((a, b) => b.provenance.savedAt.localeCompare(a.provenance.savedAt));
  }
  // Keep list batches grouped together without interleaving even when two batches share savedAt,
  // and preserve original rowIndex order ascending inside each batch.
  return records.sort((a, b) => {
    const savedDiff = b.provenance.savedAt.localeCompare(a.provenance.savedAt);
    if (savedDiff !== 0) {
      return savedDiff;
    }
    if (a.runId !== b.runId) {
      return b.runId.localeCompare(a.runId);
    }
    if (a.recordKind === 'list' && b.recordKind === 'list') {
      return a.rowIndex - b.rowIndex;
    }
    return a.id.localeCompare(b.id);
  });
}

export async function saveTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<SaveTemplateResponse> {
  const parsed = SaveTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return SaveTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  const normalizedKey = buildTemplateNormalizedKey(input.siteRule, input.name);

  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.where('normalizedKey').equals(normalizedKey).first();
      if (existing) {
        return SaveTemplateResponseSchema.parse({
          ok: false,
          status: 'name-conflict',
          existingTemplateId: existing.id,
          message: 'template-name-exists',
        });
      }

      const now = new Date().toISOString();
      const template: Template = {
        id: generateId('tpl'),
        schemaVersion: TEMPLATE_SCHEMA_VERSION,
        revision: 1,
        name: input.name,
        normalizedKey,
        mode: 'fields',
        siteRule: input.siteRule,
        fields: input.fields.map((f) => ({
          id: f.id,
          name: normalizeTemplateFieldName(f.name),
          selector: f.selector.trim(),
          selectorStrategy: f.selectorStrategy,
          extractionType: f.extractionType,
          dataType: f.dataType,
          ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
          warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
        })),
        createdAt: now,
        updatedAt: now,
      };

      await db.templates.add(template);
      return SaveTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return SaveTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return SaveTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function saveListTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<SaveTemplateResponse> {
  const parsed = SaveListTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return SaveTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  const normalizedKey = buildTemplateNormalizedKey(input.siteRule, input.name, 'list');

  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.where('normalizedKey').equals(normalizedKey).first();
      if (existing) {
        return SaveTemplateResponseSchema.parse({
          ok: false,
          status: 'name-conflict',
          existingTemplateId: existing.id,
          message: 'template-name-exists',
        });
      }

      const now = new Date().toISOString();
      const template: ListTemplate = {
        id: generateId('ltpl'),
        schemaVersion: TEMPLATE_SCHEMA_VERSION,
        revision: 1,
        name: input.name,
        normalizedKey,
        mode: 'list',
        siteRule: input.siteRule,
        listContainer: input.listContainer,
        fields: input.fields.map((f) => ({
          id: f.id,
          name: normalizeTemplateFieldName(f.name),
          selector: f.selector.trim(),
          strategy: f.strategy,
          extractionType: f.extractionType,
          dataType: f.dataType,
          ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
          warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
          positionalChecks: f.positionalChecks.map((c) => ({
            parentSelector: c.parentSelector,
            childTagPattern: c.childTagPattern,
            ...(c.parentChildIndices ? { parentChildIndices: [...c.parentChildIndices] } : {}),
          })),
        })),
        createdAt: now,
        updatedAt: now,
      };

      await db.templates.add(template);
      return SaveTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return SaveTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return SaveTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function listTemplates(db: DataHarborDB = getSharedDb()): Promise<Template[]> {
  return db.templates.orderBy('updatedAt').reverse().toArray();
}

export async function getTemplateById(
  id: string,
  db: DataHarborDB = getSharedDb(),
): Promise<Template | undefined> {
  return db.templates.get(id);
}

function normalizeTemplateFields(fields: TemplateFieldDefinition[]): TemplateFieldDefinition[] {
  return fields.map((f) => ({
    id: f.id,
    name: normalizeTemplateFieldName(f.name),
    selector: f.selector.trim(),
    selectorStrategy: f.selectorStrategy,
    extractionType: f.extractionType,
    dataType: f.dataType,
    ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
    warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
  }));
}

export async function updateTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<UpdateTemplateResponse> {
  const parsed = UpdateTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  const prefixNorm = normalizePathPrefix(input.pathPrefix);
  if (!prefixNorm.ok) {
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: 'invalid-path-prefix',
    });
  }

  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.get(input.id);
      if (!existing) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'not-found',
          message: 'template-not-found',
        });
      }
      if (existing.mode !== 'fields') {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'validation-error',
          message: 'list-template-management-not-enabled',
        });
      }
      if (existing.revision !== input.expectedRevision) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'revision-conflict',
          template: existing,
          message: 'template-revision-conflict',
        });
      }

      // Origin is immutable during updates; only optional pathPrefix can be changed.
      const nextSiteRule: SiteRule = {
        origin: existing.siteRule.origin,
        ...(prefixNorm.value ? { pathPrefix: prefixNorm.value } : {}),
      };
      const nextFields = normalizeTemplateFields(input.fields);

      if (!hasTemplateContentChanged(existing, { name: input.name, siteRule: nextSiteRule, fields: nextFields })) {
        return UpdateTemplateResponseSchema.parse({
          ok: true,
          status: 'no-changes',
          template: existing,
        });
      }

      const normalizedKey = buildTemplateNormalizedKey(nextSiteRule, input.name);
      const duplicate = await db.templates.where('normalizedKey').equals(normalizedKey).first();
      if (duplicate && duplicate.id !== existing.id) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'name-conflict',
          existingTemplateId: duplicate.id,
          message: 'template-name-exists',
        });
      }

      const now = new Date().toISOString();
      const updated: FieldsTemplate = {
        id: existing.id,
        schemaVersion: existing.schemaVersion,
        revision: existing.revision + 1,
        name: input.name,
        normalizedKey,
        mode: 'fields',
        siteRule: nextSiteRule,
        fields: nextFields,
        createdAt: existing.createdAt,
        updatedAt: now,
      };

      await db.templates.put(updated);
      return UpdateTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template: updated,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return UpdateTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

function normalizeListTemplateFields(
  fields: ReadonlyArray<ListTemplateFieldDefinition>,
): ListTemplateFieldDefinition[] {
  return fields.map((f) => ({
    id: f.id,
    name: normalizeTemplateFieldName(f.name),
    selector: f.selector.trim(),
    strategy: f.strategy,
    extractionType: f.extractionType,
    dataType: f.dataType,
    ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
    warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
    positionalChecks: f.positionalChecks.map((c) => ({
      parentSelector: c.parentSelector,
      childTagPattern: c.childTagPattern,
      ...(c.parentChildIndices ? { parentChildIndices: [...c.parentChildIndices] } : {}),
    })),
  }));
}

function cloneListContainerRule(rule: ListTemplate['listContainer']): ListTemplate['listContainer'] {
  return {
    selector: rule.selector,
    strategy: rule.strategy,
    itemTag: rule.itemTag,
    itemStableClasses: [...rule.itemStableClasses],
    sampleProfile: {
      tagName: rule.sampleProfile.tagName,
      childTagCounts: rule.sampleProfile.childTagCounts.map(([tag, count]) => [tag, count] as [string, number]),
      maxDepth: rule.sampleProfile.maxDepth,
      tableRow: rule.sampleProfile.tableRow ? { ...rule.sampleProfile.tableRow } : null,
    },
    ...(rule.parentGuard ? { parentGuard: { ...rule.parentGuard } } : {}),
    warnings: rule.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
  };
}

export async function updateListTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<UpdateTemplateResponse> {
  const parsed = UpdateListTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  const prefixNorm = normalizePathPrefix(input.pathPrefix);
  if (!prefixNorm.ok) {
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: 'invalid-path-prefix',
    });
  }

  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.get(input.id);
      if (!existing) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'not-found',
          message: 'template-not-found',
        });
      }
      if (existing.mode !== 'list') {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'validation-error',
          message: 'template-mode-mismatch',
        });
      }
      if (existing.revision !== input.expectedRevision) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'revision-conflict',
          template: existing,
          message: 'template-revision-conflict',
        });
      }

      // Origin is immutable during updates; only optional pathPrefix can change.
      const nextSiteRule: SiteRule = {
        origin: existing.siteRule.origin,
        ...(prefixNorm.value ? { pathPrefix: prefixNorm.value } : {}),
      };
      const nextContainer = cloneListContainerRule(input.listContainer);
      const nextFields = normalizeListTemplateFields(input.fields);

      if (
        !hasListTemplateContentChanged(existing, {
          name: input.name,
          siteRule: nextSiteRule,
          listContainer: nextContainer,
          fields: nextFields,
        })
      ) {
        return UpdateTemplateResponseSchema.parse({
          ok: true,
          status: 'no-changes',
          template: existing,
        });
      }

      const normalizedKey = buildTemplateNormalizedKey(nextSiteRule, input.name, 'list');
      const duplicate = await db.templates.where('normalizedKey').equals(normalizedKey).first();
      if (duplicate && duplicate.id !== existing.id) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'name-conflict',
          existingTemplateId: duplicate.id,
          message: 'template-name-exists',
        });
      }

      const now = new Date().toISOString();
      const updated: ListTemplate = {
        id: existing.id,
        schemaVersion: existing.schemaVersion,
        revision: existing.revision + 1,
        name: input.name,
        normalizedKey,
        mode: 'list',
        siteRule: nextSiteRule,
        listContainer: nextContainer,
        fields: nextFields,
        createdAt: existing.createdAt,
        updatedAt: now,
      };

      await db.templates.put(updated);
      return UpdateTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template: updated,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return UpdateTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

function buildDuplicateName(baseName: string, attempt: number): string {
  const suffix = attempt === 1 ? ' (copy)' : ` (copy ${attempt})`;
  const maxBase = Math.max(1, MAX_TEMPLATE_NAME_CHARS - suffix.length);
  return normalizeTemplateName(`${baseName.slice(0, maxBase).trimEnd()}${suffix}`);
}

export async function duplicateTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<DuplicateTemplateResponse> {
  const parsed = DuplicateTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return DuplicateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.get(input.id);
      if (!existing) {
        return DuplicateTemplateResponseSchema.parse({
          ok: false,
          status: 'not-found',
          message: 'template-not-found',
        });
      }

      const mode = existing.mode;
      let candidateName: string;
      let normalizedKey: string;
      if (input.name) {
        candidateName = input.name;
        normalizedKey = buildTemplateNormalizedKey(existing.siteRule, candidateName, mode);
        const dup = await db.templates.where('normalizedKey').equals(normalizedKey).first();
        if (dup) {
          return DuplicateTemplateResponseSchema.parse({
            ok: false,
            status: 'name-conflict',
            existingTemplateId: dup.id,
            message: 'template-name-exists',
          });
        }
      } else {
        let attempt = 1;
        candidateName = buildDuplicateName(existing.name, attempt);
        normalizedKey = buildTemplateNormalizedKey(existing.siteRule, candidateName, mode);
        while (await db.templates.where('normalizedKey').equals(normalizedKey).first()) {
          attempt += 1;
          candidateName = buildDuplicateName(existing.name, attempt);
          normalizedKey = buildTemplateNormalizedKey(existing.siteRule, candidateName, mode);
          if (attempt > 50) {
            return DuplicateTemplateResponseSchema.parse({
              ok: false,
              status: 'name-conflict',
              message: 'template-name-exists',
            });
          }
        }
      }

      const now = new Date().toISOString();
      // Preserve stable field IDs so duplicates stay schema-compatible with matching datasets.
      const copy: Template =
        existing.mode === 'list'
          ? {
              id: generateId('ltpl'),
              schemaVersion: TEMPLATE_SCHEMA_VERSION,
              revision: 1,
              name: candidateName,
              normalizedKey,
              mode: 'list',
              siteRule: {
                origin: existing.siteRule.origin,
                ...(existing.siteRule.pathPrefix ? { pathPrefix: existing.siteRule.pathPrefix } : {}),
              },
              listContainer: cloneListContainerRule(existing.listContainer),
              fields: normalizeListTemplateFields(existing.fields),
              createdAt: now,
              updatedAt: now,
            }
          : {
              id: generateId('tpl'),
              schemaVersion: TEMPLATE_SCHEMA_VERSION,
              revision: 1,
              name: candidateName,
              normalizedKey,
              mode: 'fields',
              siteRule: {
                origin: existing.siteRule.origin,
                ...(existing.siteRule.pathPrefix ? { pathPrefix: existing.siteRule.pathPrefix } : {}),
              },
              fields: normalizeTemplateFields(existing.fields),
              createdAt: now,
              updatedAt: now,
            };

      await db.templates.add(copy);
      return DuplicateTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template: copy,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return DuplicateTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return DuplicateTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function deleteTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<DeleteTemplateResponse> {
  const parsed = DeleteTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fallbackId =
      rawInput && typeof rawInput === 'object' && typeof (rawInput as { id?: unknown }).id === 'string'
        ? (rawInput as { id: string }).id
        : 'unknown';
    return DeleteTemplateResponseSchema.parse({
      ok: false,
      status: 'not-found',
      id: fallbackId || 'unknown',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.get(input.id);
      if (!existing) {
        return DeleteTemplateResponseSchema.parse({
          ok: false,
          status: 'not-found',
          id: input.id,
          message: 'template-not-found',
        });
      }
      if (existing.revision !== input.expectedRevision) {
        return DeleteTemplateResponseSchema.parse({
          ok: false,
          status: 'revision-conflict',
          id: input.id,
          message: 'template-revision-conflict',
        });
      }
      await db.templates.delete(input.id);
      return DeleteTemplateResponseSchema.parse({
        ok: true,
        status: 'deleted',
        id: input.id,
      });
    });
  } catch (error) {
    const err = error as { message?: string };
    return DeleteTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      id: input.id,
      message: err?.message ?? 'storage-failure',
    });
  }
}
