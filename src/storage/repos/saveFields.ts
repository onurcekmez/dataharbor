import { buildFieldsIdentityKey } from '../../core/contracts/dedupe';
import {
  OPERATION_RECEIPT_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION,
  SaveFieldsRecordInputSchema,
  SaveFieldsRecordResponseSchema,
  areFieldSchemasCompatible,
  buildDatasetNormalizedKey,
  buildFieldsReviewPayload,
  computeFieldsSavePayloadHash,
  normalizeFieldColumns,
  sanitizeStoredProvenanceUrl,
  type Dataset,
  type FieldsDataset,
  type OperationReceipt,
  type OperationReceiptItem,
  type Run,
  type SaveFieldsRecordInput,
  type SaveFieldsRecordResponse,
  type StoredFieldsRecord,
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
  summarizeReceiptItems,
  verifyExpectedFingerprintBeforeTx,
} from './dedupe';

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
