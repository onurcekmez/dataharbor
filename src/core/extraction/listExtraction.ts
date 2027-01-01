import {
  MAX_FIELDS,
  MAX_FIELD_VALUE_CHARS,
  MAX_TOTAL_EXTRACTED_CHARS,
  extractSingleElementField,
  type FieldDataType,
  type FieldExtractionType,
  type FieldValueStatus,
  type NumberLocale,
} from './fieldExtraction';
import {
  extractElementPreview,
  isStableListClass,
  isValidPersistedSelector,
} from './selectorEngine';
import { isNodeExcludedInLiveDom } from './visibility';
import {
  MAX_LIST_CANDIDATES,
  MAX_LIST_PREVIEW_CHARS,
  isSafeSigAttrValue,
  isSafeSigClassToken,
  parseStructuralSignatureTokens,
} from './listDetection';

export const SELF_RELATIVE_SELECTOR = ':self';

const MAX_RELATIVE_DEPTH = 6;
const MAX_RELATIVE_SELECTOR_LENGTH = 256;
const MAX_POSITIONAL_CHECKS = 10;
const MAX_POSITIONAL_CHILDREN = 48;
const MAX_CHILD_PATTERN_LENGTH = 512;
const SAFE_SEMANTIC_ATTRS = [
  'data-testid',
  'data-test',
  'data-qa',
  'itemprop',
  'role',
  'name',
  'aria-label',
] as const;

export type ListRelativeSelectorStrategy =
  | 'self'
  | 'attribute'
  | 'class'
  | 'parent-relative'
  | 'nth-of-type';

export interface ListPositionalCheck {
  parentSelector: string;
  childTagPattern: string;
  parentChildIndices?: number[];
}

export interface ListFieldRule {
  id: string;
  name: string;
  selector: string;
  strategy: ListRelativeSelectorStrategy;
  extractionType: FieldExtractionType;
  dataType: FieldDataType;
  numberLocale?: NumberLocale;
  warnings?: string[];
  positionalChecks?: ListPositionalCheck[];
}

export interface ResolveListFieldResult {
  ok: boolean;
  status:
    | 'selected'
    | 'outside-sample-card'
    | 'not-confirmed'
    | 'excluded-target'
    | 'selector-failed'
    | 'unsafe-selector'
    | 'error';
  selector?: string;
  strategy?: ListRelativeSelectorStrategy;
  tagName?: string;
  textPreview?: string;
  linkUrl?: string | null;
  imageUrl?: string | null;
  warnings?: string[];
  positionalChecks?: ListPositionalCheck[];
  message?: string;
}

export interface ListRowTarget {
  rowId: string;
  index: number;
  element: Element | null;
  issue?: 'removed' | 'hidden' | 'moved' | 'replaced' | 'unconfirmed';
}

export interface ExtractedListCell {
  fieldId: string;
  name: string;
  extractionType: FieldExtractionType;
  dataType: FieldDataType;
  numberLocale?: NumberLocale;
  status: FieldValueStatus;
  matchCount: number;
  value: string | number | null;
  rawValue: string | null;
  warnings: string[];
}

export type ListRowStatus =
  | 'ok'
  | 'partial'
  | 'removed'
  | 'hidden'
  | 'moved'
  | 'replaced'
  | 'unconfirmed'
  | 'limit-exceeded';

export interface ExtractedListRow {
  rowId: string;
  index: number;
  status: ListRowStatus;
  cells: ExtractedListCell[];
}

export interface ListRowsExtractionResult {
  ok: boolean;
  status: 'extracted' | 'partial-limit' | 'error';
  scopeSessionId: string;
  pageTitle: string;
  sanitizedUrl: string | null;
  fields: Array<{
    id: string;
    name: string;
    extractionType: FieldExtractionType;
    dataType: FieldDataType;
    numberLocale?: NumberLocale;
  }>;
  rows: ExtractedListRow[];
  confirmedCount: number;
  extractedRowCount: number;
  skippedRowCount: number;
  missingCellCount: number;
  errorCellCount: number;
  totalChars: number;
  maxTotalChars: number;
  maxFieldChars: number;
  truncated: boolean;
  warnings: string[];
  extractedAt: string;
  template?: {
    templateId: string;
    templateRevision: number;
    templateName: string;
  };
  message?: string;
}

function escapeIdent(raw: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(raw);
  }
  return raw.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

function escapeAttrValue(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function hasIdToken(selector: string): boolean {
  let inQuotes = false;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && ch === '#') {
      return true;
    }
  }
  return false;
}

/**
 * Ensures a relative list selector never uses per-card `#id` tokens and obeys the
 * same strict CSS grammar/privacy rules as persisted field templates.
 */
export function isSafeRelativeSelector(selector: string): boolean {
  const trimmed = selector.trim();
  if (trimmed === SELF_RELATIVE_SELECTOR) {
    return true;
  }
  if (!trimmed || trimmed.length > MAX_RELATIVE_SELECTOR_LENGTH) {
    return false;
  }
  if (hasIdToken(trimmed)) {
    return false;
  }
  return isValidPersistedSelector(trimmed);
}

function isStableClass(cls: string): boolean {
  const trimmed = cls.trim();
  if (!trimmed || trimmed.includes('[') || trimmed.includes(']')) {
    return false;
  }
  return isStableListClass(trimmed);
}

