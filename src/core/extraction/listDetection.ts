import { isNodeExcludedInLiveDom } from './visibility';
import {
  generateAndVerifySelector,
  isStableListClass,
  isSuspiciousValue,
  isValidPersistedSelector,
} from './selectorEngine';

export const MAX_LIST_CANDIDATES = 100;
export const MAX_LIST_SIBLINGS_SCANNED = 500;
export const MAX_LIST_PROFILE_NODES = 64;
export const MAX_LIST_PREVIEW_CHARS = 120;
export const MAX_LIST_PREVIEW_NODES = 64;
export const MAX_LIST_PREVIEW_RAW_CHARS = 512;
export const MAX_LIST_CONTAINER_CLASSES = 8;
export const MAX_LIST_PROFILE_TAGS = 32;
export const MAX_LIST_CONTAINER_PARENT_CHILDREN = 48;
export const MAX_LIST_SIGNATURE_LENGTH = 512;
const MAX_CLASS_TOKENS_INSPECTED = 32;
const MAX_SIG_CLASSES = 4;
const MAX_SIG_ATTR_VAL_LENGTH = 32;
const MAX_SIG_SPAN = 1000;
export const SAFE_SIG_ATTRS = [
  'data-testid',
  'data-test',
  'data-qa',
  'itemprop',
  'role',
  'name',
  'aria-label',
] as const;
const SAFE_SIG_ATTR_SET = new Set<string>(SAFE_SIG_ATTRS);
const SIG_TAG_REGEX = /^[A-Z][A-Z0-9-]{0,31}$/;
const SIG_CLASS_TOKEN_REGEX = /^[\p{L}_-][\p{L}\p{N}_-]*$/u;
const SIG_ATTR_VALUE_REGEX = /^[\p{L}\p{N}_.: -]+$/u;
const SIG_SPAN_REGEX = /^\[c=([1-9]\d{0,3}),r=([1-9]\d{0,3})\]$/;

const MATCHED_SCORE_THRESHOLD = 0.65;
const AMBIGUOUS_SCORE_THRESHOLD = 0.25;
const NON_ITEM_PARENT_TAGS = new Set(['HTML', 'BODY', 'HEAD', 'SCRIPT', 'STYLE']);

export type ListCandidateStatus = 'matched' | 'ambiguous';
export type ListScanLimitReason = 'candidates' | 'siblings' | null;

export interface RawListCandidate {
  element: Element;
  tagName: string;
  textPreview: string;
  matchStatus: ListCandidateStatus;
  included: boolean;
  score: number;
}

export interface ListDetectionResult {
  sampleElement: Element;
  parentElement: Element;
  parentSelector: string;
  parentTag: string;
  itemTag: string;
  candidates: RawListCandidate[];
  hiddenSkippedCount: number;
  scannedSiblingCount: number;
  truncated: boolean;
  scanLimitReason: ListScanLimitReason;
  canStepUp: boolean;
  warnings: string[];
}

interface TableRowSignature {
  cellCount: number;
  totalSpan: number;
  hasColspan: boolean;
  cellPattern: string;
  spanPattern: string;
  truncated: boolean;
}

interface StructuralProfile {
  tagName: string;
  stableClasses: Set<string>;
  childTagCounts: Map<string, number>;
  childCount: number;
  maxDepth: number;
  tableRow: TableRowSignature | null;
  profileTruncated: boolean;
}

export interface PersistedTableRowSignature {
  cellCount: number;
  totalSpan: number;
  hasColspan: boolean;
  cellPattern: string;
  spanPattern: string;
}

export interface PersistedStructuralProfile {
  tagName: string;
  childTagCounts: Array<[string, number]>;
  maxDepth: number;
  tableRow: PersistedTableRowSignature | null;
}

export interface PersistedContainerParentGuard {
  parentTagName: string;
  containerTagName: string;
  containerChildIndex: number;
  parentChildPattern: string;
}

export interface DurableListContainerRule {
  selector: string;
  strategy: 'id' | 'attribute' | 'class' | 'parent-relative' | 'nth-of-type';
  itemTag: string;
  itemStableClasses: string[];
  sampleProfile: PersistedStructuralProfile;
  parentGuard?: PersistedContainerParentGuard;
  warnings: Array<'fragile-selector'>;
}

export type BuildContainerRuleResult =
  | { ok: true; rule: DurableListContainerRule }
  | {
      ok: false;
      status:
        | 'container-selector-failed'
        | 'fragile-container-unverifiable'
        | 'sample-profile-truncated'
        | 'target-excluded';
    };

export type DetectByRuleResult =
  | { ok: true; result: ListDetectionResult }
  | {
      ok: false;
      status:
        | 'container-invalid'
        | 'container-missing'
        | 'container-ambiguous'
        | 'container-hidden'
        | 'container-structure-mismatch'
        | 'no-matching-items';
    };

export interface ParsedSignatureToken {
  tag: string;
  classes: Set<string>;
  attrs: Map<string, string>;
  colspan: number | null;
  rowspan: number | null;
}

