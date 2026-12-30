import { z } from 'zod';
import { MAX_FIELDS, MAX_FIELD_NAME_CHARS } from './fields';
import { sha256Hex } from './dedupe';
import {
  MAX_PATH_PREFIX_CHARS,
  MAX_TEMPLATE_NAME_CHARS,
  TEMPLATE_SCHEMA_VERSION,
  buildTemplateNormalizedKey,
  normalizePathPrefix,
  normalizeSiteOrigin,
  normalizeTemplateFieldName,
  normalizeTemplateName,
  type Template,
} from './templates';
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
import { MAX_SELECTOR_LENGTH, isValidPersistedSelector } from '../extraction/selectorEngine';
import { SelectorStrategySchema } from './selection';

export const TEMPLATE_TRANSFER_FORMAT = 'dataharbor-templates' as const;
export const TEMPLATE_EXPORT_SCHEMA_VERSION = 1 as const;
export const MAX_TEMPLATE_IMPORT_BYTES = 262_144; // 256 KiB UTF-8
export const MAX_TEMPLATE_IMPORT_COUNT = 50;
export const MAX_TOTAL_IMPORT_FIELDS = 500;
export const MAX_TEMPLATE_IMPORT_DEPTH = 12;

const SAFE_FIELD_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const RESERVED_FIELD_IDS = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  '__proto__',
  'constructor',
  'prototype',
]);
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;

const textEncoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function buildSafeTemplateExportFilename(names: ReadonlyArray<string>): string {
  if (names.length === 1) {
    const slug = (names[0] ?? 'template')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[^a-z0-9\u00c0-\u024f]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    return `dataharbor-template-${slug || 'template'}.json`;
  }
  return `dataharbor-templates-${names.length}.json`;
}

export type StrictJsonParseStatus =
  | 'ok'
  | 'size-limit-exceeded'
  | 'depth-limit-exceeded'
  | 'duplicate-json-key'
  | 'unsafe-key'
  | 'invalid-json';

export type StrictJsonParseResult =
  | { ok: true; value: unknown; byteLength: number }
  | { ok: false; status: Exclude<StrictJsonParseStatus, 'ok'>; message: string };

/**
 * Strict RFC 8259 JSON parser enforcing UTF-8 byte cap, maximum nesting depth,
 * duplicate object key rejection (after escape decoding), and prototype-pollution
 * key rejection (`__proto__`, `constructor`, `prototype`).
 */
