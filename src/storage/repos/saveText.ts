import { buildTextIdentityKey } from '../../core/contracts/dedupe';
import {
  OPERATION_RECEIPT_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION,
  SaveTextRecordInputSchema,
  SaveTextRecordResponseSchema,
  buildDatasetNormalizedKey,
  buildTextReviewPayload,
  computeSavePayloadHash,
  sanitizeStoredProvenanceUrl,
  type Dataset,
  type OperationReceipt,
  type OperationReceiptItem,
  type Run,
  type SaveTextRecordInput,
  type SaveTextRecordResponse,
  type StoredTextRecord,
  type TextDataset,
} from '../../core/contracts/storage';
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