export function isSafeSigClassToken(raw: string): boolean {
  const cls = raw.trim();
  if (!cls || cls !== raw || !isStableListClass(cls)) {
    return false;
  }
  return SIG_CLASS_TOKEN_REGEX.test(cls);
}

export function isSafeSigAttrValue(attr: string, raw: string): boolean {
  if (!SAFE_SIG_ATTR_SET.has(attr)) {
    return false;
  }
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed !== raw ||
    trimmed.length > MAX_SIG_ATTR_VAL_LENGTH ||
    /[|<>{}[\];=\r\n\0"'`\\]/.test(trimmed)
  ) {
    return false;
  }
  if (/https?:\/\//i.test(trimmed) || /javascript:|data:|vbscript:/i.test(trimmed)) {
    return false;
  }
  if (isSuspiciousValue(trimmed)) {
    return false;
  }
  return SIG_ATTR_VALUE_REGEX.test(trimmed);
}

function filterStableClasses(el: Element): Set<string> {
  const result = new Set<string>();
  const len = Math.min(el.classList.length, MAX_CLASS_TOKENS_INSPECTED);
  for (let i = 0; i < len && result.size < 16; i += 1) {
    const raw = el.classList.item(i);
    if (!raw) {
      continue;
    }
    const cls = raw.trim();
    if (!isSafeSigClassToken(cls)) {
      continue;
    }
    result.add(cls);
  }
  return result;
}

/**
 * Parses and strictly validates a persisted structural signature string within tag,
 * allowed-attribute, class-token, span-bound, delimiter, length, and privacy rules.
 * Returns null if invalid or unsafe (fail-closed).
 */
export function parseStructuralSignatureTokens(sig: string): ParsedSignatureToken[] | null {
  if (!sig || sig.length > MAX_LIST_SIGNATURE_LENGTH || /[\r\n\0]/.test(sig)) {
    return null;
  }
  if (
    /https?:\/\//i.test(sig) ||
    /javascript:|data:|vbscript:/i.test(sig) ||
    /[?&](token|key|auth|session|sig|code|secret|email|user)=/i.test(sig) ||
    /[^\s@|]+@[^\s@|]+\.[^\s@|]+/.test(sig) ||
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(sig) ||
    /\b(bearer|jwt|token|secret|password|session)\b/i.test(sig)
  ) {
    return null;
  }
  const tokens = sig.split('|');
  if (tokens.length === 0 || tokens.length > MAX_LIST_CONTAINER_PARENT_CHILDREN) {
    return null;
  }
  const parsed: ParsedSignatureToken[] = [];
  for (const token of tokens) {
    if (!token) {
      return null;
    }
    let rest = token;

    // Optional span suffix [c=N,r=M]
    let colspan: number | null = null;
    let rowspan: number | null = null;
    const bracketIdx = rest.indexOf('[');
    if (bracketIdx !== -1) {
      const spanPart = rest.slice(bracketIdx);
      const spanMatch = SIG_SPAN_REGEX.exec(spanPart);
      if (!spanMatch) {
        return null;
      }
      const c = Number.parseInt(spanMatch[1]!, 10);
      const r = Number.parseInt(spanMatch[2]!, 10);
      if (c < 1 || c > MAX_SIG_SPAN || r < 1 || r > MAX_SIG_SPAN) {
        return null;
      }
      colspan = c;
      rowspan = r;
      rest = rest.slice(0, bracketIdx);
    } else if (rest.includes(']')) {
      return null;
    }

    // Optional attribute block {attr=val;...}
    const attrs = new Map<string, string>();
    const braceIdx = rest.indexOf('{');
    if (braceIdx !== -1) {
      if (!rest.endsWith('}')) {
        return null;
      }
      const attrBody = rest.slice(braceIdx + 1, -1);
      if (!attrBody || attrBody.includes('{') || attrBody.includes('}')) {
        return null;
      }
      const pairs = attrBody.split(';');
      if (pairs.length === 0 || pairs.length > SAFE_SIG_ATTRS.length) {
        return null;
      }
      for (const pair of pairs) {
        const eqIdx = pair.indexOf('=');
        if (eqIdx <= 0 || eqIdx !== pair.lastIndexOf('=')) {
          return null;
        }
        const attr = pair.slice(0, eqIdx);
        const val = pair.slice(eqIdx + 1);
        if (attrs.has(attr) || !isSafeSigAttrValue(attr, val)) {
          return null;
        }
        attrs.set(attr, val);
      }
      rest = rest.slice(0, braceIdx);
    } else if (rest.includes('}')) {
      return null;
    }

    // Tag and optional .class tokens
    const dotParts = rest.split('.');
    const tag = dotParts[0] ?? '';
    if (!SIG_TAG_REGEX.test(tag)) {
      return null;
    }
    if ((colspan !== null || rowspan !== null) && tag !== 'TD' && tag !== 'TH') {
      return null;
    }
    const classParts = dotParts.slice(1);
    if (classParts.length > MAX_SIG_CLASSES) {
      return null;
    }
    const classes = new Set<string>();
    for (const cls of classParts) {
      if (!isSafeSigClassToken(cls)) {
        return null;
      }
      classes.add(cls);
    }
    parsed.push({ tag, classes, attrs, colspan, rowspan });
  }
  return parsed;
}