export function parseStrictTemplateJson(rawText: string): StrictJsonParseResult {
  const byteLength = utf8ByteLength(rawText);
  if (byteLength === 0 || rawText.trim().length === 0) {
    return { ok: false, status: 'invalid-json', message: 'empty-json' };
  }
  if (byteLength > MAX_TEMPLATE_IMPORT_BYTES) {
    return { ok: false, status: 'size-limit-exceeded', message: 'size-limit-exceeded' };
  }

  const len = rawText.length;
  let pos = 0;

  const skipWs = (): void => {
    while (pos < len) {
      const ch = rawText.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  };

  const fail = (status: Exclude<StrictJsonParseStatus, 'ok'>, message: string): never => {
    throw { __dhStrictJsonError: true, status, message };
  };

  const parseHex4 = (): number => {
    if (pos + 4 > len) fail('invalid-json', 'invalid-unicode-escape');
    let code = 0;
    for (let i = 0; i < 4; i += 1) {
      const ch = rawText.charCodeAt(pos + i);
      let digit = -1;
      if (ch >= 0x30 && ch <= 0x39) digit = ch - 0x30;
      else if (ch >= 0x41 && ch <= 0x46) digit = ch - 0x41 + 10;
      else if (ch >= 0x61 && ch <= 0x66) digit = ch - 0x61 + 10;
      else fail('invalid-json', 'invalid-unicode-escape');
      code = (code << 4) | digit;
    }
    pos += 4;
    return code;
  };

  const parseString = (): string => {
    if (rawText.charCodeAt(pos) !== 0x22) fail('invalid-json', 'expected-string');
    pos += 1;
    let out = '';
    let chunkStart = pos;
    while (pos < len) {
      const ch = rawText.charCodeAt(pos);
      if (ch === 0x22) {
        out += rawText.slice(chunkStart, pos);
        pos += 1;
        return out;
      }
      if (ch < 0x20) {
        fail('invalid-json', 'unescaped-control-char');
      }
      if (ch === 0x5c) {
        out += rawText.slice(chunkStart, pos);
        pos += 1;
        if (pos >= len) fail('invalid-json', 'unterminated-escape');
        const esc = rawText.charCodeAt(pos);
        pos += 1;
        switch (esc) {
          case 0x22:
            out += '"';
            break;
          case 0x5c:
            out += '\\';
            break;
          case 0x2f:
            out += '/';
            break;
          case 0x62:
            out += '\b';
            break;
          case 0x66:
            out += '\f';
            break;
          case 0x6e:
            out += '\n';
            break;
          case 0x72:
            out += '\r';
            break;
          case 0x74:
            out += '\t';
            break;
          case 0x75: {
            const unit = parseHex4();
            out += String.fromCharCode(unit);
            break;
          }
          default:
            fail('invalid-json', 'invalid-escape');
        }
        chunkStart = pos;
      } else {
        pos += 1;
      }
    }
    return fail('invalid-json', 'unterminated-string');
  };

  const parseNumber = (): number => {
    const start = pos;
    if (rawText.charCodeAt(pos) === 0x2d) pos += 1;
    if (pos >= len) fail('invalid-json', 'invalid-number');
    const first = rawText.charCodeAt(pos);
    if (first === 0x30) {
      pos += 1;
    } else if (first >= 0x31 && first <= 0x39) {
      pos += 1;
      while (pos < len) {
        const ch = rawText.charCodeAt(pos);
        if (ch >= 0x30 && ch <= 0x39) pos += 1;
        else break;
      }
    } else {
      fail('invalid-json', 'invalid-number');
    }
    if (pos < len && rawText.charCodeAt(pos) === 0x2e) {
      pos += 1;
      let digits = 0;
      while (pos < len) {
        const ch = rawText.charCodeAt(pos);
        if (ch >= 0x30 && ch <= 0x39) {
          pos += 1;
          digits += 1;
        } else {
          break;
        }
      }
      if (digits === 0) fail('invalid-json', 'invalid-number');
    }
    if (pos < len && (rawText.charCodeAt(pos) === 0x65 || rawText.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (rawText.charCodeAt(pos) === 0x2b || rawText.charCodeAt(pos) === 0x2d)) {
        pos += 1;
      }
      let digits = 0;
      while (pos < len) {
        const ch = rawText.charCodeAt(pos);
        if (ch >= 0x30 && ch <= 0x39) {
          pos += 1;
          digits += 1;
        } else {
          break;
        }
      }
      if (digits === 0) fail('invalid-json', 'invalid-number');
    }
    const num = Number(rawText.slice(start, pos));
    if (!Number.isFinite(num)) fail('invalid-json', 'invalid-number');
    return num;
  };

  const parseValue = (depth: number): unknown => {
    skipWs();
    if (pos >= len) fail('invalid-json', 'unexpected-eof');
    const ch = rawText.charCodeAt(pos);

    if (ch === 0x7b) {
      if (depth + 1 > MAX_TEMPLATE_IMPORT_DEPTH) {
        fail('depth-limit-exceeded', 'depth-limit-exceeded');
      }
      pos += 1;
      skipWs();
      const obj: Record<string, unknown> = {};
      const seenKeys = new Set<string>();
      if (pos < len && rawText.charCodeAt(pos) === 0x7d) {
        pos += 1;
        return obj;
      }
      while (true) {
        skipWs();
        if (pos >= len || rawText.charCodeAt(pos) !== 0x22) {
          fail('invalid-json', 'expected-object-key');
        }
        const key = parseString();
        if (UNSAFE_OBJECT_KEYS.has(key)) {
          fail('unsafe-key', `unsafe-key:${key}`);
        }
        if (seenKeys.has(key)) {
          fail('duplicate-json-key', `duplicate-json-key:${key}`);
        }
        seenKeys.add(key);
        skipWs();
        if (pos >= len || rawText.charCodeAt(pos) !== 0x3a) {
          fail('invalid-json', 'expected-colon');
        }
        pos += 1;
        const val = parseValue(depth + 1);
        Object.defineProperty(obj, key, {
          value: val,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        skipWs();
        if (pos >= len) fail('invalid-json', 'unterminated-object');
        const next = rawText.charCodeAt(pos);
        if (next === 0x7d) {
          pos += 1;
          return obj;
        }
        if (next !== 0x2c) fail('invalid-json', 'expected-comma');
        pos += 1;
      }
    }

    if (ch === 0x5b) {
      if (depth + 1 > MAX_TEMPLATE_IMPORT_DEPTH) {
        fail('depth-limit-exceeded', 'depth-limit-exceeded');
      }
      pos += 1;
      skipWs();
      const arr: unknown[] = [];
      if (pos < len && rawText.charCodeAt(pos) === 0x5d) {
        pos += 1;
        return arr;
      }
      while (true) {
        arr.push(parseValue(depth + 1));
        skipWs();
        if (pos >= len) fail('invalid-json', 'unterminated-array');
        const next = rawText.charCodeAt(pos);
        if (next === 0x5d) {
          pos += 1;
          return arr;
        }
        if (next !== 0x2c) fail('invalid-json', 'expected-comma');
        pos += 1;
      }
    }

    if (ch === 0x22) return parseString();
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) return parseNumber();
    if (rawText.startsWith('true', pos)) {
      pos += 4;
      return true;
    }
    if (rawText.startsWith('false', pos)) {
      pos += 5;
      return false;
    }
    if (rawText.startsWith('null', pos)) {
      pos += 4;
      return null;
    }
    return fail('invalid-json', 'unexpected-token');
  };

  try {
    const value = parseValue(0);
    skipWs();
    if (pos !== len) {
      return { ok: false, status: 'invalid-json', message: 'trailing-content' };
    }
    return { ok: true, value, byteLength };
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      (err as { __dhStrictJsonError?: boolean }).__dhStrictJsonError
    ) {
      const typed = err as { status: Exclude<StrictJsonParseStatus, 'ok'>; message: string };
      return { ok: false, status: typed.status, message: typed.message };
    }
    return { ok: false, status: 'invalid-json', message: 'invalid-json' };
  }
}

export function measureValueDepth(value: unknown, current = 0): number {
  if (current > MAX_TEMPLATE_IMPORT_DEPTH) return current;
  if (Array.isArray(value)) {
    let max = current + 1;
    for (const item of value) {
      const d = measureValueDepth(item, current + 1);
      if (d > max) max = d;
      if (max > MAX_TEMPLATE_IMPORT_DEPTH) return max;
    }
    return max;
  }
  if (value && typeof value === 'object') {
    let max = current + 1;
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const d = measureValueDepth((value as Record<string, unknown>)[key], current + 1);
      if (d > max) max = d;
      if (max > MAX_TEMPLATE_IMPORT_DEPTH) return max;
    }
    return max;
  }
  return current;
}

