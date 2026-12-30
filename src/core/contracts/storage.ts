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
import {
  areKeyFieldIdsEqual,
  canonicalizeMatchSnapshot,
  type DedupeAmbiguousAction,
  type DedupeIdentityStatus,
  type DedupeMatchBasis,
  type DedupePolicy,
  type DedupeReason,
} from './dedupe';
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
/** Independent list entity and export contract versions (DB migrated to v4). */
export const LIST_ENTITY_SCHEMA_VERSION = 1;
export const OPERATION_RECEIPT_SCHEMA_VERSION = 1;
/** Independent export contract versions so DB migrations never bump exports silently. */
export const TEXT_EXPORT_SCHEMA_VERSION = 1;
export const FIELDS_EXPORT_SCHEMA_VERSION = 2;
export const LIST_EXPORT_SCHEMA_VERSION = 1;
export const MAX_DATASET_NAME_CHARS = 120;
export const MAX_STORED_TEXT_CHARS = 100_000;

export const DedupePolicySchema = z.enum(['skip', 'update', 'keep']) satisfies z.ZodType<DedupePolicy>;
export const DedupeAmbiguousActionSchema = z.enum([
  'keep',
  'skip',
]) satisfies z.ZodType<DedupeAmbiguousAction>;
export const DedupeIdentityStatusSchema = z.enum([
  'unique',
  'matched',
  'ambiguous',
  'no-key',
]) satisfies z.ZodType<DedupeIdentityStatus>;
export const DedupeMatchBasisSchema = z.enum([
  'none',
  'potential-url',
  'list-key',
]) satisfies z.ZodType<DedupeMatchBasis>;
export const DedupeReasonSchema = z.enum([
  'no-sanitized-url',
  'selection-dedupe-disabled',
  'no-list-key-configured',
  'missing-key-field',
  'empty-key-field',
  'invalid-key-value',
  'duplicate-key-in-batch',
  'multiple-existing-matches',
  'potential-url-match',
]) satisfies z.ZodType<DedupeReason>;

export const DatasetDedupeConfigSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('none'),
  }),
  z.object({
    mode: z.literal('fields'),
    keyFieldIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_FIELDS),
  }),
]);
export type DatasetDedupeConfig = z.infer<typeof DatasetDedupeConfigSchema>;

/**
 * Disjoint terminal accounting invariant:
 *   totalSubmitted === created + updated + skipped + kept
 *   insertedCount  === created + kept  (exact delta applied to dataset.recordCount)
 *   modifiedCount  === updated         (dataset.recordCount delta === 0)
 * Orthogonal diagnostic counter:
 *   0 <= ambiguous <= skipped + kept   (subset of items whose identity was ambiguous)
 */
export const DedupeCountsSchema = z
  .object({
    created: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    kept: z.number().int().nonnegative(),
    ambiguous: z.number().int().nonnegative(),
  })
  .superRefine((counts, ctx) => {
    if (counts.ambiguous > counts.skipped + counts.kept) {
      ctx.addIssue({
        code: 'custom',
        message: 'invalid-ambiguous-count',
        path: ['ambiguous'],
      });
    }
  });
export type DedupeCounts = z.infer<typeof DedupeCountsSchema>;

export const OperationReceiptOutcomeSchema = z.enum([
  'created',
  'updated',
  'skipped',
  'kept',
  'ambiguous-kept',
  'ambiguous-skipped',
]);
export type OperationReceiptOutcome = z.infer<typeof OperationReceiptOutcomeSchema>;

export const OperationReceiptItemSchema = z.object({
  index: z.number().int().nonnegative(),
  outcome: OperationReceiptOutcomeSchema,
  isAmbiguous: z.boolean(),
  reason: DedupeReasonSchema.optional(),
  recordId: z.string().min(1).optional(),
  previousRevision: z.number().int().positive().optional(),
  resultRevision: z.number().int().positive().optional(),
  rowIndex: z.number().int().nonnegative().max(MAX_LIST_CANDIDATES - 1).optional(),
  rowOperationId: z.string().min(1).optional(),
  matchedRecordIds: z.array(z.string().min(1)).optional(),
});
export type OperationReceiptItem = z.infer<typeof OperationReceiptItemSchema>;

/**
 * Compact immutable receipt persisted in `operationReceipts` for every dedupe-aware save,
 * including all-skipped operations and mixed list batches. Never duplicates captured payloads.
 */
export const OperationReceiptSchema = z.object({
  operationId: z.string().min(1).max(128),
  schemaVersion: z.literal(OPERATION_RECEIPT_SCHEMA_VERSION),
  recordKind: z.enum(['text', 'fields', 'list']),
  datasetId: z.string().min(1),
  runId: z.string().min(1),
  payloadHash: z.string().min(1),
  dedupeMode: DedupePolicySchema,
  ambiguousAction: DedupeAmbiguousActionSchema.optional(),
  counts: DedupeCountsSchema,
  items: z.array(OperationReceiptItemSchema).min(1).max(MAX_LIST_CANDIDATES),
  datasetRecordCountAfter: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  template: TemplateProvenanceSchema.optional(),
  confirmedCount: z.number().int().min(1).max(MAX_LIST_CANDIDATES).optional(),
  skippedEmptyCount: z.number().int().nonnegative().max(MAX_LIST_CANDIDATES).optional(),
});
export type OperationReceipt = z.infer<typeof OperationReceiptSchema>;