/**
 * Validates that a persisted structural signature string stays within strict tag,
 * allowed-attribute, class-token, span-bound, delimiter, length, and privacy rules.
 */
export function isSafeStructuralSignature(sig: string): boolean {
  return parseStructuralSignatureTokens(sig) !== null;
}

function normalizeSpanValue(el: Element, attr: 'colspan' | 'rowspan'): number {
  const raw = el.getAttribute(attr);
  if (!raw) return 1;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, 1000);
}

/**
 * Computes a bounded, privacy-filtered direct-child structural signature for a container's parent.
 * Returns null when truncated or containing unsafe/oversized values (fail-closed).
 */
function buildContainerDirectChildSignature(parent: Element): string | null {
  if (parent.children.length > MAX_LIST_CONTAINER_PARENT_CHILDREN) {
    return null;
  }
  const parts: string[] = [];
  let totalLen = 0;
  let child = parent.firstElementChild;
  let count = 0;
  while (child) {
    if (count >= MAX_LIST_CONTAINER_PARENT_CHILDREN) {
      return null;
    }
    const tag = child.tagName;
    const stableClasses = Array.from(filterStableClasses(child)).sort().slice(0, MAX_SIG_CLASSES);
    const safeAttrs: string[] = [];
    for (const attr of SAFE_SIG_ATTRS) {
      const raw = child.getAttribute(attr);
      if (!raw) continue;
      const trimmed = raw.trim();
      if (!isSafeSigAttrValue(attr, trimmed)) continue;
      safeAttrs.push(`${attr}=${trimmed}`);
    }
    let token = tag;
    if (stableClasses.length > 0) {
      token += `.${stableClasses.join('.')}`;
    }
    if (safeAttrs.length > 0) {
      token += `{${safeAttrs.join(';')}}`;
    }
    if (tag === 'TD' || tag === 'TH') {
      token += `[c=${normalizeSpanValue(child, 'colspan')},r=${normalizeSpanValue(child, 'rowspan')}]`;
    }
    totalLen += token.length + (parts.length > 0 ? 1 : 0);
    if (totalLen > MAX_LIST_SIGNATURE_LENGTH) {
      return null;
    }
    parts.push(token);
    count += 1;
    child = child.nextElementSibling;
  }
  const sig = parts.join('|');
  return isSafeStructuralSignature(sig) ? sig : null;
}

function getContainerChildIndex(parent: Element, target: Element): number {
  let idx = 0;
  let cur = parent.firstElementChild;
  while (cur && idx < MAX_LIST_CONTAINER_PARENT_CHILDREN) {
    if (cur === target) return idx;
    idx += 1;
    cur = cur.nextElementSibling;
  }
  return -1;
}

function buildContainerParentGuard(container: Element): PersistedContainerParentGuard | null {
  const parent = container.parentElement;
  if (!parent) return null;
  const idx = getContainerChildIndex(parent, container);
  if (idx < 0 || idx >= MAX_LIST_CONTAINER_PARENT_CHILDREN) return null;
  const sig = buildContainerDirectChildSignature(parent);
  if (!sig) return null;
  return {
    parentTagName: parent.tagName,
    containerTagName: container.tagName,
    containerChildIndex: idx,
    parentChildPattern: sig,
  };
}

function isFragileContainerSelector(
  selector: string,
  strategy: DurableListContainerRule['strategy'],
  warnings: string[],
): boolean {
  if (
    strategy === 'nth-of-type' ||
    warnings.includes('fragile-selector') ||
    selector.includes(':nth-of-type(')
  ) {
    return true;
  }
  const trimmed = selector.trim();
  const segments = trimmed.split(/[\s>]+/).filter(Boolean);
  const leaf = segments[segments.length - 1] ?? '';
  return !leaf.includes('#') && !leaf.includes('.') && !leaf.includes('[');
}

function toPersistedStructuralProfile(
  profile: StructuralProfile,
): PersistedStructuralProfile | null {
  if (profile.childTagCounts.size > MAX_LIST_PROFILE_TAGS) {
    return null;
  }
  const childTagCounts: Array<[string, number]> = [];
  let totalTagNodes = 0;
  for (const [tag, count] of profile.childTagCounts.entries()) {
    if (!SIG_TAG_REGEX.test(tag) || !Number.isInteger(count) || count <= 0 || count > MAX_LIST_PROFILE_NODES) {
      return null;
    }
    totalTagNodes += count;
    if (totalTagNodes > MAX_LIST_PROFILE_NODES) {
      return null;
    }
    childTagCounts.push([tag, count]);
  }
  childTagCounts.sort((a, b) => a[0].localeCompare(b[0]));
  const tableRow = profile.tableRow
    ? {
        cellCount: profile.tableRow.cellCount,
        totalSpan: profile.tableRow.totalSpan,
        hasColspan: profile.tableRow.hasColspan,
        cellPattern: profile.tableRow.cellPattern,
        spanPattern: profile.tableRow.spanPattern,
      }
    : null;
  return {
    tagName: profile.tagName,
    childTagCounts,
    maxDepth: Math.max(0, Math.min(4, profile.maxDepth)),
    tableRow,
  };
}

