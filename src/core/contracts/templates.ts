import { z } from 'zod';
import {
  MAX_FIELDS,
  MAX_FIELD_NAME_CHARS,
  type FieldDataType,
  type FieldExtractionType,
  type NumberLocale,
} from '../extraction/fieldExtraction';
import { MAX_SELECTOR_LENGTH, isSuspiciousSelector } from '../extraction/selectorEngine';
import {
  MAX_LIST_CONTAINER_CLASSES,
  MAX_LIST_CONTAINER_PARENT_CHILDREN,
  MAX_LIST_PROFILE_NODES,
  MAX_LIST_PROFILE_TAGS,
  MAX_LIST_SIGNATURE_LENGTH,
  isSafeStructuralSignature,
} from '../extraction/listDetection';
import {
  isSafeRelativeSelector,
  selectorRequiresStructuralGuard,
} from '../extraction/listExtraction';
import { SelectorStrategySchema } from './selection';

export const TEMPLATE_SCHEMA_VERSION = 1;
export const MAX_TEMPLATE_NAME_CHARS = 120;
export const MAX_PATH_PREFIX_CHARS = 200;

export function normalizeTemplateName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function normalizeTemplateFieldName(raw: string): string {
  return raw.normalize('NFC').replace(/\s+/g, ' ').trim();
}

export function normalizeSiteOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    if (raw.includes('*')) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Normalizes an optional path prefix to a segment-safe absolute path without trailing slash,
 * query, fragment, wildcards, backslashes, or dot segments. Root `/` normalizes to `undefined`.
 */
export function normalizePathPrefix(raw: string | undefined): {
  ok: true;
  value: string | undefined;
} | {
  ok: false;
} {
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') {
    return { ok: true, value: undefined };
  }
  if (
    !trimmed.startsWith('/') ||
    trimmed.length > MAX_PATH_PREFIX_CHARS ||
    /[?#\\*^$\s\0]/.test(trimmed)
  ) {
    return { ok: false };
  }
  const segments = trimmed.split('/').filter((s) => s.length > 0);
  for (const seg of segments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return { ok: false };
    }
    if (
      seg === '.' ||
      seg === '..' ||
      decoded === '.' ||
      decoded === '..' ||
      /[?#\\/\s\0]/.test(decoded)
    ) {
      return { ok: false };
    }
  }
  if (segments.length === 0) {
    return { ok: true, value: undefined };
  }
  return { ok: true, value: `/${segments.join('/')}` };
}

export function deriveDefaultSiteRule(rawUrl: string): SiteRule | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const origin = parsed.origin;
    const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
    if (segments.length <= 1) {
      return { origin };
    }
    const prefix = normalizePathPrefix(`/${segments.slice(0, -1).join('/')}`);
    return prefix.ok && prefix.value ? { origin, pathPrefix: prefix.value } : { origin };
  } catch {
    return null;
  }
}

/**
 * Checks exact HTTP/HTTPS origin and segment-boundary path prefix match.
 * `/jobs` matches `/jobs`, `/jobs/`, and `/jobs/123`, never `/jobs-private`.
 */
