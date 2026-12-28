import {
  findSingleVisibleCandidate,
  sanitizeSafeHttpLink,
  validateSelector,
} from './selectorEngine';
import { isNodeExcludedInLiveDom } from './visibility';

export const MAX_FIELDS = 25;
export const MAX_FIELD_NAME_CHARS = 80;
export const MAX_FIELD_VALUE_CHARS = 10_000;
export const MAX_TOTAL_EXTRACTED_CHARS = 100_000;

export type FieldExtractionType = 'visible-text' | 'link-url' | 'image-url';
export type FieldDataType = 'text' | 'number' | 'url';
export type NumberLocale = 'en' | 'tr';

export type FieldValueStatus =
  | 'ok'
  | 'missing'
  | 'ambiguous'
  | 'invalid-number'
  | 'invalid-url'
  | 'invalid-selector'
  | 'excluded-target'
  | 'limit-exceeded';

export interface FieldExtractionRequestItem {
  id: string;
  name: string;
  selector: string;
  selectionRefId?: string;
  extractionType: FieldExtractionType;
  dataType: FieldDataType;
  numberLocale?: NumberLocale;
  warnings?: string[];
}

export interface ExtractFieldsOptions {
  /** Resolves an ephemeral element reference captured by the picker to verify exact DOM identity. */
  resolveElementRef?: (selectionRefId: string) => Element | null;
  /**
   * When true (manual picker extraction), every field must supply a valid `selectionRefId`
   * resolving to a live element — selector-only fallback is forbidden.
   * When false (reusable template extraction), ephemeral refs are ignored.
   */
  requireElementIdentity?: boolean;
}

export interface ExtractedFieldResult {
  fieldId: string;
  name: string;
  extractionType: FieldExtractionType;
  dataType: FieldDataType;
  numberLocale?: NumberLocale;
  selector: string;
  status: FieldValueStatus;
  matchCount: number;
  value: string | number | null;
  rawValue: string | null;
  warnings: string[];
}

export interface StructuredExtractionResult {
  ok: boolean;
  status: 'extracted' | 'limit-exceeded' | 'error';
  pageTitle: string;
  sanitizedUrl: string | null;
  fields: ExtractedFieldResult[];
  totalChars: number;
  maxTotalChars: number;
  maxFieldChars: number;
  maxFields: number;
  warnings: string[];
  extractedAt: string;
  message?: string;
}

const EN_NUMBER_PATTERN = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/;
const TR_NUMBER_PATTERN = /^[+-]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/;
const EXPLICIT_HTTP_URL_PATTERN = /^https?:\/\//i;
const ANY_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:/i;

function normalizeCanonicalDecimal(rawStandard: string): string {
  const negative = rawStandard.startsWith('-');
  const unsigned = rawStandard.replace(/^[+-]/, '');
  const [intRaw = '0', fracRaw = ''] = unsigned.split('.');
  const intPart = intRaw.replace(/^0+(?=\d)/, '') || '0';
  const fracPart = fracRaw.replace(/0+$/, '');
  const isZero = intPart === '0' && fracPart === '';
  if (isZero) {
    return '0';
  }
  return `${negative ? '-' : ''}${intPart}${fracPart ? `.${fracPart}` : ''}`;
}

function numberToPlainDecimalString(value: number): string {
  const str = String(value);
  if (!/[eE]/.test(str)) {
    return normalizeCanonicalDecimal(str);
  }
  const negative = str.startsWith('-');
  const [mantissa = '0', expRaw = '0'] = str.replace(/^-/, '').split(/[eE]/);
  const exp = Number(expRaw);
  const [intPart = '0', fracPart = ''] = mantissa.split('.');
  const digits = intPart + fracPart;
  const pointPos = intPart.length + exp;
  let plain: string;
  if (pointPos <= 0) {
    plain = `0.${'0'.repeat(-pointPos)}${digits}`;
  } else if (pointPos >= digits.length) {
    plain = `${digits}${'0'.repeat(pointPos - digits.length)}`;
  } else {
    plain = `${digits.slice(0, pointPos)}.${digits.slice(pointPos)}`;
  }
  return normalizeCanonicalDecimal(`${negative ? '-' : ''}${plain}`);
}

function sanitizeAbsoluteHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!EXPLICIT_HTTP_URL_PATTERN.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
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