function isCompletePersistedProfile(profile: PersistedStructuralProfile): boolean {
  if (!SIG_TAG_REGEX.test(profile.tagName) || profile.childTagCounts.length > MAX_LIST_PROFILE_TAGS) {
    return false;
  }
  const seenTags = new Set<string>();
  let totalNodes = 0;
  for (const [tag, count] of profile.childTagCounts) {
    if (
      !SIG_TAG_REGEX.test(tag) ||
      seenTags.has(tag) ||
      !Number.isInteger(count) ||
      count <= 0 ||
      count > MAX_LIST_PROFILE_NODES
    ) {
      return false;
    }
    seenTags.add(tag);
    totalNodes += count;
    if (totalNodes > MAX_LIST_PROFILE_NODES) {
      return false;
    }
  }
  return true;
}

/**
 * Verifies that a live container DOM node still uniquely matches the persisted selector
 * and satisfies any required parentGuard structural signature (fail-closed).
 */
export function verifyContainerRuleMatch(
  rule: Pick<DurableListContainerRule, 'selector' | 'strategy' | 'warnings' | 'parentGuard'>,
  expectedContainer: Element,
  doc: Document,
):
  | { ok: true }
  | {
      ok: false;
      status:
        | 'container-invalid'
        | 'container-missing'
        | 'container-ambiguous'
        | 'container-hidden'
        | 'container-structure-mismatch';
    } {
  if (!isValidPersistedSelector(rule.selector)) {
    return { ok: false, status: 'container-invalid' };
  }
  let nodes: NodeListOf<Element>;
  try {
    nodes = doc.querySelectorAll(rule.selector);
  } catch {
    return { ok: false, status: 'container-invalid' };
  }
  if (nodes.length === 0) {
    return { ok: false, status: 'container-missing' };
  }
  if (nodes.length > 1) {
    return { ok: false, status: 'container-ambiguous' };
  }
  const container = nodes[0]!;
  if (container !== expectedContainer) {
    return { ok: false, status: 'container-structure-mismatch' };
  }
  if (isNodeExcludedInLiveDom(container, doc.defaultView)) {
    return { ok: false, status: 'container-hidden' };
  }
  const fragile = isFragileContainerSelector(rule.selector, rule.strategy, rule.warnings);
  if (fragile && !rule.parentGuard) {
    return { ok: false, status: 'container-structure-mismatch' };
  }
  if (rule.parentGuard) {
    if (!isSafeStructuralSignature(rule.parentGuard.parentChildPattern)) {
      return { ok: false, status: 'container-structure-mismatch' };
    }
    const parent = container.parentElement;
    if (
      !parent ||
      container.tagName !== rule.parentGuard.containerTagName ||
      parent.tagName !== rule.parentGuard.parentTagName ||
      getContainerChildIndex(parent, container) !== rule.parentGuard.containerChildIndex
    ) {
      return { ok: false, status: 'container-structure-mismatch' };
    }
    const liveSig = buildContainerDirectChildSignature(parent);
    if (!liveSig || liveSig !== rule.parentGuard.parentChildPattern) {
      return { ok: false, status: 'container-structure-mismatch' };
    }
  }
  return { ok: true };
}

function fromPersistedStructuralProfile(
  persisted: PersistedStructuralProfile,
  stableClasses: string[],
): StructuralProfile {
  const childTagCounts = new Map<string, number>();
  let directChildCount = 0;
  for (const [tag, count] of persisted.childTagCounts) {
    childTagCounts.set(tag, count);
    directChildCount += count;
  }
  return {
    tagName: persisted.tagName,
    stableClasses: new Set(stableClasses),
    childTagCounts,
    childCount: directChildCount,
    maxDepth: persisted.maxDepth,
    tableRow: persisted.tableRow
      ? {
          cellCount: persisted.tableRow.cellCount,
          totalSpan: persisted.tableRow.totalSpan,
          hasColspan: persisted.tableRow.hasColspan,
          cellPattern: persisted.tableRow.cellPattern,
          spanPattern: persisted.tableRow.spanPattern,
          truncated: false,
        }
      : null,
    profileTruncated: false,
  };
}

/**
 * Generates a durable, document-verified list container rule from an active confirmed
 * scope. Refuses truncated sample profiles, invalid/ambiguous container selectors,
 * and fragile containers without a verifiable structural guard (fail-closed).
 */
