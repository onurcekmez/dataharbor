import { isNodeExcludedInLiveDom } from './visibility';

export const MAX_LIST_CANDIDATES = 100;
export const MAX_LIST_SIBLINGS_SCANNED = 500;
export const MAX_LIST_PROFILE_NODES = 64;
export const MAX_LIST_PREVIEW_CHARS = 120;
export const MAX_LIST_PREVIEW_NODES = 64;
export const MAX_LIST_PREVIEW_RAW_CHARS = 512;
const MAX_CLASS_TOKENS_INSPECTED = 32;

const MATCHED_SCORE_THRESHOLD = 0.65;
const AMBIGUOUS_SCORE_THRESHOLD = 0.25;
const NON_ITEM_PARENT_TAGS = new Set(['HTML', 'BODY', 'HEAD', 'SCRIPT', 'STYLE']);
const DYNAMIC_CLASS_REGEX = /^(css|sc|jsx|tw|chakra|Mui|radix|ng|svelte|astro)-|_[a-zA-Z0-9]{5,}$|^[a-z0-9]{10,}$/i;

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

function filterStableClasses(el: Element): Set<string> {
  const result = new Set<string>();
  const len = Math.min(el.classList.length, MAX_CLASS_TOKENS_INSPECTED);
  for (let i = 0; i < len && result.size < 16; i += 1) {
    const raw = el.classList.item(i);
    if (!raw) {
      continue;
    }
    const cls = raw.trim();
    if (!cls || cls.length > 40 || DYNAMIC_CLASS_REGEX.test(cls)) {
      continue;
    }
    // Skip classes that look like random hashes or pure digits.
    if (/^\d+$/.test(cls) || /[0-9]{5,}/.test(cls)) {
      continue;
    }
    result.add(cls);
  }
  return result;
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
    !DYNAMIC_CLASS_REGEX.test(rawId) &&
    !/[0-9]{5,}/.test(rawId) &&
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