/**
 * Strictly parses a numeric string under an explicit EN or TR locale format.
 * Rejects currencies, units, unsafe integers, and precision-losing decimals.
 */
export function parseStrictNumber(
  raw: string,
  locale: NumberLocale,
): { ok: true; value: number } | { ok: false; reason?: 'precision-loss' } {
  const cleaned = raw.replace(/[\u00A0\u202F]/g, ' ').trim();
  if (!cleaned) {
    return { ok: false };
  }

  let normalized: string;
  if (locale === 'tr') {
    if (!TR_NUMBER_PATTERN.test(cleaned)) {
      return { ok: false };
    }
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else {
    if (!EN_NUMBER_PATTERN.test(cleaned)) {
      return { ok: false };
    }
    normalized = cleaned.replace(/,/g, '');
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    return { ok: false, reason: 'precision-loss' };
  }

  const canonical = normalizeCanonicalDecimal(normalized);
  const hasFraction = canonical.includes('.');
  if (!hasFraction && !Number.isSafeInteger(parsed)) {
    return { ok: false, reason: 'precision-loss' };
  }
  if (Math.abs(parsed) > Number.MAX_SAFE_INTEGER) {
    return { ok: false, reason: 'precision-loss' };
  }
  if (numberToPlainDecimalString(parsed) !== canonical) {
    return { ok: false, reason: 'precision-loss' };
  }

  return { ok: true, value: Object.is(parsed, -0) ? 0 : parsed };
}

function isBlockDisplay(el: Element, win: Window | null): boolean {
  if (
    el.tagName === 'P' ||
    el.tagName === 'DIV' ||
    el.tagName === 'LI' ||
    el.tagName === 'TR' ||
    el.tagName === 'H1' ||
    el.tagName === 'H2' ||
    el.tagName === 'H3' ||
    el.tagName === 'H4' ||
    el.tagName === 'H5' ||
    el.tagName === 'H6' ||
    el.tagName === 'BLOCKQUOTE' ||
    el.tagName === 'SECTION' ||
    el.tagName === 'ARTICLE'
  ) {
    return true;
  }
  if (win && typeof win.getComputedStyle === 'function') {
    const display = win.getComputedStyle(el).display;
    return display === 'block' || display === 'flex' || display === 'grid' || display === 'list-item';
  }
  return false;
}

/**
 * Extracts full visible text from a live DOM element without the 240-char preview cap.
 * Stops early once exceeding `maxChars` so callers receive an explicit limit error.
 */
function extractVisibleFullText(
  el: Element,
  win: Window | null,
  maxChars: number,
): { text: string; exceeded: boolean } {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const chunks: string[] = [];
  let length = 0;

  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.ELEMENT_NODE) {
      const elem = current as Element;
      if (!isNodeExcludedInLiveDom(elem, win)) {
        if (elem.tagName === 'BR') {
          chunks.push('\n');
          length += 1;
        } else if (isBlockDisplay(elem, win) && chunks.length > 0 && chunks[chunks.length - 1] !== '\n') {
          chunks.push('\n');
          length += 1;
        }
      }
    } else if (current.nodeType === Node.TEXT_NODE && !isNodeExcludedInLiveDom(current, win)) {
      const value = (current.textContent ?? '').replace(/[ \t\r\n]+/g, ' ');
      if (value.trim()) {
        const trimmedStart =
          chunks.length === 0 || chunks[chunks.length - 1] === '\n' || chunks[chunks.length - 1]!.endsWith(' ')
            ? value.trimStart()
            : value;
        if (trimmedStart) {
          chunks.push(trimmedStart);
          length += trimmedStart.length;
        }
      }
    }

    if (length > maxChars + 64) {
      return { text: '', exceeded: true };
    }
    current = walker.nextNode();
  }

  const normalized = chunks
    .join('')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();

  if (normalized.length > maxChars) {
    return { text: '', exceeded: true };
  }
  return { text: normalized, exceeded: false };
}

function collectPreservedWarnings(sourceWarnings: string[] | undefined, extra: string[]): string[] {
  const set = new Set<string>(extra);
  if (sourceWarnings) {
    for (const warning of sourceWarnings) {
      if (warning === 'fragile-selector') {
        set.add(warning);
      }
    }
  }
  return Array.from(set);
}

