import { z } from 'zod';
import { MAX_SELECTOR_LENGTH } from '../extraction/selectorEngine';
import {
  FieldDataTypeSchema,
  FieldExtractionTypeSchema,
  FieldValueStatusSchema,
  MAX_FIELDS,
  MAX_FIELD_NAME_CHARS,
  NumberLocaleSchema,
} from './fields';

export const MAX_LIST_CANDIDATES = 100;
export const MAX_LIST_SIBLINGS_SCANNED = 500;
export const MAX_LIST_PREVIEW_CHARS = 120;
export const MAX_LIST_POSITIONAL_CHILDREN = 48;
export const MAX_LIST_POSITIONAL_DEPTH = 6;
export const SELF_RELATIVE_SELECTOR = ':self';

export const ListCandidateStatusSchema = z.enum(['matched', 'ambiguous']);
export type ListCandidateStatus = z.infer<typeof ListCandidateStatusSchema>;

export const ListCandidateIssueSchema = z.enum(['removed', 'hidden', 'moved', 'replaced']);
export type ListCandidateIssue = z.infer<typeof ListCandidateIssueSchema>;

export const ListScanLimitReasonSchema = z.enum(['candidates', 'siblings']).nullable();
export type ListScanLimitReason = z.infer<typeof ListScanLimitReasonSchema>;

export const ListCandidatePreviewSchema = z.object({
  candidateId: z.string().min(1).max(128),
  index: z.number().int().nonnegative(),
  tagName: z.string().min(1).max(64),
  textPreview: z.string().max(MAX_LIST_PREVIEW_CHARS + 16),
  matchStatus: ListCandidateStatusSchema,
  included: z.boolean(),
  score: z.number().min(0).max(1),
  issue: ListCandidateIssueSchema.optional(),
});
export type ListCandidatePreview = z.infer<typeof ListCandidatePreviewSchema>;

export const ListScopeSnapshotSchema = z.object({
  scopeSessionId: z.string().min(1).max(128),
  parentSelector: z.string().max(512),
  parentTag: z.string().min(1).max(64),
  itemTag: z.string().min(1).max(64),
  sampleCandidateId: z.string().min(1).max(128),
  candidates: z.array(ListCandidatePreviewSchema).max(MAX_LIST_CANDIDATES),
  candidateCount: z.number().int().nonnegative(),
  includedCount: z.number().int().nonnegative(),
  ambiguousCount: z.number().int().nonnegative(),
  hiddenSkippedCount: z.number().int().nonnegative(),
  scannedSiblingCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
  scanLimitReason: ListScanLimitReasonSchema,
  maxCandidates: z.number().int().positive(),
  maxSiblingsScanned: z.number().int().positive(),
  canStepUp: z.boolean(),
  canStepDown: z.boolean(),
  warnings: z.array(z.string()).max(20),
  purpose: z.enum(['manual', 'template', 'repair']).optional(),
  templateId: z.string().min(1).max(128).optional(),
  templateRevision: z.number().int().positive().optional(),
});
export type ListScopeSnapshot = z.infer<typeof ListScopeSnapshotSchema>;

export const ListOverlayMessagesSchema = z.object({
  bannerHint: z.string().min(1).max(200),
  cancel: z.string().min(1).max(40),
  sampleBadge: z.string().min(1).max(40),
  ambiguousBadge: z.string().min(1).max(40),
});
export type ListOverlayMessages = z.infer<typeof ListOverlayMessagesSchema>;

export const ListScopeResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum([
    'detected',
    'updated',
    'validated',
    'cleared',
    'sample-excluded',
    'stale-candidates',
    'no-parent',
    'no-child-history',
    'target-removed',
    'target-hidden',
    'container-invalid',
    'container-missing',
    'container-ambiguous',
    'container-hidden',
    'container-structure-mismatch',
    'container-selector-failed',
    'fragile-container-unverifiable',
    'sample-profile-truncated',
    'no-matching-items',
    'template-not-found',
    'revision-mismatch',
    'site-mismatch',
    'template-scope-mismatch',
    'stale-context',
    'permission-denied',
    'unsupported-page',
    'error',
  ]),
  snapshot: ListScopeSnapshotSchema.optional(),
  invalidCandidateIds: z.array(z.string()).max(MAX_LIST_CANDIDATES).optional(),
  message: z.string().optional(),
});
export type ListScopeResponse = z.infer<typeof ListScopeResponseSchema>;

export const ListPositionalCheckSchema = z.object({
  parentSelector: z.string().max(MAX_SELECTOR_LENGTH),
  childTagPattern: z.string().max(512),
  parentChildIndices: z
    .array(z.number().int().nonnegative().max(MAX_LIST_POSITIONAL_CHILDREN))
    .max(MAX_LIST_POSITIONAL_DEPTH)
    .optional(),
});
export type ListPositionalCheck = z.infer<typeof ListPositionalCheckSchema>;