export function buildDurableContainerRule(
  parentElement: Element,
  sampleElement: Element,
  doc: Document,
): BuildContainerRuleResult {
  if (!parentElement.isConnected || !sampleElement.isConnected || sampleElement.parentElement !== parentElement) {
    return { ok: false, status: 'target-excluded' };
  }
  if (sampleElement.tagName === 'TR' && sampleElement.closest('thead, tfoot')) {
    return { ok: false, status: 'target-excluded' };
  }
  const win = doc.defaultView;
  if (isNodeExcludedInLiveDom(parentElement, win) || isNodeExcludedInLiveDom(sampleElement, win)) {
    return { ok: false, status: 'target-excluded' };
  }

  const sampleProfile = computeStructuralProfile(sampleElement);
  if (sampleProfile.profileTruncated) {
    return { ok: false, status: 'sample-profile-truncated' };
  }
  const persistedSampleProfile = toPersistedStructuralProfile(sampleProfile);
  if (!persistedSampleProfile) {
    return { ok: false, status: 'sample-profile-truncated' };
  }

  const generated = generateAndVerifySelector(parentElement, doc);
  if (
    generated.status !== 'unique' ||
    !generated.matchesTarget ||
    !isValidPersistedSelector(generated.selector)
  ) {
    return { ok: false, status: 'container-selector-failed' };
  }

  const fragile = isFragileContainerSelector(
    generated.selector,
    generated.strategy,
    generated.warnings,
  );
  let parentGuard: PersistedContainerParentGuard | undefined;
  if (fragile) {
    const computed = buildContainerParentGuard(parentElement);
    if (!computed) {
      return { ok: false, status: 'fragile-container-unverifiable' };
    }
    parentGuard = computed;
  }

  const itemStableClasses = Array.from(filterStableClasses(sampleElement))
    .sort()
    .slice(0, MAX_LIST_CONTAINER_CLASSES);

  const rule: DurableListContainerRule = {
    selector: generated.selector,
    strategy: generated.strategy,
    itemTag: sampleElement.tagName.toLowerCase(),
    itemStableClasses,
    sampleProfile: persistedSampleProfile,
    ...(parentGuard ? { parentGuard } : {}),
    warnings: fragile ? ['fragile-selector'] : [],
  };

  return { ok: true, rule };
}

/**
 * Resolves a persisted list container rule against the live document and scores
 * direct visible siblings using the exact same similarity logic as manual detection.
 * Fails closed when container is invalid/missing/ambiguous/mismatched or zero items match.
 * Never picks an arbitrary first sibling as a fake sample or forces it to `matched`.
 */
export function detectRepeatedCandidatesForRule(
  rule: DurableListContainerRule,
  doc: Document,
): DetectByRuleResult {
  if (!isCompletePersistedProfile(rule.sampleProfile)) {
    return { ok: false, status: 'container-structure-mismatch' };
  }
  if (!isValidPersistedSelector(rule.selector)) {
    return { ok: false, status: 'container-invalid' };
  }

  let nodes: NodeListOf<Element>;
  try {
    nodes = doc.querySelectorAll(rule.selector);
  } catch {
    return { ok: false, status: 'container-invalid' };
  }
  if (nodes.length === 0) {
    return { ok: false, status: 'container-missing' };
  }
  if (nodes.length > 1) {
    return { ok: false, status: 'container-ambiguous' };
  }

  const container = nodes[0]!;
  const win = doc.defaultView;
  const check = verifyContainerRuleMatch(rule, container, doc);
  if (!check.ok) {
    return check;
  }
  const fragile = isFragileContainerSelector(rule.selector, rule.strategy, rule.warnings);

  const baseline = fromPersistedStructuralProfile(rule.sampleProfile, rule.itemStableClasses);
  const candidates: RawListCandidate[] = [];
  const acceptedElements: Element[] = [];
  const seenElements = new Set<Element>();
  const warnings: string[] = [];

  let hiddenSkippedCount = 0;
  let scannedSiblingCount = 0;
  let truncated = false;
  let scanLimitReason: ListScanLimitReason = null;
  let matchedCount = 0;
  let firstMatchedElement: Element | null = null;

  let el: Element | null = container.firstElementChild;
  while (el !== null) {
    if (scannedSiblingCount >= MAX_LIST_SIBLINGS_SCANNED) {
      truncated = true;
      scanLimitReason = 'siblings';
      break;
    }
    const current = el;
    el = el.nextElementSibling;
    scannedSiblingCount += 1;

    if (seenElements.has(current)) continue;
    seenElements.add(current);

    if (current.tagName !== baseline.tagName) continue;
    if (current.tagName === 'TR' && current.closest('thead, tfoot')) continue;
    if (isNodeExcludedInLiveDom(current, win)) {
      hiddenSkippedCount += 1;
      continue;
    }
    if (hasAncestorOverlap(current, acceptedElements)) continue;

    const liveProfile = computeStructuralProfile(current);
    const score = scoreSiblingSimilarity(baseline, liveProfile);
    if (score < AMBIGUOUS_SCORE_THRESHOLD) {
      continue;
    }
    if (candidates.length >= MAX_LIST_CANDIDATES) {
      truncated = true;
      scanLimitReason = 'candidates';
      break;
    }

    const matchStatus: ListCandidateStatus =
      score >= MATCHED_SCORE_THRESHOLD ? 'matched' : 'ambiguous';
    if (matchStatus === 'matched') {
      matchedCount += 1;
      if (!firstMatchedElement) {
        firstMatchedElement = current;
      }
    }

    candidates.push({
      element: current,
      tagName: current.tagName.toLowerCase(),
      textPreview: extractCompactTextPreview(current, win),
      matchStatus,
      // Ambiguous candidates remain excluded by default.
      included: matchStatus === 'matched',
      score,
    });
    acceptedElements.push(current);
  }

  if (matchedCount === 0 || !firstMatchedElement) {
    return { ok: false, status: 'no-matching-items' };
  }

  if (truncated) {
    warnings.push(
      scanLimitReason === 'siblings' ? 'sibling-scan-limit-reached' : 'candidate-limit-reached',
    );
  }
  if (candidates.some((c) => c.matchStatus === 'ambiguous')) {
    warnings.push('ambiguous-candidates-found');
  }
  if (hiddenSkippedCount > 0) {
    warnings.push('hidden-candidates-skipped');
  }
  if (fragile) {
    warnings.push('fragile-selector');
  }

  return {
    ok: true,
    result: {
      sampleElement: firstMatchedElement,
      parentElement: container,
      parentSelector: rule.selector,
      parentTag: container.tagName.toLowerCase(),
      itemTag: rule.itemTag,
      candidates,
      hiddenSkippedCount,
      scannedSiblingCount,
      truncated,
      scanLimitReason,
      canStepUp: false,
      warnings,
    },
  };
}