const TransferFieldIdSchema = z
  .string()
  .regex(SAFE_FIELD_ID_PATTERN, { message: 'invalid-field-id' })
  .refine((id) => !RESERVED_FIELD_IDS.has(id), { message: 'unsafe-field-id' });

const TransferExtractionTypeSchema = z.enum(['visible-text', 'link-url', 'image-url']);
const TransferDataTypeSchema = z.enum(['text', 'number', 'url']);
const TransferNumberLocaleSchema = z.enum(['en', 'tr']);
const TransferWarningSchema = z.enum(['fragile-selector']);

export const TransferSiteRuleSchema = z
  .object({
    origin: z.string().min(1).max(256),
    pathPrefix: z.string().max(MAX_PATH_PREFIX_CHARS).optional(),
  })
  .strict()
  .superRefine((rule, ctx) => {
    const normOrigin = normalizeSiteOrigin(rule.origin);
    if (!normOrigin || normOrigin !== rule.origin) {
      ctx.addIssue({ code: 'custom', message: 'invalid-site-origin', path: ['origin'] });
    }
    const normPrefix = normalizePathPrefix(rule.pathPrefix);
    if (!normPrefix.ok) {
      ctx.addIssue({ code: 'custom', message: 'invalid-path-prefix', path: ['pathPrefix'] });
    } else if (rule.pathPrefix !== undefined && (normPrefix.value ?? '') !== rule.pathPrefix) {
      ctx.addIssue({ code: 'custom', message: 'non-canonical-path-prefix', path: ['pathPrefix'] });
    }
  });

