import { isNodeExcludedInLiveDom } from './visibility';

export const MAX_SELECTOR_LENGTH = 512;
export const MAX_SELECTOR_DEPTH = 6;
export const MAX_PREVIEW_TEXT_CHARS = 240;

export type SelectorStrategy =
  | 'id'
  | 'attribute'
  | 'class'
  | 'parent-relative'
  | 'nth-of-type';

export type SelectorStatus = 'unique' | 'ambiguous' | 'missing' | 'invalid';

export interface SelectorValidationResult {
  selector: string;
  status: SelectorStatus;
  matchCount: number;
  matchesTarget: boolean;
  warnings: string[];
}

export interface GeneratedSelectorResult extends SelectorValidationResult {
  strategy: SelectorStrategy;
}

export interface ElementPreviewData {
  tagName: string;
  textPreview: string;
  linkUrl: string | null;
  imageUrl: string | null;
  warnings: string[];
}

const SAFE_SEMANTIC_ATTRS = [
  'data-testid',
  'data-test',
  'itemprop',
  'name',
  'role',
  'aria-label',
] as const;

const DYNAMIC_CLASS_PATTERNS = [
  /^css-[a-z0-9]{4,}$/i,
  /^sc-[a-z0-9]+/i,
  /^emotion-[a-z0-9]+/i,
  /^jss\d+$/i,
  /^Mui[A-Z][a-zA-Z]*-\d+/,
  /^_[a-z0-9]{6,}$/i,
  /__[a-zA-Z0-9]{5,}$/,
  /^[a-z]{1,3}-[a-f0-9]{6,}$/i,
  /^svelte-[a-z0-9]+$/i,
  /^ng-tns-/i,
];

const SUSPICIOUS_VALUE_PATTERNS = [
  /https?:\/\//i,
  /[?&](token|key|auth|session|sig|code|secret|email|user)=/i,
  /[^\s@]+@[^\s@]+\.[^\s@]+/,
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  /^[A-Za-z0-9_-]{24,}$/,
  /\b(bearer|jwt|token|secret|password|session)\b/i,
  /\d{6,}/,
];

const DYNAMIC_ID_PATTERNS = [
  /^\d+$/,
  /^:r[a-z0-9]+:$/i,
  /^radix-/i,
  /^ember\d+$/i,
  /^react-/i,
  /[0-9a-f]{8}-[0-9a-f]{4}/i,
  /_[0-9a-f]{6,}$/i,
  /\d{5,}/,
];

export function escapeCssIdent(value: string): string {
  if (typeof globalThis.CSS?.escape === 'function') {
    return globalThis.CSS.escape(value);
  }
  // Minimal standards-aligned fallback for environments without CSS.escape.
  return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

export function escapeCssAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ');
}

export function isSuspiciousValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) {
    return true;
  }
  return SUSPICIOUS_VALUE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

const ALLOWED_PERSISTED_ATTRS = new Set<string>(SAFE_SEMANTIC_ATTRS);
const EXCLUDED_PERSISTED_TAGS = new Set<string>([
  'input',
  'textarea',
  'select',
  'option',
  'script',
  'style',
  'noscript',
  'template',
  'iframe',
  'frame',
  'object',
  'embed',
]);
const MAX_PERSISTED_SELECTOR_PARTS = 12;

function isIdentChar(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) {
    return false;
  }
  return /[a-zA-Z0-9_-]/.test(ch) || cp >= 0x80;
}

function isIdentStartChar(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) {
    return false;
  }
  return /[a-zA-Z_]/.test(ch) || cp >= 0x80;
}

/**
 * Consumes a single CSS escape sequence starting at `start` (where `input[start] === '\\'`),
 * following CSS Syntax Level 3 hex escape rules (1-6 hex digits + optional single trailing whitespace).
 */
function consumeCssEscape(input: string, start: number): number | null {
  if (start + 1 >= input.length) {
    return null;
  }
  const next = input[start + 1]!;
  if (next === '\n' || next === '\r' || next === '\f') {
    return null;
  }
  if (/[0-9a-fA-F]/.test(next)) {
    let j = start + 1;
    while (j < input.length && j < start + 7 && /[0-9a-fA-F]/.test(input[j]!)) {
      j += 1;
    }
    if (j < input.length && /[ \t\r\n\f]/.test(input[j]!)) {
      j += 1;
    }
    return j;
  }
  return start + 2;
}

