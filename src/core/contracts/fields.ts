import { z } from 'zod';
import {
  MAX_FIELDS,
  MAX_FIELD_NAME_CHARS,
  MAX_FIELD_VALUE_CHARS,
  MAX_TOTAL_EXTRACTED_CHARS,
} from '../extraction/fieldExtraction';
import { MAX_SELECTOR_LENGTH } from '../extraction/selectorEngine';
import { SelectorStrategySchema } from './selection';

export {
  MAX_FIELDS,
  MAX_FIELD_NAME_CHARS,
  MAX_FIELD_VALUE_CHARS,
  MAX_TOTAL_EXTRACTED_CHARS,
};

export const FieldExtractionTypeSchema = z.enum(['visible-text', 'link-url', 'image-url']);
export type FieldExtractionType = z.infer<typeof FieldExtractionTypeSchema>;

export const FieldDataTypeSchema = z.enum(['text', 'number', 'url']);
export type FieldDataType = z.infer<typeof FieldDataTypeSchema>;

export const NumberLocaleSchema = z.enum(['en', 'tr']);
export type NumberLocale = z.infer<typeof NumberLocaleSchema>;

export const FieldValueStatusSchema = z.enum([
  'ok',
  'missing',
  'ambiguous',
  'invalid-number',
  'invalid-url',
  'invalid-selector',
  'excluded-target',
  'limit-exceeded',
]);
export type FieldValueStatus = z.infer<typeof FieldValueStatusSchema>;

export function normalizeFieldName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function fieldNameKey(raw: string): string {
  return normalizeFieldName(raw).toLocaleLowerCase('en-US');
}

export function hasDuplicateFieldName(
  fields: ReadonlyArray<{ id: string; name: string }>,
  candidateName: string,
  excludeId?: string,
): boolean {
  const key = fieldNameKey(candidateName);
  if (!key) {
    return false;
  }
  return fields.some((field) => field.id !== excludeId && fieldNameKey(field.name) === key);
}

export const FieldExtractionRequestItemSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(MAX_FIELD_NAME_CHARS),
  selector: z.string().max(MAX_SELECTOR_LENGTH),
  selectionRefId: z.string().min(1).max(128).optional(),
  extractionType: FieldExtractionTypeSchema,
  dataType: FieldDataTypeSchema,
  numberLocale: NumberLocaleSchema.optional(),
  warnings: z.array(z.string()).max(20).optional(),
});
export type FieldExtractionRequestItem = z.infer<typeof FieldExtractionRequestItemSchema>;

export const FieldDefinitionSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(MAX_FIELD_NAME_CHARS),
  selector: z.string().max(MAX_SELECTOR_LENGTH),
  selectorStrategy: SelectorStrategySchema,
  extractionType: FieldExtractionTypeSchema,
  dataType: FieldDataTypeSchema,
  numberLocale: NumberLocaleSchema.optional(),
  warnings: z.array(z.string()).max(20),
});
export type FieldDefinition = z.infer<typeof FieldDefinitionSchema>;

export const ExtractedFieldResultSchema = z.object({
  fieldId: z.string().min(1).max(128),
  name: z.string().min(1).max(MAX_FIELD_NAME_CHARS),
  extractionType: FieldExtractionTypeSchema,
  dataType: FieldDataTypeSchema,
  numberLocale: NumberLocaleSchema.optional(),
  selector: z.string().max(MAX_SELECTOR_LENGTH),
  status: FieldValueStatusSchema,
  matchCount: z.number().int().nonnegative(),
  value: z.union([z.string(), z.number(), z.null()]),
  rawValue: z.string().nullable(),
  warnings: z.array(z.string()).max(20),
});
export type ExtractedFieldResult = z.infer<typeof ExtractedFieldResultSchema>;

export const StructuredPreviewSnapshotSchema = z.object({
  pageTitle: z.string(),
  sanitizedUrl: z.string().nullable(),
  fields: z.array(ExtractedFieldResultSchema).max(MAX_FIELDS),
  totalChars: z.number().int().nonnegative(),
  maxTotalChars: z.number().int().positive(),
  maxFieldChars: z.number().int().positive(),
  maxFields: z.number().int().positive(),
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
export type StructuredPreviewSnapshot = z.infer<typeof StructuredPreviewSnapshotSchema>;