function validateUniqueTransferFields(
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

export const TransferFieldsFieldSchema = z
  .object({
    id: TransferFieldIdSchema,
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
      .refine((s) => s === s.trim() && isValidPersistedSelector(s), {
        message: 'suspicious-selector',
      }),
    selectorStrategy: SelectorStrategySchema,
    extractionType: TransferExtractionTypeSchema,
    dataType: TransferDataTypeSchema,
    numberLocale: TransferNumberLocaleSchema.optional(),
    warnings: z.array(TransferWarningSchema).max(5),
  })
  .strict()
  .superRefine((field, ctx) => {
    if (field.dataType !== 'number' && field.numberLocale !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'unexpected-number-locale',
        path: ['numberLocale'],
      });
    }
  });

export const TransferFieldsTemplateSchema = z
  .object({
    mode: z.literal('fields'),
    name: z
      .string()
      .transform(normalizeTemplateName)
      .refine((v) => v.length >= 1 && v.length <= MAX_TEMPLATE_NAME_CHARS, {
        message: 'invalid-template-name',
      }),
    siteRule: TransferSiteRuleSchema,
    fields: z.array(TransferFieldsFieldSchema).min(1).max(MAX_FIELDS),
  })
  .strict()
  .superRefine((data, ctx) => {
    validateUniqueTransferFields(data.fields, ctx);
  });

const TransferTableRowSignatureSchema = z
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

const TransferStructuralProfileSchema = z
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
    tableRow: TransferTableRowSignatureSchema.nullable(),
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

const TransferContainerParentGuardSchema = z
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