function getSafeAttrCandidates(el: Element): string[] {
  const tag = el.tagName.toLowerCase();
  const out: string[] = [];
  for (const attr of SAFE_SEMANTIC_ATTRS) {
    const raw = el.getAttribute(attr);
    if (!raw) {
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 64) {
      continue;
    }
    const candidate = `${tag}[${attr}="${escapeAttrValue(trimmed)}"]`;
    if (isSafeRelativeSelector(candidate)) {
      out.push(candidate);
    }
  }
  return out;
}

function getStableClassCandidates(el: Element): string[] {
  const tag = el.tagName.toLowerCase();
  const stable: string[] = [];
  const len = Math.min(el.classList.length, 32);
  for (let i = 0; i < len && stable.length < 4; i += 1) {
    const item = el.classList.item(i);
    if (item && isStableClass(item)) {
      stable.push(item);
    }
  }
  stable.sort();
  const out: string[] = [];
  for (const cls of stable) {
    out.push(`${tag}.${escapeIdent(cls)}`);
  }
  if (stable.length >= 2) {
    out.push(`${tag}.${escapeIdent(stable[0]!)}.${escapeIdent(stable[1]!)}`);
  }
  return out.filter(isSafeRelativeSelector);
}

function getNthOfTypeSegment(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement;
  if (!parent) {
    return tag;
  }
  let index = 0;
  let sameTagCount = 0;
  let child = parent.firstElementChild;
  while (child && sameTagCount < 64) {
    if (child.tagName === el.tagName) {
      sameTagCount += 1;
      if (child === el) {
        index = sameTagCount;
      }
    }
    child = child.nextElementSibling;
  }
  if (sameTagCount <= 1 || index === 0) {
    return tag;
  }
  return `${tag}:nth-of-type(${index})`;
}

function normalizeSpanAttr(el: Element, attr: 'colspan' | 'rowspan'): number {
  const raw = el.getAttribute(attr);
  if (!raw) {
    return 1;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return 1;
  }
  return Math.min(parsed, 1000);
}

/**
 * Computes a bounded direct-child structural signature including tag, distinguishing
 * stable classes, safe semantic attributes, and table colspan/rowspan.
 * Returns null if truncated or exceeding bounds so callers fail closed.
 */
function getDirectChildSignature(parent: Element): string | null {
  if (parent.children.length > MAX_POSITIONAL_CHILDREN) {
    return null;
  }
  const parts: string[] = [];
  let totalLen = 0;
  let child = parent.firstElementChild;
  let count = 0;
  while (child) {
    if (count >= MAX_POSITIONAL_CHILDREN) {
      return null;
    }
    const tag = child.tagName;
    const stableClasses: string[] = [];
    const clsLen = Math.min(child.classList.length, 32);
    for (let i = 0; i < clsLen && stableClasses.length < 4; i += 1) {
      const cls = child.classList.item(i);
      if (cls && isStableClass(cls) && isSafeSigClassToken(cls) && isSafeRelativeSelector(`.${escapeIdent(cls)}`)) {
        stableClasses.push(cls);
      }
    }
    stableClasses.sort();

    const safeAttrs: string[] = [];
    for (const attr of SAFE_SEMANTIC_ATTRS) {
      const raw = child.getAttribute(attr);
      if (!raw) continue;
      const trimmed = raw.trim();
      if (!trimmed || !isSafeSigAttrValue(attr, trimmed)) continue;
      const testSel = `${tag.toLowerCase()}[${attr}="${escapeAttrValue(trimmed)}"]`;
      if (isSafeRelativeSelector(testSel)) {
        safeAttrs.push(`${attr}=${trimmed}`);
      }
    }

    let token = tag;
    if (stableClasses.length > 0) {
      token += `.${stableClasses.join('.')}`;
    }
    if (safeAttrs.length > 0) {
      token += `{${safeAttrs.join(';')}}`;
    }
    if (tag === 'TD' || tag === 'TH') {
      token += `[c=${normalizeSpanAttr(child, 'colspan')},r=${normalizeSpanAttr(child, 'rowspan')}]`;
    }

    totalLen += token.length + (parts.length > 0 ? 1 : 0);
    if (totalLen > MAX_CHILD_PATTERN_LENGTH) {
      return null;
    }
    parts.push(token);
    count += 1;
    child = child.nextElementSibling;
  }
  return parts.join('|');
}

interface StrictRelativeValidationResult {
  status: 'unique' | 'missing' | 'ambiguous' | 'invalid';
  matchCount: number;
  matchesTarget: boolean;
  matchedElement: Element | null;
}

/**
 * Evaluates a relative CSS selector strictly inside `root` using `:scope ` so
 * ancestor combinators can never escape `root` or match `root` itself.
 */
function validateSelectorStrictlyWithinRoot(
  selector: string,
  root: Element,
  expectedTarget?: Element | null,
): StrictRelativeValidationResult {
  if (!isSafeRelativeSelector(selector) || selector.trim() === SELF_RELATIVE_SELECTOR) {
    return { status: 'invalid', matchCount: 0, matchesTarget: false, matchedElement: null };
  }
  const trimmed = selector.trim();
  let rawNodes: NodeListOf<Element>;
  try {
    rawNodes = root.querySelectorAll(`:scope ${trimmed}`);
  } catch {
    return { status: 'invalid', matchCount: 0, matchesTarget: false, matchedElement: null };
  }
  const nodes: Element[] = [];
  for (let i = 0; i < rawNodes.length; i += 1) {
    const el = rawNodes[i]!;
    if (el !== root && root.contains(el)) {
      nodes.push(el);
    }
  }
  if (nodes.length === 0) {
    return { status: 'missing', matchCount: 0, matchesTarget: false, matchedElement: null };
  }
  if (nodes.length > 1) {
    return { status: 'ambiguous', matchCount: nodes.length, matchesTarget: false, matchedElement: null };
  }
  const only = nodes[0]!;
  if (expectedTarget && only !== expectedTarget) {
    return { status: 'missing', matchCount: 1, matchesTarget: false, matchedElement: null };
  }
  return {
    status: 'unique',
    matchCount: 1,
    matchesTarget: expectedTarget ? only === expectedTarget : true,
    matchedElement: only,
  };
}

