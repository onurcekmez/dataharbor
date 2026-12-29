import { z } from 'zod';
import {
  MAX_FIELDS,
  MAX_FIELD_NAME_CHARS,
  MAX_FIELD_VALUE_CHARS,
  MAX_TOTAL_EXTRACTED_CHARS,
  type FieldDataType,
  type FieldExtractionType,
  type FieldValueStatus,
  type NumberLocale,
} from '../extraction/fieldExtraction';
import { MAX_LIST_CANDIDATES } from '../extraction/listDetection';
import { TemplateProvenanceSchema } from './templates';

export const CaptureModeSchema = z.enum(['page', 'selection']);
export type CaptureMode = z.infer<typeof CaptureModeSchema>;

export const CaptureStrategySchema = z.enum([
  'readability',
  'main-fallback',
  'body-fallback',
  'selection',
]);
export type CaptureStrategy = z.infer<typeof CaptureStrategySchema>;

const EXPLICIT_HTTP_URL_PATTERN = /^https?:\/\//i;
const ANY_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

export function sanitizePageUrl(rawUrl: string): string | null {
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

function hasUnsafeUrlScheme(raw: string): boolean {
  const trimmed = raw.trim();
  if (!ANY_SCHEME_PATTERN.test(trimmed)) {
    return false;
  }
  return !EXPLICIT_HTTP_URL_PATTERN.test(trimmed);
}

/** IndexedDB migration version (independent from export format versions). */
export const STORAGE_SCHEMA_VERSION = 2;
/** Independent list entity and export contract versions (DB stays at v3). */
export const LIST_ENTITY_SCHEMA_VERSION = 1;
/** Independent export contract versions so DB migrations never bump exports silently. */
export const TEXT_EXPORT_SCHEMA_VERSION = 1;
export const FIELDS_EXPORT_SCHEMA_VERSION = 2;
export const LIST_EXPORT_SCHEMA_VERSION = 1;
export const MAX_DATASET_NAME_CHARS = 120;
export const MAX_STORED_TEXT_CHARS = 100_000;

export const DatasetKindSchema = z.enum(['text', 'fields', 'list']);
export type DatasetKind = z.infer<typeof DatasetKindSchema>;

export const RecordKindSchema = z.enum(['text', 'fields', 'list']);
export type RecordKind = z.infer<typeof RecordKindSchema>;

const StoredExtractionTypeSchema = z.enum([
  'visible-text',
  'link-url',
  'image-url',
]) satisfies z.ZodType<FieldExtractionType>;
const StoredDataTypeSchema = z.enum(['text', 'number', 'url']) satisfies z.ZodType<FieldDataType>;
const StoredNumberLocaleSchema = z.enum(['en', 'tr']) satisfies z.ZodType<NumberLocale>;
const StoredFieldStatusSchema = z.enum([
  'ok',
  'missing',
  'ambiguous',
  'invalid-number',
  'invalid-url',
  'invalid-selector',
  'excluded-target',
  'limit-exceeded',
]) satisfies z.ZodType<FieldValueStatus>;

export function normalizeDatasetName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function normalizeStoredFieldName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function buildDatasetNormalizedKey(kind: DatasetKind, normalizedName: string): string {
  return `${kind}:${normalizedName.toLocaleLowerCase('en-US')}`;
}

export const DatasetNameSchema = z
  .string()
  .transform(normalizeDatasetName)
  .refine((val) => val.length >= 1 && val.length <= MAX_DATASET_NAME_CHARS, {
    message: 'invalid-dataset-name',
  });

export const FieldColumnSchema = z.object({
  id: z.string().min(1).max(128),
  name: z
    .string()
    .transform(normalizeStoredFieldName)
    .refine((val) => val.length >= 1 && val.length <= MAX_FIELD_NAME_CHARS, {
      message: 'invalid-field-name',
    }),
  extractionType: StoredExtractionTypeSchema,
  dataType: StoredDataTypeSchema,
  numberLocale: StoredNumberLocaleSchema.optional(),
});
export type FieldColumn = z.infer<typeof FieldColumnSchema>;

export function normalizeFieldColumns(columns: FieldColumn[]): FieldColumn[] {
  return columns.map((col) => ({
    id: col.id,
    name: normalizeStoredFieldName(col.name),
    extractionType: col.extractionType,
    dataType: col.dataType,
    ...(col.dataType === 'number' ? { numberLocale: col.numberLocale ?? 'en' } : {}),
  }));
}

export function validateFieldColumnsUnique(columns: FieldColumn[]): string | null {
  if (columns.length < 1 || columns.length > MAX_FIELDS) {
    return 'invalid-column-count';
  }
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (const col of columns) {
    if (seenIds.has(col.id)) {
      return 'duplicate-field-id';
    }
    seenIds.add(col.id);
    const key = normalizeStoredFieldName(col.name).toLocaleLowerCase('en-US');
    if (!key) {
      return 'invalid-field-name';
    }
    if (seenNames.has(key)) {
      return 'duplicate-field-name';
    }
    seenNames.add(key);
  }
  return null;
}

export function areFieldSchemasCompatible(
  existing: ReadonlyArray<FieldColumn>,
  incoming: ReadonlyArray<FieldColumn>,
): boolean {
  if (existing.length !== incoming.length) {
    return false;
  }
  for (let i = 0; i < existing.length; i += 1) {
    const a = existing[i]!;
    const b = incoming[i]!;
    if (
      a.id !== b.id ||
      normalizeStoredFieldName(a.name) !== normalizeStoredFieldName(b.name) ||
      a.extractionType !== b.extractionType ||
      a.dataType !== b.dataType
    ) {
      return false;
    }
    const locA = a.dataType === 'number' ? a.numberLocale ?? 'en' : undefined;
    const locB = b.dataType === 'number' ? b.numberLocale ?? 'en' : undefined;
    if (locA !== locB) {
      return false;
    }
  }
  return true;
}

export const TextDatasetSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  name: z.string().min(1).max(MAX_DATASET_NAME_CHARS),
  normalizedKey: z.string().min(1),
  kind: z.literal('text'),
  recordCount: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type TextDataset = z.infer<typeof TextDatasetSchema>;

export const FieldsDatasetSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.literal(STORAGE_SCHEMA_VERSION),
  name: z.string().min(1).max(MAX_DATASET_NAME_CHARS),
  normalizedKey: z.string().min(1),
  kind: z.literal('fields'),
  columns: z.array(FieldColumnSchema).min(1).max(MAX_FIELDS),
  recordCount: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type FieldsDataset = z.infer<typeof FieldsDatasetSchema>;

export const ListDatasetSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.literal(LIST_ENTITY_SCHEMA_VERSION),
  name: z.string().min(1).max(MAX_DATASET_NAME_CHARS),
  normalizedKey: z.string().min(1),
  kind: z.literal('list'),
  columns: z.array(FieldColumnSchema).min(1).max(MAX_FIELDS),
  recordCount: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type ListDataset = z.infer<typeof ListDatasetSchema>;

export const DatasetSchema = z.discriminatedUnion('kind', [
  TextDatasetSchema,
  FieldsDatasetSchema,
  ListDatasetSchema,
]);
export type Dataset = z.infer<typeof DatasetSchema>;

export const RecordProvenanceSchema = z.object({
  sanitizedUrl: z.string().nullable(),
  capturedAt: z.string().min(1),
  savedAt: z.string().min(1),
});
export type RecordProvenance = z.infer<typeof RecordProvenanceSchema>;

/**
 * Stored text records intentionally exclude `originalText`, raw `pageUrl`, query strings,
 * fragments, and transient browser context tokens.
 */
export const StoredTextRecordSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  recordKind: z.literal('text').default('text'),
  datasetId: z.string().min(1),
  runId: z.string().min(1),
  operationId: z.string().min(1),
  payloadHash: z.string().min(1),
  mode: CaptureModeSchema,
  strategy: CaptureStrategySchema,
  title: z.string(),
  text: z.string().min(1).max(MAX_STORED_TEXT_CHARS),
  isEdited: z.boolean(),
  warnings: z.array(z.string()),
  provenance: RecordProvenanceSchema,
});
export type StoredTextRecord = z.infer<typeof StoredTextRecordSchema>;

