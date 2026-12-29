import { z } from 'zod';
import {
  CaptureModeSchema,
  CaptureStrategySchema,
  CheckSaveDuplicatesInputSchema,
  SaveFieldsRecordInputSchema,
  SaveListBatchInputSchema,
  SaveTextRecordInputSchema,
  sanitizePageUrl,
  type CaptureMode,
  type CaptureStrategy,
} from './storage';
import { PickerMessagesSchema, SelectionPreviewSchema } from './selection';
import {
  FieldExtractionRequestItemSchema,
  MAX_FIELDS,
  StructuredPreviewSnapshotSchema,
} from './fields';
import {
  DeleteTemplateInputSchema,
  DuplicateTemplateInputSchema,
  ListContainerRuleSchema,
  SaveListTemplateInputSchema,
  SaveTemplateInputSchema,
  UpdateListTemplateInputSchema,
  UpdateTemplateInputSchema,
} from './templates';
import {
  ListFieldRuleRequestSchema,
  ListOverlayMessagesSchema,
  MAX_LIST_CANDIDATES,
} from './list';
import { MAX_SELECTOR_LENGTH } from '../extraction/selectorEngine';

export { CaptureModeSchema, CaptureStrategySchema, sanitizePageUrl };
export type { CaptureMode, CaptureStrategy };

export const LocaleSchema = z.enum(['en', 'tr']);
export type Locale = z.infer<typeof LocaleSchema>;

/**
 * Temporal identity binding a single browser operation to an exact page state.
 * `pageUrl` includes query and fragment for change detection only; it must not
 * be persisted to storage, durable logs, or user-facing provenance.
 */
export const PageContextTokenSchema = z.object({
  tabId: z.number().int().nonnegative(),
  frameId: z.number().int().nonnegative(),
  documentId: z.string().min(1).optional(),
  pageUrl: z.string().min(1),
  requestId: z.string().min(1),
  sessionGen: z.number().int().nonnegative(),
});
export type PageContextToken = z.infer<typeof PageContextTokenSchema>;

export const GetContextRequestSchema = z.object({
  type: z.literal('GET_ACTIVE_CONTEXT'),
  requestId: z.string().min(1),
  sessionGen: z.number().int().nonnegative(),
});

export const CaptureTextRequestSchema = z.object({
  type: z.literal('CAPTURE_TEXT'),
  mode: CaptureModeSchema,
  context: PageContextTokenSchema,
});

export const StartProbeRequestSchema = z.object({
  type: z.literal('START_PROBE'),
  context: PageContextTokenSchema,
});

export const CancelProbeRequestSchema = z.object({
  type: z.literal('CANCEL_PROBE'),
  context: PageContextTokenSchema,
});

export const ProbeCancelledEventSchema = z.object({
  type: z.literal('PROBE_CANCELLED_BY_USER'),
  context: PageContextTokenSchema,
});

export const ActionInvokedEventSchema = z.object({
  type: z.literal('ACTION_INVOKED_ON_TAB'),
  tabId: z.number().int().nonnegative(),
  restricted: z.boolean(),
});

export const SaveTextRecordRequestSchema = z.object({
  type: z.literal('SAVE_TEXT_RECORD'),
  payload: SaveTextRecordInputSchema,
});

export const SaveFieldsRecordRequestSchema = z.object({
  type: z.literal('SAVE_FIELDS_RECORD'),
  payload: SaveFieldsRecordInputSchema,
});

export const SaveListBatchRequestSchema = z.object({
  type: z.literal('SAVE_LIST_BATCH'),
  payload: SaveListBatchInputSchema,
});

export const CheckSaveDuplicatesRequestSchema = z.object({
  type: z.literal('CHECK_SAVE_DUPLICATES'),
  payload: CheckSaveDuplicatesInputSchema,
});

export const ListDatasetsRequestSchema = z.object({
  type: z.literal('LIST_DATASETS'),
});

export const ListRecordsRequestSchema = z.object({
  type: z.literal('LIST_RECORDS'),
  datasetId: z.string().min(1),
});

export const StartSelectionRequestSchema = z.object({
  type: z.literal('START_SELECTION'),
  context: PageContextTokenSchema,
  messages: PickerMessagesSchema.optional(),
});

export const CancelSelectionRequestSchema = z.object({
  type: z.literal('CANCEL_SELECTION'),
  context: PageContextTokenSchema,
});

export const ValidateSelectorRequestSchema = z.object({
  type: z.literal('VALIDATE_SELECTOR'),
  selector: z.string().max(MAX_SELECTOR_LENGTH),
  selectionRefId: z.string().min(1).max(128).optional(),
  context: PageContextTokenSchema,
});