function buildTableRowSignature(row: Element): TableRowSignature {
  const tags: string[] = [];
  const spans: number[] = [];
  let totalSpan = 0;
  let hasColspan = false;
  let truncated = false;

  // Bound total scanned sibling elements (not only TH/TD cells).
  let child = row.firstElementChild;
  let scanned = 0;
  while (child) {
    if (scanned >= MAX_LIST_PROFILE_NODES) {
      truncated = true;
      break;
    }
    scanned += 1;
    const tag = child.tagName;
    if (tag === 'TD' || tag === 'TH') {
      const rawSpan = child.getAttribute('colspan');
      const parsed = rawSpan ? Number.parseInt(rawSpan, 10) : 1;
      const span = Number.isFinite(parsed) && parsed >= 1 ? Math.min(parsed, 100) : 1;
      tags.push(tag);
      spans.push(span);
      totalSpan += span;
      if (span > 1) {
        hasColspan = true;
      }
    }
    child = child.nextElementSibling;
  }

  return {
    cellCount: tags.length,
    totalSpan,
    hasColspan,
    cellPattern: tags.join(','),
    spanPattern: spans.join(','),
    truncated,
  };
}

function computeStructuralProfile(el: Element): StructuralProfile {
  const childTagCounts = new Map<string, number>();
  let maxDepth = 0;
  let visited = 0;
  let directChildCount = 0;
  let profileTruncated = false;

  const stack: Array<{ node: Element; depth: number }> = [];
  let firstChild = el.firstElementChild;
  while (firstChild) {
    if (stack.length >= MAX_LIST_PROFILE_NODES) {
      profileTruncated = true;
      break;
    }
    directChildCount += 1;
    stack.push({ node: firstChild, depth: 1 });
    firstChild = firstChild.nextElementSibling;
  }

  while (stack.length > 0) {
    if (visited >= MAX_LIST_PROFILE_NODES) {
      profileTruncated = true;
      break;
    }
    const { node, depth } = stack.pop()!;
    visited += 1;
    if (depth > maxDepth) {
      maxDepth = depth;
    }
    const tag = node.tagName;
    childTagCounts.set(tag, (childTagCounts.get(tag) ?? 0) + 1);
    if (depth < 4) {
      let grandChild = node.firstElementChild;
      while (grandChild) {
        if (stack.length + visited >= MAX_LIST_PROFILE_NODES) {
          profileTruncated = true;
          break;
        }
        stack.push({ node: grandChild, depth: depth + 1 });
        grandChild = grandChild.nextElementSibling;
      }
    }
  }

  const tableRow = el.tagName === 'TR' ? buildTableRowSignature(el) : null;
  if (tableRow?.truncated) {
    profileTruncated = true;
  }

  return {
    tagName: el.tagName,
    stableClasses: filterStableClasses(el),
    childTagCounts,
    childCount: directChildCount,
    maxDepth,
    tableRow,
    profileTruncated,
  };
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) {
    return 1;
  }
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) {
      intersection += 1;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function tagMapCosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 && b.size === 0) {
    return 1;
  }
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const [tag, count] of a) {
    magA += count * count;
    const other = b.get(tag) ?? 0;
    dot += count * other;
  }
  for (const count of b.values()) {
    magB += count * count;
  }
  if (magA === 0 || magB === 0) {
    return 0;
  }
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