export function matchesSiteRule(rule: SiteRule, rawPageUrl: string | null | undefined): boolean {
  if (!rawPageUrl) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawPageUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.origin !== rule.origin) {
    return false;
  }
  if (!rule.pathPrefix || rule.pathPrefix === '/') {
    return true;
  }
  const prefixNorm = normalizePathPrefix(rule.pathPrefix);
  if (!prefixNorm.ok || !prefixNorm.value) {
    return prefixNorm.ok;
  }
  const prefix = prefixNorm.value;
  const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname;
  // Reject encoded dot or separator traversal segments in candidate URLs.
  for (const seg of pathname.split('/')) {
    if (!seg) continue;
    try {
      const decoded = decodeURIComponent(seg);
      if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function buildTemplateNormalizedKey(
  siteRule: SiteRule,
  normalizedName: string,
  mode: 'fields' | 'list' = 'fields',
): string {
  const base = `${siteRule.origin}|${siteRule.pathPrefix ?? ''}|${normalizedName.toLocaleLowerCase('en-US')}`;
  // Preserve legacy fields template normalizedKey unchanged; isolate list templates by prefix.
  return mode === 'list' ? `list|${base}` : base;
}

export const SiteRuleSchema = z
  .object({
    origin: z.string().min(1).max(256),
    pathPrefix: z.string().max(MAX_PATH_PREFIX_CHARS).optional(),
  })
  .superRefine((rule, ctx) => {
    const normOrigin = normalizeSiteOrigin(rule.origin);
    if (!normOrigin || normOrigin !== rule.origin) {
      ctx.addIssue({ code: 'custom', message: 'invalid-site-origin', path: ['origin'] });
    }
    const normPrefix = normalizePathPrefix(rule.pathPrefix);
    if (!normPrefix.ok) {
      ctx.addIssue({ code: 'custom', message: 'invalid-path-prefix', path: ['pathPrefix'] });
    }
  })
  .transform((rule) => {
    const normPrefix = normalizePathPrefix(rule.pathPrefix);
    return {
      origin: normalizeSiteOrigin(rule.origin) ?? rule.origin,
      ...(normPrefix.ok && normPrefix.value ? { pathPrefix: normPrefix.value } : {}),
    };
  });
export type SiteRule = z.infer<typeof SiteRuleSchema>;

const TemplateExtractionTypeSchema = z.enum([
  'visible-text',
  'link-url',
  'image-url',
]) satisfies z.ZodType<FieldExtractionType>;
const TemplateDataTypeSchema = z.enum(['text', 'number', 'url']) satisfies z.ZodType<FieldDataType>;
const TemplateNumberLocaleSchema = z.enum(['en', 'tr']) satisfies z.ZodType<NumberLocale>;

export const TemplateFieldDefinitionSchema = z.object({
  id: z.string().min(1).max(128),
  name: z
    .string()
    .transform(normalizeTemplateFieldName)
    .refine((v) => v.length >= 1 && v.length <= MAX_FIELD_NAME_CHARS, {
      message: 'invalid-field-name',
    }),
  selector: z
    .string()
    .min(1)
    .max(MAX_SELECTOR_LENGTH)
    .refine((s) => !isSuspiciousSelector(s), { message: 'suspicious-selector' }),
  selectorStrategy: SelectorStrategySchema,
  extractionType: TemplateExtractionTypeSchema,
  dataType: TemplateDataTypeSchema,
  numberLocale: TemplateNumberLocaleSchema.optional(),
  warnings: z.array(z.enum(['fragile-selector'])).max(5),
});
export type TemplateFieldDefinition = z.infer<typeof TemplateFieldDefinitionSchema>;

export const FieldsTemplateSchema = z.object({
  id: z.string().min(1).max(128),
  schemaVersion: z.literal(TEMPLATE_SCHEMA_VERSION),
  revision: z.number().int().positive(),
  name: z.string().min(1).max(MAX_TEMPLATE_NAME_CHARS),
  normalizedKey: z.string().min(1),
  mode: z.literal('fields'),
  siteRule: SiteRuleSchema,
  fields: z.array(TemplateFieldDefinitionSchema).min(1).max(MAX_FIELDS),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type FieldsTemplate = z.infer<typeof FieldsTemplateSchema>;

const TableRowSignatureSchema = z
  .object({
    cellCount: z.number().int().min(1).max(MAX_LIST_CONTAINER_PARENT_CHILDREN),
    totalSpan: z.number().int().min(1).max(4800),
    hasColspan: z.boolean(),
    cellPattern: z
      .string()
      .min(2)
      .max(256)
      .regex(/^(?:TH|TD)(?:,(?:TH|TD))*$/),
    spanPattern: z
      .string()
      .min(1)
      .max(256)
      .regex(/^\d+(?:,\d+)*$/),
  })
  .strict();

export const PersistedStructuralProfileSchema = z
  .object({
    tagName: z.string().regex(/^[A-Z][A-Z0-9-]{0,31}$/),
    childTagCounts: z
      .array(
        z.tuple([
          z.string().regex(/^[A-Z][A-Z0-9-]{0,31}$/),
          z.number().int().positive().max(MAX_LIST_PROFILE_NODES),
        ]),
      )
      .max(MAX_LIST_PROFILE_TAGS),
    maxDepth: z.number().int().min(0).max(4),
    tableRow: TableRowSignatureSchema.nullable(),
  })
  .strict()
  .superRefine((profile, ctx) => {
    const seen = new Set<string>();
    let total = 0;
    for (let i = 0; i < profile.childTagCounts.length; i += 1) {
      const [tag, count] = profile.childTagCounts[i]!;
      if (seen.has(tag)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate-profile-tag',
          path: ['childTagCounts', i, 0],
        });
        return;
      }
      seen.add(tag);
      total += count;
      if (total > MAX_LIST_PROFILE_NODES) {
        ctx.addIssue({
          code: 'custom',
          message: 'sample-profile-truncated',
          path: ['childTagCounts'],
        });
        return;
      }
    }
  });

export const ContainerParentGuardSchema = z
  .object({
    parentTagName: z.string().regex(/^[A-Z][A-Z0-9-]{0,31}$/),
    containerTagName: z.string().regex(/^[A-Z][A-Z0-9-]{0,31}$/),
    containerChildIndex: z.number().int().min(0).max(MAX_LIST_CONTAINER_PARENT_CHILDREN - 1),
    parentChildPattern: z
      .string()
      .min(1)
      .max(MAX_LIST_SIGNATURE_LENGTH)
      .refine((sig) => isSafeStructuralSignature(sig), { message: 'unsafe-structural-signature' }),
  })
  .strict();

export const ListContainerRuleSchema = z
  .object({
    selector: z
      .string()
      .min(1)
      .max(MAX_SELECTOR_LENGTH)
      .refine((s) => !isSuspiciousSelector(s), { message: 'suspicious-selector' }),
    strategy: SelectorStrategySchema,
    itemTag: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
    itemStableClasses: z
      .array(
        z
          .string()
          .min(1)
          .max(40)
          .refine((cls) => isSafeRelativeSelector(`.${cls}`), { message: 'unsafe-class-token' }),
      )
      .max(MAX_LIST_CONTAINER_CLASSES),
    sampleProfile: PersistedStructuralProfileSchema,
    parentGuard: ContainerParentGuardSchema.optional(),
    warnings: z.array(z.enum(['fragile-selector'])).max(5),
  })
  .strict()
  .superRefine((rule, ctx) => {
    const trimmed = rule.selector.trim();
    const parts = trimmed.split(/[\s>]+/).filter(Boolean);
    const leaf = parts[parts.length - 1] ?? '';
    const isFragile =
      rule.strategy === 'nth-of-type' ||
      rule.warnings.includes('fragile-selector') ||
      trimmed.includes(':nth-of-type(') ||
      (!leaf.includes('#') && !leaf.includes('.') && !leaf.includes('['));
    if (isFragile && !rule.parentGuard) {
      ctx.addIssue({
        code: 'custom',
        message: 'fragile-container-guard-required',
        path: ['parentGuard'],
      });
    }
    if (rule.itemTag.toUpperCase() !== rule.sampleProfile.tagName) {
      ctx.addIssue({
        code: 'custom',
        message: 'sample-profile-tag-mismatch',
        path: ['sampleProfile', 'tagName'],
      });
    }
  });
export type ListContainerRule = z.infer<typeof ListContainerRuleSchema>;

export const PersistedListPositionalCheckSchema = z
  .object({
    parentSelector: z
      .string()
      .max(MAX_SELECTOR_LENGTH)
      .refine((s) => s === '' || s === ':self' || isSafeRelativeSelector(s), {
        message: 'unsafe-positional-parent',
      }),
    childTagPattern: z
      .string()
      .min(1)
      .max(MAX_LIST_SIGNATURE_LENGTH)
      .refine((sig) => isSafeStructuralSignature(sig), { message: 'unsafe-structural-signature' }),
    parentChildIndices: z
      .array(z.number().int().nonnegative().max(MAX_LIST_CONTAINER_PARENT_CHILDREN))
      .max(6)
      .optional(),
  })
  .strict();

export const ListTemplateFieldDefinitionSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z
      .string()
      .transform(normalizeTemplateFieldName)
      .refine((v) => v.length >= 1 && v.length <= MAX_FIELD_NAME_CHARS, {
        message: 'invalid-field-name',
      }),
    selector: z
      .string()
      .min(1)
      .max(MAX_SELECTOR_LENGTH)
      .refine((s) => isSafeRelativeSelector(s), { message: 'unsafe-relative-selector' }),
    strategy: z.enum(['self', 'attribute', 'class', 'parent-relative', 'nth-of-type']),
    extractionType: TemplateExtractionTypeSchema,
    dataType: TemplateDataTypeSchema,
    numberLocale: TemplateNumberLocaleSchema.optional(),
    warnings: z.array(z.enum(['fragile-selector'])).max(5),
    positionalChecks: z.array(PersistedListPositionalCheckSchema).max(10),
  })
  .strict()
  .superRefine((field, ctx) => {
    if (
      selectorRequiresStructuralGuard(field.selector, field.strategy) &&
      field.positionalChecks.length === 0
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'positional-guard-required',
        path: ['positionalChecks'],
      });
    }
  });