function extractFieldValue(
  field: FieldExtractionRequestItem,
  root: ParentNode,
  baseUrl: string,
  remainingChars: number,
  options?: ExtractFieldsOptions,
): { result: ExtractedFieldResult; consumedChars: number } {
  const localeMeta = field.dataType === 'number' ? field.numberLocale ?? 'en' : undefined;
  let expectedTarget: Element | null = null;

  if (options?.requireElementIdentity && !field.selectionRefId) {
    return {
      consumedChars: 0,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        numberLocale: localeMeta,
        selector: field.selector,
        status: 'missing',
        matchCount: 0,
        value: null,
        rawValue: null,
        warnings: collectPreservedWarnings(field.warnings, ['target-removed']),
      },
    };
  }

  if (field.selectionRefId && options?.requireElementIdentity !== false) {
    const resolved = options?.resolveElementRef?.(field.selectionRefId) ?? null;
    if (!resolved || !resolved.isConnected) {
      return {
        consumedChars: 0,
        result: {
          fieldId: field.id,
          name: field.name,
          extractionType: field.extractionType,
          dataType: field.dataType,
          numberLocale: localeMeta,
          selector: field.selector,
          status: 'missing',
          matchCount: 0,
          value: null,
          rawValue: null,
          warnings: collectPreservedWarnings(field.warnings, ['target-removed']),
        },
      };
    }
    const targetWin = resolved.ownerDocument.defaultView;
    if (isNodeExcludedInLiveDom(resolved, targetWin)) {
      return {
        consumedChars: 0,
        result: {
          fieldId: field.id,
          name: field.name,
          extractionType: field.extractionType,
          dataType: field.dataType,
          numberLocale: localeMeta,
          selector: field.selector,
          status: 'excluded-target',
          matchCount: 1,
          value: null,
          rawValue: null,
          warnings: collectPreservedWarnings(field.warnings, ['target-hidden']),
        },
      };
    }
    expectedTarget = resolved;
  }

  const check = validateSelector(field.selector, root, expectedTarget);
  const baseWarnings = collectPreservedWarnings(field.warnings, check.warnings);

  if (check.status === 'invalid') {
    return {
      consumedChars: 0,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        numberLocale: localeMeta,
        selector: field.selector,
        status: 'invalid-selector',
        matchCount: 0,
        value: null,
        rawValue: null,
        warnings: baseWarnings,
      },
    };
  }

  if (check.status === 'missing') {
    const replaced = check.warnings.includes('target-mismatch');
    return {
      consumedChars: 0,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        numberLocale: localeMeta,
        selector: field.selector,
        status: 'missing',
        matchCount: check.matchCount,
        value: null,
        rawValue: null,
        warnings: collectPreservedWarnings(field.warnings, [
          replaced ? 'target-replaced' : 'missing-match',
        ]),
      },
    };
  }

  if (check.status === 'ambiguous') {
    return {
      consumedChars: 0,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        numberLocale: localeMeta,
        selector: field.selector,
        status: 'ambiguous',
        matchCount: check.matchCount,
        value: null,
        rawValue: null,
        warnings: collectPreservedWarnings(field.warnings, ['multiple-matches']),
      },
    };
  }

  const matched = expectedTarget ?? root.querySelector(check.selector);
  return extractSingleElementField(field, matched, baseUrl, remainingChars);
}

/**
 * Extracts and validates a typed field value directly from an already-resolved live DOM element.
 * Reused by list row extraction (including controlled `:self` root extraction) to avoid drift.
 */