export const TransferListContainerRuleSchema = z
  .object({
    selector: z
      .string()
      .min(1)
      .max(MAX_SELECTOR_LENGTH)
      .refine((s) => s === s.trim() && isValidPersistedSelector(s), {
        message: 'suspicious-selector',
      }),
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
    sampleProfile: TransferStructuralProfileSchema,
    parentGuard: TransferContainerParentGuardSchema.optional(),
    warnings: z.array(TransferWarningSchema).max(5),
  })
  .strict()
  .superRefine((rule, ctx) => {
    const parts = rule.selector.split(/[\s>]+/).filter(Boolean);
    const leaf = parts[parts.length - 1] ?? '';
    const isFragile =
      rule.strategy === 'nth-of-type' ||
      rule.warnings.includes('fragile-selector') ||
      rule.selector.includes(':nth-of-type(') ||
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

const TransferListPositionalCheckSchema = z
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

export const TransferListFieldSchema = z
  .object({
    id: TransferFieldIdSchema,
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
      .refine((s) => s === s.trim() && isSafeRelativeSelector(s), {
        message: 'unsafe-relative-selector',
      }),
    strategy: z.enum(['self', 'attribute', 'class', 'parent-relative', 'nth-of-type']),
    extractionType: TransferExtractionTypeSchema,
    dataType: TransferDataTypeSchema,
    numberLocale: TransferNumberLocaleSchema.optional(),
    warnings: z.array(TransferWarningSchema).max(5),
    positionalChecks: z.array(TransferListPositionalCheckSchema).max(10),
  })
  .strict()
  .superRefine((field, ctx) => {
    if (field.dataType !== 'number' && field.numberLocale !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'unexpected-number-locale',
        path: ['numberLocale'],
      });
    }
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

export const TransferListTemplateSchema = z
  .object({
    mode: z.literal('list'),
    name: z
      .string()
      .transform(normalizeTemplateName)
      .refine((v) => v.length >= 1 && v.length <= MAX_TEMPLATE_NAME_CHARS, {
        message: 'invalid-template-name',
      }),
    siteRule: TransferSiteRuleSchema,
    listContainer: TransferListContainerRuleSchema,
    fields: z.array(TransferListFieldSchema).min(1).max(MAX_FIELDS),
  })
  .strict()
  .superRefine((data, ctx) => {
    validateUniqueTransferFields(data.fields, ctx);
  });

export const TransferTemplateItemSchema = z.discriminatedUnion('mode', [
  TransferFieldsTemplateSchema,
  TransferListTemplateSchema,
]);
export type TransferTemplateItem = z.infer<typeof TransferTemplateItemSchema>;

export const TemplateTransferBundleSchema = z
  .object({
    format: z.literal(TEMPLATE_TRANSFER_FORMAT),
    schemaVersion: z.literal(TEMPLATE_EXPORT_SCHEMA_VERSION),
    exportedAt: z
      .string()
      .regex(ISO_TIMESTAMP_PATTERN, { message: 'invalid-exported-at' }),
    templates: z.array(TransferTemplateItemSchema).min(1).max(MAX_TEMPLATE_IMPORT_COUNT),
  })
  .strict()
  .superRefine((bundle, ctx) => {
    let totalFields = 0;
    const seenKeys = new Map<string, number>();
    for (let i = 0; i < bundle.templates.length; i += 1) {
      const tpl = bundle.templates[i]!;
      totalFields += tpl.fields.length;
      if (totalFields > MAX_TOTAL_IMPORT_FIELDS) {
        ctx.addIssue({
          code: 'custom',
          message: 'field-limit-exceeded',
          path: ['templates', i, 'fields'],
        });
        return;
      }
      const key = buildTemplateNormalizedKey(tpl.siteRule, tpl.name, tpl.mode);
      if (seenKeys.has(key)) {
        ctx.addIssue({
          code: 'custom',
          message: 'intra-bundle-conflict',
          path: ['templates', i, 'name'],
        });
        return;
      }
      seenKeys.set(key, i);
    }
  });
export type TemplateTransferBundle = z.infer<typeof TemplateTransferBundleSchema>;

export function projectTemplateForExport(template: Template): TransferTemplateItem {
  const siteRule: { origin: string; pathPrefix?: string } = {
    origin: template.siteRule.origin,
    ...(template.siteRule.pathPrefix !== undefined
      ? { pathPrefix: template.siteRule.pathPrefix }
      : {}),
  };

  if (template.mode === 'list') {
    const c = template.listContainer;
    const profile = c.sampleProfile;
    return {
      mode: 'list',
      name: template.name,
      siteRule,
      listContainer: {
        selector: c.selector.trim(),
        strategy: c.strategy,
        itemTag: c.itemTag,
        itemStableClasses: [...c.itemStableClasses],
        sampleProfile: {
          tagName: profile.tagName,
          childTagCounts: profile.childTagCounts.map(([tag, count]): [string, number] => [tag, count]),
          maxDepth: profile.maxDepth,
          tableRow: profile.tableRow
            ? {
                cellCount: profile.tableRow.cellCount,
                totalSpan: profile.tableRow.totalSpan,
                hasColspan: profile.tableRow.hasColspan,
                cellPattern: profile.tableRow.cellPattern,
                spanPattern: profile.tableRow.spanPattern,
              }
            : null,
        },
        ...(c.parentGuard
          ? {
              parentGuard: {
                parentTagName: c.parentGuard.parentTagName,
                containerTagName: c.parentGuard.containerTagName,
                containerChildIndex: c.parentGuard.containerChildIndex,
                parentChildPattern: c.parentGuard.parentChildPattern,
              },
            }
          : {}),
        warnings: [...c.warnings],
      },
      fields: template.fields.map((f) => ({
        id: f.id,
        name: f.name,
        selector: f.selector.trim(),
        strategy: f.strategy,
        extractionType: f.extractionType,
        dataType: f.dataType,
        ...(f.numberLocale !== undefined ? { numberLocale: f.numberLocale } : {}),
        warnings: [...f.warnings],
        positionalChecks: f.positionalChecks.map((check) => ({
          parentSelector: check.parentSelector,
          childTagPattern: check.childTagPattern,
          ...(check.parentChildIndices !== undefined
            ? { parentChildIndices: [...check.parentChildIndices] }
            : {}),
        })),
      })),
    };
  }

  return {
    mode: 'fields',
    name: template.name,
    siteRule,
    fields: template.fields.map((f) => ({
      id: f.id,
      name: f.name,
      selector: f.selector.trim(),
      selectorStrategy: f.selectorStrategy,
      extractionType: f.extractionType,
      dataType: f.dataType,
      ...(f.numberLocale !== undefined ? { numberLocale: f.numberLocale } : {}),
      warnings: [...f.warnings],
    })),
  };
}

export type TemplateExportErrorStatus =
  | 'count-limit-exceeded'
  | 'field-limit-exceeded'
  | 'size-limit-exceeded'
  | 'validation-error'
  | 'duplicate-in-bundle';

export type SerializeTemplateExportResult =
  | {
      ok: true;
      bundle: TemplateTransferBundle;
      json: string;
      byteLength: number;
      templateCount: number;
      totalFields: number;
      filename: string;
    }
  | {
      ok: false;
      status: TemplateExportErrorStatus;
      message: string;
    };

/**
 * Projects, strictly validates, and serializes templates into a portable JSON bundle.
 * Enforces the exact same count, field, depth, and UTF-8 byte limits as import so
 * every exported bundle is guaranteed importable. Never truncates or omits templates.
 */
export function serializeTemplateExportBundle(
  templates: ReadonlyArray<Template>,
  exportedAt = new Date().toISOString(),
): SerializeTemplateExportResult {
  if (templates.length === 0) {
    return { ok: false, status: 'validation-error', message: 'empty-selection' };
  }
  if (templates.length > MAX_TEMPLATE_IMPORT_COUNT) {
    return { ok: false, status: 'count-limit-exceeded', message: 'count-limit-exceeded' };
  }
  let totalFields = 0;
  for (const tpl of templates) {
    totalFields += tpl.fields.length;
    if (totalFields > MAX_TOTAL_IMPORT_FIELDS) {
      return { ok: false, status: 'field-limit-exceeded', message: 'field-limit-exceeded' };
    }
  }

  const projected = {
    format: TEMPLATE_TRANSFER_FORMAT,
    schemaVersion: TEMPLATE_EXPORT_SCHEMA_VERSION,
    exportedAt,
    templates: templates.map(projectTemplateForExport),
  };

  if (measureValueDepth(projected) > MAX_TEMPLATE_IMPORT_DEPTH) {
    return { ok: false, status: 'validation-error', message: 'depth-limit-exceeded' };
  }

  const parsed = TemplateTransferBundleSchema.safeParse(projected);
  if (!parsed.success) {
    const code = parsed.error.issues[0]?.message ?? 'validation-error';
    if (code === 'intra-bundle-conflict') {
      return { ok: false, status: 'duplicate-in-bundle', message: code };
    }
    if (code === 'field-limit-exceeded') {
      return { ok: false, status: 'field-limit-exceeded', message: code };
    }
    return { ok: false, status: 'validation-error', message: code };
  }

  const json = JSON.stringify(parsed.data, null, 2);
  const byteLength = utf8ByteLength(json);
  if (byteLength > MAX_TEMPLATE_IMPORT_BYTES) {
    return { ok: false, status: 'size-limit-exceeded', message: 'size-limit-exceeded' };
  }

  return {
    ok: true,
    bundle: parsed.data,
    json,
    byteLength,
    templateCount: parsed.data.templates.length,
    totalFields,
    filename: buildSafeTemplateExportFilename(parsed.data.templates.map((t) => t.name)),
  };
}

export type TemplateImportValidationStatus =
  | 'size-limit-exceeded'
  | 'count-limit-exceeded'
  | 'field-limit-exceeded'
  | 'depth-limit-exceeded'
  | 'duplicate-json-key'
  | 'unsafe-key'
  | 'unsupported-version'
  | 'duplicate-in-bundle'
  | 'validation-error';

export type ValidateTemplateImportResult =
  | {
      ok: true;
      bundle: TemplateTransferBundle;
      byteLength: number;
      totalFields: number;
      normalizedKeys: string[];
      bundleFingerprint: string;
    }
  | {
      ok: false;
      status: TemplateImportValidationStatus;
      message: string;
    };

export async function validateTemplateImportJson(
  rawJson: string,
): Promise<ValidateTemplateImportResult> {
  const strict = parseStrictTemplateJson(rawJson);
  if (!strict.ok) {
    return {
      ok: false,
      status: strict.status === 'invalid-json' ? 'validation-error' : strict.status,
      message: strict.message,
    };
  }

  const root = strict.value;
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    return { ok: false, status: 'validation-error', message: 'expected-bundle-object' };
  }
  const rootRecord = root as Record<string, unknown>;
  if (rootRecord.format !== TEMPLATE_TRANSFER_FORMAT) {
    return { ok: false, status: 'unsupported-version', message: 'invalid-format' };
  }
  if (rootRecord.schemaVersion !== TEMPLATE_EXPORT_SCHEMA_VERSION) {
    return { ok: false, status: 'unsupported-version', message: 'unsupported-schema-version' };
  }
  if (!Array.isArray(rootRecord.templates)) {
    return { ok: false, status: 'validation-error', message: 'expected-templates-array' };
  }
  if (rootRecord.templates.length === 0) {
    return { ok: false, status: 'validation-error', message: 'empty-bundle' };
  }
  if (rootRecord.templates.length > MAX_TEMPLATE_IMPORT_COUNT) {
    return { ok: false, status: 'count-limit-exceeded', message: 'count-limit-exceeded' };
  }

  const parsed = TemplateTransferBundleSchema.safeParse(root);
  if (!parsed.success) {
    const code = parsed.error.issues[0]?.message ?? 'validation-error';
    if (code === 'field-limit-exceeded') {
      return { ok: false, status: 'field-limit-exceeded', message: code };
    }
    if (code === 'intra-bundle-conflict') {
      return { ok: false, status: 'duplicate-in-bundle', message: code };
    }
    return { ok: false, status: 'validation-error', message: code };
  }

  const bundle = parsed.data;
  const totalFields = bundle.templates.reduce((acc, t) => acc + t.fields.length, 0);
  const normalizedKeys = bundle.templates.map((t) =>
    buildTemplateNormalizedKey(t.siteRule, t.name, t.mode),
  );
  const bundleFingerprint = await sha256Hex(rawJson);

  return {
    ok: true,
    bundle,
    byteLength: strict.byteLength,
    totalFields,
    normalizedKeys,
    bundleFingerprint,
  };
}

export const ExportTemplatesInputSchema = z
  .object({
    templateIds: z
      .array(z.string().min(1).max(128))
      .min(1)
      .max(MAX_TEMPLATE_IMPORT_COUNT)
      .refine((ids) => new Set(ids).size === ids.length, { message: 'duplicate-template-id' }),
  })
  .strict();
export type ExportTemplatesInput = z.infer<typeof ExportTemplatesInputSchema>;

export const ExportTemplatesResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum([
    'exported',
    'not-found',
    'count-limit-exceeded',
    'field-limit-exceeded',
    'size-limit-exceeded',
    'validation-error',
    'duplicate-in-bundle',
    'storage-error',
  ]),
  bundle: TemplateTransferBundleSchema.optional(),
  json: z.string().optional(),
  byteLength: z.number().int().nonnegative().optional(),
  templateCount: z.number().int().positive().optional(),
  totalFields: z.number().int().positive().optional(),
  filename: z.string().optional(),
  message: z.string().optional(),
});
export type ExportTemplatesResponse = z.infer<typeof ExportTemplatesResponseSchema>;

