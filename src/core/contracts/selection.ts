import { z } from 'zod';
import { MAX_PREVIEW_TEXT_CHARS, MAX_SELECTOR_LENGTH } from '../extraction/selectorEngine';

export const SelectorStrategySchema = z.enum([
  'id',
  'attribute',
  'class',
  'parent-relative',
  'nth-of-type',
]);

export const SelectorStatusSchema = z.enum(['unique', 'ambiguous', 'missing', 'invalid']);

export const PickerMessagesSchema = z.object({
  instruction: z.string().min(1).max(200),
  cancel: z.string().min(1).max(40),
  selectSpecific: z.string().min(1).max(200),
  unsupportedTarget: z.string().min(1).max(200),
  shadowRootUnsupported: z.string().min(1).max(200),
  excludedTarget: z.string().min(1).max(200),
});
export type PickerMessages = z.infer<typeof PickerMessagesSchema>;

export const SelectionPreviewSchema = z.object({
  selectionRefId: z.string().min(1).max(128).optional(),
  selector: z.string().max(MAX_SELECTOR_LENGTH),
  strategy: SelectorStrategySchema,
  status: SelectorStatusSchema,
  matchCount: z.number().int().nonnegative(),
  matchesTarget: z.boolean(),
  tagName: z.string().min(1).max(64),
  textPreview: z.string().max(MAX_PREVIEW_TEXT_CHARS + 16),
  linkUrl: z.string().nullable(),
  imageUrl: z.string().nullable(),
  warnings: z.array(z.string()).max(20),
});
export type SelectionPreview = z.infer<typeof SelectionPreviewSchema>;

export const SelectorValidationResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['validated', 'stale-context', 'permission-denied', 'unsupported-page', 'error']),
  selector: z.string().max(MAX_SELECTOR_LENGTH),
  selectorStatus: SelectorStatusSchema.optional(),
  matchCount: z.number().int().nonnegative().optional(),
  matchesTarget: z.boolean().optional(),
  warnings: z.array(z.string()).max(20).optional(),
  message: z.string().optional(),
});
export type SelectorValidationResponse = z.infer<typeof SelectorValidationResponseSchema>;

export const SelectionActionResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['active', 'cancelled', 'stale-context', 'permission-denied', 'unsupported-page', 'error']),
  message: z.string().optional(),
});
export type SelectionActionResponse = z.infer<typeof SelectionActionResponseSchema>;

export const ResolveAdvancedSelectorStatusSchema = z.enum([
  'unique',
  'ambiguous',
  'missing',
  'invalid',
  'excluded',
  'stale-context',
  'permission-denied',
  'unsupported-page',
  'error',
]);
export type ResolveAdvancedSelectorStatus = z.infer<typeof ResolveAdvancedSelectorStatusSchema>;

export const ResolveAdvancedSelectorResponseSchema = z
  .object({
    ok: z.boolean(),
    status: ResolveAdvancedSelectorStatusSchema,
    selector: z.string().max(MAX_SELECTOR_LENGTH),
    matchCount: z.number().int().nonnegative().optional(),
    preview: SelectionPreviewSchema.optional(),
    warnings: z.array(z.string()).max(20).optional(),
    message: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    const isUnique = data.status === 'unique';
    if (data.ok !== isUnique) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'ok-status-mismatch',
      });
    }
    if (isUnique) {
      if (data.matchCount !== 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'unique-requires-match-count-1',
        });
      }
      if (!data.preview) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'unique-requires-preview',
        });
        return;
      }
      if (data.preview.selector !== data.selector) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'preview-selector-mismatch',
        });
      }
      if (data.preview.status !== 'unique') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'preview-status-mismatch',
        });
      }
      if (data.preview.matchCount !== 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'preview-match-count-mismatch',
        });
      }
      if (!data.preview.matchesTarget) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'preview-target-mismatch',
        });
      }
      return;
    }

    if (data.preview !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'non-unique-must-not-include-preview',
      });
    }
    if (data.status === 'ambiguous' && (data.matchCount === undefined || data.matchCount < 2)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'ambiguous-requires-match-count-gt-1',
      });
    }
    if ((data.status === 'missing' || data.status === 'invalid') && data.matchCount !== undefined && data.matchCount !== 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'missing-or-invalid-match-count-must-be-0',
      });
    }
    if (data.status === 'excluded' && data.matchCount !== undefined && data.matchCount !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'excluded-match-count-must-be-1',
      });
    }
  });
export type ResolveAdvancedSelectorResponse = z.infer<typeof ResolveAdvancedSelectorResponseSchema>;

/**
 * Safely inspects an unvalidated resolver payload for a leaked selectionRefId
 * so callers can always release discarded ephemeral references on rejection.
 */
export function extractLeakedSelectionRefId(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') {
    return undefined;
  }
  const preview = (raw as { preview?: unknown }).preview;
  if (!preview || typeof preview !== 'object') {
    return undefined;
  }
  const refId = (preview as { selectionRefId?: unknown }).selectionRefId;
  return typeof refId === 'string' && refId.length > 0 && refId.length <= 128 ? refId : undefined;
}

/**
 * Validates a RESOLVE_ADVANCED_SELECTOR response against both structural
 * invariants and the caller's exact selector and bindRef expectation.
 */
export function validateResolveAdvancedSelectorResponse(
  raw: unknown,
  expected: { selector: string; bindRef: boolean },
):
  | { ok: true; data: ResolveAdvancedSelectorResponse }
  | { ok: false; reason: string; leakedRefId?: string } {
  const leakedRefId = extractLeakedSelectionRefId(raw);
  const parsed = ResolveAdvancedSelectorResponseSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: 'invalid-resolve-result', leakedRefId };
  }
  if (parsed.data.selector !== expected.selector) {
    return { ok: false, reason: 'selector-mismatch', leakedRefId };
  }
  if (parsed.data.ok && parsed.data.status === 'unique') {
    const refId = parsed.data.preview?.selectionRefId;
    if (expected.bindRef && !refId) {
      return { ok: false, reason: 'missing-selection-ref', leakedRefId };
    }
    if (!expected.bindRef && refId !== undefined) {
      return { ok: false, reason: 'unexpected-selection-ref', leakedRefId: refId };
    }
  }
  return { ok: true, data: parsed.data };
}
