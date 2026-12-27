import {
  STORAGE_SCHEMA_VERSION,
  SaveFieldsRecordInputSchema,
  SaveFieldsRecordResponseSchema,
  SaveTextRecordInputSchema,
  SaveTextRecordResponseSchema,
  areFieldSchemasCompatible,
  buildDatasetNormalizedKey,
  computeFieldsSavePayloadHash,
  computeSavePayloadHash,
  normalizeFieldColumns,
  sanitizeStoredProvenanceUrl,
  type Dataset,
  type FieldsDataset,
  type RecordKind,
  type Run,
  type SaveFieldsRecordInput,
  type SaveFieldsRecordResponse,
  type SaveTextRecordInput,
  type SaveTextRecordResponse,
  type StoredFieldsRecord,
  type StoredRecord,
  type StoredTextRecord,
  type TextDataset,
} from '../core/contracts/storage';
import {
  SaveTemplateInputSchema,
  SaveTemplateResponseSchema,
  TEMPLATE_SCHEMA_VERSION,
  buildTemplateNormalizedKey,
  matchesSiteRule,
  normalizeTemplateFieldName,
  type SaveTemplateResponse,
  type Template,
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
  return run.recordKind ?? (run.mode === 'fields' ? 'fields' : 'text');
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

export async function listTemplates(db: DataHarborDB = getSharedDb()): Promise<Template[]> {
  return db.templates.orderBy('updatedAt').reverse().toArray();
}

export async function getTemplateById(
  id: string,
  db: DataHarborDB = getSharedDb(),
): Promise<Template | undefined> {
  return db.templates.get(id);
}