function verifyUniqueWithinRoot(selector: string, root: Element, target: Element): boolean {
  const check = validateSelectorStrictlyWithinRoot(selector, root, target);
  return check.status === 'unique' && check.matchesTarget;
}

function getElementChildIndex(parent: Element, child: Element): number {
  let idx = 0;
  let cur = parent.firstElementChild;
  while (cur && idx < MAX_POSITIONAL_CHILDREN) {
    if (cur === child) {
      return idx;
    }
    idx += 1;
    cur = cur.nextElementSibling;
  }
  return -1;
}

function getLastCompoundSegment(selector: string): string {
  let inQuotes = false;
  let inBrackets = false;
  let start = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i]!;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (inQuotes) {
      if (ch === '"') inQuotes = false;
      continue;
    }
    if (inBrackets) {
      if (ch === '"') inQuotes = true;
      else if (ch === ']') inBrackets = false;
      continue;
    }
    if (ch === '[') {
      inBrackets = true;
      continue;
    }
    if (ch === '>' || /\s/.test(ch)) {
      start = i + 1;
    }
  }
  return selector.slice(start).trim();
}

function hasClassOrAttrInCompound(compound: string): boolean {
  let inQuotes = false;
  let inBrackets = false;
  for (let i = 0; i < compound.length; i += 1) {
    const ch = compound[i]!;
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (inQuotes) {
      if (ch === '"') inQuotes = false;
      continue;
    }
    if (inBrackets) {
      if (ch === '"') inQuotes = true;
      else if (ch === ']') inBrackets = false;
      continue;
    }
    if (ch === '[' || ch === '.') {
      return true;
    }
  }
  return false;
}

/**
 * Returns true when a relative selector uses positional pseudo-classes, the
 * structural fallback strategy, or a bare-tag leaf without a `.class` or `[attr]`
 * anchor — requiring a complete root-relative structural guard.
 */
export function selectorRequiresStructuralGuard(
  selector: string,
  strategy?: ListRelativeSelectorStrategy,
): boolean {
  const trimmed = selector.trim();
  if (!trimmed || trimmed === SELF_RELATIVE_SELECTOR) {
    return false;
  }
  if (strategy === 'nth-of-type' || trimmed.includes(':nth-of-type(')) {
    return true;
  }
  const leaf = getLastCompoundSegment(trimmed);
  if (!leaf) {
    return true;
  }
  return !hasClassOrAttrInCompound(leaf);
}

/**
 * Builds root-anchored structural checks for every ancestor from `sampleRoot` down
 * to `target.parentElement` whenever a selector requires a structural guard
 * (`:nth-of-type(`, structural fallback, or bare-tag leaf).
 * Returns null when a complete, non-truncated guard cannot be created (fail-closed).
 */
function buildPositionalChecksForPath(
  target: Element,
  sampleRoot: Element,
  selector: string,
  strategy?: ListRelativeSelectorStrategy,
): ListPositionalCheck[] | null {
  if (!selectorRequiresStructuralGuard(selector, strategy)) {
    return [];
  }

  const ancestors: Element[] = [];
  let cursor: Element | null = target.parentElement;
  while (cursor && cursor !== sampleRoot) {
    if (!sampleRoot.contains(cursor) || ancestors.length >= MAX_RELATIVE_DEPTH) {
      return null;
    }
    ancestors.unshift(cursor);
    cursor = cursor.parentElement;
  }
  if (cursor !== sampleRoot) {
    return null;
  }

  const checks: ListPositionalCheck[] = [];
  const rootPattern = getDirectChildSignature(sampleRoot);
  if (rootPattern === null) {
    return null;
  }
  checks.push({
    parentSelector: SELF_RELATIVE_SELECTOR,
    childTagPattern: rootPattern,
    parentChildIndices: [],
  });

  const runningIndices: number[] = [];
  let prevNode: Element = sampleRoot;
  for (const node of ancestors) {
    if (checks.length >= MAX_POSITIONAL_CHECKS) {
      return null;
    }
    const childIdx = getElementChildIndex(prevNode, node);
    if (childIdx < 0 || childIdx >= MAX_POSITIONAL_CHILDREN) {
      return null;
    }
    runningIndices.push(childIdx);
    const sig = getDirectChildSignature(node);
    if (sig === null) {
      return null;
    }
    const candidateAnchor = getSafeAttrCandidates(node)[0] ?? getStableClassCandidates(node)[0] ?? '';
    const verifiedAnchor =
      candidateAnchor && verifyUniqueWithinRoot(candidateAnchor, sampleRoot, node) ? candidateAnchor : '';
    checks.push({
      parentSelector: verifiedAnchor,
      childTagPattern: sig,
      parentChildIndices: [...runningIndices],
    });
    prevNode = node;
  }

  return checks;
}