export type ListTemplateFieldDefinition = z.infer<typeof ListTemplateFieldDefinitionSchema>;

/**
 * Reusable list extraction rule template. Excludes captured values, raw page URLs,
 * context tokens, ephemeral candidate IDs, selection refs, and session data.
 */
export const ListTemplateSchema = z
  .object({
    id: z.string().min(1).max(128),
    schemaVersion: z.literal(TEMPLATE_SCHEMA_VERSION),
    revision: z.number().int().positive(),
    name: z.string().min(1).max(MAX_TEMPLATE_NAME_CHARS),
    normalizedKey: z.string().min(1),
    mode: z.literal('list'),
    siteRule: SiteRuleSchema,
    listContainer: ListContainerRuleSchema,
    fields: z.array(ListTemplateFieldDefinitionSchema).min(1).max(MAX_FIELDS),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
  })
  .strict();
export type ListTemplate = z.infer<typeof ListTemplateSchema>;

export const TemplateSchema = z.discriminatedUnion('mode', [
  FieldsTemplateSchema,
  ListTemplateSchema,
]);
export type Template = z.infer<typeof TemplateSchema>;

export const SaveListTemplateInputSchema = z
  .object({
    name: z
      .string()
      .transform(normalizeTemplateName)
      .refine((v) => v.length >= 1 && v.length <= MAX_TEMPLATE_NAME_CHARS, {
        message: 'invalid-template-name',
      }),
    siteRule: SiteRuleSchema,
    listContainer: ListContainerRuleSchema,
    fields: z.array(ListTemplateFieldDefinitionSchema).min(1).max(MAX_FIELDS),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    for (let i = 0; i < data.fields.length; i += 1) {
      const f = data.fields[i]!;
      if (seenIds.has(f.id)) {
        ctx.addIssue({ code: 'custom', message: 'duplicate-field-id', path: ['fields', i, 'id'] });
        return;
      }
      seenIds.add(f.id);
      const key = normalizeTemplateFieldName(f.name).toLocaleLowerCase('en-US');
      if (seenNames.has(key)) {
        ctx.addIssue({ code: 'custom', message: 'duplicate-field-name', path: ['fields', i, 'name'] });
        return;
      }
      seenNames.add(key);
    }
  });
