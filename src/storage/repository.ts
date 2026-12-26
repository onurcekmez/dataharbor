import {
  STORAGE_SCHEMA_VERSION,
  SaveTextRecordInputSchema,
  SaveTextRecordResponseSchema,
  buildDatasetNormalizedKey,
  computeSavePayloadHash,
  sanitizeStoredProvenanceUrl,
  type Dataset,
  type Run,
  type SaveTextRecordInput,
  type SaveTextRecordResponse,
  type StoredRecord,
} from '../core/contracts/storage';
import { type DataHarborDB, getSharedDb } from './db';

function generateId(prefix: string): string {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function saveTextRecord(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<SaveTextRecordResponse> {
  const parsed = SaveTextRecordInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fallbackOp =
      rawInput && typeof rawInput === 'object' && typeof (rawInput as { operationId?: unknown }).operationId === 'string'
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

  try {
    return await db.transaction('rw', [db.datasets, db.runs, db.records], async () => {
      // Idempotency check: same operationId with identical payload returns saved result;
      // different payload is rejected as a conflict.
      const existingRecord = await db.records.where('operationId').equals(input.operationId).first();
      const existingRun = await db.runs.where('operationId').equals(input.operationId).first();

      if (existingRecord || existingRun) {
        const storedHash = existingRecord?.payloadHash ?? existingRun?.payloadHash;
        if (storedHash !== payloadHash) {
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
      let dataset: Dataset;

      if (input.target.kind === 'existing') {
        const found = await db.datasets.get(input.target.datasetId);
        if (!found) {
          return SaveTextRecordResponseSchema.parse({
            ok: false,
            status: 'not-found',
            operationId: input.operationId,
            message: 'dataset-not-found',
          });
        }
        dataset = {
          ...found,
          recordCount: found.recordCount + 1,
          updatedAt: now,
        };
        await db.datasets.put(dataset);
      } else {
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
      }

      const run: Run = {
        id: generateId('run'),
        schemaVersion: STORAGE_SCHEMA_VERSION,
        datasetId: dataset.id,
        operationId: input.operationId,
        payloadHash,
        mode: input.mode,
        status: 'completed',
        recordCount: 1,
        createdAt: now,
      };

      const record: StoredRecord = {
        id: generateId('rec'),
        schemaVersion: STORAGE_SCHEMA_VERSION,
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
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    // Map unique constraint races cleanly into deterministic conflict responses.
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

export async function listDatasets(db: DataHarborDB = getSharedDb()): Promise<Dataset[]> {
  return db.datasets.orderBy('updatedAt').reverse().toArray();
}

export async function listRecordsByDataset(
  datasetId: string,
  db: DataHarborDB = getSharedDb(),
): Promise<StoredRecord[]> {
  const records = await db.records.where('datasetId').equals(datasetId).toArray();
  return records.sort((a, b) => b.provenance.savedAt.localeCompare(a.provenance.savedAt));
}