export const ExpectedMatchEntrySchema = z.object({
  index: z.number().int().nonnegative().max(MAX_LIST_CANDIDATES - 1),
  identityStatus: DedupeIdentityStatusSchema,
  matches: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        revision: z.number().int().positive(),
      }),
    )
    .max(500),
});
export type ExpectedMatchEntry = z.infer<typeof ExpectedMatchEntrySchema>;

export const SaveDedupeOptionsSchema = z
  .object({
    policy: DedupePolicySchema,
    ambiguousAction: DedupeAmbiguousActionSchema.optional(),
    expectedMatches: z.array(ExpectedMatchEntrySchema).max(MAX_LIST_CANDIDATES).optional(),
    expectedMatchFingerprint: z.string().min(1).max(128).optional(),
    keyFieldIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_FIELDS).optional(),
    enableSelectionDedupe: z.boolean().optional(),
  })
  .strict();
export type SaveDedupeOptions = z.infer<typeof SaveDedupeOptionsSchema>;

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
  dedupeConfig: DatasetDedupeConfigSchema.optional(),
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
  dedupeKey: z.string().min(1).optional(),
  recordRevision: z.number().int().positive().optional(),
  updatedAt: z.string().min(1).optional(),
  lastOperationId: z.string().min(1).optional(),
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
  dedupeKey: z.string().min(1).optional(),
  recordRevision: z.number().int().positive().optional(),
  updatedAt: z.string().min(1).optional(),
  lastOperationId: z.string().min(1).optional(),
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
  dedupeKey: z.string().min(1).optional(),
  recordRevision: z.number().int().positive().optional(),
  updatedAt: z.string().min(1).optional(),
  lastOperationId: z.string().min(1).optional(),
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
  dedupeSummary: z
    .object({
      mode: DedupePolicySchema,
      counts: DedupeCountsSchema,
    })
    .optional(),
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
  dedupe: SaveDedupeOptionsSchema.optional(),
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

/**
 * Validates structured record values against dataset column definitions using the
 * exact storage boundary rules. Accepts records whose `values` array is ordered
 * differently from `columns` only when every column ID matches 1-to-1 with zero
 * missing, duplicate, or unknown entries. Returns the first error code or null.
 */
export function validateStructuredRecordValues(
  columns: ReadonlyArray<FieldColumn>,
  values: ReadonlyArray<StoredFieldValue>,
): string | null {
  const colErr = validateFieldColumnsUnique([...columns]);
  if (colErr) {
    return 'corrupted-dataset-schema';
  }
  if (columns.length !== values.length) {
    return 'corrupted-record-schema';
  }

  const valueMap = new Map<string, StoredFieldValue>();
  for (const val of values) {
    if (valueMap.has(val.fieldId)) {
      return 'corrupted-record-schema';
    }
    valueMap.set(val.fieldId, val);
  }

  const aligned: StoredFieldValue[] = [];
  for (const col of columns) {
    const val = valueMap.get(col.id);
    if (!val) {
      return 'corrupted-record-schema';
    }
    aligned.push(val);
  }

  let firstIssue: string | null = null;
  const ctx: z.RefinementCtx = {
    value: aligned,
    issues: [],
    addIssue: (issue) => {
      if (firstIssue === null && issue && typeof issue === 'object' && 'message' in issue) {
        firstIssue = String(issue.message);
      }
    },
  };

  const result = validateStructuredFieldValues(columns, aligned, ['values'], ctx);
  if (!result.ok) {
    return firstIssue ?? 'corrupted-record-value';
  }
  return null;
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
    dedupe: SaveDedupeOptionsSchema.optional(),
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
    dedupe: SaveDedupeOptionsSchema.optional(),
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
  'match-changed',
  'review-required',
  'ambiguous-resolution-required',
  'dedupe-config-mismatch',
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
  receipt: OperationReceiptSchema.optional(),
  counts: DedupeCountsSchema.optional(),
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
  receipt: OperationReceiptSchema.optional(),
  counts: DedupeCountsSchema.optional(),
  savedCount: z.number().int().nonnegative().optional(),
  skippedCount: z.number().int().nonnegative().optional(),
  existingDatasetId: z.string().optional(),
  message: z.string().optional(),
});
export type SaveListBatchResponse = z.infer<typeof SaveListBatchResponseSchema>;