export const TemplateImportDecisionSchema = z.discriminatedUnion('action', [
  z
    .object({
      index: z.number().int().min(0).max(MAX_TEMPLATE_IMPORT_COUNT - 1),
      action: z.literal('skip'),
      /** Required: exact colliding original template ID, or `null` when expected absent. */
      expectedExistingTemplateId: z.string().min(1).max(128).nullable(),
    })
    .strict(),
  z
    .object({
      index: z.number().int().min(0).max(MAX_TEMPLATE_IMPORT_COUNT - 1),
      action: z.literal('save-as-copy'),
      /** Required: exact colliding original template ID, or `null` when expected absent. */
      expectedExistingTemplateId: z.string().min(1).max(128).nullable(),
    })
    .strict(),
  z
    .object({
      index: z.number().int().min(0).max(MAX_TEMPLATE_IMPORT_COUNT - 1),
      action: z.literal('rename'),
      newName: z
        .string()
        .transform(normalizeTemplateName)
        .refine((v) => v.length >= 1 && v.length <= MAX_TEMPLATE_NAME_CHARS, {
          message: 'invalid-template-name',
        }),
      /** Required: exact colliding original template ID, or `null` when expected absent. */
      expectedExistingTemplateId: z.string().min(1).max(128).nullable(),
    })
    .strict(),
  z
    .object({
      index: z.number().int().min(0).max(MAX_TEMPLATE_IMPORT_COUNT - 1),
      action: z.literal('import'),
    })
    .strict(),
]);
export type TemplateImportDecision = z.infer<typeof TemplateImportDecisionSchema>;