export function extractSingleElementField(
  field: FieldExtractionRequestItem,
  matched: Element | null,
  baseUrl: string,
  remainingChars: number,
): { result: ExtractedFieldResult; consumedChars: number } {
  const localeMeta = field.dataType === 'number' ? field.numberLocale ?? 'en' : undefined;
  const win = matched?.ownerDocument.defaultView ?? null;
  if (!matched || isNodeExcludedInLiveDom(matched, win)) {
    return {
      consumedChars: 0,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        numberLocale: localeMeta,
        selector: field.selector,
        status: 'excluded-target',
        matchCount: 1,
        value: null,
        rawValue: null,
        warnings: collectPreservedWarnings(field.warnings, ['excluded-target']),
      },
    };
  }

  const perFieldCap = MAX_FIELD_VALUE_CHARS;
  let rawText: string | null = null;
  const warnings: string[] = [];

  if (field.extractionType === 'visible-text') {
    const extracted = extractVisibleFullText(matched, win, perFieldCap);
    if (extracted.exceeded) {
      return {
        consumedChars: 0,
        result: {
          fieldId: field.id,
          name: field.name,
          extractionType: field.extractionType,
          dataType: field.dataType,
          numberLocale: localeMeta,
          selector: field.selector,
          status: 'limit-exceeded',
          matchCount: 1,
          value: null,
          rawValue: null,
          warnings: collectPreservedWarnings(field.warnings, ['value-too-large']),
        },
      };
    }
    rawText = extracted.text || null;
  } else {
    const isLink = field.extractionType === 'link-url';
    const candidate = findSingleVisibleCandidate(
      matched,
      isLink ? 'a[href]' : 'img[src]',
      isLink ? 'href' : 'src',
      win,
    );
    if (candidate.multiple) {
      return {
        consumedChars: 0,
        result: {
          fieldId: field.id,
          name: field.name,
          extractionType: field.extractionType,
          dataType: field.dataType,
          numberLocale: localeMeta,
          selector: field.selector,
          status: 'ambiguous',
          matchCount: 1,
          value: null,
          rawValue: null,
          warnings: collectPreservedWarnings(field.warnings, [
            isLink ? 'multiple-links-skipped' : 'multiple-images-skipped',
          ]),
        },
      };
    }
    if (candidate.raw) {
      // Never echo raw unsafe URL schemes (e.g. javascript:, data:) into preview results.
      const safe = sanitizeSafeHttpLink(candidate.raw, baseUrl);
      if (!safe) {
        return {
          consumedChars: 0,
          result: {
            fieldId: field.id,
            name: field.name,
            extractionType: field.extractionType,
            dataType: field.dataType,
            numberLocale: localeMeta,
            selector: field.selector,
            status: 'invalid-url',
            matchCount: 1,
            value: null,
            rawValue: null,
            warnings: collectPreservedWarnings(field.warnings, [
              isLink ? 'unsafe-link-skipped' : 'unsafe-image-skipped',
            ]),
          },
        };
      }
      rawText = safe;
    }
  }

  if (rawText === null || rawText.length === 0) {
    return {
      consumedChars: 0,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        numberLocale: localeMeta,
        selector: field.selector,
        status: 'missing',
        matchCount: 1,
        value: null,
        rawValue: null,
        warnings: collectPreservedWarnings(field.warnings, ['missing-value']),
      },
    };
  }

  if (rawText.length > perFieldCap) {
    return {
      consumedChars: 0,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        numberLocale: localeMeta,
        selector: field.selector,
        status: 'limit-exceeded',
        matchCount: 1,
        value: null,
        rawValue: null,
        warnings: collectPreservedWarnings(field.warnings, ['value-too-large']),
      },
    };
  }

  if (rawText.length > remainingChars) {
    return {
      consumedChars: 0,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        numberLocale: localeMeta,
        selector: field.selector,
        status: 'limit-exceeded',
        matchCount: 1,
        value: null,
        rawValue: null,
        warnings: collectPreservedWarnings(field.warnings, ['total-size-limit-exceeded']),
      },
    };
  }

  if (field.dataType === 'number') {
    const numLocale = field.numberLocale ?? 'en';
    const parsed = parseStrictNumber(rawText, numLocale);
    if (!parsed.ok) {
      const numWarnings =
        parsed.reason === 'precision-loss'
          ? ['invalid-number', 'number-precision-loss']
          : ['invalid-number'];
      return {
        consumedChars: rawText.length,
        result: {
          fieldId: field.id,
          name: field.name,
          extractionType: field.extractionType,
          dataType: field.dataType,
          numberLocale: numLocale,
          selector: field.selector,
          status: 'invalid-number',
          matchCount: 1,
          value: null,
          rawValue: rawText,
          warnings: collectPreservedWarnings(field.warnings, numWarnings),
        },
      };
    }
    return {
      consumedChars: rawText.length,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        numberLocale: numLocale,
        selector: field.selector,
        status: 'ok',
        matchCount: 1,
        value: parsed.value,
        rawValue: null,
        warnings: collectPreservedWarnings(field.warnings, warnings),
      },
    };
  }

  if (field.dataType === 'url') {
    // visible-text -> URL accepts only explicit HTTP/HTTPS addresses (never resolves plain text
    // as a relative URL). Real href/src attributes are already resolved via sanitizeSafeHttpLink.
    const safeUrl =
      field.extractionType === 'visible-text'
        ? sanitizeAbsoluteHttpUrl(rawText)
        : sanitizeSafeHttpLink(rawText, baseUrl);
    if (!safeUrl) {
      const unsafe = hasUnsafeUrlScheme(rawText);
      const returnedRaw = unsafe ? null : rawText;
      return {
        consumedChars: returnedRaw ? returnedRaw.length : 0,
        result: {
          fieldId: field.id,
          name: field.name,
          extractionType: field.extractionType,
          dataType: field.dataType,
          selector: field.selector,
          status: 'invalid-url',
          matchCount: 1,
          value: null,
          rawValue: returnedRaw,
          warnings: collectPreservedWarnings(field.warnings, [
            unsafe ? 'unsafe-link-skipped' : 'invalid-url',
          ]),
        },
      };
    }
    if (safeUrl.length > perFieldCap) {
      return {
        consumedChars: 0,
        result: {
          fieldId: field.id,
          name: field.name,
          extractionType: field.extractionType,
          dataType: field.dataType,
          selector: field.selector,
          status: 'limit-exceeded',
          matchCount: 1,
          value: null,
          rawValue: null,
          warnings: collectPreservedWarnings(field.warnings, ['value-too-large']),
        },
      };
    }
    if (safeUrl.length > remainingChars) {
      return {
        consumedChars: 0,
        result: {
          fieldId: field.id,
          name: field.name,
          extractionType: field.extractionType,
          dataType: field.dataType,
          selector: field.selector,
          status: 'limit-exceeded',
          matchCount: 1,
          value: null,
          rawValue: null,
          warnings: collectPreservedWarnings(field.warnings, ['total-size-limit-exceeded']),
        },
      };
    }
    return {
      consumedChars: safeUrl.length,
      result: {
        fieldId: field.id,
        name: field.name,
        extractionType: field.extractionType,
        dataType: field.dataType,
        selector: field.selector,
        status: 'ok',
        matchCount: 1,
        value: safeUrl,
        rawValue: null,
        warnings: collectPreservedWarnings(field.warnings, warnings),
      },
    };
  }

  return {
    consumedChars: rawText.length,
    result: {
      fieldId: field.id,
      name: field.name,
      extractionType: field.extractionType,
      dataType: field.dataType,
      selector: field.selector,
      status: 'ok',
      matchCount: 1,
      value: rawText,
      rawValue: null,
      warnings: collectPreservedWarnings(field.warnings, warnings),
    },
  };
}