function decodeCssEscapes(raw: string): string {
  // Decode CSS hex escapes (\HH or \HHHHHH + optional single trailing whitespace) and single-char escapes.
  return raw
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\r\n\f]?/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) {
        return '\uFFFD';
      }
      return String.fromCodePoint(code);
    })
    .replace(/\\(.)/g, '$1');
}

function hasValidIdentStart(input: string, start: number): boolean {
  const first = input[start];
  if (!first) {
    return false;
  }
  if (first === '\\') {
    return consumeCssEscape(input, start) !== null;
  }
  if (isIdentStartChar(first)) {
    return true;
  }
  if (first === '-') {
    const second = input[start + 1];
    if (!second) {
      return false;
    }
    if (second === '\\') {
      return consumeCssEscape(input, start + 1) !== null;
    }
    return isIdentStartChar(second) || second === '-';
  }
  return false;
}

function readCssIdent(input: string, start: number): { value: string; next: number } | null {
  if (!hasValidIdentStart(input, start)) {
    return null;
  }
  let i = start;
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '\\') {
      const afterEscape = consumeCssEscape(input, i);
      if (afterEscape === null) {
        return null;
      }
      i = afterEscape;
      continue;
    }
    if (isIdentChar(ch)) {
      i += 1;
      continue;
    }
    break;
  }
  if (i === start) {
    return null;
  }
  return { value: input.slice(start, i), next: i };
}

function parsePersistedCompoundSelector(part: string): boolean {
  if (!part) {
    return false;
  }
  let i = 0;
  let hasSimple = false;

  // Optional leading tag name
  if (/[a-zA-Z]/.test(part[i]!)) {
    let j = i;
    while (j < part.length && /[a-zA-Z0-9-]/.test(part[j]!)) {
      j += 1;
    }
    const tag = part.slice(i, j).toLowerCase();
    if (EXCLUDED_PERSISTED_TAGS.has(tag)) {
      return false;
    }
    hasSimple = true;
    i = j;
  }

  while (i < part.length) {
    const ch = part[i]!;
    if (ch === '#') {
      const ident = readCssIdent(part, i + 1);
      if (!ident) {
        return false;
      }
      const decoded = decodeCssEscapes(ident.value);
      if (!isStableId(decoded)) {
        return false;
      }
      hasSimple = true;
      i = ident.next;
    } else if (ch === '.') {
      const ident = readCssIdent(part, i + 1);
      if (!ident) {
        return false;
      }
      const decoded = decodeCssEscapes(ident.value);
      if (!isStableClass(decoded)) {
        return false;
      }
      hasSimple = true;
      i = ident.next;
    } else if (ch === '[') {
      // Strictly allow only [allowedAttr="double-quoted-safe-value"]
      const attrMatch = part
        .slice(i)
        .match(/^\[([a-zA-Z-]+)="((?:\\.|[^"\\])*)"\]/);
      if (!attrMatch) {
        return false;
      }
      const attrName = attrMatch[1]!.toLowerCase();
      if (!ALLOWED_PERSISTED_ATTRS.has(attrName)) {
        return false;
      }
      const decodedVal = decodeCssEscapes(attrMatch[2]!);
      if (isSuspiciousValue(decodedVal)) {
        return false;
      }
      hasSimple = true;
      i += attrMatch[0].length;
    } else if (ch === ':') {
      const nthMatch = part.slice(i).match(/^:nth-of-type\(([1-9]\d{0,3})\)/);
      if (!nthMatch) {
        return false;
      }
      hasSimple = true;
      i += nthMatch[0].length;
    } else {
      return false;
    }
  }

  return hasSimple;
}