export const StoredFieldValueSchema = z.object({
  fieldId: z.string().min(1).max(128),
  value: z.union([z.string(), z.number().finite(), z.null()]),
  status: StoredFieldStatusSchema,
  rawValue: z.string().max(MAX_FIELD_VALUE_CHARS).nullable(),
  warnings: z.array(z.string()).max(20),
});
export type StoredFieldValue = z.infer<typeof StoredFieldValueSchema>;

/**
 * Stored structured records exclude CSS selectors, raw page URLs, browser context tokens,
 * and ephemeral picker references.
 */
export const StoredFieldsRecordSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.literal(STORAGE_SCHEMA_VERSION),
  recordKind: z.literal('fields'),
  datasetId: z.string().min(1),
  runId: z.string().min(1),
  operationId: z.string().min(1),
  payloadHash: z.string().min(1),
  mode: z.literal('fields'),
  title: z.string(),
  values: z.array(StoredFieldValueSchema).min(1).max(MAX_FIELDS),
  warnings: z.array(z.string()).max(20),
  provenance: RecordProvenanceSchema,
  template: TemplateProvenanceSchema.optional(),
});
export type StoredFieldsRecord = z.infer<typeof StoredFieldsRecordSchema>;

/**
 * Stored list row records exclude candidateId, scopeSessionId, selectionRefId,
 * CSS selectors, positional guards, raw page URLs, and transient browser context tokens.
 * `operationId` holds a deterministic per-row key for the existing unique IndexedDB index;
 * `batchOperationId` links back to the batch `Run.operationId`.
 */