/**
 * Extracts multiple user-defined fields independently from a live DOM root.
 * Preserves valid field values when individual fields are missing, ambiguous, or invalid.
 */
export function extractAllFields(
  fields: FieldExtractionRequestItem[],
  root: ParentNode,
  baseUrl: string,
  pageTitle = '',
  options?: ExtractFieldsOptions,
): StructuredExtractionResult {
  const sanitizedUrl = sanitizeSafeHttpLink(baseUrl, baseUrl);
  const extractedAt = new Date().toISOString();

  if (fields.length > MAX_FIELDS) {
    return {
      ok: false,
      status: 'limit-exceeded',
      pageTitle,
      sanitizedUrl,
      fields: [],
      totalChars: 0,
      maxTotalChars: MAX_TOTAL_EXTRACTED_CHARS,
      maxFieldChars: MAX_FIELD_VALUE_CHARS,
      maxFields: MAX_FIELDS,
      warnings: ['too-many-fields'],
      extractedAt,
      message: 'too-many-fields',
    };
  }

  const results: ExtractedFieldResult[] = [];
  const overallWarnings = new Set<string>();
  let totalChars = 0;

  for (const field of fields) {
    const remaining = Math.max(0, MAX_TOTAL_EXTRACTED_CHARS - totalChars);
    const { result, consumedChars } = extractFieldValue(field, root, baseUrl, remaining, options);
    totalChars += consumedChars;
    results.push(result);
    if (result.warnings.includes('total-size-limit-exceeded')) {
      overallWarnings.add('total-size-limit-exceeded');
    }
  }

  return {
    ok: true,
    status: 'extracted',
    pageTitle,
    sanitizedUrl,
    fields: results,
    totalChars,
    maxTotalChars: MAX_TOTAL_EXTRACTED_CHARS,
    maxFieldChars: MAX_FIELD_VALUE_CHARS,
    maxFields: MAX_FIELDS,
    warnings: Array.from(overallWarnings),
    extractedAt,
  };
}