function buildStructuralRelativePath(
  target: Element,
  sampleRoot: Element,
): { selector: string; fragile: boolean } | null {
  const segments: string[] = [];
  let current: Element | null = target;
  let depth = 0;

  while (current && current !== sampleRoot && sampleRoot.contains(current) && depth < MAX_RELATIVE_DEPTH) {
    const seg = getNthOfTypeSegment(current);
    segments.unshift(seg);

    // Prefer direct child chain relative to sampleRoot via :scope > when possible.
    const chain = segments.join(' > ');
    if (chain.length <= MAX_RELATIVE_SELECTOR_LENGTH && verifyUniqueWithinRoot(chain, sampleRoot, target)) {
      return { selector: chain, fragile: true };
    }
    current = current.parentElement;
    depth += 1;
  }

  return null;
}

function getPreviewForListElement(target: Element, baseUrl: string) {
  const full = extractElementPreview(target, baseUrl);
  const textPreview =
    full.textPreview.length > MAX_LIST_PREVIEW_CHARS
      ? `${full.textPreview.slice(0, MAX_LIST_PREVIEW_CHARS).trimEnd()}…`
      : full.textPreview;
  return {
    tagName: full.tagName,
    textPreview,
    linkUrl: full.linkUrl,
    imageUrl: full.imageUrl,
    warnings: full.warnings,
  };
}

/**
 * Generates and verifies a card-relative CSS selector strictly scoped inside `sampleRoot`.
 * Never uses page-wide fallback or per-card `#id` anchors. Supports `:self` when the
 * picked element is the card root itself (e.g., an anchor card).
 */