export function validateReceiptCountsMatchItems(
  receipt: OperationReceipt,
  expectedPolicy?: DedupePolicy,
  expectedAmbiguousAction?: DedupeAmbiguousAction,
): boolean {
  if (expectedPolicy && receipt.dedupeMode !== expectedPolicy) {
    return false;
  }
  if (expectedAmbiguousAction !== undefined && receipt.ambiguousAction !== expectedAmbiguousAction) {
    return false;
  }
  if (expectedAmbiguousAction === undefined && receipt.ambiguousAction !== undefined) {
    // Allow only when policy === expectedPolicy or expectedPolicy omitted.
    if (expectedPolicy !== undefined) {
      return false;
    }
  }

  const policy = receipt.dedupeMode;
  let created = 0;
  let updated = 0;
  let skipped = 0;
  let kept = 0;
  let ambiguous = 0;

  for (const item of receipt.items) {
    if (item.isAmbiguous) ambiguous += 1;

    if (item.outcome === 'created') {
      created += 1;
      if (
        item.isAmbiguous ||
        !item.recordId ||
        item.previousRevision !== undefined ||
        item.resultRevision !== 1 ||
        (item.matchedRecordIds && item.matchedRecordIds.length > 0)
      ) {
        return false;
      }
    } else if (item.outcome === 'updated') {
      if (policy !== 'update') return false;
      updated += 1;
      if (
        item.isAmbiguous ||
        !item.recordId ||
        !item.previousRevision ||
        !item.resultRevision ||
        item.resultRevision !== item.previousRevision + 1 ||
        !item.matchedRecordIds ||
        item.matchedRecordIds.length !== 1 ||
        item.matchedRecordIds[0] !== item.recordId
      ) {
        return false;
      }
    } else if (item.outcome === 'skipped') {
      if (policy !== 'skip') return false;
      skipped += 1;
      if (
        item.isAmbiguous ||
        item.recordId !== undefined ||
        item.previousRevision !== undefined ||
        item.resultRevision !== undefined ||
        !item.matchedRecordIds ||
        item.matchedRecordIds.length < 1
      ) {
        return false;
      }
    } else if (item.outcome === 'ambiguous-skipped') {
      if (policy === 'keep' || receipt.ambiguousAction !== 'skip') return false;
      skipped += 1;
      if (
        !item.isAmbiguous ||
        item.recordId !== undefined ||
        item.previousRevision !== undefined ||
        item.resultRevision !== undefined
      ) {
        return false;
      }
    } else if (item.outcome === 'kept') {
      if (policy !== 'keep') return false;
      kept += 1;
      if (
        item.isAmbiguous ||
        !item.recordId ||
        item.previousRevision !== undefined ||
        item.resultRevision !== 1 ||
        !item.matchedRecordIds ||
        item.matchedRecordIds.length !== 1 ||
        item.matchedRecordIds[0] === item.recordId
      ) {
        return false;
      }
    } else if (item.outcome === 'ambiguous-kept') {
      if (policy !== 'keep' && receipt.ambiguousAction !== 'keep') return false;
      kept += 1;
      if (
        !item.isAmbiguous ||
        !item.recordId ||
        item.previousRevision !== undefined ||
        item.resultRevision !== 1 ||
        (item.matchedRecordIds && item.matchedRecordIds.includes(item.recordId))
      ) {
        return false;
      }
    } else {
      return false;
    }
  }

  return (
    receipt.counts.created === created &&
    receipt.counts.updated === updated &&
    receipt.counts.skipped === skipped &&
    receipt.counts.kept === kept &&
    receipt.counts.ambiguous === ambiguous &&
    created + updated + skipped + kept === receipt.items.length
  );
}

function areTemplatesEqual(
  a: StoredFieldsRecord['template'],
  b: StoredFieldsRecord['template'],
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.templateId === b.templateId &&
    a.templateRevision === b.templateRevision &&
    a.templateName === b.templateName
  );
}