export const ListRelativeSelectorStrategySchema = z.enum([
  'self',
  'attribute',
  'class',
  'parent-relative',
  'nth-of-type',
]);
export type ListRelativeSelectorStrategy = z.infer<typeof ListRelativeSelectorStrategySchema>;

export const ListFieldRuleRequestSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(MAX_FIELD_NAME_CHARS),
  selector: z.string().min(1).max(MAX_SELECTOR_LENGTH),
  strategy: ListRelativeSelectorStrategySchema,
  extractionType: FieldExtractionTypeSchema,
  dataType: FieldDataTypeSchema,
  numberLocale: NumberLocaleSchema.optional(),
  warnings: z.array(z.string()).max(10).optional(),
  positionalChecks: z.array(ListPositionalCheckSchema).max(10).optional(),
});
export type ListFieldRuleRequest = z.infer<typeof ListFieldRuleRequestSchema>;

export const ResolveListFieldResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum([
    'selected',
    'outside-sample-card',
    'not-confirmed',
    'excluded-target',
    'selector-failed',
    'unsafe-selector',
    'stale-context',
    'permission-denied',
    'unsupported-page',
    'error',
  ]),
  selector: z.string().max(MAX_SELECTOR_LENGTH).optional(),
  strategy: ListRelativeSelectorStrategySchema.optional(),
  tagName: z.string().max(64).optional(),
  textPreview: z.string().max(MAX_LIST_PREVIEW_CHARS + 16).optional(),
  linkUrl: z.string().nullable().optional(),
  imageUrl: z.string().nullable().optional(),
  warnings: z.array(z.string()).max(10).optional(),
  positionalChecks: z.array(ListPositionalCheckSchema).max(10).optional(),
  message: z.string().optional(),
});
export type ResolveListFieldResponse = z.infer<typeof ResolveListFieldResponseSchema>;

export const ExtractedListCellSchema = z.object({
  fieldId: z.string().min(1).max(128),
  name: z.string().min(1).max(MAX_FIELD_NAME_CHARS),
  extractionType: FieldExtractionTypeSchema,
  dataType: FieldDataTypeSchema,
  numberLocale: NumberLocaleSchema.optional(),
  status: FieldValueStatusSchema,
  matchCount: z.number().int().nonnegative(),
  value: z.union([z.string(), z.number(), z.null()]),
  rawValue: z.string().nullable(),
  warnings: z.array(z.string()).max(20),
});
export type ExtractedListCell = z.infer<typeof ExtractedListCellSchema>;

export const ListRowStatusSchema = z.enum([
  'ok',
  'partial',
  'removed',
  'hidden',
  'moved',
  'replaced',
  'unconfirmed',
  'limit-exceeded',
]);
export type ListRowStatus = z.infer<typeof ListRowStatusSchema>;

export const ExtractedListRowSchema = z.object({
  rowId: z.string().min(1).max(128),
  index: z.number().int().nonnegative(),
  status: ListRowStatusSchema,
  cells: z.array(ExtractedListCellSchema).max(MAX_FIELDS),
});
export type ExtractedListRow = z.infer<typeof ExtractedListRowSchema>;

export const ListRowsPreviewSnapshotSchema = z.object({
  scopeSessionId: z.string().min(1).max(128),
  pageTitle: z.string(),
  sanitizedUrl: z.string().nullable(),
  fields: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        name: z.string().min(1).max(MAX_FIELD_NAME_CHARS),
        extractionType: FieldExtractionTypeSchema,
        dataType: FieldDataTypeSchema,
        numberLocale: NumberLocaleSchema.optional(),
      }),
    )
    .max(MAX_FIELDS),
  rows: z.array(ExtractedListRowSchema).max(MAX_LIST_CANDIDATES),
  confirmedCount: z.number().int().nonnegative(),
  extractedRowCount: z.number().int().nonnegative(),
  skippedRowCount: z.number().int().nonnegative(),
  missingCellCount: z.number().int().nonnegative(),
  errorCellCount: z.number().int().nonnegative(),
  totalChars: z.number().int().nonnegative(),
  maxTotalChars: z.number().int().positive(),
  maxFieldChars: z.number().int().positive(),
  truncated: z.boolean(),
  warnings: z.array(z.string()).max(20),
  extractedAt: z.string().min(1),
  template: z
    .object({
      templateId: z.string().min(1).max(128),
      templateRevision: z.number().int().positive(),
      templateName: z.string().min(1).max(120),
    })
    .optional(),
});
export type ListRowsPreviewSnapshot = z.infer<typeof ListRowsPreviewSnapshotSchema>;

export const ExtractListRowsResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum([
    'extracted',
    'partial-limit',
    'not-confirmed',
    'template-not-found',
    'revision-mismatch',
    'site-mismatch',
    'template-scope-mismatch',
    'container-mismatch',
    'stale-context',
    'permission-denied',
    'unsupported-page',
    'error',
  ]),
  snapshot: ListRowsPreviewSnapshotSchema.optional(),
  message: z.string().optional(),
});
export type ExtractListRowsResponse = z.infer<typeof ExtractListRowsResponseSchema>;