function scoreSiblingSimilarity(sample: StructuralProfile, sibling: StructuralProfile): number {
  if (sample.tagName !== sibling.tagName) {
    return 0;
  }

  // Incomplete structural profiles must never be promoted to definite `matched`.
  if (sample.profileTruncated || sibling.profileTruncated) {
    const capped = sample.tagName === 'TR' ? 0.4 : 0.5;
    return capped;
  }

  // Table rows require exact direct TH/TD cell sequence and colspan layout to be `matched`.
  // Structural mismatches (e.g., single colspan heading/spacer row vs th+td rows) are capped as ambiguous.
  if (sample.tagName === 'TR' && sample.tableRow && sibling.tableRow) {
    const a = sample.tableRow;
    const b = sibling.tableRow;
    if (a.cellCount === 0 || b.cellCount === 0) {
      return 0;
    }
    const exactLayout =
      a.cellCount === b.cellCount &&
      a.hasColspan === b.hasColspan &&
      a.cellPattern === b.cellPattern &&
      a.spanPattern === b.spanPattern;
    if (!exactLayout) {
      const hasSharedSpanOrTag = a.totalSpan === b.totalSpan || a.cellCount === b.cellCount;
      return hasSharedSpanOrTag ? 0.4 : 0.3;
    }
    const classSim = jaccardSimilarity(sample.stableClasses, sibling.stableClasses);
    const structSim = tagMapCosineSimilarity(sample.childTagCounts, sibling.childTagCounts);
    return Number((0.6 + structSim * 0.25 + classSim * 0.15).toFixed(3));
  }

  const hasClasses = sample.stableClasses.size > 0 || sibling.stableClasses.size > 0;
  const classSim = jaccardSimilarity(sample.stableClasses, sibling.stableClasses);
  const structSim = tagMapCosineSimilarity(sample.childTagCounts, sibling.childTagCounts);
  const maxDepth = Math.max(sample.maxDepth, sibling.maxDepth, 1);
  const depthSim = Math.min(sample.maxDepth, sibling.maxDepth) / maxDepth;

  // Give higher weight to structure when neither element uses stable semantic classes.
  const score = hasClasses
    ? classSim * 0.45 + structSim * 0.4 + depthSim * 0.15
    : structSim * 0.75 + depthSim * 0.25;

  return Number(Math.max(0, Math.min(1, score)).toFixed(3));
}

function extractCompactTextPreview(el: Element, win: Window | null): string {
  const parts: string[] = [];
  let length = 0;
  let rawCharsProcessed = 0;
  let visitedNodes = 0;

  // Bounded DFS counting ALL visited nodes (elements, empty wrappers, and text nodes)
  // and capping raw characters inspected before whitespace normalization.
  const stack: Node[] = [];
  if (el.firstChild) {
    stack.push(el.firstChild);
  }

  while (
    stack.length > 0 &&
    visitedNodes < MAX_LIST_PREVIEW_NODES &&
    length < MAX_LIST_PREVIEW_CHARS + 24 &&
    rawCharsProcessed < MAX_LIST_PREVIEW_RAW_CHARS
  ) {
    const node = stack.pop()!;
    visitedNodes += 1;

    if (node.nextSibling) {
      stack.push(node.nextSibling);
    }

    if (node.nodeType === Node.ELEMENT_NODE) {
      if (!isNodeExcludedInLiveDom(node, win) && node.firstChild) {
        stack.push(node.firstChild);
      }
      continue;
    }

    if (node.nodeType === Node.TEXT_NODE) {
      if (isNodeExcludedInLiveDom(node, win)) {
        continue;
      }
      const raw = node.nodeValue ?? '';
      if (!raw) {
        continue;
      }
      const remainingRaw = MAX_LIST_PREVIEW_RAW_CHARS - rawCharsProcessed;
      const slice = raw.length > remainingRaw ? raw.slice(0, remainingRaw) : raw;
      rawCharsProcessed += slice.length;
      const normalized = slice.replace(/\s+/g, ' ').trim();
      if (normalized) {
        parts.push(normalized);
        length += normalized.length + 1;
      }
    }
  }

  const joined = parts.join(' ').trim();
  if (joined.length > MAX_LIST_PREVIEW_CHARS) {
    return `${joined.slice(0, MAX_LIST_PREVIEW_CHARS).trimEnd()}…`;
  }
  return joined;
}

function escapeSimpleIdent(ident: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(ident);
  }
  return ident.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

/**
 * Builds a bounded display/label selector for the parent container in O(1) without
 * running document-wide querySelectorAll scans on large DOM trees.
 */
function buildBoundedParentSelector(parent: Element, doc: Document): string {
  const rawId = parent.id?.trim();
  if (
    rawId &&
    rawId.length <= 48 &&
    isStableListClass(rawId) &&
    doc.getElementById(rawId) === parent
  ) {
    return `#${escapeSimpleIdent(rawId)}`;
  }
  const tag = parent.tagName.toLowerCase();
  const classes = Array.from(filterStableClasses(parent)).slice(0, 2);
  if (classes.length > 0) {
    return `${tag}.${classes.map(escapeSimpleIdent).join('.')}`;
  }
  return tag;
}

function hasAncestorOverlap(el: Element, existing: Element[]): boolean {
  for (let i = 0; i < existing.length; i += 1) {
    const other = existing[i]!;
    if (other.contains(el) || el.contains(other)) {
      return true;
    }
  }
  return false;
}