function validateCommonDedupeReceipt(
  receipt: OperationReceipt,
  run: Run,
  dataset: Dataset,
  responseCounts: DedupeCounts | undefined,
  expectedKind: 'text' | 'fields' | 'list',
  expectedOperationId: string,
  expectedItemCount: number,
  dedupe: SaveDedupeOptions | undefined,
  expectedTemplate: StoredFieldsRecord['template'],
  alreadySaved: boolean | undefined,
): boolean {
  if (!responseCounts) return false;
  if (
    receipt.operationId !== expectedOperationId ||
    receipt.recordKind !== expectedKind ||
    receipt.datasetId !== dataset.id ||
    receipt.runId !== run.id ||
    receipt.payloadHash !== run.payloadHash ||
    receipt.items.length !== expectedItemCount
  ) {
    return false;
  }
  if (!validateReceiptCountsMatchItems(receipt, dedupe?.policy, dedupe?.ambiguousAction)) {
    return false;
  }
  if (
    responseCounts.created !== receipt.counts.created ||
    responseCounts.updated !== receipt.counts.updated ||
    responseCounts.skipped !== receipt.counts.skipped ||
    responseCounts.kept !== receipt.counts.kept ||
    responseCounts.ambiguous !== receipt.counts.ambiguous
  ) {
    return false;
  }
  const insertedCount = receipt.counts.created + receipt.counts.kept;
  if (run.recordCount !== insertedCount) return false;
  if (!run.dedupeSummary) return false;
  if (
    run.dedupeSummary.mode !== receipt.dedupeMode ||
    run.dedupeSummary.counts.created !== receipt.counts.created ||
    run.dedupeSummary.counts.updated !== receipt.counts.updated ||
    run.dedupeSummary.counts.skipped !== receipt.counts.skipped ||
    run.dedupeSummary.counts.kept !== receipt.counts.kept ||
    run.dedupeSummary.counts.ambiguous !== receipt.counts.ambiguous
  ) {
    return false;
  }
  if (receipt.datasetRecordCountAfter < insertedCount) return false;
  if (alreadySaved !== true && dataset.recordCount !== receipt.datasetRecordCountAfter) {
    return false;
  }
  if (!areTemplatesEqual(receipt.template, expectedTemplate)) return false;
  if (!areTemplatesEqual(run.template, expectedTemplate)) return false;

  if (dedupe?.expectedMatches) {
    if (dedupe.expectedMatches.length !== receipt.items.length) {
      return false;
    }
    const expectedByIndex = new Map(dedupe.expectedMatches.map((entry) => [entry.index, entry]));
    if (expectedByIndex.size !== dedupe.expectedMatches.length) {
      return false;
    }
    for (const item of receipt.items) {
      const expected = expectedByIndex.get(item.index);
      if (!expected) return false;
      const expectedIds = [...expected.matches].map((m) => m.id).sort((a, b) => a.localeCompare(b));
      const gotIds = item.matchedRecordIds
        ? [...item.matchedRecordIds].sort((a, b) => a.localeCompare(b))
        : [];

      if (expected.identityStatus === 'unique' || expected.identityStatus === 'no-key') {
        if (
          expected.matches.length !== 0 ||
          item.outcome !== 'created' ||
          item.isAmbiguous ||
          gotIds.length !== 0
        ) {
          return false;
        }
      } else if (expected.identityStatus === 'matched') {
        if (expected.matches.length !== 1 || item.isAmbiguous) return false;
        const target = expected.matches[0]!;
        if (gotIds.length !== 1 || gotIds[0] !== target.id) return false;
        if (dedupe.policy === 'update') {
          if (
            item.outcome !== 'updated' ||
            item.recordId !== target.id ||
            item.previousRevision !== target.revision ||
            item.resultRevision !== target.revision + 1
          ) {
            return false;
          }
        } else if (dedupe.policy === 'skip') {
          if (item.outcome !== 'skipped') return false;
        } else if (dedupe.policy === 'keep') {
          if (item.outcome !== 'kept' || item.recordId === target.id) return false;
        }
      } else {
        // expected.identityStatus === 'ambiguous'
        if (!item.isAmbiguous) return false;
        if (gotIds.length !== expectedIds.length) return false;
        for (let i = 0; i < expectedIds.length; i += 1) {
          if (gotIds[i] !== expectedIds[i]) return false;
        }
        const expectedAmbOutcome =
          dedupe.policy === 'keep' || dedupe.ambiguousAction === 'keep'
            ? 'ambiguous-kept'
            : dedupe.ambiguousAction === 'skip'
              ? 'ambiguous-skipped'
              : null;
        if (!expectedAmbOutcome || item.outcome !== expectedAmbOutcome) {
          return false;
        }
      }
    }
  }

  return true;
}

export function validateSaveTextRecordSuccessResponse(
  response: SaveTextRecordResponse,
  payload: SaveTextRecordInput,
): boolean {
  if (!response.ok || response.status !== 'saved' || response.operationId !== payload.operationId) {
    return false;
  }
  const { dataset, run, record, receipt } = response;
  if (!dataset || dataset.kind !== 'text' || !run) return false;
  if (payload.target.kind === 'existing') {
    if (dataset.id !== payload.target.datasetId) return false;
  } else {
    const expectedKey = buildDatasetNormalizedKey('text', normalizeDatasetName(payload.target.name));
    if (dataset.normalizedKey !== expectedKey) return false;
  }
  if (
    run.recordKind !== 'text' ||
    run.mode !== payload.mode ||
    run.datasetId !== dataset.id ||
    run.operationId !== payload.operationId
  ) {
    return false;
  }
  if (receipt || payload.dedupe) {
    if (!receipt) return false;
    if (
      !validateCommonDedupeReceipt(
        receipt,
        run,
        dataset,
        response.counts,
        'text',
        payload.operationId,
        1,
        payload.dedupe,
        undefined,
        response.alreadySaved,
      )
    ) {
      return false;
    }
    const item = receipt.items[0]!;
    if (item.index !== 0 || item.rowIndex !== undefined || item.rowOperationId !== undefined) {
      return false;
    }
    if (response.alreadySaved !== true && item.recordId) {
      if (!record || record.id !== item.recordId || record.datasetId !== dataset.id) return false;
      if ((record.recordKind ?? 'text') !== 'text') return false;
    }
    return true;
  }
  if (!record || (record.recordKind ?? 'text') !== 'text') return false;
  return (
    run.recordCount === 1 &&
    record.datasetId === dataset.id &&
    record.runId === run.id &&
    record.operationId === payload.operationId &&
    record.payloadHash === run.payloadHash
  );
}