export const StoredListRecordSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.literal(LIST_ENTITY_SCHEMA_VERSION),
  recordKind: z.literal('list'),
  datasetId: z.string().min(1),
  runId: z.string().min(1),
  operationId: z.string().min(1),
  batchOperationId: z.string().min(1),
  rowIndex: z.number().int().nonnegative().max(MAX_LIST_CANDIDATES - 1),
  payloadHash: z.string().min(1),
  mode: z.literal('list'),
  title: z.string(),
  values: z.array(StoredFieldValueSchema).min(1).max(MAX_FIELDS),
  warnings: z.array(z.string()).max(20),
  provenance: RecordProvenanceSchema,
  template: TemplateProvenanceSchema.optional(),
});
export type StoredListRecord = z.infer<typeof StoredListRecordSchema>;

export const StoredRecordSchema = z.discriminatedUnion('recordKind', [
  StoredTextRecordSchema,
  StoredFieldsRecordSchema,
  StoredListRecordSchema,
]);
export type StoredRecord = z.infer<typeof StoredRecordSchema>;

export const RunStatusSchema = z.enum(['completed']);
export const RunSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  recordKind: RecordKindSchema.default('text'),
  datasetId: z.string().min(1),
  operationId: z.string().min(1),
  payloadHash: z.string().min(1),
  mode: z.enum(['page', 'selection', 'fields', 'list']),
  status: RunStatusSchema,
  recordCount: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  template: TemplateProvenanceSchema.optional(),
});
export type Run = z.infer<typeof RunSchema>;

export const SaveTargetSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('existing'),
    datasetId: z.string().min(1),
  }),
  z.object({
    kind: z.literal('new'),
    name: DatasetNameSchema,
  }),
]);
export type SaveTarget = z.infer<typeof SaveTargetSchema>;