export function canStepUpFrom(sample: Element): boolean {
  const parent = sample.parentElement;
  if (!parent || NON_ITEM_PARENT_TAGS.has(parent.tagName)) {
    return false;
  }
  const grandParent = parent.parentElement;
  if (!grandParent || NON_ITEM_PARENT_TAGS.has(grandParent.tagName)) {
    return false;
  }
  return true;
}

/**
 * Deterministically detects structurally similar visible sibling items under the
 * sample element's parent with strict bounds on DOM scan, allocation, and comparison cost.
 * Never mutates the host DOM or counts nested ancestor/descendant items twice.
 */
export function detectRepeatedCandidates(
  sampleElement: Element,
  doc: Document,
): ListDetectionResult | null {
  if (!sampleElement.isConnected) {
    return null;
  }
  const parentElement = sampleElement.parentElement;
  if (!parentElement || parentElement.tagName === 'HTML') {
    return null;
  }
  // Reject table header/footer rows explicitly so callers never mount an empty scope overlay.
  if (sampleElement.tagName === 'TR' && sampleElement.closest('thead, tfoot')) {
    return null;
  }

  const win = doc.defaultView;
  if (isNodeExcludedInLiveDom(sampleElement, win)) {
    return null;
  }

  const sampleProfile = computeStructuralProfile(sampleElement);
  const candidates: RawListCandidate[] = [];
  const acceptedElements: Element[] = [];
  const seenElements = new Set<Element>();
  const warnings: string[] = [];

  let hiddenSkippedCount = 0;
  let scannedSiblingCount = 0;
  let truncated = false;
  let scanLimitReason: ListScanLimitReason = null;
  let sampleIncluded = false;

  // Stream direct children via nextElementSibling so huge containers never allocate full arrays.
  let el: Element | null = parentElement.firstElementChild;
  while (el !== null) {
    if (scannedSiblingCount >= MAX_LIST_SIBLINGS_SCANNED) {
      truncated = true;
      scanLimitReason = 'siblings';
      break;
    }
    const current = el;
    el = el.nextElementSibling;
    scannedSiblingCount += 1;

    if (seenElements.has(current)) {
      continue;
    }
    seenElements.add(current);

    if (current.tagName !== sampleProfile.tagName) {
      continue;
    }

    if (current.tagName === 'TR' && current.closest('thead, tfoot')) {
      continue;
    }

    if (isNodeExcludedInLiveDom(current, win)) {
      hiddenSkippedCount += 1;
      continue;
    }

    if (hasAncestorOverlap(current, acceptedElements)) {
      continue;
    }

    const isSample = current === sampleElement;
    const score = isSample
      ? 1
      : scoreSiblingSimilarity(sampleProfile, computeStructuralProfile(current));

    if (!isSample && score < AMBIGUOUS_SCORE_THRESHOLD) {
      continue;
    }

    if (candidates.length >= MAX_LIST_CANDIDATES) {
      truncated = true;
      scanLimitReason = 'candidates';
      break;
    }

    const matchStatus: ListCandidateStatus =
      isSample || score >= MATCHED_SCORE_THRESHOLD ? 'matched' : 'ambiguous';

    candidates.push({
      element: current,
      tagName: current.tagName.toLowerCase(),
      textPreview: extractCompactTextPreview(current, win),
      matchStatus,
      // Ambiguous candidates are excluded by default until explicitly opted in by the user.
      included: matchStatus === 'matched',
      score,
    });
    acceptedElements.push(current);
    if (isSample) {
      sampleIncluded = true;
    }
  }

  // Always retain the selected sample element inside the candidate set even if it sat
  // at index >= MAX_LIST_CANDIDATES or beyond MAX_LIST_SIBLINGS_SCANNED.
  if (!sampleIncluded) {
    const sampleEntry: RawListCandidate = {
      element: sampleElement,
      tagName: sampleElement.tagName.toLowerCase(),
      textPreview: extractCompactTextPreview(sampleElement, win),
      matchStatus: 'matched',
      included: true,
      score: 1,
    };
    if (candidates.length >= MAX_LIST_CANDIDATES) {
      candidates[candidates.length - 1] = sampleEntry;
    } else {
      candidates.unshift(sampleEntry);
    }
  }

  if (truncated) {
    warnings.push(
      scanLimitReason === 'siblings' ? 'sibling-scan-limit-reached' : 'candidate-limit-reached',
    );
  }
  if (candidates.some((c) => c.matchStatus === 'ambiguous')) {
    warnings.push('ambiguous-candidates-found');
  }
  if (hiddenSkippedCount > 0) {
    warnings.push('hidden-candidates-skipped');
  }

  return {
    sampleElement,
    parentElement,
    parentSelector: buildBoundedParentSelector(parentElement, doc),
    parentTag: parentElement.tagName.toLowerCase(),
    itemTag: sampleElement.tagName.toLowerCase(),
    candidates,
    hiddenSkippedCount,
    scannedSiblingCount,
    truncated,
    scanLimitReason,
    canStepUp: canStepUpFrom(sampleElement),
    warnings,
  };
}