export const ImportTemplatesInputSchema = z
  .object({
    rawJson: z.string().min(1),
    expectedBundleFingerprint: z.string().regex(SHA256_HEX_PATTERN, {
      message: 'invalid-bundle-fingerprint',
    }),
    decisions: z
      .array(TemplateImportDecisionSchema)
      .min(1)
      .max(MAX_TEMPLATE_IMPORT_COUNT),
  })
  .strict()
  .superRefine((input, ctx) => {
    const seen = new Set<number>();
    for (let i = 0; i < input.decisions.length; i += 1) {
      const idx = input.decisions[i]!.index;
      if (seen.has(idx)) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate-decision-index',
          path: ['decisions', i, 'index'],
        });
        return;
      }
      seen.add(idx);
    }
  });
export type ImportTemplatesInput = z.infer<typeof ImportTemplatesInputSchema>;

export const TemplateImportConflictSchema = z.object({
  index: z.number().int().nonnegative(),
  name: z.string().min(1).max(MAX_TEMPLATE_NAME_CHARS),
  mode: z.enum(['fields', 'list']),
  origin: z.string().min(1),
  pathPrefix: z.string().optional(),
  /** Existing template ID colliding with the bundle item's original name/siteRule/mode. */
  existingTemplateId: z.string().min(1).optional(),
  /** Existing template ID colliding with a user-selected rename target (never the original ID). */
  targetExistingTemplateId: z.string().min(1).optional(),
  reason: z.enum(['existing-name', 'rename-conflict', 'intra-bundle-conflict', 'stale-conflict']),
});
export type TemplateImportConflict = z.infer<typeof TemplateImportConflictSchema>;