export const ExtractFieldsRequestSchema = z.object({
  type: z.literal('EXTRACT_FIELDS'),
  fields: z.array(FieldExtractionRequestItemSchema).min(1).max(MAX_FIELDS),
  context: PageContextTokenSchema,
});

export const SaveTemplateRequestSchema = z.object({
  type: z.literal('SAVE_TEMPLATE'),
  payload: SaveTemplateInputSchema,
});

export const ListTemplatesRequestSchema = z.object({
  type: z.literal('LIST_TEMPLATES'),
});

export const UpdateTemplateRequestSchema = z.object({
  type: z.literal('UPDATE_TEMPLATE'),
  payload: UpdateTemplateInputSchema,
});

export const DuplicateTemplateRequestSchema = z.object({
  type: z.literal('DUPLICATE_TEMPLATE'),
  payload: DuplicateTemplateInputSchema,
});

export const DeleteTemplateRequestSchema = z.object({
  type: z.literal('DELETE_TEMPLATE'),
  payload: DeleteTemplateInputSchema,
});

export const ExtractWithTemplateRequestSchema = z.object({
  type: z.literal('EXTRACT_WITH_TEMPLATE'),
  templateId: z.string().min(1).max(128),
  templateRevision: z.number().int().positive(),
  context: PageContextTokenSchema,
});

export const ReleaseSelectionRefRequestSchema = z.object({
  type: z.literal('RELEASE_SELECTION_REF'),
  selectionRefId: z.string().min(1).max(128),
  context: PageContextTokenSchema,
});

export const ElementSelectedEventSchema = z.object({
  type: z.literal('ELEMENT_SELECTED'),
  context: PageContextTokenSchema,
  preview: SelectionPreviewSchema,
});

export const SelectionCancelledEventSchema = z.object({
  type: z.literal('SELECTION_CANCELLED'),
  context: PageContextTokenSchema,
  reason: z
    .enum(['escape', 'cancel', 'navigation', 'unsupported-target', 'panel-closed', 'lease-expired'])
    .optional(),
});

export const CheckSelectionLeaseRequestSchema = z.object({
  type: z.literal('CHECK_SELECTION_LEASE'),
  context: PageContextTokenSchema,
});

export const DetectListScopeRequestSchema = z.object({
  type: z.literal('DETECT_LIST_SCOPE'),
  selectionRefId: z.string().min(1).max(128),
  context: PageContextTokenSchema,
  messages: ListOverlayMessagesSchema.optional(),
  purpose: z.enum(['manual', 'repair']).optional(),
});

export const StepListScopeRequestSchema = z.object({
  type: z.literal('STEP_LIST_SCOPE'),
  direction: z.enum(['up', 'down']),
  scopeSessionId: z.string().min(1).max(128),
  context: PageContextTokenSchema,
  messages: ListOverlayMessagesSchema.optional(),
});

export const UpdateListOverlayRequestSchema = z.object({
  type: z.literal('UPDATE_LIST_OVERLAY'),
  scopeSessionId: z.string().min(1).max(128),
  excludedIds: z.array(z.string().min(1).max(128)).max(MAX_LIST_CANDIDATES),
  includedAmbiguousIds: z.array(z.string().min(1).max(128)).max(MAX_LIST_CANDIDATES),
  context: PageContextTokenSchema,
});

export const RevalidateListScopeRequestSchema = z.object({
  type: z.literal('REVALIDATE_LIST_SCOPE'),
  scopeSessionId: z.string().min(1).max(128),
  includedIds: z.array(z.string().min(1).max(128)).max(MAX_LIST_CANDIDATES),
  confirmAndClearOverlay: z.boolean().optional(),
  context: PageContextTokenSchema,
});

export const ClearListOverlayRequestSchema = z.object({
  type: z.literal('CLEAR_LIST_OVERLAY'),
  context: PageContextTokenSchema,
});

export const CheckListLeaseRequestSchema = z.object({
  type: z.literal('CHECK_LIST_LEASE'),
  context: PageContextTokenSchema,
});

export const ListOverlayCancelledEventSchema = z.object({
  type: z.literal('LIST_OVERLAY_CANCELLED'),
  context: PageContextTokenSchema,
  reason: z.enum(['escape', 'cancel', 'navigation', 'panel-closed', 'lease-expired']).optional(),
});

export const ResolveListFieldRequestSchema = z.object({
  type: z.literal('RESOLVE_LIST_FIELD'),
  selectionRefId: z.string().min(1).max(128),
  scopeSessionId: z.string().min(1).max(128),
  context: PageContextTokenSchema,
});