export type SaveListTemplateInput = z.infer<typeof SaveListTemplateInputSchema>;

export const TemplateProvenanceSchema = z.object({
  templateId: z.string().min(1).max(128),
  templateRevision: z.number().int().positive(),
  templateName: z.string().min(1).max(MAX_TEMPLATE_NAME_CHARS),
});
export type TemplateProvenance = z.infer<typeof TemplateProvenanceSchema>;

export const SaveTemplateInputSchema = z
  .object({
    name: z
      .string()
      .transform(normalizeTemplateName)
      .refine((v) => v.length >= 1 && v.length <= MAX_TEMPLATE_NAME_CHARS, {
        message: 'invalid-template-name',
      }),
    siteRule: SiteRuleSchema,
    fields: z.array(TemplateFieldDefinitionSchema).min(1).max(MAX_FIELDS),
  })
  .superRefine((data, ctx) => {
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    for (let i = 0; i < data.fields.length; i += 1) {
      const f = data.fields[i]!;
      if (seenIds.has(f.id)) {
        ctx.addIssue({ code: 'custom', message: 'duplicate-field-id', path: ['fields', i, 'id'] });
        return;
      }
      seenIds.add(f.id);
      const key = normalizeTemplateFieldName(f.name).toLocaleLowerCase('en-US');
      if (seenNames.has(key)) {
        ctx.addIssue({ code: 'custom', message: 'duplicate-field-name', path: ['fields', i, 'name'] });
        return;
      }
      seenNames.add(key);
    }
  });
export type SaveTemplateInput = z.infer<typeof SaveTemplateInputSchema>;