function splitPersistedSelectorParts(selector: string): string[] | null {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  let inBrackets = false;
  let lastWasChild = false;

  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
    if (ch === '\\') {
      const afterEscape = consumeCssEscape(selector, i);
      if (afterEscape === null) {
        return null;
      }
      current += selector.slice(i, afterEscape);
      lastWasChild = false;
      i = afterEscape - 1;
      continue;
    }
    if (inQuotes) {
      current += ch;
      if (ch === '"') {
        inQuotes = false;
      }
      continue;
    }
    if (inBrackets) {
      current += ch;
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ']') {
        inBrackets = false;
      }
      continue;
    }
    if (ch === '[') {
      inBrackets = true;
      lastWasChild = false;
      current += ch;
      continue;
    }
    if (ch === ']' || ch === '"' || ch === "'" || ch === ',' || ch === ';' || ch === '{' || ch === '}') {
      return null;
    }
    if (ch === '>') {
      if (current.trim().length > 0) {
        parts.push(current.trim());
        current = '';
      }
      if (parts.length === 0 || lastWasChild) {
        return null;
      }
      lastWasChild = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.trim().length > 0) {
        parts.push(current.trim());
        current = '';
      }
      continue;
    }
    lastWasChild = false;
    current += ch;
  }

  if (inQuotes || inBrackets || lastWasChild) {
    return null;
  }
  if (current.trim().length > 0) {
    parts.push(current.trim());
  }
  return parts.length > 0 && parts.length <= MAX_PERSISTED_SELECTOR_PARTS ? parts : null;
}

/**
 * Validates that a CSS selector conforms strictly to the safe subset produced by
 * DataHarbor's selector engine (tag, stable #id, stable .class, double-quoted allowed
 * semantic attributes, :nth-of-type(N), and descendant / `>` combinators).
 */
export function isValidPersistedSelector(selector: string): boolean {
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > MAX_SELECTOR_LENGTH || /[\r\n\0]/.test(trimmed)) {
    return false;
  }
  if (
    /https?:\/\//i.test(trimmed) ||
    /javascript:|data:|vbscript:/i.test(trimmed) ||
    /[?&](token|key|auth|session|sig|code|secret|email|user)=/i.test(trimmed) ||
    /[^\s@"'[\]]+@[^\s@"'[\]]+\.[^\s@"'[\]]+/.test(trimmed) ||
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(trimmed) ||
    /\b(bearer|jwt|token|secret|password|session)\b/i.test(trimmed)
  ) {
    return false;
  }
  const parts = splitPersistedSelectorParts(trimmed);
  if (!parts) {
    return false;
  }
  return parts.every(parsePersistedCompoundSelector);
}

/**
 * Checks whether a persisted CSS selector is invalid or may contain sensitive/dynamic values.
 */
export function isSuspiciousSelector(selector: string): boolean {
  return !isValidPersistedSelector(selector);
}

/**
 * Classifies a valid persisted CSS selector into the engine's strategy taxonomy.
 */
export function classifySelectorStrategy(selector: string): SelectorStrategy {
  const trimmed = selector.trim();
  const parts = splitPersistedSelectorParts(trimmed);
  if (!parts || parts.length === 0) {
    return 'nth-of-type';
  }
  if (trimmed.includes(':nth-of-type(')) {
    return 'nth-of-type';
  }
  if (parts.length > 1) {
    return 'parent-relative';
  }
  const single = parts[0]!;
  if (single.includes('#')) {
    return 'id';
  }
  if (single.includes('[')) {
    return 'attribute';
  }
  if (single.includes('.')) {
    return 'class';
  }
  return 'parent-relative';
}

/**
 * Returns true when a persisted CSS selector relies on structural position,
 * deep chains, or bare tag matching that is likely to break on layout changes.
 */
export function isFragilePersistedSelector(selector: string): boolean {
  const trimmed = selector.trim();
  const parts = splitPersistedSelectorParts(trimmed);
  if (!parts || parts.length === 0) {
    return true;
  }
  if (trimmed.includes(':nth-of-type(') || parts.length >= 3) {
    return true;
  }
  const leaf = parts[parts.length - 1]!;
  return /^[a-z][a-z0-9-]*$/i.test(leaf);
}