export const SaveTextRecordInputSchema = z.object({
  operationId: z.string().min(1).max(128),
  target: SaveTargetSchema,
  mode: CaptureModeSchema,
  strategy: CaptureStrategySchema,
  title: z.string().max(1000),
  text: z
    .string()
    .refine((val) => val.trim().length > 0, { message: 'empty-text' })
    .refine((val) => val.length <= MAX_STORED_TEXT_CHARS, { message: 'too-large' }),
  isEdited: z.boolean(),
  warnings: z.array(z.string()).max(20),
  sanitizedUrl: z.string().nullable(),
  capturedAt: z.string().min(1),
});
export type SaveTextRecordInput = z.infer<typeof SaveTextRecordInputSchema>;

function validateStructuredFieldValues(
  columns: ReadonlyArray<FieldColumn>,
  values: ReadonlyArray<StoredFieldValue>,
  pathPrefix: ReadonlyArray<string | number>,
  ctx: z.RefinementCtx,
): { ok: true; totalChars: number; meaningfulOkCount: number; meaningfulRawNumberCount: number } | { ok: false } {
  if (columns.length !== values.length) {
    ctx.addIssue({
      code: 'custom',
      message: 'column-value-length-mismatch',
      path: [...pathPrefix],
    });
    return { ok: false };
  }

  let totalChars = 0;
  let meaningfulOkCount = 0;
  let meaningfulRawNumberCount = 0;

  for (let i = 0; i < columns.length; i += 1) {
    const col = columns[i]!;
    const val = values[i]!;
    if (val.fieldId !== col.id) {
      ctx.addIssue({
        code: 'custom',
        message: 'field-id-mismatch',
        path: [...pathPrefix, i, 'fieldId'],
      });
      return { ok: false };
    }

    const isUrlSource =
      col.dataType === 'url' ||
      col.extractionType === 'link-url' ||
      col.extractionType === 'image-url';

    if (val.rawValue !== null) {
      if (val.rawValue.length > MAX_FIELD_VALUE_CHARS) {
        ctx.addIssue({
          code: 'custom',
          message: 'value-too-large',
          path: [...pathPrefix, i, 'rawValue'],
        });
        return { ok: false };
      }
      if (isUrlSource) {
        if (hasUnsafeUrlScheme(val.rawValue)) {
          ctx.addIssue({
            code: 'custom',
            message: 'unsafe-raw-url',
            path: [...pathPrefix, i, 'rawValue'],
          });
          return { ok: false };
        }
        if (EXPLICIT_HTTP_URL_PATTERN.test(val.rawValue.trim())) {
          const safeRaw = sanitizePageUrl(val.rawValue);
          if (!safeRaw || safeRaw !== val.rawValue) {
            ctx.addIssue({
              code: 'custom',
              message: 'unsanitized-raw-url',
              path: [...pathPrefix, i, 'rawValue'],
            });
            return { ok: false };
          }
        }
      }
      totalChars += val.rawValue.length;
    }

    if (val.status === 'ok') {
      if (val.value === null) {
        ctx.addIssue({
          code: 'custom',
          message: 'ok-value-null',
          path: [...pathPrefix, i, 'value'],
        });
        return { ok: false };
      }
      if (val.rawValue !== null) {
        ctx.addIssue({
          code: 'custom',
          message: 'ok-value-has-raw',
          path: [...pathPrefix, i, 'rawValue'],
        });
        return { ok: false };
      }
      if (col.dataType === 'number') {
        if (
          typeof val.value !== 'number' ||
          !Number.isFinite(val.value) ||
          Math.abs(val.value) > Number.MAX_SAFE_INTEGER
        ) {
          ctx.addIssue({
            code: 'custom',
            message: 'invalid-typed-number',
            path: [...pathPrefix, i, 'value'],
          });
          return { ok: false };
        }
        totalChars += String(val.value).length;
        meaningfulOkCount += 1;
      } else if (isUrlSource) {
        if (typeof val.value !== 'string') {
          ctx.addIssue({
            code: 'custom',
            message: 'invalid-typed-url',
            path: [...pathPrefix, i, 'value'],
          });
          return { ok: false };
        }
        const safe = sanitizePageUrl(val.value);
        if (!safe || safe !== val.value) {
          ctx.addIssue({
            code: 'custom',
            message: 'unsanitized-url-value',
            path: [...pathPrefix, i, 'value'],
          });
          return { ok: false };
        }
        if (val.value.length > MAX_FIELD_VALUE_CHARS) {
          ctx.addIssue({
            code: 'custom',
            message: 'value-too-large',
            path: [...pathPrefix, i, 'value'],
          });
          return { ok: false };
        }
        totalChars += val.value.length;
        meaningfulOkCount += 1;
      } else {
        if (typeof val.value !== 'string') {
          ctx.addIssue({
            code: 'custom',
            message: 'invalid-typed-text',
            path: [...pathPrefix, i, 'value'],
          });
          return { ok: false };
        }
        if (val.value.length > MAX_FIELD_VALUE_CHARS) {
          ctx.addIssue({
            code: 'custom',
            message: 'value-too-large',
            path: [...pathPrefix, i, 'value'],
          });
          return { ok: false };
        }
        if (val.value.trim().length > 0) {
          meaningfulOkCount += 1;
        }
        totalChars += val.value.length;
      }
    } else {
      if (val.value !== null) {
        ctx.addIssue({
          code: 'custom',
          message: 'non-ok-value-must-be-null',
          path: [...pathPrefix, i, 'value'],
        });
        return { ok: false };
      }
      if (val.status === 'invalid-number') {
        if (col.dataType !== 'number') {
          ctx.addIssue({
            code: 'custom',
            message: 'status-type-mismatch',
            path: [...pathPrefix, i, 'status'],
          });
          return { ok: false };
        }
        if (val.rawValue === null || val.rawValue.trim().length === 0) {
          ctx.addIssue({
            code: 'custom',
            message: 'missing-raw-value',
            path: [...pathPrefix, i, 'rawValue'],
          });
          return { ok: false };
        }
        meaningfulRawNumberCount += 1;
      } else if (val.status === 'invalid-url') {
        if (!isUrlSource) {
          ctx.addIssue({
            code: 'custom',
            message: 'status-type-mismatch',
            path: [...pathPrefix, i, 'status'],
          });
          return { ok: false };
        }
      } else if (val.rawValue !== null) {
        ctx.addIssue({
          code: 'custom',
          message: 'unexpected-raw-value',
          path: [...pathPrefix, i, 'rawValue'],
        });
        return { ok: false };
      }
    }
  }

  return { ok: true, totalChars, meaningfulOkCount, meaningfulRawNumberCount };
}