export function validateSaveFieldsRecordSuccessResponse(
  response: SaveFieldsRecordResponse,
  payload: SaveFieldsRecordInput,
): boolean {
  if (!response.ok || response.status !== 'saved' || response.operationId !== payload.operationId) {
    return false;
  }
  const { dataset, run, record, receipt } = response;
  if (!dataset || dataset.kind !== 'fields' || !run) return false;
  if (payload.target.kind === 'existing') {
    if (dataset.id !== payload.target.datasetId) return false;
  } else {
    const expectedKey = buildDatasetNormalizedKey('fields', normalizeDatasetName(payload.target.name));
    if (dataset.normalizedKey !== expectedKey) return false;
  }
  if (!areFieldSchemasCompatible(dataset.columns, payload.columns)) return false;
  if (
    run.recordKind !== 'fields' ||
    run.mode !== 'fields' ||
    run.datasetId !== dataset.id ||
    run.operationId !== payload.operationId
  ) {
    return false;
  }
  if (receipt || payload.dedupe) {
    if (!receipt) return false;
    if (
      !validateCommonDedupeReceipt(
        receipt,
        run,
        dataset,
        response.counts,
        'fields',
        payload.operationId,
        1,
        payload.dedupe,
        payload.template,
        response.alreadySaved,
      )
    ) {
      return false;
    }
    const item = receipt.items[0]!;
    if (item.index !== 0 || item.rowIndex !== undefined || item.rowOperationId !== undefined) {
      return false;
    }
    if (response.alreadySaved !== true && item.recordId) {
      if (!record || record.id !== item.recordId || record.datasetId !== dataset.id) return false;
      if (record.recordKind !== 'fields') return false;
    }
    return true;
  }
  if (!record || record.recordKind !== 'fields') return false;
  return (
    run.recordCount === 1 &&
    record.datasetId === dataset.id &&
    record.runId === run.id &&
    record.operationId === payload.operationId &&
    record.payloadHash === run.payloadHash
  );
}

/**
 * Verifies full consistency of a successful SAVE_LIST_BATCH response against the
 * immutable request snapshot before clearing `pendingSave` or marking the dataset saved.
 *
 * For dedupe-aware saves (with an immutable `receipt`), verification relies strictly on the
 * immutable `receipt` and `run` rather than mutable live record content, so later updates
 * to those records never break retry verification.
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
  const { dataset, run, records, receipt } = response;
  if (!dataset || dataset.kind !== 'list' || !run) {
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
    run.operationId !== payload.operationId
  ) {
    return false;
  }

  if (receipt || payload.dedupe) {
    if (!receipt) {
      return false;
    }
    if (
      !validateCommonDedupeReceipt(
        receipt,
        run,
        dataset,
        response.counts,
        'list',
        payload.operationId,
        payload.rows.length,
        payload.dedupe,
        payload.template,
        response.alreadySaved,
      )
    ) {
      return false;
    }
    const insertedCount = receipt.counts.created + receipt.counts.kept;
    if (
      response.savedCount !== insertedCount ||
      response.skippedCount !== payload.skippedCount ||
      receipt.confirmedCount !== payload.confirmedCount ||
      receipt.skippedEmptyCount !== payload.skippedCount
    ) {
      return false;
    }
    for (let i = 0; i < payload.rows.length; i += 1) {
      const expRow = payload.rows[i]!;
      const item = receipt.items[i]!;
      if (
        item.index !== expRow.rowIndex ||
        item.rowIndex !== expRow.rowIndex ||
        item.rowOperationId !== deriveListRowOperationId(payload.operationId, expRow.rowIndex)
      ) {
        return false;
      }
    }
    return true;
  }

  // Legacy non-dedupe save validation (unchanged behavior).
  if (!records) {
    return false;
  }
  if (
    run.recordCount !== payload.rows.length ||
    response.savedCount !== payload.rows.length ||
    records.length !== payload.rows.length
  ) {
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

export const DuplicateMatchSummarySchema = z.object({
  id: z.string().min(1),
  revision: z.number().int().positive(),
  title: z.string(),
  sanitizedUrl: z.string().nullable(),
  capturedAt: z.string().min(1),
  savedAt: z.string().min(1),
  updatedAt: z.string().min(1).optional(),
  templateRevision: z.number().int().positive().optional(),
});
export type DuplicateMatchSummary = z.infer<typeof DuplicateMatchSummarySchema>;

export const DuplicateCheckItemSchema = z.object({
  index: z.number().int().nonnegative(),
  identityStatus: DedupeIdentityStatusSchema,
  matchBasis: DedupeMatchBasisSchema,
  reason: DedupeReasonSchema.optional(),
  matches: z.array(DuplicateMatchSummarySchema),
});
export type DuplicateCheckItem = z.infer<typeof DuplicateCheckItemSchema>;

export const CheckSaveDuplicatesInputSchema = z.discriminatedUnion('recordKind', [
  z.object({
    recordKind: z.literal('text'),
    target: SaveTargetSchema,
    mode: CaptureModeSchema,
    strategy: CaptureStrategySchema.optional(),
    title: z.string().max(1000).optional(),
    text: z.string().max(MAX_STORED_TEXT_CHARS),
    isEdited: z.boolean().optional(),
    warnings: z.array(z.string()).max(20).optional(),
    sanitizedUrl: z.string().nullable(),
    capturedAt: z.string().min(1).optional(),
    enableSelectionDedupe: z.boolean().optional(),
  }),
  z.object({
    recordKind: z.literal('fields'),
    target: SaveTargetSchema,
    title: z.string().max(1000).optional(),
    columns: z.array(FieldColumnSchema).min(1).max(MAX_FIELDS),
    values: z.array(StoredFieldValueSchema).min(1).max(MAX_FIELDS).optional(),
    warnings: z.array(z.string()).max(20).optional(),
    sanitizedUrl: z.string().nullable(),
    capturedAt: z.string().min(1).optional(),
    templateId: z.string().min(1).max(128).optional(),
    template: TemplateProvenanceSchema.optional(),
  }),
  z.object({
    recordKind: z.literal('list'),
    target: SaveTargetSchema,
    title: z.string().max(1000).optional(),
    columns: z.array(StrictFieldColumnSchema).min(1).max(MAX_FIELDS),
    rows: z
      .array(
        z.object({
          rowIndex: z.number().int().nonnegative().max(MAX_LIST_CANDIDATES - 1),
          values: z.array(StrictStoredFieldValueSchema).min(1).max(MAX_FIELDS),
          warnings: z.array(z.string()).max(20).optional(),
        }),
      )
      .min(1)
      .max(MAX_LIST_CANDIDATES),
    confirmedCount: z.number().int().min(1).max(MAX_LIST_CANDIDATES).optional(),
    skippedCount: z.number().int().min(0).max(MAX_LIST_CANDIDATES).optional(),
    warnings: z.array(z.string()).max(20).optional(),
    sanitizedUrl: z.string().nullable().optional(),
    capturedAt: z.string().min(1).optional(),
    template: TemplateProvenanceSchema.optional(),
    keyFieldIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_FIELDS).optional(),
  }),
]);
export type CheckSaveDuplicatesInput = z.infer<typeof CheckSaveDuplicatesInputSchema>;

/**
 * Builds the canonical normalized incoming save snapshot bound into the duplicate
 * review fingerprint. Excludes ONLY post-review decision fields (`policy`,
 * `ambiguousAction`, `expectedMatches`, `expectedMatchFingerprint`, `operationId`).
 */