export function resolveRelativeFieldSelector(
  target: Element,
  sampleRoot: Element,
  baseUrl: string,
): ResolveListFieldResult {
  if (target !== sampleRoot && !sampleRoot.contains(target)) {
    return { ok: false, status: 'outside-sample-card', message: 'outside-sample-card' };
  }

  const win = target.ownerDocument.defaultView;
  if (isNodeExcludedInLiveDom(target, win)) {
    return { ok: false, status: 'excluded-target', message: 'excluded-target' };
  }

  const preview = getPreviewForListElement(target, baseUrl);

  // Controlled self extraction directly from the card root element.
  if (target === sampleRoot) {
    return {
      ok: true,
      status: 'selected',
      selector: SELF_RELATIVE_SELECTOR,
      strategy: 'self',
      tagName: preview.tagName,
      textPreview: preview.textPreview,
      linkUrl: preview.linkUrl,
      imageUrl: preview.imageUrl,
      warnings: preview.warnings,
      positionalChecks: [],
    };
  }

  // 1. Safe semantic attributes (never #id).
  for (const attrSel of getSafeAttrCandidates(target)) {
    if (verifyUniqueWithinRoot(attrSel, sampleRoot, target)) {
      return {
        ok: true,
        status: 'selected',
        selector: attrSel,
        strategy: 'attribute',
        tagName: preview.tagName,
        textPreview: preview.textPreview,
        linkUrl: preview.linkUrl,
        imageUrl: preview.imageUrl,
        warnings: preview.warnings,
        positionalChecks: [],
      };
    }
  }

  // 2. Stable classes.
  for (const clsSel of getStableClassCandidates(target)) {
    if (verifyUniqueWithinRoot(clsSel, sampleRoot, target)) {
      return {
        ok: true,
        status: 'selected',
        selector: clsSel,
        strategy: 'class',
        tagName: preview.tagName,
        textPreview: preview.textPreview,
        linkUrl: preview.linkUrl,
        imageUrl: preview.imageUrl,
        warnings: preview.warnings,
        positionalChecks: [],
      };
    }
  }

  // 3. Parent-relative anchored selectors strictly inside sampleRoot (no #id).
  const leafCandidates = [
    ...getSafeAttrCandidates(target),
    ...getStableClassCandidates(target),
    getNthOfTypeSegment(target),
  ];
  let ancestor: Element | null = target.parentElement;
  let depth = 0;
  while (ancestor && ancestor !== sampleRoot && sampleRoot.contains(ancestor) && depth < MAX_RELATIVE_DEPTH) {
    const anchors = [...getSafeAttrCandidates(ancestor), ...getStableClassCandidates(ancestor)];
    for (const anchor of anchors) {
      for (const leaf of leafCandidates) {
        const candidate = `${anchor} ${leaf}`;
        if (verifyUniqueWithinRoot(candidate, sampleRoot, target)) {
          const isPositional = selectorRequiresStructuralGuard(candidate, 'parent-relative');
          const warnings = isPositional
            ? Array.from(new Set([...preview.warnings, 'fragile-selector']))
            : preview.warnings;
          const positionalChecks = isPositional
            ? buildPositionalChecksForPath(target, sampleRoot, candidate, 'parent-relative')
            : [];
          if (positionalChecks === null) {
            return { ok: false, status: 'selector-failed', message: 'positional-guard-unavailable' };
          }
          return {
            ok: true,
            status: 'selected',
            selector: candidate,
            strategy: 'parent-relative',
            tagName: preview.tagName,
            textPreview: preview.textPreview,
            linkUrl: preview.linkUrl,
            imageUrl: preview.imageUrl,
            warnings,
            positionalChecks,
          };
        }
      }
    }
    ancestor = ancestor.parentElement;
    depth += 1;
  }

  // 4. Bounded structural fallback inside sampleRoot with positional drift signature.
  const structural = buildStructuralRelativePath(target, sampleRoot);
  if (structural && isSafeRelativeSelector(structural.selector)) {
    const positionalChecks = buildPositionalChecksForPath(
      target,
      sampleRoot,
      structural.selector,
      'nth-of-type',
    );
    if (positionalChecks === null) {
      return { ok: false, status: 'selector-failed', message: 'positional-guard-unavailable' };
    }
    return {
      ok: true,
      status: 'selected',
      selector: structural.selector,
      strategy: 'nth-of-type',
      tagName: preview.tagName,
      textPreview: preview.textPreview,
      linkUrl: preview.linkUrl,
      imageUrl: preview.imageUrl,
      warnings: Array.from(new Set([...preview.warnings, 'fragile-selector'])),
      positionalChecks,
    };
  }

  return { ok: false, status: 'selector-failed', message: 'no-unique-relative-selector' };
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function mapsEqual(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

function getTargetSlotIndex(targetParent: Element, matchedElement: Element | null | undefined): number {
  if (!matchedElement || !targetParent.contains(matchedElement) || matchedElement === targetParent) {
    return -1;
  }
  let node: Element = matchedElement;
  while (node.parentElement && node.parentElement !== targetParent) {
    node = node.parentElement;
  }
  if (node.parentElement !== targetParent) {
    return -1;
  }
  return getElementChildIndex(targetParent, node);
}

/**
 * Compares a persisted expected child signature against a live DOM child signature.
 * Tags, spans, semantic attributes, and the target-branch slot must match strictly.
 * Non-target siblings may differ only on presentation modifier classes when they
 * still share at least one base stable class and no class migrated/swapped across siblings.
 */
function matchesPositionalSignature(
  expectedSig: string,
  actualSig: string,
  targetSlotIndex: number,
): boolean {
  const expected = parseStructuralSignatureTokens(expectedSig);
  const actual = parseStructuralSignatureTokens(actualSig);
  if (!expected || !actual || expected.length !== actual.length) {
    return false;
  }
  if (expectedSig === actualSig) {
    return true;
  }
  if (targetSlotIndex < 0) {
    return false;
  }

  const mismatchedIndices: number[] = [];
  const removedByIdx = new Map<number, Set<string>>();
  const addedByIdx = new Map<number, Set<string>>();

  for (let i = 0; i < expected.length; i += 1) {
    const e = expected[i]!;
    const a = actual[i]!;
    if (
      e.tag !== a.tag ||
      e.colspan !== a.colspan ||
      e.rowspan !== a.rowspan ||
      !mapsEqual(e.attrs, a.attrs)
    ) {
      return false;
    }
    if (setsEqual(e.classes, a.classes)) {
      continue;
    }
    if (i === targetSlotIndex) {
      return false;
    }
    if (e.classes.size === 0 || a.classes.size === 0) {
      return false;
    }
    let overlap = 0;
    const removed = new Set<string>();
    const added = new Set<string>();
    for (const cls of e.classes) {
      if (a.classes.has(cls)) overlap += 1;
      else removed.add(cls);
    }
    for (const cls of a.classes) {
      if (!e.classes.has(cls)) added.add(cls);
    }
    if (overlap === 0) {
      return false;
    }
    mismatchedIndices.push(i);
    removedByIdx.set(i, removed);
    addedByIdx.set(i, added);
  }

  // Reject class swaps or migrations between siblings.
  for (const i of mismatchedIndices) {
    const added = addedByIdx.get(i)!;
    for (const cls of added) {
      for (let j = 0; j < expected.length; j += 1) {
        if (j === i) continue;
        if (expected[j]!.classes.has(cls) || removedByIdx.get(j)?.has(cls)) {
          return false;
        }
      }
    }
  }
  return true;
}

function checkPositionalStructure(
  rowEl: Element,
  checks: ListPositionalCheck[] | undefined,
  requireGuard: boolean,
  matchedElement?: Element | null,
): boolean {
  if (!checks || checks.length === 0) {
    return !requireGuard;
  }
  if (checks.length > MAX_POSITIONAL_CHECKS) {
    return false;
  }
  const coveredParents = new Set<Element>();
  for (const check of checks) {
    if (!check.childTagPattern || check.childTagPattern.length > MAX_CHILD_PATTERN_LENGTH) {
      return false;
    }
    let targetParent: Element | null = null;
    if (check.parentChildIndices !== undefined) {
      if (check.parentChildIndices.length > MAX_RELATIVE_DEPTH) {
        return false;
      }
      let cursor: Element | null = rowEl;
      for (const idx of check.parentChildIndices) {
        if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_POSITIONAL_CHILDREN) {
          return false;
        }
        cursor = cursor.children.item(idx);
        if (!cursor) {
          return false;
        }
      }
      if (check.parentSelector === SELF_RELATIVE_SELECTOR && cursor !== rowEl) {
        return false;
      }
      if (
        check.parentSelector &&
        check.parentSelector !== SELF_RELATIVE_SELECTOR &&
        validateSelectorStrictlyWithinRoot(check.parentSelector, rowEl, cursor).status !== 'unique'
      ) {
        return false;
      }
      targetParent = cursor;
    } else if (check.parentSelector === SELF_RELATIVE_SELECTOR) {
      targetParent = rowEl;
    } else if (isSafeRelativeSelector(check.parentSelector)) {
      const res = validateSelectorStrictlyWithinRoot(check.parentSelector, rowEl);
      targetParent = res.status === 'unique' ? res.matchedElement : null;
    }
    if (!targetParent) {
      return false;
    }
    const actualSignature = getDirectChildSignature(targetParent);
    if (
      actualSignature === null ||
      !matchesPositionalSignature(
        check.childTagPattern,
        actualSignature,
        getTargetSlotIndex(targetParent, matchedElement),
      )
    ) {
      return false;
    }
    coveredParents.add(targetParent);
  }

  // Ensure every ancestor between matchedElement.parentElement and rowEl (inclusive) is guarded.
  if (requireGuard && matchedElement) {
    let cursor: Element | null = matchedElement.parentElement;
    let steps = 0;
    while (cursor && steps <= MAX_RELATIVE_DEPTH) {
      if (!coveredParents.has(cursor)) {
        return false;
      }
      if (cursor === rowEl) {
        break;
      }
      cursor = cursor.parentElement;
      steps += 1;
    }
    if (cursor !== rowEl) {
      return false;
    }
  }
  return true;
}

function makeNullCell(
  field: ListFieldRule,
  status: FieldValueStatus,
  warning: string,
): ExtractedListCell {
  return {
    fieldId: field.id,
    name: field.name,
    extractionType: field.extractionType,
    dataType: field.dataType,
    ...(field.dataType === 'number' ? { numberLocale: field.numberLocale ?? 'en' } : {}),
    status,
    matchCount: 0,
    value: null,
    rawValue: null,
    warnings: [warning],
  };
}

function sanitizePageProvenance(rawUrl: string): string | null {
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

/**
 * Extracts structured rows independently from each confirmed candidate root.
 * Preserves row and field alignment on missing/ambiguous/invalid values and never
 * silently uses first-match or shifts neighboring columns.
 */
export function extractListRows(
  rowTargets: ListRowTarget[],
  fields: ListFieldRule[],
  baseUrl: string,
  pageTitle: string,
  scopeSessionId: string,
): ListRowsExtractionResult {
  const extractedAt = new Date().toISOString();
  const sanitizedUrl = sanitizePageProvenance(baseUrl);
  const fieldMeta = fields.map((f) => ({
    id: f.id,
    name: f.name,
    extractionType: f.extractionType,
    dataType: f.dataType,
    ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
  }));

  if (fields.length === 0 || fields.length > MAX_FIELDS || rowTargets.length > MAX_LIST_CANDIDATES) {
    return {
      ok: false,
      status: 'error',
      scopeSessionId,
      pageTitle,
      sanitizedUrl,
      fields: fieldMeta,
      rows: [],
      confirmedCount: rowTargets.length,
      extractedRowCount: 0,
      skippedRowCount: rowTargets.length,
      missingCellCount: 0,
      errorCellCount: 0,
      totalChars: 0,
      maxTotalChars: MAX_TOTAL_EXTRACTED_CHARS,
      maxFieldChars: MAX_FIELD_VALUE_CHARS,
      truncated: false,
      warnings: ['invalid-extraction-bounds'],
      extractedAt,
      message: 'invalid-extraction-bounds',
    };
  }

  const seenFieldIds = new Set<string>();
  for (const f of fields) {
    if (seenFieldIds.has(f.id)) {
      return {
        ok: false,
        status: 'error',
        scopeSessionId,
        pageTitle,
        sanitizedUrl,
        fields: fieldMeta,
        rows: [],
        confirmedCount: rowTargets.length,
        extractedRowCount: 0,
        skippedRowCount: rowTargets.length,
        missingCellCount: 0,
        errorCellCount: 0,
        totalChars: 0,
        maxTotalChars: MAX_TOTAL_EXTRACTED_CHARS,
        maxFieldChars: MAX_FIELD_VALUE_CHARS,
        truncated: false,
        warnings: ['duplicate-field-id'],
        extractedAt,
        message: 'duplicate-field-id',
      };
    }
    seenFieldIds.add(f.id);
  }

  const seenRowIds = new Set<string>();
  for (const rt of rowTargets) {
    if (seenRowIds.has(rt.rowId)) {
      return {
        ok: false,
        status: 'error',
        scopeSessionId,
        pageTitle,
        sanitizedUrl,
        fields: fieldMeta,
        rows: [],
        confirmedCount: rowTargets.length,
        extractedRowCount: 0,
        skippedRowCount: rowTargets.length,
        missingCellCount: 0,
        errorCellCount: 0,
        totalChars: 0,
        maxTotalChars: MAX_TOTAL_EXTRACTED_CHARS,
        maxFieldChars: MAX_FIELD_VALUE_CHARS,
        truncated: false,
        warnings: ['duplicate-row-id'],
        extractedAt,
        message: 'duplicate-row-id',
      };
    }
    seenRowIds.add(rt.rowId);
  }

  const rows: ExtractedListRow[] = [];
  const overallWarnings = new Set<string>();
  let totalChars = 0;
  let extractedRowCount = 0;
  let skippedRowCount = 0;
  let missingCellCount = 0;
  let errorCellCount = 0;
  let truncated = false;

  for (const target of rowTargets) {
    if (target.issue || !target.element) {
      const issueStatus = target.issue ?? 'removed';
      const cells = fields.map((f) => makeNullCell(f, 'missing', `row-${issueStatus}`));
      skippedRowCount += 1;
      missingCellCount += cells.length;
      rows.push({
        rowId: target.rowId,
        index: target.index,
        status: issueStatus,
        cells,
      });
      continue;
    }

    const rowEl = target.element;
    const cells: ExtractedListCell[] = [];
    let rowHasMissing = false;
    let rowHasError = false;
    let rowHasLimit = false;

    for (const field of fields) {
      if (!isSafeRelativeSelector(field.selector)) {
        cells.push(makeNullCell(field, 'invalid-selector', 'unsafe-relative-selector'));
        rowHasError = true;
        errorCellCount += 1;
        continue;
      }

      const remaining = Math.max(0, MAX_TOTAL_EXTRACTED_CHARS - totalChars);
      if (field.selector === SELF_RELATIVE_SELECTOR) {
        const { result, consumedChars } = extractSingleElementField(
          {
            id: field.id,
            name: field.name,
            selector: field.selector,
            extractionType: field.extractionType,
            dataType: field.dataType,
            numberLocale: field.numberLocale,
            warnings: field.warnings,
          },
          rowEl,
          baseUrl,
          remaining,
        );
        totalChars += consumedChars;
        cells.push({
          fieldId: result.fieldId,
          name: result.name,
          extractionType: result.extractionType,
          dataType: result.dataType,
          ...(result.numberLocale ? { numberLocale: result.numberLocale } : {}),
          status: result.status,
          matchCount: result.matchCount,
          value: result.value,
          rawValue: result.rawValue,
          warnings: result.warnings,
        });
        if (result.status === 'missing') {
          rowHasMissing = true;
          missingCellCount += 1;
        } else if (result.status === 'limit-exceeded') {
          rowHasError = true;
          errorCellCount += 1;
          if (result.warnings.includes('total-size-limit-exceeded')) {
            rowHasLimit = true;
            truncated = true;
            overallWarnings.add('total-size-limit-exceeded');
          } else {
            overallWarnings.add('value-too-large');
          }
        } else if (result.status !== 'ok') {
          rowHasError = true;
          errorCellCount += 1;
        }
        continue;
      }

      const requiresPositionalGuard = selectorRequiresStructuralGuard(
        field.selector,
        field.strategy,
      );
      if (requiresPositionalGuard && (!field.positionalChecks || field.positionalChecks.length === 0)) {
        cells.push(makeNullCell(field, 'missing', 'positional-structure-mismatch'));
        rowHasMissing = true;
        missingCellCount += 1;
        continue;
      }

      const check = validateSelectorStrictlyWithinRoot(field.selector, rowEl);
      if (check.status === 'invalid') {
        cells.push(makeNullCell(field, 'invalid-selector', 'invalid-selector-syntax'));
        rowHasError = true;
        errorCellCount += 1;
        continue;
      }
      if (check.status === 'missing') {
        const warning =
          requiresPositionalGuard && !checkPositionalStructure(rowEl, field.positionalChecks, true)
            ? 'positional-structure-mismatch'
            : 'missing-match';
        cells.push(makeNullCell(field, 'missing', warning));
        rowHasMissing = true;
        missingCellCount += 1;
        continue;
      }
      if (check.status === 'ambiguous') {
        const ambigCell = makeNullCell(field, 'ambiguous', 'multiple-matches');
        ambigCell.matchCount = check.matchCount;
        cells.push(ambigCell);
        rowHasError = true;
        errorCellCount += 1;
        continue;
      }

      const matched = check.matchedElement;
      // Guard positional and bare-tag selectors against structural drift, strictly checking
      // the target-branch slot while allowing unrelated presentation modifiers on siblings.
      if (!checkPositionalStructure(rowEl, field.positionalChecks, requiresPositionalGuard, matched)) {
        cells.push(makeNullCell(field, 'missing', 'positional-structure-mismatch'));
        rowHasMissing = true;
        missingCellCount += 1;
        continue;
      }
      const { result, consumedChars } = extractSingleElementField(
        {
          id: field.id,
          name: field.name,
          selector: field.selector,
          extractionType: field.extractionType,
          dataType: field.dataType,
          numberLocale: field.numberLocale,
          warnings: field.warnings,
        },
        matched,
        baseUrl,
        remaining,
      );
      totalChars += consumedChars;
      cells.push({
        fieldId: result.fieldId,
        name: result.name,
        extractionType: result.extractionType,
        dataType: result.dataType,
        ...(result.numberLocale ? { numberLocale: result.numberLocale } : {}),
        status: result.status,
        matchCount: result.matchCount,
        value: result.value,
        rawValue: result.rawValue,
        warnings: result.warnings,
      });
      if (result.status === 'missing') {
        rowHasMissing = true;
        missingCellCount += 1;
      } else if (result.status === 'limit-exceeded') {
        rowHasError = true;
        errorCellCount += 1;
        if (result.warnings.includes('total-size-limit-exceeded')) {
          rowHasLimit = true;
          truncated = true;
          overallWarnings.add('total-size-limit-exceeded');
        } else {
          overallWarnings.add('value-too-large');
        }
      } else if (result.status !== 'ok') {
        rowHasError = true;
        errorCellCount += 1;
      }
    }

    extractedRowCount += 1;
    rows.push({
      rowId: target.rowId,
      index: target.index,
      status: rowHasLimit ? 'limit-exceeded' : rowHasMissing || rowHasError ? 'partial' : 'ok',
      cells,
    });
  }

  return {
    ok: true,
    status: truncated ? 'partial-limit' : 'extracted',
    scopeSessionId,
    pageTitle,
    sanitizedUrl,
    fields: fieldMeta,
    rows,
    confirmedCount: rowTargets.length,
    extractedRowCount,
    skippedRowCount,
    missingCellCount,
    errorCellCount,
    totalChars,
    maxTotalChars: MAX_TOTAL_EXTRACTED_CHARS,
    maxFieldChars: MAX_FIELD_VALUE_CHARS,
    truncated,
    warnings: Array.from(overallWarnings),
    extractedAt,
  };
}

export type ListFieldValidationStatus =
  | 'ok'
  | 'missing'
  | 'ambiguous'
  | 'invalid-selector'
  | 'positional-mismatch'
  | 'excluded-target';

export interface ListFieldValidationItem {
  fieldId: string;
  status: ListFieldValidationStatus;
  matchCount: number;
  textPreview: string;
  linkUrl: string | null;
  imageUrl: string | null;
  warnings: string[];
}

/**
 * Revalidates existing relative list field rules strictly inside a confirmed sample card.
 * Never mutates the rules or host DOM; reports per-field status and privacy-filtered previews.
 */
export function revalidateListFieldRules(
  sampleRoot: Element,
  fields: ReadonlyArray<ListFieldRule>,
  baseUrl: string,
): ListFieldValidationItem[] {
  const win = sampleRoot.ownerDocument.defaultView;
  const results: ListFieldValidationItem[] = [];

  for (const field of fields) {
    if (!isSafeRelativeSelector(field.selector)) {
      results.push({
        fieldId: field.id,
        status: 'invalid-selector',
        matchCount: 0,
        textPreview: '',
        linkUrl: null,
        imageUrl: null,
        warnings: ['unsafe-relative-selector'],
      });
      continue;
    }

    if (field.selector.trim() === SELF_RELATIVE_SELECTOR) {
      if (isNodeExcludedInLiveDom(sampleRoot, win)) {
        results.push({
          fieldId: field.id,
          status: 'excluded-target',
          matchCount: 0,
          textPreview: '',
          linkUrl: null,
          imageUrl: null,
          warnings: ['excluded-target'],
        });
        continue;
      }
      const preview = getPreviewForListElement(sampleRoot, baseUrl);
      results.push({
        fieldId: field.id,
        status: 'ok',
        matchCount: 1,
        textPreview: preview.textPreview,
        linkUrl: preview.linkUrl,
        imageUrl: preview.imageUrl,
        warnings: preview.warnings,
      });
      continue;
    }

    const requiresPositionalGuard = selectorRequiresStructuralGuard(
      field.selector,
      field.strategy,
    );
    if (requiresPositionalGuard && (!field.positionalChecks || field.positionalChecks.length === 0)) {
      results.push({
        fieldId: field.id,
        status: 'positional-mismatch',
        matchCount: 0,
        textPreview: '',
        linkUrl: null,
        imageUrl: null,
        warnings: ['positional-structure-mismatch'],
      });
      continue;
    }

    const check = validateSelectorStrictlyWithinRoot(field.selector, sampleRoot);
    if (check.status === 'invalid') {
      results.push({
        fieldId: field.id,
        status: 'invalid-selector',
        matchCount: 0,
        textPreview: '',
        linkUrl: null,
        imageUrl: null,
        warnings: ['invalid-selector-syntax'],
      });
      continue;
    }
    if (check.status === 'missing') {
      const drifted =
        requiresPositionalGuard && !checkPositionalStructure(sampleRoot, field.positionalChecks, true);
      results.push({
        fieldId: field.id,
        status: drifted ? 'positional-mismatch' : 'missing',
        matchCount: 0,
        textPreview: '',
        linkUrl: null,
        imageUrl: null,
        warnings: [drifted ? 'positional-structure-mismatch' : 'missing-match'],
      });
      continue;
    }
    if (check.status === 'ambiguous') {
      results.push({
        fieldId: field.id,
        status: 'ambiguous',
        matchCount: check.matchCount,
        textPreview: '',
        linkUrl: null,
        imageUrl: null,
        warnings: ['multiple-matches'],
      });
      continue;
    }

    const matched = check.matchedElement!;
    if (!checkPositionalStructure(sampleRoot, field.positionalChecks, requiresPositionalGuard, matched)) {
      results.push({
        fieldId: field.id,
        status: 'positional-mismatch',
        matchCount: 1,
        textPreview: '',
        linkUrl: null,
        imageUrl: null,
        warnings: ['positional-structure-mismatch'],
      });
      continue;
    }
    if (isNodeExcludedInLiveDom(matched, win)) {
      results.push({
        fieldId: field.id,
        status: 'excluded-target',
        matchCount: 1,
        textPreview: '',
        linkUrl: null,
        imageUrl: null,
        warnings: ['excluded-target'],
      });
      continue;
    }

    const preview = getPreviewForListElement(matched, baseUrl);
    results.push({
      fieldId: field.id,
      status: 'ok',
      matchCount: 1,
      textPreview: preview.textPreview,
      linkUrl: preview.linkUrl,
      imageUrl: preview.imageUrl,
      warnings: Array.from(
        new Set([...preview.warnings, ...(field.warnings ?? []).filter((w) => w === 'fragile-selector')]),
      ),
    });
  }

  return results;
}
