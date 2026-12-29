import {
  LIST_ENTITY_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION,
  SaveFieldsRecordInputSchema,
  SaveFieldsRecordResponseSchema,
  SaveListBatchInputSchema,
  SaveListBatchResponseSchema,
  SaveTextRecordInputSchema,
  SaveTextRecordResponseSchema,
  areFieldSchemasCompatible,
  buildDatasetNormalizedKey,
  computeFieldsSavePayloadHash,
  computeListSavePayloadHash,
  computeSavePayloadHash,
  deriveListRowOperationId,
  normalizeFieldColumns,
  sanitizeStoredProvenanceUrl,
  type Dataset,
  type FieldsDataset,
  type ListDataset,
  type RecordKind,
  type Run,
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

  try {
    return await db.transaction('rw', [db.datasets, db.runs, db.records], async () => {
      // Idempotency check: same operationId with identical payload & kind returns saved result;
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
      let dataset: TextDataset;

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
        if (found.kind !== 'text') {
          return SaveTextRecordResponseSchema.parse({
            ok: false,
            status: 'schema-mismatch',
            operationId: input.operationId,
            message: 'dataset-kind-mismatch',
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
    });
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

  try {
    return await db.transaction('rw', [db.datasets, db.runs, db.records, db.templates], async () => {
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

      // Validate template provenance strictly for NEW records so past records remain idempotent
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
      let dataset: FieldsDataset;

      if (input.target.kind === 'existing') {
        const found = await db.datasets.get(input.target.datasetId);
        if (!found) {
          return SaveFieldsRecordResponseSchema.parse({
            ok: false,
            status: 'not-found',
            operationId: input.operationId,
            message: 'dataset-not-found',
          });
        }
        if (found.kind !== 'fields') {
          return SaveFieldsRecordResponseSchema.parse({
            ok: false,
            status: 'schema-mismatch',
            operationId: input.operationId,
            message: 'dataset-kind-mismatch',
          });
        }
        if (!areFieldSchemasCompatible(found.columns, input.columns)) {
          return SaveFieldsRecordResponseSchema.parse({
            ok: false,
            status: 'schema-mismatch',
            operationId: input.operationId,
            message: 'schema-incompatible',
          });
        }
        dataset = {
          ...found,
          recordCount: found.recordCount + 1,
          updatedAt: now,
        };
        await db.datasets.put(dataset);
      } else {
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
    });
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

  try {
    return await db.transaction('rw', [db.datasets, db.runs, db.records, db.templates], async () => {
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

        // Verify complete integrity of run, dataset, record counts, rowIndex, recordKind, and hashes
        // before acknowledging an idempotent retry.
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
      let dataset: ListDataset;

      if (input.target.kind === 'existing') {
        const found = await db.datasets.get(input.target.datasetId);
        if (!found) {
          return SaveListBatchResponseSchema.parse({
            ok: false,
            status: 'not-found',
            operationId: input.operationId,
            message: 'dataset-not-found',
          });
        }
        if (found.kind !== 'list') {
          return SaveListBatchResponseSchema.parse({
            ok: false,
            status: 'schema-mismatch',
            operationId: input.operationId,
            message: 'dataset-kind-mismatch',
          });
        }
        if (!areFieldSchemasCompatible(found.columns, input.columns)) {
          return SaveListBatchResponseSchema.parse({
            ok: false,
            status: 'schema-mismatch',
            operationId: input.operationId,
            message: 'schema-incompatible',
          });
        }
        dataset = {
          ...found,
          recordCount: found.recordCount + input.rows.length,
          updatedAt: now,
        };
        await db.datasets.put(dataset);
      } else {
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
    });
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
