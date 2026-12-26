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