function isStableId(id: string): boolean {
  const trimmed = id.trim();
  if (!trimmed || trimmed.length > 48) {
    return false;
  }
  if (isSuspiciousValue(trimmed)) {
    return false;
  }
  return !DYNAMIC_ID_PATTERNS.some((pattern) => pattern.test(trimmed));
}

const LIST_DYNAMIC_CLASS_PATTERNS = [
  /^(css|sc|jsx|tw|chakra|Mui|radix|ng|svelte|astro)-/i,
  /_[0-9a-f]{6,}$/i,
  /^(?=.*\d)(?=.*[a-z])[a-z0-9]{8,}$/i,
  /^\d+$/,
  /[0-9]{5,}/,
];

function isStableClass(cls: string): boolean {
  const trimmed = cls.trim();
  if (!trimmed || trimmed.length > 40) {
    return false;
  }
  if (trimmed.includes('[') || trimmed.includes(']')) {
    return false;
  }
  if (DYNAMIC_CLASS_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    return false;
  }
  return !isSuspiciousValue(trimmed);
}

/**
 * Shared stability check for list detection, relative selectors, and structural signatures.
 * Preserves ordinary semantic snake_case and word classes (e.g. `price_color`, `availability`)
 * while rejecting framework-generated prefixes, hex-hash suffixes, mixed alphanumeric hashes,
 * pure digits, long digit runs, and suspicious values.
 */