export function buildTextReviewPayload(params: {
  target: SaveTarget;
  mode: CaptureMode;
  strategy?: CaptureStrategy;
  title?: string;
  text: string;
  isEdited?: boolean;
  warnings?: string[];
  sanitizedUrl: string | null;
  capturedAt?: string;
  enableSelectionDedupe?: boolean;
}): Record<string, unknown> {
  return {
    recordKind: 'text',
    target:
      params.target.kind === 'existing'
        ? { kind: 'existing', datasetId: params.target.datasetId }
        : { kind: 'new', name: normalizeDatasetName(params.target.name) },
    mode: params.mode,
    strategy: params.strategy ?? null,
    title: params.title ?? null,
    text: params.text,
    isEdited: params.isEdited ?? null,
    warnings: params.warnings ?? [],
    sanitizedUrl: sanitizeStoredProvenanceUrl(params.sanitizedUrl),
    capturedAt: params.capturedAt ?? null,
    enableSelectionDedupe: Boolean(params.enableSelectionDedupe),
  };
}

export function buildFieldsReviewPayload(params: {
  target: SaveTarget;
  title?: string;
  columns: ReadonlyArray<FieldColumn>;
  values?: ReadonlyArray<StoredFieldValue>;
  warnings?: string[];
  sanitizedUrl: string | null;
  capturedAt?: string;
  templateId?: string;
  template?: StoredFieldsRecord['template'];
}): Record<string, unknown> {
  const out: Record<string, unknown> = {
    recordKind: 'fields',
    target:
      params.target.kind === 'existing'
        ? { kind: 'existing', datasetId: params.target.datasetId }
        : { kind: 'new', name: normalizeDatasetName(params.target.name) },
    title: params.title ?? null,
    columns: normalizeFieldColumns([...params.columns]),
    values: params.values ?? null,
    warnings: params.warnings ?? [],
    sanitizedUrl: sanitizeStoredProvenanceUrl(params.sanitizedUrl),
    capturedAt: params.capturedAt ?? null,
  };
  const effectiveTemplateId = params.template?.templateId ?? params.templateId ?? null;
  out.templateId = effectiveTemplateId;
  if (params.template) {
    out.template = {
      templateId: params.template.templateId,
      templateRevision: params.template.templateRevision,
      templateName: params.template.templateName,
    };
  }
  return out;
}