export const ImportTemplatesResponseSchema = z
  .object({
    ok: z.boolean(),
    status: z.enum([
      'imported',
      'conflict',
      'fingerprint-mismatch',
      'size-limit-exceeded',
      'count-limit-exceeded',
      'field-limit-exceeded',
      'depth-limit-exceeded',
      'duplicate-json-key',
      'unsafe-key',
      'unsupported-version',
      'duplicate-in-bundle',
      'validation-error',
      'storage-error',
    ]),
    importedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    importedTemplateIds: z.array(z.string().min(1)),
    conflicts: z.array(TemplateImportConflictSchema).optional(),
    bundleFingerprint: z.string().optional(),
    message: z.string().optional(),
  })
  .superRefine((resp, ctx) => {
    if (resp.ok) {
      if (resp.status !== 'imported') {
        ctx.addIssue({ code: 'custom', message: 'invalid-success-status', path: ['status'] });
      }
      if (resp.conflicts && resp.conflicts.length > 0) {
        ctx.addIssue({ code: 'custom', message: 'success-must-not-have-conflicts', path: ['conflicts'] });
      }
      if (resp.importedCount !== resp.importedTemplateIds.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'imported-count-id-mismatch',
          path: ['importedTemplateIds'],
        });
      }
      if (new Set(resp.importedTemplateIds).size !== resp.importedTemplateIds.length) {
        ctx.addIssue({
          code: 'custom',
          message: 'duplicate-imported-template-id',
          path: ['importedTemplateIds'],
        });
      }
      if (!resp.bundleFingerprint || !SHA256_HEX_PATTERN.test(resp.bundleFingerprint)) {
        ctx.addIssue({
          code: 'custom',
          message: 'missing-or-invalid-fingerprint',
          path: ['bundleFingerprint'],
        });
      }
      return;
    }

    if (resp.status === 'imported') {
      ctx.addIssue({ code: 'custom', message: 'invalid-failure-status', path: ['status'] });
    }
    if (resp.importedCount !== 0 || resp.skippedCount !== 0 || resp.importedTemplateIds.length !== 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'failure-must-not-report-writes',
        path: ['importedCount'],
      });
    }
  });
export type ImportTemplatesResponse = z.infer<typeof ImportTemplatesResponseSchema>;

export function validateImportTemplatesSuccessResponse(
  raw: unknown,
  expectedBundleFingerprint: string,
  decisions: ReadonlyArray<TemplateImportDecision>,
): ImportTemplatesResponse | null {
  const parsed = ImportTemplatesResponseSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.ok) {
    return null;
  }
  const resp = parsed.data;
  if (resp.bundleFingerprint !== expectedBundleFingerprint) {
    return null;
  }
  let expectedSkipped = 0;
  let expectedImported = 0;
  for (const decision of decisions) {
    if (decision.action === 'skip') expectedSkipped += 1;
    else expectedImported += 1;
  }
  if (
    resp.importedCount !== expectedImported ||
    resp.skippedCount !== expectedSkipped ||
    resp.importedCount + resp.skippedCount !== decisions.length ||
    resp.importedTemplateIds.length !== expectedImported
  ) {
    return null;
  }
  return resp;
}

export { TEMPLATE_SCHEMA_VERSION };
