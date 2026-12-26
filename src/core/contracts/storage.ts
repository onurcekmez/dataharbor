import { z } from 'zod';

export const CaptureModeSchema = z.enum(['page', 'selection']);
export type CaptureMode = z.infer<typeof CaptureModeSchema>;

export const CaptureStrategySchema = z.enum([
  'readability',
  'main-fallback',
  'body-fallback',
  'selection',
]);
export type CaptureStrategy = z.infer<typeof CaptureStrategySchema>;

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

export const STORAGE_SCHEMA_VERSION = 1;
export const MAX_DATASET_NAME_CHARS = 120;
export const MAX_STORED_TEXT_CHARS = 100_000;

export const DatasetKindSchema = z.enum(['text']);
export type DatasetKind = z.infer<typeof DatasetKindSchema>;

export function normalizeDatasetName(raw: string): string {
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

export const DatasetSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.literal(STORAGE_SCHEMA_VERSION),
  name: z.string().min(1).max(MAX_DATASET_NAME_CHARS),
  normalizedKey: z.string().min(1),
  kind: DatasetKindSchema,
  recordCount: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type Dataset = z.infer<typeof DatasetSchema>;

export const RecordProvenanceSchema = z.object({
  sanitizedUrl: z.string().nullable(),
  capturedAt: z.string().min(1),
  savedAt: z.string().min(1),
});
export type RecordProvenance = z.infer<typeof RecordProvenanceSchema>;

/**
 * Stored records intentionally exclude `originalText`, raw `pageUrl`, query strings,
 * fragments, and transient browser context tokens.
 */
export const StoredRecordSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.literal(STORAGE_SCHEMA_VERSION),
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
export type StoredRecord = z.infer<typeof StoredRecordSchema>;

export const RunStatusSchema = z.enum(['completed']);
export const RunSchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.literal(STORAGE_SCHEMA_VERSION),
  datasetId: z.string().min(1),
  operationId: z.string().min(1),
  payloadHash: z.string().min(1),
  mode: CaptureModeSchema,
  status: RunStatusSchema,
  recordCount: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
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

export const SaveTextRecordResultStatusSchema = z.enum([
  'saved',
  'conflict',
  'name-conflict',
  'not-found',
  'validation-error',
  'storage-error',
]);
export type SaveTextRecordResultStatus = z.infer<typeof SaveTextRecordResultStatusSchema>;

export const SaveTextRecordResponseSchema = z.object({
  ok: z.boolean(),
  status: SaveTextRecordResultStatusSchema,
  operationId: z.string().min(1),
  alreadySaved: z.boolean().optional(),
  dataset: DatasetSchema.optional(),
  record: StoredRecordSchema.optional(),
  run: RunSchema.optional(),
  existingDatasetId: z.string().optional(),
  message: z.string().optional(),
});
export type SaveTextRecordResponse = z.infer<typeof SaveTextRecordResponseSchema>;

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

/**
 * Deterministic canonical payload fingerprint for idempotency conflict checks.
 * Uses SHA-256 when Web Crypto is available with a stable fallback hash.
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