export const SaveListTemplateRequestSchema = z.object({
  type: z.literal('SAVE_LIST_TEMPLATE'),
  payload: SaveListTemplateInputSchema,
});

export const BuildListContainerRuleRequestSchema = z.object({
  type: z.literal('BUILD_LIST_CONTAINER_RULE'),
  scopeSessionId: z.string().min(1).max(128),
  context: PageContextTokenSchema,
});

export const DetectListWithTemplateRequestSchema = z.object({
  type: z.literal('DETECT_LIST_WITH_TEMPLATE'),
  templateId: z.string().min(1).max(128),
  templateRevision: z.number().int().positive(),
  context: PageContextTokenSchema,
  messages: ListOverlayMessagesSchema.optional(),
});

export const ExtractListWithTemplateRequestSchema = z.object({
  type: z.literal('EXTRACT_LIST_WITH_TEMPLATE'),
  templateId: z.string().min(1).max(128),
  templateRevision: z.number().int().positive(),
  scopeSessionId: z.string().min(1).max(128),
  confirmedCandidateIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_LIST_CANDIDATES),
  context: PageContextTokenSchema,
});

export const UpdateListTemplateRequestSchema = z.object({
  type: z.literal('UPDATE_LIST_TEMPLATE'),
  payload: UpdateListTemplateInputSchema,
});

export const DetectListForRepairRequestSchema = z.object({
  type: z.literal('DETECT_LIST_FOR_REPAIR'),
  rule: ListContainerRuleSchema,
  context: PageContextTokenSchema,
  messages: ListOverlayMessagesSchema.optional(),
});

export const RevalidateListTemplateFieldsRequestSchema = z.object({
  type: z.literal('REVALIDATE_LIST_TEMPLATE_FIELDS'),
  scopeSessionId: z.string().min(1).max(128),
  fields: z.array(ListFieldRuleRequestSchema).min(1).max(MAX_FIELDS),
  context: PageContextTokenSchema,
});

export const ExtractListRowsRequestSchema = z.object({
  type: z.literal('EXTRACT_LIST_ROWS'),
  scopeSessionId: z.string().min(1).max(128),
  confirmedCandidateIds: z.array(z.string().min(1).max(128)).min(1).max(MAX_LIST_CANDIDATES),
  fields: z.array(ListFieldRuleRequestSchema).min(1).max(MAX_FIELDS),
  context: PageContextTokenSchema,
});

export const RuntimeRequestSchema = z.discriminatedUnion('type', [
  GetContextRequestSchema,
  CaptureTextRequestSchema,
  SaveTextRecordRequestSchema,
  SaveFieldsRecordRequestSchema,
  SaveListBatchRequestSchema,
  CheckSaveDuplicatesRequestSchema,
  ListDatasetsRequestSchema,
  ListRecordsRequestSchema,
  StartSelectionRequestSchema,
  CancelSelectionRequestSchema,
  ValidateSelectorRequestSchema,
  ExtractFieldsRequestSchema,
  SaveTemplateRequestSchema,
  SaveListTemplateRequestSchema,
  BuildListContainerRuleRequestSchema,
  DetectListWithTemplateRequestSchema,
  ExtractListWithTemplateRequestSchema,
  ListTemplatesRequestSchema,
  UpdateTemplateRequestSchema,
  UpdateListTemplateRequestSchema,
  DuplicateTemplateRequestSchema,
  DeleteTemplateRequestSchema,
  DetectListForRepairRequestSchema,
  RevalidateListTemplateFieldsRequestSchema,
  ExtractWithTemplateRequestSchema,
  ReleaseSelectionRefRequestSchema,
  CheckSelectionLeaseRequestSchema,
  ElementSelectedEventSchema,
  SelectionCancelledEventSchema,
  DetectListScopeRequestSchema,
  StepListScopeRequestSchema,
  UpdateListOverlayRequestSchema,
  RevalidateListScopeRequestSchema,
  ClearListOverlayRequestSchema,
  CheckListLeaseRequestSchema,
  ListOverlayCancelledEventSchema,
  ResolveListFieldRequestSchema,
  ExtractListRowsRequestSchema,
  StartProbeRequestSchema,
  CancelProbeRequestSchema,
  ProbeCancelledEventSchema,
]);
export type RuntimeRequest = z.infer<typeof RuntimeRequestSchema>;

export const ContextStatusSchema = z.enum([
  'ready',
  'unsupported-page',
  'permission-denied',
  'no-active-tab',
]);
export type ContextStatus = z.infer<typeof ContextStatusSchema>;