export const SaveFieldsRecordInputSchema = z
  .object({
    operationId: z.string().min(1).max(128),
    target: SaveTargetSchema,
    title: z.string().max(1000),
    columns: z.array(FieldColumnSchema).min(1).max(MAX_FIELDS),
    values: z.array(StoredFieldValueSchema).min(1).max(MAX_FIELDS),
    warnings: z.array(z.string()).max(20),
    sanitizedUrl: z.string().nullable(),
    capturedAt: z.string().min(1),
    template: TemplateProvenanceSchema.optional(),
  })
  .superRefine((data, ctx) => {
    const colErr = validateFieldColumnsUnique(data.columns);
    if (colErr) {
      ctx.addIssue({ code: 'custom', message: colErr, path: ['columns'] });
      return;
    }
    const rowCheck = validateStructuredFieldValues(data.columns, data.values, ['values'], ctx);
    if (!rowCheck.ok) {
      return;
    }
    if (rowCheck.totalChars > MAX_TOTAL_EXTRACTED_CHARS) {
      ctx.addIssue({ code: 'custom', message: 'total-size-limit-exceeded', path: ['values'] });
      return;
    }
    // Preserve existing Fields rule strictly: at least one valid `ok` typed value is required.
    if (rowCheck.meaningfulOkCount === 0) {
      ctx.addIssue({ code: 'custom', message: 'empty-structured-record', path: ['values'] });
    }
  });
export type SaveFieldsRecordInput = z.infer<typeof SaveFieldsRecordInputSchema>;