export function isStableListClass(cls: string): boolean {
  const trimmed = cls.trim();
  if (!trimmed || trimmed !== cls || !isStableClass(trimmed)) {
    return false;
  }
  return !LIST_DYNAMIC_CLASS_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function getSafeAttributeCandidates(el: Element): string[] {
  const candidates: string[] = [];
  for (const attrName of SAFE_SEMANTIC_ATTRS) {
    const raw = el.getAttribute(attrName);
    if (!raw) {
      continue;
    }
    const trimmed = raw.trim();
    if (isSuspiciousValue(trimmed)) {
      continue;
    }
    const selector = `${el.tagName.toLowerCase()}[${attrName}="${escapeCssAttrValue(trimmed)}"]`;
    candidates.push(selector);
  }
  return candidates;
}

function getStableClassCandidates(el: Element): string[] {
  const tag = el.tagName.toLowerCase();
  const stableClasses = Array.from(el.classList).filter(isStableClass).sort();
  if (stableClasses.length === 0) {
    return [];
  }
  const results: string[] = [];
  for (const cls of stableClasses.slice(0, 4)) {
    results.push(`${tag}.${escapeCssIdent(cls)}`);
  }
  if (stableClasses.length >= 2) {
    results.push(`${tag}.${escapeCssIdent(stableClasses[0]!)}.${escapeCssIdent(stableClasses[1]!)}`);
  }
  return results;
}

function getNthOfTypeSegment(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement;
  if (!parent) {
    return tag;
  }
  const sameTagSiblings = Array.from(parent.children).filter((child) => child.tagName === el.tagName);
  if (sameTagSiblings.length <= 1) {
    return tag;
  }
  const index = sameTagSiblings.indexOf(el) + 1;
  return `${tag}:nth-of-type(${index})`;
}

function isWithinRoot(el: Element, root: ParentNode): boolean {
  if (el === (root as unknown)) {
    return false;
  }
  return root.contains(el);
}

function getDirectAnchorSegment(el: Element): string | null {
  if (el.id && isStableId(el.id)) {
    return `#${escapeCssIdent(el.id)}`;
  }
  const attrCandidate = getSafeAttributeCandidates(el)[0];
  if (attrCandidate) {
    return attrCandidate;
  }
  const classCandidate = getStableClassCandidates(el)[0];
  if (classCandidate) {
    return classCandidate;
  }
  return null;
}

export function validateSelector(
  selector: string,
  root: ParentNode,
  expectedTarget?: Element | null,
): SelectorValidationResult {
  const trimmed = selector.trim();
  if (!trimmed) {
    return {
      selector: '',
      status: 'invalid',
      matchCount: 0,
      matchesTarget: false,
      warnings: ['empty-selector'],
    };
  }
  if (trimmed.length > MAX_SELECTOR_LENGTH) {
    return {
      selector: trimmed.slice(0, MAX_SELECTOR_LENGTH),
      status: 'invalid',
      matchCount: 0,
      matchesTarget: false,
      warnings: ['selector-too-long'],
    };
  }

  let nodes: NodeListOf<Element>;
  try {
    nodes = root.querySelectorAll(trimmed);
  } catch {
    return {
      selector: trimmed,
      status: 'invalid',
      matchCount: 0,
      matchesTarget: false,
      warnings: ['invalid-selector-syntax'],
    };
  }

  const count = nodes.length;
  const matchesTarget = expectedTarget ? count === 1 && nodes[0] === expectedTarget : count === 1;

  if (count === 0) {
    return {
      selector: trimmed,
      status: 'missing',
      matchCount: 0,
      matchesTarget: false,
      warnings: ['no-match'],
    };
  }
  if (count > 1) {
    return {
      selector: trimmed,
      status: 'ambiguous',
      matchCount: count,
      matchesTarget: false,
      warnings: ['multiple-matches'],
    };
  }
  if (expectedTarget && nodes[0] !== expectedTarget) {
    return {
      selector: trimmed,
      status: 'missing',
      matchCount: 1,
      matchesTarget: false,
      warnings: ['target-mismatch'],
    };
  }
  return {
    selector: trimmed,
    status: 'unique',
    matchCount: 1,
    matchesTarget,
    warnings: [],
  };
}

function buildStructuralPath(target: Element, root: ParentNode): { selector: string; fragile: boolean } {
  const segments: string[] = [];
  let current: Element | null = target;
  let depth = 0;

  while (current && depth < MAX_SELECTOR_DEPTH) {
    if (!isWithinRoot(current, root)) {
      break;
    }

    const segment = getNthOfTypeSegment(current);
    segments.unshift(segment);

    const candidate = segments.join(' > ');
    if (candidate.length <= MAX_SELECTOR_LENGTH) {
      const check = validateSelector(candidate, root, target);
      if (check.status === 'unique') {
        return { selector: candidate, fragile: candidate.includes(':nth-of-type(') || segments.length >= 3 };
      }
    }

    // Stop before leaving the container root boundary.
    const parent: Element | null = current.parentElement;
    if (!parent || !isWithinRoot(parent, root)) {
      break;
    }
    current = parent;
    depth += 1;
  }

  return { selector: segments.join(' > '), fragile: true };
}

/**
 * Generates a deterministic, site-agnostic CSS selector scoped strictly inside `root`.
 * Every candidate is verified against the live DOM; never falls back to silent first-match.
 */
export function generateAndVerifySelector(
  target: Element,
  root: ParentNode = target.ownerDocument,
): GeneratedSelectorResult {
  if (!isWithinRoot(target, root)) {
    return {
      selector: '',
      status: 'invalid',
      strategy: 'nth-of-type',
      matchCount: 0,
      matchesTarget: false,
      warnings: ['outside-root'],
    };
  }

  // 1. Stable ID
  if (target.id && isStableId(target.id)) {
    const idSelector = `#${escapeCssIdent(target.id)}`;
    const check = validateSelector(idSelector, root, target);
    if (check.status === 'unique') {
      return { ...check, strategy: 'id' };
    }
  }

  // 2. Safe semantic attributes
  for (const attrSelector of getSafeAttributeCandidates(target)) {
    const check = validateSelector(attrSelector, root, target);
    if (check.status === 'unique') {
      return { ...check, strategy: 'attribute' };
    }
  }

  // 3. Stable classes
  for (const classSelector of getStableClassCandidates(target)) {
    const check = validateSelector(classSelector, root, target);
    if (check.status === 'unique') {
      return { ...check, strategy: 'class' };
    }
  }

  // 4. Parent-relative anchored selectors (bounded depth, never escapes root)
  const targetParts = [
    ...getSafeAttributeCandidates(target),
    ...getStableClassCandidates(target),
    getNthOfTypeSegment(target),
  ];

  let ancestor: Element | null = target.parentElement;
  let depth = 0;
  while (ancestor && isWithinRoot(ancestor, root) && depth < MAX_SELECTOR_DEPTH) {
    const anchor = getDirectAnchorSegment(ancestor);
    if (anchor) {
      for (const leaf of targetParts) {
        const candidate = `${anchor} ${leaf}`;
        if (candidate.length > MAX_SELECTOR_LENGTH) {
          continue;
        }
        const check = validateSelector(candidate, root, target);
        if (check.status === 'unique') {
          const isStructuralLeaf =
            leaf.includes(':nth-of-type(') || /^[a-z][a-z0-9-]*$/i.test(leaf);
          const warnings = isStructuralLeaf ? ['fragile-selector'] : [];
          return { ...check, strategy: 'parent-relative', warnings };
        }
      }
    }
    ancestor = ancestor.parentElement;
    depth += 1;
  }

  // 5. Bounded structural fallback
  const structural = buildStructuralPath(target, root);
  const check = validateSelector(structural.selector, root, target);
  const warnings = [...check.warnings];
  if (structural.fragile && !warnings.includes('fragile-selector')) {
    warnings.push('fragile-selector');
  }
  return {
    ...check,
    strategy: 'nth-of-type',
    warnings,
  };
}

export function sanitizeSafeHttpLink(raw: string | null, baseUrl: string): string | null {
  if (!raw) {
    return null;
  }
  try {
    const resolved = new URL(raw, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    resolved.username = '';
    resolved.password = '';
    resolved.search = '';
    resolved.hash = '';
    return resolved.toString();
  } catch {
    return null;
  }
}

export function findSingleVisibleCandidate(
  root: Element,
  selector: 'a[href]' | 'img[src]',
  attrName: 'href' | 'src',
  win: Window | null,
): { raw: string | null; multiple: boolean } {
  const selfMatch = root.matches(selector) ? [root] : [];
  const descendants = Array.from(root.querySelectorAll(selector));
  const candidates = [...selfMatch, ...descendants].filter(
    (el) => !isNodeExcludedInLiveDom(el, win) && Boolean(el.getAttribute(attrName)),
  );
  if (candidates.length === 0) {
    return { raw: null, multiple: false };
  }
  if (candidates.length > 1) {
    // Never silently pick the first URL when multiple visible candidates exist.
    return { raw: null, multiple: true };
  }
  return { raw: candidates[0]!.getAttribute(attrName), multiple: false };
}

function extractVisibleTextPreview(el: Element, win: Window | null): string {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  let length = 0;

  let current = walker.nextNode();
  while (current && length < MAX_PREVIEW_TEXT_CHARS + 32) {
    if (!isNodeExcludedInLiveDom(current, win)) {
      const value = (current.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (value) {
        parts.push(value);
        length += value.length + 1;
      }
    }
    current = walker.nextNode();
  }

  const joined = parts.join(' ').trim();
  if (joined.length > MAX_PREVIEW_TEXT_CHARS) {
    return `${joined.slice(0, MAX_PREVIEW_TEXT_CHARS).trimEnd()}…`;
  }
  return joined;
}

export function extractElementPreview(target: Element, baseUrl: string): ElementPreviewData {
  const win = target.ownerDocument.defaultView;
  const tagName = target.tagName.toLowerCase();
  const warnings: string[] = [];

  const textPreview = extractVisibleTextPreview(target, win);
  const linkCandidate = findSingleVisibleCandidate(target, 'a[href]', 'href', win);
  const imageCandidate = findSingleVisibleCandidate(target, 'img[src]', 'src', win);

  const linkUrl = sanitizeSafeHttpLink(linkCandidate.raw, baseUrl);
  const imageUrl = sanitizeSafeHttpLink(imageCandidate.raw, baseUrl);

  if (linkCandidate.multiple) {
    warnings.push('multiple-links-skipped');
  } else if (linkCandidate.raw && !linkUrl) {
    warnings.push('unsafe-link-skipped');
  }

  if (imageCandidate.multiple) {
    warnings.push('multiple-images-skipped');
  } else if (imageCandidate.raw && !imageUrl) {
    warnings.push('unsafe-image-skipped');
  }

  return {
    tagName,
    textPreview,
    linkUrl,
    imageUrl,
    warnings,
  };
}