export function buildListReviewPayload(params: {
  target: SaveTarget;
  title?: string;
  columns: ReadonlyArray<FieldColumn>;
  rows: ReadonlyArray<{
    rowIndex: number;
    values: ReadonlyArray<StoredFieldValue>;
    warnings?: string[];
  }>;
  confirmedCount?: number;
  skippedCount?: number;
  warnings?: string[];
  sanitizedUrl?: string | null;
  capturedAt?: string;
  template?: StoredFieldsRecord['template'];
  keyFieldIds?: ReadonlyArray<string>;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {
    recordKind: 'list',
    target:
      params.target.kind === 'existing'
        ? { kind: 'existing', datasetId: params.target.datasetId }
        : { kind: 'new', name: normalizeDatasetName(params.target.name) },
    title: params.title ?? null,
    columns: normalizeFieldColumns([...params.columns]),
    rows: params.rows.map((row) => ({
      rowIndex: row.rowIndex,
      values: row.values,
      warnings: row.warnings ?? [],
    })),
    confirmedCount: params.confirmedCount ?? null,
    skippedCount: params.skippedCount ?? null,
    warnings: params.warnings ?? [],
    sanitizedUrl:
      params.sanitizedUrl === undefined ? null : sanitizeStoredProvenanceUrl(params.sanitizedUrl),
    capturedAt: params.capturedAt ?? null,
    keyFieldIds: params.keyFieldIds ? [...params.keyFieldIds] : [],
  };
  if (params.template) {
    out.template = {
      templateId: params.template.templateId,
      templateRevision: params.template.templateRevision,
      templateName: params.template.templateName,
    };
  }
  return out;
}

export const CheckSaveDuplicatesStatusSchema = z.enum([
  'checked',
  'not-found',
  'schema-mismatch',
  'dedupe-config-mismatch',
  'validation-error',
  'storage-error',
]);
export type CheckSaveDuplicatesStatus = z.infer<typeof CheckSaveDuplicatesStatusSchema>;

export const CheckSaveDuplicatesResponseSchema = z.object({
  ok: z.boolean(),
  status: CheckSaveDuplicatesStatusSchema,
  datasetId: z.string().optional(),
  datasetRecordCount: z.number().int().nonnegative().optional(),
  dedupeConfig: DatasetDedupeConfigSchema.optional(),
  requiresExplicitResolution: z.boolean().optional(),
  matchFingerprint: z.string().min(1).optional(),
  summary: z
    .object({
      total: z.number().int().nonnegative(),
      unique: z.number().int().nonnegative(),
      matched: z.number().int().nonnegative(),
      ambiguous: z.number().int().nonnegative(),
      noKey: z.number().int().nonnegative(),
    })
    .optional(),
  items: z.array(DuplicateCheckItemSchema).optional(),
  message: z.string().optional(),
});
export type CheckSaveDuplicatesResponse = z.infer<typeof CheckSaveDuplicatesResponseSchema>;

const SHA256_KEY_PATTERN = /^sha256:[0-9a-f]{64}$/;

export interface CheckDuplicatesValidationContext {
  recordKind: 'text' | 'fields' | 'list';
  target: SaveTarget;
  expectedItemIndices: ReadonlyArray<number>;
  expectedListDedupeConfig?: DatasetDedupeConfig;
  requestedListKeyFieldIds?: ReadonlyArray<string>;
}

/**
 * Shared semantic validator for CHECK_SAVE_DUPLICATES responses across Text, Fields, and List.
 * Rejects malformed, inconsistent, or downgraded responses fail-closed instead of trusting
 * `summary` or `requiresExplicitResolution` booleans blindly.
 */
export function validateCheckSaveDuplicatesResponse(
  response: CheckSaveDuplicatesResponse,
  expected?: CheckDuplicatesValidationContext,
): { ok: true; matched: number; ambiguous: number; unique: number; noKey: number } | { ok: false; reason: string } {
  if (!response.ok || response.status !== 'checked') {
    return { ok: false, reason: 'not-checked' };
  }
  if (!response.matchFingerprint || !SHA256_KEY_PATTERN.test(response.matchFingerprint)) {
    return { ok: false, reason: 'invalid-fingerprint' };
  }
  if (!response.items || !response.summary || response.items.length === 0) {
    return { ok: false, reason: 'missing-items-or-summary' };
  }

  if (expected) {
    if (expected.target.kind === 'existing') {
      if (response.datasetId !== expected.target.datasetId) {
        return { ok: false, reason: 'dataset-target-mismatch' };
      }
    } else if (response.datasetId !== undefined) {
      return { ok: false, reason: 'unexpected-dataset-id' };
    }

    if (response.items.length !== expected.expectedItemIndices.length) {
      return { ok: false, reason: 'item-count-mismatch' };
    }
    const expectedIndexSet = new Set(expected.expectedItemIndices);
    if (expectedIndexSet.size !== expected.expectedItemIndices.length) {
      return { ok: false, reason: 'duplicate-expected-index' };
    }
    const gotIndexSet = new Set<number>();
    for (const item of response.items) {
      if (!expectedIndexSet.has(item.index) || gotIndexSet.has(item.index)) {
        return { ok: false, reason: 'item-index-mismatch' };
      }
      gotIndexSet.add(item.index);
    }

    if (expected.recordKind === 'list') {
      if (expected.expectedListDedupeConfig) {
        if (expected.expectedListDedupeConfig.mode === 'fields') {
          if (
            response.dedupeConfig?.mode !== 'fields' ||
            !areKeyFieldIdsEqual(
              response.dedupeConfig.keyFieldIds,
              expected.expectedListDedupeConfig.keyFieldIds,
            )
          ) {
            return { ok: false, reason: 'dedupe-config-mismatch' };
          }
        } else if (response.dedupeConfig?.mode !== 'none') {
          return { ok: false, reason: 'dedupe-config-mismatch' };
        }
      } else if (expected.requestedListKeyFieldIds && expected.requestedListKeyFieldIds.length > 0) {
        if (
          response.dedupeConfig?.mode !== 'fields' ||
          !areKeyFieldIdsEqual(response.dedupeConfig.keyFieldIds, expected.requestedListKeyFieldIds)
        ) {
          return { ok: false, reason: 'dedupe-config-mismatch' };
        }
      } else if (response.dedupeConfig?.mode === 'fields') {
        // Backend reports an established field-key rule that the UI did not expect.
        return { ok: false, reason: 'unexpected-dedupe-config' };
      }
    }
  }

  let unique = 0;
  let matched = 0;
  let ambiguous = 0;
  let noKey = 0;
  const seenIndices = new Set<number>();

  for (const item of response.items) {
    if (seenIndices.has(item.index)) {
      return { ok: false, reason: 'duplicate-item-index' };
    }
    seenIndices.add(item.index);

    const seenMatchIds = new Set<string>();
    for (const match of item.matches) {
      if (!match.id || match.revision < 1 || seenMatchIds.has(match.id)) {
        return { ok: false, reason: 'invalid-match-entry' };
      }
      seenMatchIds.add(match.id);
    }

    if (item.identityStatus === 'unique') {
      unique += 1;
      if (item.matches.length !== 0 || item.matchBasis === 'none') {
        return { ok: false, reason: 'invalid-unique-item' };
      }
    } else if (item.identityStatus === 'no-key') {
      noKey += 1;
      if (item.matches.length !== 0 || item.matchBasis !== 'none') {
        return { ok: false, reason: 'invalid-no-key-item' };
      }
    } else if (item.identityStatus === 'matched') {
      matched += 1;
      if (item.matches.length !== 1 || item.matchBasis === 'none') {
        return { ok: false, reason: 'invalid-matched-item' };
      }
    } else if (item.identityStatus === 'ambiguous') {
      ambiguous += 1;
      if (item.matchBasis !== 'none') {
        return { ok: false, reason: 'invalid-ambiguous-basis' };
      }
      if (item.reason === 'multiple-existing-matches' && item.matches.length < 2) {
        return { ok: false, reason: 'invalid-multiple-matches' };
      }
      if (
        (item.reason === 'missing-key-field' ||
          item.reason === 'empty-key-field' ||
          item.reason === 'invalid-key-value' ||
          item.reason === 'no-sanitized-url') &&
        item.matches.length !== 0
      ) {
        return { ok: false, reason: 'unexpected-ambiguous-matches' };
      }
    } else {
      return { ok: false, reason: 'unknown-item-status' };
    }
  }

  if (
    response.summary.total !== response.items.length ||
    response.summary.unique !== unique ||
    response.summary.matched !== matched ||
    response.summary.ambiguous !== ambiguous ||
    response.summary.noKey !== noKey
  ) {
    return { ok: false, reason: 'summary-mismatch' };
  }

  const actualRequiresResolution = matched > 0 || ambiguous > 0;
  if (response.requiresExplicitResolution !== actualRequiresResolution) {
    return { ok: false, reason: 'resolution-flag-mismatch' };
  }

  return { ok: true, matched, ambiguous, unique, noKey };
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

function serializeDedupeForHash(dedupe: SaveDedupeOptions): Record<string, unknown> {
  const out: Record<string, unknown> = { policy: dedupe.policy };
  if (dedupe.ambiguousAction !== undefined) {
    out.ambiguousAction = dedupe.ambiguousAction;
  }
  if (dedupe.expectedMatches !== undefined) {
    out.expectedMatches = JSON.parse(canonicalizeMatchSnapshot(dedupe.expectedMatches));
  }
  if (dedupe.expectedMatchFingerprint !== undefined) {
    out.expectedMatchFingerprint = dedupe.expectedMatchFingerprint;
  }
  if (dedupe.keyFieldIds !== undefined) {
    out.keyFieldIds = [...dedupe.keyFieldIds];
  }
  if (dedupe.enableSelectionDedupe !== undefined) {
    out.enableSelectionDedupe = dedupe.enableSelectionDedupe;
  }
  return out;
}

/**
 * Deterministic canonical payload fingerprint for legacy and v2 text save idempotency.
 * Shape is intentionally preserved so v1 records retried after v2/v4 migration match identically.
 */
export async function computeSavePayloadHash(input: SaveTextRecordInput): Promise<string> {
  const canonicalObj: Record<string, unknown> = {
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
  };
  if (input.dedupe) {
    canonicalObj.dedupe = serializeDedupeForHash(input.dedupe);
  }
  return digestCanonical(JSON.stringify(canonicalObj));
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
  if (input.dedupe) {
    canonicalObj.dedupe = serializeDedupeForHash(input.dedupe);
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
  if (input.dedupe) {
    canonicalObj.dedupe = serializeDedupeForHash(input.dedupe);
  }
  return digestCanonical(JSON.stringify(canonicalObj));
}