const StrictFieldColumnSchema = FieldColumnSchema.strict();
const StrictStoredFieldValueSchema = StoredFieldValueSchema.strict();

export const SaveListBatchRowInputSchema = z
  .object({
    rowIndex: z.number().int().nonnegative().max(MAX_LIST_CANDIDATES - 1),
    values: z.array(StrictStoredFieldValueSchema).min(1).max(MAX_FIELDS),
    warnings: z.array(z.string()).max(20),
  })
  .strict();
export type SaveListBatchRowInput = z.infer<typeof SaveListBatchRowInputSchema>;

export const SaveListBatchInputSchema = z
  .object({
    operationId: z.string().min(1).max(128),
    target: SaveTargetSchema,
    title: z.string().max(1000),
    columns: z.array(StrictFieldColumnSchema).min(1).max(MAX_FIELDS),
    rows: z.array(SaveListBatchRowInputSchema).min(1).max(MAX_LIST_CANDIDATES),
    confirmedCount: z.number().int().min(1).max(MAX_LIST_CANDIDATES),
    skippedCount: z.number().int().min(0).max(MAX_LIST_CANDIDATES),
    warnings: z.array(z.string()).max(20),
    sanitizedUrl: z.string().nullable(),
    capturedAt: z.string().min(1),
    template: TemplateProvenanceSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const colErr = validateFieldColumnsUnique(data.columns);
    if (colErr) {
      ctx.addIssue({ code: 'custom', message: colErr, path: ['columns'] });
      return;
    }
    if (data.confirmedCount !== data.rows.length + data.skippedCount) {
      ctx.addIssue({ code: 'custom', message: 'batch-count-mismatch', path: ['confirmedCount'] });
      return;
    }
    if (data.sanitizedUrl !== null) {
      const safeProvenance = sanitizePageUrl(data.sanitizedUrl);
      if (!safeProvenance || safeProvenance !== data.sanitizedUrl) {
        ctx.addIssue({ code: 'custom', message: 'unsanitized-provenance-url', path: ['sanitizedUrl'] });
        return;
      }
    }

    let totalChars = 0;
    let prevRowIndex = -1;
    const seenRowIndices = new Set<number>();

    for (let r = 0; r < data.rows.length; r += 1) {
      const row = data.rows[r]!;
      if (row.rowIndex >= data.confirmedCount) {
        ctx.addIssue({ code: 'custom', message: 'row-index-out-of-range', path: ['rows', r, 'rowIndex'] });
        return;
      }
      if (seenRowIndices.has(row.rowIndex)) {
        ctx.addIssue({ code: 'custom', message: 'duplicate-row-index', path: ['rows', r, 'rowIndex'] });
        return;
      }
      if (row.rowIndex <= prevRowIndex) {
        ctx.addIssue({ code: 'custom', message: 'unsorted-row-index', path: ['rows', r, 'rowIndex'] });
        return;
      }
      seenRowIndices.add(row.rowIndex);
      prevRowIndex = row.rowIndex;

      const rowCheck = validateStructuredFieldValues(
        data.columns,
        row.values,
        ['rows', r, 'values'],
        ctx,
      );
      if (!rowCheck.ok) {
        return;
      }
      if (rowCheck.meaningfulOkCount === 0 && rowCheck.meaningfulRawNumberCount === 0) {
        ctx.addIssue({ code: 'custom', message: 'empty-list-row', path: ['rows', r, 'values'] });
        return;
      }
      totalChars += rowCheck.totalChars;
      if (totalChars > MAX_TOTAL_EXTRACTED_CHARS) {
        ctx.addIssue({ code: 'custom', message: 'total-size-limit-exceeded', path: ['rows'] });
        return;
      }
    }
  });
export type SaveListBatchInput = z.infer<typeof SaveListBatchInputSchema>;

/** Deterministic per-row unique key preserving the existing IndexedDB `records.&operationId` index. */
export function deriveListRowOperationId(batchOperationId: string, rowIndex: number): string {
  return `lrow:${batchOperationId}:${rowIndex}`;
}