export interface ExpectedListRowsRequest {
  scopeSessionId: string;
  candidateIds: string[];
  fields: Array<{
    id: string;
    name: string;
    extractionType: ListFieldRuleRequest['extractionType'];
    dataType: ListFieldRuleRequest['dataType'];
    numberLocale?: ListFieldRuleRequest['numberLocale'];
  }>;
}

export function hasDuplicateIds(ids: readonly string[]): boolean {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      return true;
    }
    seen.add(id);
  }
  return false;
}

/**
 * Verifies that an EXTRACT_LIST_ROWS preview snapshot matches the exact expected
 * scope session, unique field IDs/order/types, unique row IDs/order, cell alignment,
 * and truncation status before accepting it in the background worker or UI.
 */
export function validateListRowsPreviewSnapshot(
  responseStatus: ExtractListRowsResponse['status'],
  snapshot: ListRowsPreviewSnapshot,
  expected: ExpectedListRowsRequest,
): { ok: true } | { ok: false; reason: string } {
  if (snapshot.scopeSessionId !== expected.scopeSessionId) {
    return { ok: false, reason: 'scope-session-mismatch' };
  }
  if (hasDuplicateIds(expected.candidateIds) || hasDuplicateIds(snapshot.rows.map((r) => r.rowId))) {
    return { ok: false, reason: 'duplicate-row-id' };
  }
  if (hasDuplicateIds(expected.fields.map((f) => f.id)) || hasDuplicateIds(snapshot.fields.map((f) => f.id))) {
    return { ok: false, reason: 'duplicate-field-id' };
  }
  if (snapshot.fields.length !== expected.fields.length) {
    return { ok: false, reason: 'field-count-mismatch' };
  }
  if (snapshot.rows.length !== expected.candidateIds.length) {
    return { ok: false, reason: 'row-count-mismatch' };
  }
  if (snapshot.confirmedCount !== expected.candidateIds.length) {
    return { ok: false, reason: 'confirmed-count-mismatch' };
  }
  if ((responseStatus === 'partial-limit') !== snapshot.truncated) {
    return { ok: false, reason: 'truncation-status-mismatch' };
  }

  for (let i = 0; i < expected.fields.length; i += 1) {
    const exp = expected.fields[i]!;
    const got = snapshot.fields[i]!;
    if (
      got.id !== exp.id ||
      got.name !== exp.name ||
      got.extractionType !== exp.extractionType ||
      got.dataType !== exp.dataType ||
      (exp.dataType === 'number' && (got.numberLocale ?? 'en') !== (exp.numberLocale ?? 'en'))
    ) {
      return { ok: false, reason: 'field-schema-mismatch' };
    }
  }

  for (let r = 0; r < expected.candidateIds.length; r += 1) {
    const row = snapshot.rows[r]!;
    if (row.rowId !== expected.candidateIds[r] || row.index !== r) {
      return { ok: false, reason: 'row-identity-mismatch' };
    }
    if (row.cells.length !== expected.fields.length) {
      return { ok: false, reason: 'cell-count-mismatch' };
    }
    for (let c = 0; c < expected.fields.length; c += 1) {
      const exp = expected.fields[c]!;
      const cell = row.cells[c]!;
      if (
        cell.fieldId !== exp.id ||
        cell.name !== exp.name ||
        cell.extractionType !== exp.extractionType ||
        cell.dataType !== exp.dataType ||
        (exp.dataType === 'number' && (cell.numberLocale ?? 'en') !== (exp.numberLocale ?? 'en'))
      ) {
        return { ok: false, reason: 'cell-schema-mismatch' };
      }
    }
  }

  return { ok: true };
}

export const ListFieldValidationStatusSchema = z.enum([
  'ok',
  'missing',
  'ambiguous',
  'invalid-selector',
  'positional-mismatch',
  'excluded-target',
]);
export type ListFieldValidationStatus = z.infer<typeof ListFieldValidationStatusSchema>;

export const ListFieldValidationItemSchema = z.object({
  fieldId: z.string().min(1).max(128),
  status: ListFieldValidationStatusSchema,
  matchCount: z.number().int().nonnegative(),
  textPreview: z.string().max(MAX_LIST_PREVIEW_CHARS + 16),
  linkUrl: z.string().nullable(),
  imageUrl: z.string().nullable(),
  warnings: z.array(z.string()).max(10),
});
export type ListFieldValidationItem = z.infer<typeof ListFieldValidationItemSchema>;

export const RevalidateListTemplateFieldsResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum([
    'validated',
    'not-confirmed',
    'repair-scope-mismatch',
    'stale-context',
    'permission-denied',
    'unsupported-page',
    'error',
  ]),
  scopeSessionId: z.string().min(1).max(128).optional(),
  results: z.array(ListFieldValidationItemSchema).max(MAX_FIELDS).optional(),
  message: z.string().optional(),
});
export type RevalidateListTemplateFieldsResponse = z.infer<
  typeof RevalidateListTemplateFieldsResponseSchema
>;