export const SaveTemplateResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['saved', 'name-conflict', 'validation-error', 'storage-error']),
  template: TemplateSchema.optional(),
  existingTemplateId: z.string().optional(),
  message: z.string().optional(),
});
export type SaveTemplateResponse = z.infer<typeof SaveTemplateResponseSchema>;

export const ListTemplatesResponseSchema = z.object({
  ok: z.boolean(),
  templates: z.array(TemplateSchema),
  message: z.string().optional(),
});
export type ListTemplatesResponse = z.infer<typeof ListTemplatesResponseSchema>;

function validateUniqueTemplateFields(
  fields: ReadonlyArray<{ id: string; name: string }>,
  ctx: z.RefinementCtx,
): void {
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (let i = 0; i < fields.length; i += 1) {
    const f = fields[i]!;
    if (seenIds.has(f.id)) {
      ctx.addIssue({ code: 'custom', message: 'duplicate-field-id', path: ['fields', i, 'id'] });
      return;
    }
    seenIds.add(f.id);
    const key = normalizeTemplateFieldName(f.name).toLocaleLowerCase('en-US');
    if (seenNames.has(key)) {
      ctx.addIssue({ code: 'custom', message: 'duplicate-field-name', path: ['fields', i, 'name'] });
      return;
    }
    seenNames.add(key);
  }
}

export const UpdateListTemplateInputSchema = z
  .object({
    id: z.string().min(1).max(128),
    expectedRevision: z.number().int().positive(),
    name: z
      .string()
      .transform(normalizeTemplateName)
      .refine((v) => v.length >= 1 && v.length <= MAX_TEMPLATE_NAME_CHARS, {
        message: 'invalid-template-name',
      }),
    pathPrefix: z.string().max(MAX_PATH_PREFIX_CHARS).optional(),
    listContainer: ListContainerRuleSchema,
    fields: z.array(ListTemplateFieldDefinitionSchema).min(1).max(MAX_FIELDS),
  })
  .strict()
  .superRefine((data, ctx) => {
    const prefixCheck = normalizePathPrefix(data.pathPrefix);
    if (!prefixCheck.ok) {
      ctx.addIssue({ code: 'custom', message: 'invalid-path-prefix', path: ['pathPrefix'] });
      return;
    }
    validateUniqueTemplateFields(data.fields, ctx);
  });
export type UpdateListTemplateInput = z.infer<typeof UpdateListTemplateInputSchema>;

export const UpdateTemplateInputSchema = z
  .object({
    id: z.string().min(1).max(128),
    expectedRevision: z.number().int().positive(),
    name: z
      .string()
      .transform(normalizeTemplateName)
      .refine((v) => v.length >= 1 && v.length <= MAX_TEMPLATE_NAME_CHARS, {
        message: 'invalid-template-name',
      }),
    pathPrefix: z.string().max(MAX_PATH_PREFIX_CHARS).optional(),
    fields: z.array(TemplateFieldDefinitionSchema).min(1).max(MAX_FIELDS),
  })
  .superRefine((data, ctx) => {
    const prefixCheck = normalizePathPrefix(data.pathPrefix);
    if (!prefixCheck.ok) {
      ctx.addIssue({ code: 'custom', message: 'invalid-path-prefix', path: ['pathPrefix'] });
      return;
    }
    validateUniqueTemplateFields(data.fields, ctx);
  });
export type UpdateTemplateInput = z.infer<typeof UpdateTemplateInputSchema>;

export const UpdateTemplateResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum([
    'saved',
    'no-changes',
    'not-found',
    'revision-conflict',
    'name-conflict',
    'validation-error',
    'storage-error',
  ]),
  template: TemplateSchema.optional(),
  existingTemplateId: z.string().optional(),
  message: z.string().optional(),
});
export type UpdateTemplateResponse = z.infer<typeof UpdateTemplateResponseSchema>;

export const DuplicateTemplateInputSchema = z.object({
  id: z.string().min(1).max(128),
  name: z
    .string()
    .transform(normalizeTemplateName)
    .refine((v) => v.length >= 1 && v.length <= MAX_TEMPLATE_NAME_CHARS, {
      message: 'invalid-template-name',
    })
    .optional(),
});
export type DuplicateTemplateInput = z.infer<typeof DuplicateTemplateInputSchema>;