export const SaveRecordResultStatusSchema = z.enum([
  'saved',
  'conflict',
  'name-conflict',
  'schema-mismatch',
  'not-found',
  'validation-error',
  'storage-error',
]);
export type SaveRecordResultStatus = z.infer<typeof SaveRecordResultStatusSchema>;
export const SaveTextRecordResultStatusSchema = SaveRecordResultStatusSchema;
export type SaveTextRecordResultStatus = SaveRecordResultStatus;

export const SaveTextRecordResponseSchema = z.object({
  ok: z.boolean(),
  status: SaveRecordResultStatusSchema,
  operationId: z.string().min(1),
  alreadySaved: z.boolean().optional(),
  dataset: DatasetSchema.optional(),
  record: StoredRecordSchema.optional(),
  run: RunSchema.optional(),
  existingDatasetId: z.string().optional(),
  message: z.string().optional(),
});
export type SaveTextRecordResponse = z.infer<typeof SaveTextRecordResponseSchema>;

export const SaveFieldsRecordResponseSchema = SaveTextRecordResponseSchema;
export type SaveFieldsRecordResponse = SaveTextRecordResponse;

export const SaveListBatchResponseSchema = z.object({
  ok: z.boolean(),
  status: SaveRecordResultStatusSchema,
  operationId: z.string().min(1),
  alreadySaved: z.boolean().optional(),
  dataset: DatasetSchema.optional(),
  run: RunSchema.optional(),
  records: z.array(StoredListRecordSchema).optional(),
  savedCount: z.number().int().nonnegative().optional(),
  skippedCount: z.number().int().nonnegative().optional(),
  existingDatasetId: z.string().optional(),
  message: z.string().optional(),
});
export type SaveListBatchResponse = z.infer<typeof SaveListBatchResponseSchema>;

/**
 * Verifies full consistency of a successful SAVE_LIST_BATCH response against the
 * immutable request snapshot before clearing `pendingSave` or marking the dataset saved.
 */
export function validateSaveListBatchSuccessResponse(
  response: SaveListBatchResponse,
  payload: SaveListBatchInput,
): boolean {
  if (!response.ok || response.status !== 'saved') {
    return false;
  }
  if (response.operationId !== payload.operationId) {
    return false;
  }
  const { dataset, run, records } = response;
  if (!dataset || dataset.kind !== 'list' || !run || !records) {
    return false;
  }
  if (payload.target.kind === 'existing') {
    if (dataset.id !== payload.target.datasetId) {
      return false;
    }
  } else {
    const expectedKey = buildDatasetNormalizedKey('list', normalizeDatasetName(payload.target.name));
    if (dataset.normalizedKey !== expectedKey) {
      return false;
    }
  }
  if (!areFieldSchemasCompatible(dataset.columns, payload.columns)) {
    return false;
  }
  if (
    run.recordKind !== 'list' ||
    run.mode !== 'list' ||
    run.datasetId !== dataset.id ||
    run.operationId !== payload.operationId ||
    run.recordCount !== payload.rows.length
  ) {
    return false;
  }
  if (response.savedCount !== payload.rows.length || records.length !== payload.rows.length) {
    return false;
  }
  for (let i = 0; i < payload.rows.length; i += 1) {
    const expRow = payload.rows[i]!;
    const gotRec = records[i]!;
    if (
      gotRec.recordKind !== 'list' ||
      gotRec.datasetId !== dataset.id ||
      gotRec.runId !== run.id ||
      gotRec.batchOperationId !== payload.operationId ||
      gotRec.payloadHash !== run.payloadHash ||
      gotRec.rowIndex !== expRow.rowIndex ||
      gotRec.operationId !== deriveListRowOperationId(payload.operationId, expRow.rowIndex) ||
      gotRec.values.length !== payload.columns.length
    ) {
      return false;
    }
  }
  return true;
}