export const ActiveContextPayloadSchema = z.object({
  status: ContextStatusSchema,
  tabId: z.number().int().nonnegative().nullable(),
  frameId: z.number().int().nonnegative(),
  documentId: z.string().min(1).optional(),
  /** Temporal full URL used strictly in memory for context comparison. */
  pageUrl: z.string().nullable(),
  /** Sanitized URL safe for display and future provenance storage. */
  sanitizedUrl: z.string().nullable(),
  origin: z.string().nullable(),
  requestId: z.string().min(1),
  sessionGen: z.number().int().nonnegative(),
  reason: z.string().optional(),
});
export type ActiveContextPayload = z.infer<typeof ActiveContextPayloadSchema>;

export const CaptureStatusSchema = z.enum([
  'captured',
  'empty-selection',
  'empty-content',
  'too-large',
  'stale-context',
  'permission-denied',
  'unsupported-page',
  'error',
]);
export type CaptureStatus = z.infer<typeof CaptureStatusSchema>;

export const CaptureSnapshotSchema = z.object({
  title: z.string(),
  text: z.string(),
  sanitizedUrl: z.string().nullable(),
  mode: CaptureModeSchema,
  strategy: CaptureStrategySchema,
  charCount: z.number().int().nonnegative(),
  maxChars: z.number().int().positive(),
  warnings: z.array(z.string()),
  capturedAt: z.string().min(1),
});
export type CaptureSnapshot = z.infer<typeof CaptureSnapshotSchema>;

export const CaptureTextResponseSchema = z.object({
  ok: z.boolean(),
  status: CaptureStatusSchema,
  context: PageContextTokenSchema,
  snapshot: CaptureSnapshotSchema.optional(),
  charCount: z.number().int().nonnegative().optional(),
  maxChars: z.number().int().positive().optional(),
  message: z.string().optional(),
});
export type CaptureTextResponse = z.infer<typeof CaptureTextResponseSchema>;

export const ExtractFieldsStatusSchema = z.enum([
  'extracted',
  'stale-context',
  'permission-denied',
  'unsupported-page',
  'limit-exceeded',
  'template-not-found',
  'revision-mismatch',
  'site-mismatch',
  'invalid-selector',
  'error',
]);
export type ExtractFieldsStatus = z.infer<typeof ExtractFieldsStatusSchema>;

export const ExtractFieldsResponseSchema = z.object({
  ok: z.boolean(),
  status: ExtractFieldsStatusSchema,
  context: PageContextTokenSchema,
  snapshot: StructuredPreviewSnapshotSchema.optional(),
  message: z.string().optional(),
});
export type ExtractFieldsResponse = z.infer<typeof ExtractFieldsResponseSchema>;

export const ProbeResultStatusSchema = z.enum([
  'active',
  'cancelled',
  'stale-context',
  'permission-denied',
  'unsupported-page',
  'error',
]);
export type ProbeResultStatus = z.infer<typeof ProbeResultStatusSchema>;

export const ProbeResponseSchema = z.object({
  ok: z.boolean(),
  status: ProbeResultStatusSchema,
  context: PageContextTokenSchema,
  overlayId: z.string().optional(),
  message: z.string().optional(),
});
export type ProbeResponse = z.infer<typeof ProbeResponseSchema>;

export const ContextMismatchReasonSchema = z.enum([
  'tab-changed',
  'frame-changed',
  'document-changed',
  'document-missing',
  'url-changed',
  'session-changed',
  'request-mismatch',
]);
export type ContextMismatchReason = z.infer<typeof ContextMismatchReasonSchema>;

export interface ContextCheckTarget {
  tabId: number;
  frameId: number;
  documentId?: string;
  pageUrl: string;
  requestId?: string;
  sessionGen?: number;
}

export function checkContextMatch(
  expected: PageContextToken,
  actual: ContextCheckTarget,
): { matches: true } | { matches: false; reason: ContextMismatchReason } {
  if (actual.sessionGen !== undefined && expected.sessionGen !== actual.sessionGen) {
    return { matches: false, reason: 'session-changed' };
  }
  if (actual.requestId !== undefined && expected.requestId !== actual.requestId) {
    return { matches: false, reason: 'request-mismatch' };
  }
  if (expected.tabId !== actual.tabId) {
    return { matches: false, reason: 'tab-changed' };
  }
  if (expected.frameId !== actual.frameId) {
    return { matches: false, reason: 'frame-changed' };
  }
  if (expected.documentId !== undefined) {
    if (!actual.documentId) {
      return { matches: false, reason: 'document-missing' };
    }
    if (expected.documentId !== actual.documentId) {
      return { matches: false, reason: 'document-changed' };
    }
  }
  if (expected.pageUrl !== actual.pageUrl) {
    return { matches: false, reason: 'url-changed' };
  }
  return { matches: true };
}

export function isSupportedHttpUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
