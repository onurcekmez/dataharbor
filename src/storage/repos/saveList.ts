import {
  areKeyFieldIdsEqual,
  buildListRowIdentityKey,
} from '../../core/contracts/dedupe';
import {
  LIST_ENTITY_SCHEMA_VERSION,
  OPERATION_RECEIPT_SCHEMA_VERSION,
  SaveListBatchInputSchema,
  SaveListBatchResponseSchema,
  areFieldSchemasCompatible,
  buildDatasetNormalizedKey,
  buildListReviewPayload,
  computeListSavePayloadHash,
  deriveListRowOperationId,
  normalizeFieldColumns,
  sanitizeStoredProvenanceUrl,
  type Dataset,
  type ListDataset,
  type OperationReceipt,
  type OperationReceiptItem,
  type Run,
  type SaveListBatchInput,
  type SaveListBatchResponse,
  type StoredListRecord,
} from '../../core/contracts/storage';
import { matchesSiteRule } from '../../core/contracts/templates';
import {
  type DataHarborDB,
  getSharedDb,
} from '../db';
import {
  generateId,
  getRecordKind,
  getRunKind,
} from './shared';
import {
  type PreparedIdentityItem,
  getRecordRevision,
  prepareIdentityItems,
  resolveMatchesInTransaction,
  validateDedupeDecision,
  resolveListDedupeConfig,
  summarizeReceiptItems,
  verifyExpectedFingerprintBeforeTx,
} from './dedupe';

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