export const ListDatasetsResponseSchema = z.object({
  ok: z.boolean(),
  datasets: z.array(DatasetSchema),
  message: z.string().optional(),
});
export type ListDatasetsResponse = z.infer<typeof ListDatasetsResponseSchema>;

export const ListRecordsResponseSchema = z.object({
  ok: z.boolean(),
  datasetId: z.string().min(1),
  records: z.array(StoredRecordSchema),
  message: z.string().optional(),
});
export type ListRecordsResponse = z.infer<typeof ListRecordsResponseSchema>;

/** Re-sanitize and validate provenance URL at the storage boundary. */
export function sanitizeStoredProvenanceUrl(rawUrl: string | null): string | null {
  if (!rawUrl) {
    return null;
  }
  return sanitizePageUrl(rawUrl);
}

async function digestCanonical(canonical: string): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const encoded = new TextEncoder().encode(canonical);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  }

  let hash = 2166136261;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a-${(hash >>> 0).toString(16)}`;
}

/**
 * Deterministic canonical payload fingerprint for legacy and v2 text save idempotency.
 * Shape is intentionally preserved so v1 records retried after v2 migration match identically.
 */
export async function computeSavePayloadHash(input: SaveTextRecordInput): Promise<string> {
  const canonical = JSON.stringify({
    target:
      input.target.kind === 'existing'
        ? { kind: 'existing', datasetId: input.target.datasetId }
        : { kind: 'new', name: normalizeDatasetName(input.target.name) },
    mode: input.mode,
    strategy: input.strategy,
    title: input.title,
    text: input.text,
    isEdited: input.isEdited,
    warnings: input.warnings,
    sanitizedUrl: sanitizeStoredProvenanceUrl(input.sanitizedUrl),
    capturedAt: input.capturedAt,
  });
  return digestCanonical(canonical);
}

export async function computeFieldsSavePayloadHash(input: SaveFieldsRecordInput): Promise<string> {
  const canonicalObj: Record<string, unknown> = {
    recordKind: 'fields',
    target:
      input.target.kind === 'existing'
        ? { kind: 'existing', datasetId: input.target.datasetId }
        : { kind: 'new', name: normalizeDatasetName(input.target.name) },
    title: input.title,
    columns: normalizeFieldColumns(input.columns),
    values: input.values,
    warnings: input.warnings,
    sanitizedUrl: sanitizeStoredProvenanceUrl(input.sanitizedUrl),
    capturedAt: input.capturedAt,
  };
  // Include template provenance only when present so legacy non-template hashes stay identical.
  if (input.template) {
    canonicalObj.template = {
      templateId: input.template.templateId,
      templateRevision: input.template.templateRevision,
      templateName: input.template.templateName,
    };
  }
  return digestCanonical(JSON.stringify(canonicalObj));
}

export async function computeListSavePayloadHash(input: SaveListBatchInput): Promise<string> {
  const canonicalObj: Record<string, unknown> = {
    recordKind: 'list',
    target:
      input.target.kind === 'existing'
        ? { kind: 'existing', datasetId: input.target.datasetId }
        : { kind: 'new', name: normalizeDatasetName(input.target.name) },
    title: input.title,
    columns: normalizeFieldColumns(input.columns),
    confirmedCount: input.confirmedCount,
    savedCount: input.rows.length,
    skippedCount: input.skippedCount,
    rows: input.rows.map((row) => ({
      rowIndex: row.rowIndex,
      values: row.values,
      warnings: row.warnings,
    })),
    warnings: input.warnings,
    sanitizedUrl: sanitizeStoredProvenanceUrl(input.sanitizedUrl),
    capturedAt: input.capturedAt,
  };
  // Include template provenance only when present so Slice 4C non-template hashes stay identical.
  if (input.template) {
    canonicalObj.template = {
      templateId: input.template.templateId,
      templateRevision: input.template.templateRevision,
      templateName: input.template.templateName,
    };
  }
  return digestCanonical(JSON.stringify(canonicalObj));
}