export const DuplicateTemplateResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['saved', 'not-found', 'name-conflict', 'validation-error', 'storage-error']),
  template: TemplateSchema.optional(),
  existingTemplateId: z.string().optional(),
  message: z.string().optional(),
});
export type DuplicateTemplateResponse = z.infer<typeof DuplicateTemplateResponseSchema>;

export const DeleteTemplateInputSchema = z.object({
  id: z.string().min(1).max(128),
  expectedRevision: z.number().int().positive(),
});
export type DeleteTemplateInput = z.infer<typeof DeleteTemplateInputSchema>;

export const DeleteTemplateResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['deleted', 'not-found', 'revision-conflict', 'storage-error']),
  id: z.string().min(1),
  message: z.string().optional(),
});
export type DeleteTemplateResponse = z.infer<typeof DeleteTemplateResponseSchema>;

export function hasTemplateContentChanged(
  existing: FieldsTemplate,
  next: { name: string; siteRule: SiteRule; fields: TemplateFieldDefinition[] },
): boolean {
  if (existing.name !== next.name) {
    return true;
  }
  if (
    existing.siteRule.origin !== next.siteRule.origin ||
    (existing.siteRule.pathPrefix ?? '') !== (next.siteRule.pathPrefix ?? '')
  ) {
    return true;
  }
  if (existing.fields.length !== next.fields.length) {
    return true;
  }
  for (let i = 0; i < existing.fields.length; i += 1) {
    const a = existing.fields[i]!;
    const b = next.fields[i]!;
    const locA = a.dataType === 'number' ? a.numberLocale ?? 'en' : undefined;
    const locB = b.dataType === 'number' ? b.numberLocale ?? 'en' : undefined;
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.selector !== b.selector ||
      a.selectorStrategy !== b.selectorStrategy ||
      a.extractionType !== b.extractionType ||
      a.dataType !== b.dataType ||
      locA !== locB ||
      a.warnings.join(',') !== b.warnings.join(',')
    ) {
      return true;
    }
  }
  return false;
}

export function hasListContainerChanged(a: ListContainerRule, b: ListContainerRule): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

export function hasListTemplateColumnsChanged(
  existing: ReadonlyArray<ListTemplateFieldDefinition>,
  next: ReadonlyArray<ListTemplateFieldDefinition>,
): boolean {
  if (existing.length !== next.length) {
    return true;
  }
  for (let i = 0; i < existing.length; i += 1) {
    const a = existing[i]!;
    const b = next[i]!;
    const locA = a.dataType === 'number' ? a.numberLocale ?? 'en' : undefined;
    const locB = b.dataType === 'number' ? b.numberLocale ?? 'en' : undefined;
    if (
      a.id !== b.id ||
      normalizeTemplateFieldName(a.name) !== normalizeTemplateFieldName(b.name) ||
      a.extractionType !== b.extractionType ||
      a.dataType !== b.dataType ||
      locA !== locB
    ) {
      return true;
    }
  }
  return false;
}

export function hasListTemplateContentChanged(
  existing: ListTemplate,
  next: {
    name: string;
    siteRule: SiteRule;
    listContainer: ListContainerRule;
    fields: ListTemplateFieldDefinition[];
  },
): boolean {
  if (existing.name !== next.name) {
    return true;
  }
  if (
    existing.siteRule.origin !== next.siteRule.origin ||
    (existing.siteRule.pathPrefix ?? '') !== (next.siteRule.pathPrefix ?? '')
  ) {
    return true;
  }
  if (hasListContainerChanged(existing.listContainer, next.listContainer)) {
    return true;
  }
  if (existing.fields.length !== next.fields.length) {
    return true;
  }
  for (let i = 0; i < existing.fields.length; i += 1) {
    const a = existing.fields[i]!;
    const b = next.fields[i]!;
    const locA = a.dataType === 'number' ? a.numberLocale ?? 'en' : undefined;
    const locB = b.dataType === 'number' ? b.numberLocale ?? 'en' : undefined;
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.selector !== b.selector ||
      a.strategy !== b.strategy ||
      a.extractionType !== b.extractionType ||
      a.dataType !== b.dataType ||
      locA !== locB ||
      a.warnings.join(',') !== b.warnings.join(',') ||
      JSON.stringify(a.positionalChecks) !== JSON.stringify(b.positionalChecks)
    ) {
      return true;
    }
  }
  return false;
}
