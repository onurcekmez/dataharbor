import type { PageContextToken } from '../core/contracts/messages';
import {
  MAX_LIST_CANDIDATES,
  MAX_LIST_SIBLINGS_SCANNED,
  buildDurableContainerRule,
  detectRepeatedCandidates,
  detectRepeatedCandidatesForRule,
  verifyContainerRuleMatch,
  type BuildContainerRuleResult,
  type DurableListContainerRule,
  type ListCandidateStatus,
  type ListScanLimitReason,
  type PersistedContainerParentGuard,
} from '../core/extraction/listDetection';
import { isNodeExcludedInLiveDom } from '../core/extraction/visibility';
import {
  extractListRows,
  resolveRelativeFieldSelector,
  revalidateListFieldRules,
  type ListFieldRule,
  type ListFieldValidationItem,
  type ListRowTarget,
  type ListRowsExtractionResult,
  type ResolveListFieldResult,
} from '../core/extraction/listExtraction';
import { createOwnedHost, isMatchingOverlayToken, removeOwnedHost } from './overlayLifecycle';

export const LIST_OVERLAY_HOST_ID = 'dataharbor-list-overlay-host';
export const LIST_LEASE_INTERVAL_MS = 5_000;
export const MAX_LIST_LEASE_CHECKS = 36;

export type ListOverlayCancelReason =
  | 'escape'
  | 'cancel'
  | 'navigation'
  | 'panel-closed'
  | 'lease-expired';

export type ListScopePurpose = 'manual' | 'template' | 'repair';

export type ListCandidateIssue = 'removed' | 'hidden' | 'moved' | 'replaced';

export interface ListOverlayMessages {
  bannerHint: string;
  cancel: string;
  sampleBadge: string;
  ambiguousBadge: string;
}

export interface ListCandidateDTO {
  candidateId: string;
  index: number;
  tagName: string;
  textPreview: string;
  matchStatus: ListCandidateStatus;
  included: boolean;
  score: number;
  issue?: ListCandidateIssue;
}

export interface ListScopeSnapshotDTO {
  scopeSessionId: string;
  parentSelector: string;
  parentTag: string;
  itemTag: string;
  sampleCandidateId: string;
  candidates: ListCandidateDTO[];
  candidateCount: number;
  includedCount: number;
  ambiguousCount: number;
  hiddenSkippedCount: number;
  scannedSiblingCount: number;
  truncated: boolean;
  scanLimitReason: ListScanLimitReason;
  maxCandidates: number;
  maxSiblingsScanned: number;
  canStepUp: boolean;
  canStepDown: boolean;
  warnings: string[];
  purpose?: ListScopePurpose;
  templateId?: string;
  templateRevision?: number;
}

export interface ListScopeActionResult {
  ok: boolean;
  status:
    | 'detected'
    | 'updated'
    | 'validated'
    | 'cleared'
    | 'sample-excluded'
    | 'stale-candidates'
    | 'no-parent'
    | 'no-child-history'
    | 'target-removed'
    | 'target-hidden'
    | 'container-invalid'
    | 'container-missing'
    | 'container-ambiguous'
    | 'container-hidden'
    | 'container-structure-mismatch'
    | 'no-matching-items'
    | 'stale-context'
    | 'error';
  snapshot?: ListScopeSnapshotDTO;
  invalidCandidateIds?: string[];
  message?: string;
}

interface CandidateFingerprint {
  keyAttrHash: number;
  structureHash: number;
  contentHash: number;
  incomplete: boolean;
}

const MAX_FINGERPRINT_ELEMENTS = 48;
const MAX_FINGERPRINT_TEXT_NODES = 128;
const MAX_FINGERPRINT_CHILD_NODES = 176;
const MAX_FINGERPRINT_TEXT_CHARS = 512;
const MAX_FINGERPRINT_RAW_TEXT_SCAN = 4096;
const MAX_FINGERPRINT_URLS = 16;
const MAX_FINGERPRINT_ATTRS_PER_ELEMENT = 32;
const FINGERPRINT_KEY_ATTRS = [
  'id',
  'data-id',
  'data-key',
  'data-item-id',
  'data-row-id',
  'data-sku',
] as const;
const FINGERPRINT_URL_ATTRS = new Set(['href', 'src', 'srcset']);
const FINGERPRINT_FORM_VALUE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION']);
const FINGERPRINT_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

function fnv1aStep(hash: number, value: string): number {
  let h = hash >>> 0;
  for (let i = 0; i < value.length; i += 1) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function normalizeBoundedText(
  raw: string,
  remainingChars: number,
): { ok: true; text: string } | { ok: false } {
  if (raw.length > MAX_FINGERPRINT_RAW_TEXT_SCAN) {
    return { ok: false };
  }
  if (raw.length <= remainingChars) {
    return { ok: true, text: raw.replace(/\s+/g, ' ').trim() };
  }
  // Bounded whitespace-collapsing scan so huge single text nodes never trigger unbounded regex work.
  let out = '';
  let lastWasWs = true;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (/\s/.test(ch)) {
      if (!lastWasWs) {
        lastWasWs = true;
      }
      continue;
    }
    if (lastWasWs && out.length > 0) {
      if (out.length >= remainingChars) {
        return { ok: false };
      }
      out += ' ';
    }
    if (out.length >= remainingChars) {
      return { ok: false };
    }
    out += ch;
    lastWasWs = false;
  }
  return { ok: true, text: out };
}

function captureCandidateFingerprint(el: Element): CandidateFingerprint {
  let keyAttrHash = 0x811c9dc5;
  for (const attr of FINGERPRINT_KEY_ATTRS) {
    const val = el.getAttribute(attr);
    if (val !== null) {
      keyAttrHash = fnv1aStep(keyAttrHash, `${attr}=${val}\0`);
    }
  }

  let structureHash = 0x811c9dc5;
  let contentHash = 0x811c9dc5;
  let urlCount = 0;
  let textNodes = 0;
  let textChars = 0;
  let visitedChildNodes = 0;
  let incomplete = false;

  const stack: Array<{ node: Element; depth: number; childIndex: number }> = [
    { node: el, depth: 0, childIndex: 0 },
  ];
  let visited = 0;
  while (stack.length > 0 && visited < MAX_FINGERPRINT_ELEMENTS) {
    const current = stack.pop()!;
    const node = current.node;
    if (FINGERPRINT_SKIP_TAGS.has(node.tagName)) {
      continue;
    }
    visited += 1;

    // Hash sorted classes so selector-relevant swaps (e.g. .title <-> .price) are always detected.
    const sortedClasses =
      node.classList && node.classList.length > 0 ? Array.from(node.classList).sort().join(' ') : '';
    structureHash = fnv1aStep(
      structureHash,
      `${current.depth}:${current.childIndex}:${node.tagName}:${node.children.length}:c=${sortedClasses}\0`,
    );

    const attrs = node.attributes;
    if (attrs && attrs.length > 0) {
      if (attrs.length > MAX_FINGERPRINT_ATTRS_PER_ELEMENT) {
        incomplete = true;
      } else {
        const isFormControl = FINGERPRINT_FORM_VALUE_TAGS.has(node.tagName);
        const names: string[] = [];
        for (let i = 0; i < attrs.length; i += 1) {
          const name = attrs[i]!.name.toLowerCase();
          if (name === 'class' || name === 'style') {
            continue;
          }
          if (isFormControl && name === 'value') {
            continue;
          }
          names.push(name);
        }
        names.sort();
        for (const name of names) {
          const val = node.getAttribute(name) ?? '';
          if (FINGERPRINT_URL_ATTRS.has(name)) {
            if (urlCount >= MAX_FINGERPRINT_URLS) {
              incomplete = true;
              continue;
            }
            contentHash = fnv1aStep(contentHash, `${node.tagName}:${name}=${val.trim()}\0`);
            urlCount += 1;
          } else {
            structureHash = fnv1aStep(structureHash, `a:${name}=${val}\0`);
          }
        }
      }
    }

    // Bind text directly to this element's exact structural position (including empty sibling slots)
    // so moving text across same-tag siblings or around inline elements cannot collide.
    contentHash = fnv1aStep(
      contentHash,
      `el:${current.depth}:${current.childIndex}:${node.tagName}\0`,
    );

    let childSlot = 0;
    for (let c = node.firstChild; c !== null; c = c.nextSibling) {
      if (visitedChildNodes >= MAX_FINGERPRINT_CHILD_NODES) {
        incomplete = true;
        break;
      }
      visitedChildNodes += 1;
      if (c.nodeType === Node.ELEMENT_NODE) {
        if (!FINGERPRINT_SKIP_TAGS.has((c as Element).tagName)) {
          contentHash = fnv1aStep(contentHash, `e:${childSlot}\0`);
          childSlot += 1;
        }
      } else if (c.nodeType === Node.TEXT_NODE) {
        if (textNodes >= MAX_FINGERPRINT_TEXT_NODES) {
          incomplete = true;
          break;
        }
        textNodes += 1;
        const remaining = MAX_FINGERPRINT_TEXT_CHARS - textChars;
        const res = normalizeBoundedText(c.nodeValue ?? '', remaining);
        if (!res.ok) {
          incomplete = true;
          break;
        }
        if (res.text.length > 0) {
          contentHash = fnv1aStep(contentHash, `t:${childSlot}:${res.text}\0`);
          textChars += res.text.length;
          childSlot += 1;
        }
      }
    }
    if (incomplete) {
      break;
    }

    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const child = node.children[i];
      if (child && !FINGERPRINT_SKIP_TAGS.has(child.tagName)) {
        stack.push({ node: child, depth: current.depth + 1, childIndex: i });
      }
    }
  }
  if (stack.length > 0) {
    incomplete = true;
  }

  return {
    keyAttrHash: keyAttrHash >>> 0,
    structureHash: structureHash >>> 0,
    contentHash: contentHash >>> 0,
    incomplete,
  };
}

function fingerprintsMatch(a: CandidateFingerprint, b: CandidateFingerprint): boolean {
  if (a.incomplete || b.incomplete) {
    return false;
  }
  return (
    a.keyAttrHash === b.keyAttrHash &&
    a.structureHash === b.structureHash &&
    a.contentHash === b.contentHash
  );
}

/**
 * Flags any connected same-parent candidate involved in a relative DOM order inversion
 * compared to the original detection order. Removals alone never cause false inversions.
 */
function detectReorderedCandidateIds(
  items: ReadonlyArray<{ candidateId: string; index: number; element: Element }>,
): Set<string> {
  const reordered = new Set<string>();
  if (items.length < 2) {
    return reordered;
  }

  const liveOrder = [...items].sort((a, b) => {
    if (a.element === b.element) {
      return 0;
    }
    const pos = a.element.compareDocumentPosition(b.element);
    if (pos & Node.DOCUMENT_POSITION_FOLLOWING) {
      return -1;
    }
    if (pos & Node.DOCUMENT_POSITION_PRECEDING) {
      return 1;
    }
    return a.index - b.index;
  });

  const n = liveOrder.length;
  const prefixMax = new Array<number>(n);
  let maxSoFar = -Infinity;
  for (let i = 0; i < n; i += 1) {
    prefixMax[i] = maxSoFar;
    if (liveOrder[i]!.index > maxSoFar) {
      maxSoFar = liveOrder[i]!.index;
    }
  }

  let minSoFar = Infinity;
  for (let i = n - 1; i >= 0; i -= 1) {
    const idx = liveOrder[i]!.index;
    if (idx < prefixMax[i]! || idx > minSoFar) {
      reordered.add(liveOrder[i]!.candidateId);
    }
    if (idx < minSoFar) {
      minSoFar = idx;
    }
  }

  return reordered;
}

interface TrackedCandidate {
  candidateId: string;
  index: number;
  ref: WeakRef<Element>;
  tagName: string;
  textPreview: string;
  matchStatus: ListCandidateStatus;
  included: boolean;
  score: number;
  fingerprint: CandidateFingerprint;
  issue?: ListCandidateIssue;
}

export interface ListScopeOverlayCallbacks {
  onCancel: (token: PageContextToken, reason: ListOverlayCancelReason) => void;
  onLeaseCheck?: (token: PageContextToken) => Promise<{ active: boolean; reason?: ListOverlayCancelReason }>;
}

export interface ListScopeOverlayController {
  detect: (
    sampleElement: Element,
    token: PageContextToken,
    messages?: ListOverlayMessages,
    purpose?: 'manual' | 'repair',
  ) => ListScopeActionResult;
  step: (
    direction: 'up' | 'down',
    expectedScopeSessionId: string,
    token: PageContextToken,
    messages?: ListOverlayMessages,
  ) => ListScopeActionResult;
  updateIncluded: (
    expectedScopeSessionId: string,
    excludedIds: string[],
    includedAmbiguousIds: string[],
  ) => ListScopeActionResult;
  revalidate: (
    expectedScopeSessionId: string,
    includedIds: string[],
    confirmAndClearOverlay?: boolean,
  ) => ListScopeActionResult;
  clear: (expectedToken?: Partial<Pick<PageContextToken, 'requestId' | 'sessionGen' | 'documentId'>>) => {
    ok: boolean;
    removed: boolean;
    reason?: 'token-mismatch';
  };
  resolveListField: (
    expectedScopeSessionId: string,
    targetElement: Element,
    baseUrl: string,
  ) => ResolveListFieldResult | { ok: false; status: 'stale-context'; message: string };
  extractRows: (
    expectedScopeSessionId: string,
    confirmedCandidateIds: string[],
    fields: ListFieldRule[],
    baseUrl: string,
    pageTitle: string,
  ) => ListRowsExtractionResult | { ok: false; status: 'not-confirmed' | 'template-scope-mismatch' | 'stale-context' | 'error'; message: string };
  detectByRule: (
    rule: DurableListContainerRule,
    templateBinding: { templateId: string; templateRevision: number } | null,
    token: PageContextToken,
    messages?: ListOverlayMessages,
  ) => ListScopeActionResult;
  revalidateFields: (
    expectedScopeSessionId: string,
    fields: ListFieldRule[],
    baseUrl: string,
  ) =>
    | { ok: true; status: 'validated'; scopeSessionId: string; results: ListFieldValidationItem[] }
    | { ok: false; status: 'not-confirmed' | 'repair-scope-mismatch' | 'stale-context'; message: string };
  buildContainerRule: (
    expectedScopeSessionId: string,
  ) => BuildContainerRuleResult | { ok: false; status: 'not-confirmed' | 'template-scope-mismatch' | 'stale-context'; message?: string };
  extractRowsForTemplate: (
    expectedScopeSessionId: string,
    confirmedCandidateIds: string[],
    templateBinding: {
      templateId: string;
      templateRevision: number;
      templateName: string;
      containerSelector: string;
      containerStrategy: DurableListContainerRule['strategy'];
      containerWarnings: Array<'fragile-selector'>;
      parentGuard?: PersistedContainerParentGuard;
    },
    fields: ListFieldRule[],
    baseUrl: string,
    pageTitle: string,
  ) =>
    | ListRowsExtractionResult
    | { ok: false; status: 'not-confirmed' | 'template-scope-mismatch' | 'container-mismatch' | 'stale-context' | 'error'; message: string };
  isOverlayMounted: () => boolean;
  isScopeConfirmed: () => boolean;
  getBoxCount: () => number;
  getScopeSessionId: () => string | null;
}

const DEFAULT_MESSAGES: ListOverlayMessages = {
  bannerHint: 'Review highlighted list items in the DataHarbor panel (Esc to cancel)',
  cancel: 'Cancel',
  sampleBadge: 'Sample',
  ambiguousBadge: 'Ambiguous',
};

const NON_ITEM_TAGS = new Set(['HTML', 'BODY', 'HEAD', 'SCRIPT', 'STYLE']);

function nextScopeId(prefix: string): string {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createListScopeOverlayController(
  callbacks: ListScopeOverlayCallbacks,
): ListScopeOverlayController {
  let activeToken: PageContextToken | null = null;
  let mountedHref: string | null = null;
  let activeMessages: ListOverlayMessages = DEFAULT_MESSAGES;
  let scopeSessionId: string | null = null;
  let parentRef: WeakRef<Element> | null = null;
  let sampleRef: WeakRef<Element> | null = null;
  let sampleCandidateId = '';
  let parentSelector = '';
  let parentTag = '';
  let itemTag = '';
  let hiddenSkippedCount = 0;
  let scannedSiblingCount = 0;
  let truncated = false;
  let scanLimitReason: ListScanLimitReason = null;
  let canStepUp = false;
  let warnings: string[] = [];
  let isConfirmed = false;
  let confirmedCandidateIds = new Set<string>();
  let scopeTemplateBinding: { templateId: string; templateRevision: number } | null = null;
  let scopePurpose: ListScopePurpose | null = null;

  // Separate WeakRef registry isolated from elementPicker's 32-item Fields registry.
  const trackedCandidates = new Map<string, TrackedCandidate>();
  // Exact navigation trail so Step Down never guesses a random child element.
  let ancestorTrail: WeakRef<Element>[] = [];

  let ownedHost: HTMLElement | null = null;
  let boxesContainer: HTMLDivElement | null = null;
  let rafId: number | null = null;
  let observer: MutationObserver | null = null;
  let leaseTimerId: ReturnType<typeof setInterval> | null = null;
  let leaseDeadlineId: ReturnType<typeof setTimeout> | null = null;
  let leaseDeadlineAt = 0;
  let leaseCheckCount = 0;
  let leaseCheckInFlight = false;
  let mountSequence = 0;

  let keydownHandler: ((event: KeyboardEvent) => void) | null = null;
  let scrollOrResizeHandler: (() => void) | null = null;
  let navigationHandler: (() => void) | null = null;

  const boxElements = new Map<string, HTMLDivElement>();

  const detachOverlayVisualListeners = (): void => {
    if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (keydownHandler) {
      window.removeEventListener('keydown', keydownHandler, true);
      keydownHandler = null;
    }
    if (scrollOrResizeHandler) {
      window.removeEventListener('scroll', scrollOrResizeHandler, true);
      window.removeEventListener('resize', scrollOrResizeHandler);
      scrollOrResizeHandler = null;
    }
  };

  const detachScopeLifecycle = (): void => {
    if (leaseTimerId !== null) {
      clearInterval(leaseTimerId);
      leaseTimerId = null;
    }
    if (leaseDeadlineId !== null) {
      clearTimeout(leaseDeadlineId);
      leaseDeadlineId = null;
    }
    leaseDeadlineAt = 0;
    leaseCheckCount = 0;
    leaseCheckInFlight = false;
    mountSequence += 1;
    if (navigationHandler) {
      window.removeEventListener('pagehide', navigationHandler);
      window.removeEventListener('hashchange', navigationHandler);
      window.removeEventListener('popstate', navigationHandler);
      navigationHandler = null;
    }
  };

  const startScopeLifecycle = (token: PageContextToken): void => {
    detachScopeLifecycle();
    navigationHandler = () => {
      cancelAndCleanup('navigation');
    };
    window.addEventListener('pagehide', navigationHandler);
    window.addEventListener('hashchange', navigationHandler);
    window.addEventListener('popstate', navigationHandler);

    if (callbacks.onLeaseCheck) {
      const expectedRequestId = token.requestId;
      const currentMountSeq = mountSequence;
      const maxLeaseMs = LIST_LEASE_INTERVAL_MS * MAX_LIST_LEASE_CHECKS;
      leaseDeadlineAt = Date.now() + maxLeaseMs;
      leaseCheckCount = 0;

      leaseDeadlineId = setTimeout(() => {
        if (currentMountSeq !== mountSequence || activeToken?.requestId !== expectedRequestId) {
          return;
        }
        cancelAndCleanup('lease-expired');
      }, maxLeaseMs);

      leaseTimerId = setInterval(() => {
        if (currentMountSeq !== mountSequence || activeToken?.requestId !== expectedRequestId) {
          return;
        }
        if (mountedHref !== null && window.location.href !== mountedHref) {
          cancelAndCleanup('navigation');
          return;
        }
        if (Date.now() >= leaseDeadlineAt || leaseCheckCount >= MAX_LIST_LEASE_CHECKS) {
          cancelAndCleanup('lease-expired');
          return;
        }
        if (leaseCheckInFlight) {
          return;
        }
        leaseCheckCount += 1;
        const checkToken = activeToken;
        leaseCheckInFlight = true;
        callbacks
          .onLeaseCheck!(checkToken)
          .then((result) => {
            if (currentMountSeq !== mountSequence || activeToken?.requestId !== expectedRequestId) {
              return;
            }
            if (!result.active) {
              cancelAndCleanup(result.reason ?? 'panel-closed');
            }
          })
          .catch(() => {
            if (currentMountSeq !== mountSequence || activeToken?.requestId !== expectedRequestId) {
              return;
            }
            cancelAndCleanup('panel-closed');
          })
          .finally(() => {
            if (currentMountSeq === mountSequence) {
              leaseCheckInFlight = false;
            }
          });
      }, LIST_LEASE_INTERVAL_MS);
    }
  };

  // Unmounts only the visual overlay; preserves bounded lease + navigation cleanup
  // so confirmed transient scope registries cannot leak after SW suspension.
  const unmountOverlayOnly = (): boolean => {
    detachOverlayVisualListeners();
    boxesContainer = null;
    boxElements.clear();
    const removed = removeOwnedHost(ownedHost);
    ownedHost = null;
    return removed;
  };

  const resetScopeState = (): void => {
    scopeSessionId = null;
    parentRef = null;
    sampleRef = null;
    sampleCandidateId = '';
    parentSelector = '';
    parentTag = '';
    itemTag = '';
    hiddenSkippedCount = 0;
    scannedSiblingCount = 0;
    truncated = false;
    scanLimitReason = null;
    canStepUp = false;
    warnings = [];
    trackedCandidates.clear();
    ancestorTrail = [];
    isConfirmed = false;
    confirmedCandidateIds = new Set<string>();
    scopeTemplateBinding = null;
    scopePurpose = null;
    activeToken = null;
    mountedHref = null;
  };

  const fullCleanup = (): boolean => {
    detachScopeLifecycle();
    const removed = unmountOverlayOnly();
    resetScopeState();
    return removed;
  };

  const cancelAndCleanup = (reason: ListOverlayCancelReason): void => {
    const token = activeToken;
    fullCleanup();
    if (token) {
      callbacks.onCancel(token, reason);
    }
  };

  const buildSnapshot = (): ListScopeSnapshotDTO => {
    const list: ListCandidateDTO[] = [];
    let includedCount = 0;
    let ambiguousCount = 0;

    for (const c of trackedCandidates.values()) {
      if (c.included && !c.issue) {
        includedCount += 1;
      }
      if (c.matchStatus === 'ambiguous') {
        ambiguousCount += 1;
      }
      list.push({
        candidateId: c.candidateId,
        index: c.index,
        tagName: c.tagName,
        textPreview: c.textPreview,
        matchStatus: c.matchStatus,
        included: c.included,
        score: c.score,
        ...(c.issue ? { issue: c.issue } : {}),
      });
    }

    return {
      scopeSessionId: scopeSessionId ?? '',
      parentSelector,
      parentTag,
      itemTag,
      sampleCandidateId,
      candidates: list,
      candidateCount: list.length,
      includedCount,
      ambiguousCount,
      hiddenSkippedCount,
      scannedSiblingCount,
      truncated,
      scanLimitReason,
      maxCandidates: MAX_LIST_CANDIDATES,
      maxSiblingsScanned: MAX_LIST_SIBLINGS_SCANNED,
      canStepUp,
      canStepDown: ancestorTrail.length > 0,
      warnings: [...warnings],
      ...(scopePurpose ? { purpose: scopePurpose } : {}),
      ...(scopeTemplateBinding
        ? {
            templateId: scopeTemplateBinding.templateId,
            templateRevision: scopeTemplateBinding.templateRevision,
          }
        : {}),
    };
  };

  const updateBoxesGeometry = (): void => {
    if (!boxesContainer) {
      return;
    }
    const winH = window.innerHeight || 0;
    const winW = window.innerWidth || 0;

    for (const c of trackedCandidates.values()) {
      let box = boxElements.get(c.candidateId);
      const el = c.ref.deref() ?? null;
      if (!el || !el.isConnected || c.issue) {
        if (box) {
          box.style.display = 'none';
        }
        continue;
      }
      const rect = el.getBoundingClientRect();
      const offscreen =
        winH > 0 && winW > 0 && (rect.bottom < 0 || rect.top > winH || rect.right < 0 || rect.left > winW);
      if ((rect.width <= 0 && rect.height <= 0) || offscreen) {
        if (box) {
          box.style.display = 'none';
        }
        continue;
      }
      if (!box) {
        box = document.createElement('div');
        box.className = 'box';
        box.setAttribute('aria-hidden', 'true');
        boxesContainer.appendChild(box);
        boxElements.set(c.candidateId, box);
      }

      const isSample = c.candidateId === sampleCandidateId;
      box.className = 'box';
      if (isSample && c.included) {
        box.classList.add('box-sample');
      } else if (c.included) {
        box.classList.add('box-included');
      } else if (c.matchStatus === 'ambiguous') {
        box.classList.add('box-ambiguous');
      } else {
        box.classList.add('box-excluded');
      }

      box.style.display = 'block';
      box.style.top = `${rect.top}px`;
      box.style.left = `${rect.left}px`;
      box.style.width = `${rect.width}px`;
      box.style.height = `${rect.height}px`;
    }
  };

  const scheduleGeometryUpdate = (): void => {
    if (rafId !== null) {
      return;
    }
    if (typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updateBoxesGeometry();
      });
    } else {
      updateBoxesGeometry();
    }
  };

  const hasUrlChanged = (): boolean => {
    return mountedHref !== null && window.location.href !== mountedHref;
  };

  const evaluateTargetDrift = (
    targets: ReadonlyArray<{ candidateId: string; tracked: TrackedCandidate }>,
    parent: Element | null,
    win: Window | null,
  ): Map<string, ListCandidateIssue> => {
    const issues = new Map<string, ListCandidateIssue>();
    const parentGone = !parent || !parent.isConnected;
    const orderCheckItems: Array<{ candidateId: string; index: number; element: Element }> = [];

    for (const { candidateId, tracked } of targets) {
      const el = tracked.ref.deref() ?? null;
      if (parentGone || !el || !el.isConnected) {
        issues.set(candidateId, 'removed');
        continue;
      }
      if (el.parentElement !== parent) {
        issues.set(candidateId, 'moved');
        continue;
      }
      if (isNodeExcludedInLiveDom(el, win)) {
        issues.set(candidateId, 'hidden');
        continue;
      }
      orderCheckItems.push({ candidateId, index: tracked.index, element: el });
    }

    const reorderedIds = detectReorderedCandidateIds(orderCheckItems);
    for (const { candidateId, element } of orderCheckItems) {
      if (reorderedIds.has(candidateId)) {
        issues.set(candidateId, 'moved');
        continue;
      }
      const tracked = trackedCandidates.get(candidateId);
      if (tracked && !fingerprintsMatch(tracked.fingerprint, captureCandidateFingerprint(element))) {
        issues.set(candidateId, 'replaced');
      }
    }

    return issues;
  };

  const validateConfirmedSample = ():
    | { ok: true; parent: Element; sample: Element }
    | { ok: false; reason: string } => {
    const parent = parentRef?.deref() ?? null;
    const sample = sampleRef?.deref() ?? null;
    const sampleTracked = sampleCandidateId ? trackedCandidates.get(sampleCandidateId) : undefined;
    const win = document.defaultView;

    if (!parent || !parent.isConnected) {
      return { ok: false, reason: 'container-removed' };
    }
    if (isNodeExcludedInLiveDom(parent, win)) {
      return { ok: false, reason: 'container-hidden' };
    }
    if (!sampleCandidateId || !sampleTracked || !confirmedCandidateIds.has(sampleCandidateId)) {
      return { ok: false, reason: 'sample-unconfirmed' };
    }
    if (!sample || !sample.isConnected) {
      return { ok: false, reason: 'sample-removed' };
    }
    if (sample.parentElement !== parent) {
      return { ok: false, reason: 'sample-moved' };
    }
    if (isNodeExcludedInLiveDom(sample, win)) {
      return { ok: false, reason: 'sample-hidden' };
    }
    const currentFp = captureCandidateFingerprint(sample);
    if (!fingerprintsMatch(sampleTracked.fingerprint, currentFp)) {
      return {
        ok: false,
        reason:
          sampleTracked.fingerprint.incomplete || currentFp.incomplete
            ? 'sample-fingerprint-incomplete'
            : 'sample-replaced',
      };
    }
    const confirmedTargets: Array<{ candidateId: string; index: number; element: Element }> = [];
    for (const cid of confirmedCandidateIds) {
      const tracked = trackedCandidates.get(cid);
      const el = tracked?.ref.deref() ?? null;
      if (tracked && el && el.isConnected && el.parentElement === parent && !isNodeExcludedInLiveDom(el, win)) {
        confirmedTargets.push({ candidateId: tracked.candidateId, index: tracked.index, element: el });
      }
    }
    if (detectReorderedCandidateIds(confirmedTargets).has(sampleCandidateId)) {
      return { ok: false, reason: 'sample-moved' };
    }
    return { ok: true, parent, sample };
  };

  const mountOverlay = (token: PageContextToken, messages: ListOverlayMessages): void => {
    unmountOverlayOnly();
    activeToken = token;
    mountedHref = window.location.href;
    activeMessages = messages;

    const { host, shadow } = createOwnedHost(LIST_OVERLAY_HOST_ID, token);
    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        pointer-events: none;
        font-family: system-ui, -apple-system, sans-serif;
      }
      .boxes {
        position: fixed;
        inset: 0;
        pointer-events: none;
      }
      .box {
        position: fixed;
        display: none;
        box-sizing: border-box;
        border-radius: 3px;
        pointer-events: none;
      }
      .box-included {
        border: 2px solid #4338ca;
        background: rgba(67, 56, 202, 0.1);
      }
      .box-sample {
        border: 3px solid #4338ca;
        background: rgba(67, 56, 202, 0.16);
      }
      .box-ambiguous {
        border: 2px dotted #b45309;
        background: rgba(180, 83, 9, 0.08);
      }
      .box-excluded {
        border: 2px dashed #6b7280;
        background: rgba(107, 114, 128, 0.06);
      }
      .banner {
        position: fixed;
        top: 14px;
        right: 14px;
        display: flex;
        align-items: center;
        gap: 10px;
        background: #1c1b18;
        color: #f2f0eb;
        padding: 8px 12px;
        border-radius: 6px;
        font-size: 12px;
        line-height: 1.3;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
        pointer-events: auto;
      }
      .cancel {
        background: #4338ca;
        color: #ffffff;
        border: none;
        border-radius: 4px;
        padding: 4px 8px;
        font-size: 11px;
        cursor: pointer;
      }
      .cancel:focus-visible {
        outline: 2px solid #ffffff;
        outline-offset: 2px;
      }
    `;

    boxesContainer = document.createElement('div');
    boxesContainer.className = 'boxes';

    const banner = document.createElement('div');
    banner.className = 'banner';
    banner.setAttribute('role', 'status');

    const bannerText = document.createElement('span');
    bannerText.textContent = activeMessages.bannerHint;

    const cancelButton = document.createElement('button');
    cancelButton.className = 'cancel';
    cancelButton.type = 'button';
    cancelButton.textContent = activeMessages.cancel;
    cancelButton.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      cancelAndCleanup('cancel');
    });

    banner.append(bannerText, cancelButton);
    shadow.append(style, boxesContainer, banner);
    document.documentElement.appendChild(host);
    ownedHost = host;

    keydownHandler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancelAndCleanup('escape');
      }
    };
    scrollOrResizeHandler = () => {
      scheduleGeometryUpdate();
    };

    window.addEventListener('keydown', keydownHandler, true);
    window.addEventListener('scroll', scrollOrResizeHandler, { capture: true, passive: true });
    window.addEventListener('resize', scrollOrResizeHandler);

    if (typeof MutationObserver === 'function' && document.body) {
      observer = new MutationObserver(() => {
        scheduleGeometryUpdate();
      });
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class', 'hidden', 'open'],
      });
    }

    startScopeLifecycle(token);
    updateBoxesGeometry();
  };

  const applyDetectionResult = (
    sampleElement: Element,
    token: PageContextToken,
    messages: ListOverlayMessages | undefined,
    preserveTrail: boolean,
    nextPurpose?: 'manual' | 'repair',
  ): ListScopeActionResult => {
    const detected = detectRepeatedCandidates(sampleElement, document);
    if (!detected || detected.candidates.length === 0) {
      return { ok: false, status: 'no-parent', message: 'cannot-detect-parent' };
    }

    const nextCandidates = new Map<string, TrackedCandidate>();
    let nextSampleCandidateId = '';
    for (let i = 0; i < detected.candidates.length; i += 1) {
      const raw = detected.candidates[i]!;
      const cid = nextScopeId('lc');
      if (raw.element === detected.sampleElement) {
        nextSampleCandidateId = cid;
      }
      nextCandidates.set(cid, {
        candidateId: cid,
        index: i,
        ref: new WeakRef(raw.element),
        tagName: raw.tagName,
        textPreview: raw.textPreview,
        matchStatus: raw.matchStatus,
        included: raw.included,
        score: raw.score,
        fingerprint: captureCandidateFingerprint(raw.element),
      });
    }

    if (!nextSampleCandidateId || !nextCandidates.has(nextSampleCandidateId)) {
      return { ok: false, status: 'error', message: 'sample-candidate-missing' };
    }

    const existingTrail = preserveTrail ? ancestorTrail : [];
    const resolvedPurpose: ListScopePurpose = preserveTrail
      ? (scopePurpose ?? 'manual')
      : (nextPurpose ?? 'manual');
    unmountOverlayOnly();
    trackedCandidates.clear();

    scopeSessionId = nextScopeId('lscope');
    parentRef = new WeakRef(detected.parentElement);
    sampleRef = new WeakRef(detected.sampleElement);
    parentSelector = detected.parentSelector;
    parentTag = detected.parentTag;
    itemTag = detected.itemTag;
    hiddenSkippedCount = detected.hiddenSkippedCount;
    scannedSiblingCount = detected.scannedSiblingCount;
    truncated = detected.truncated;
    scanLimitReason = detected.scanLimitReason;
    canStepUp = detected.canStepUp;
    warnings = Array.from(
      new Set([
        ...detected.warnings,
        ...(Array.from(nextCandidates.values()).some((c) => c.fingerprint.incomplete)
          ? ['identity-fingerprint-incomplete']
          : []),
      ]),
    );
    ancestorTrail = existingTrail;
    sampleCandidateId = nextSampleCandidateId;
    isConfirmed = false;
    confirmedCandidateIds = new Set<string>();
    scopeTemplateBinding = null;
    scopePurpose = resolvedPurpose;

    for (const [cid, entry] of nextCandidates.entries()) {
      trackedCandidates.set(cid, entry);
    }

    mountOverlay(token, messages ?? activeMessages ?? DEFAULT_MESSAGES);
    return {
      ok: true,
      status: 'detected',
      snapshot: buildSnapshot(),
    };
  };

  return {
    detect(sampleElement, token, messages, purpose = 'manual') {
      if (!sampleElement.isConnected) {
        return { ok: false, status: 'target-removed', message: 'target-removed' };
      }
      if (isNodeExcludedInLiveDom(sampleElement, document.defaultView)) {
        return { ok: false, status: 'target-hidden', message: 'target-hidden' };
      }
      return applyDetectionResult(sampleElement, token, messages, false, purpose);
    },
    step(direction, expectedScopeSessionId, token, messages) {
      if (hasUrlChanged()) {
        cancelAndCleanup('navigation');
        return { ok: false, status: 'stale-context', message: 'url-changed' };
      }
      if (!scopeSessionId || scopeSessionId !== expectedScopeSessionId) {
        return { ok: false, status: 'stale-context', message: 'scope-session-mismatch' };
      }
      const currentSample = sampleRef?.deref() ?? null;
      if (!currentSample || !currentSample.isConnected) {
        return { ok: false, status: 'target-removed', message: 'sample-removed' };
      }

      if (direction === 'up') {
        const parent = currentSample.parentElement;
        if (!parent || NON_ITEM_TAGS.has(parent.tagName)) {
          return { ok: false, status: 'no-parent', message: 'top-level-reached' };
        }
        if (isNodeExcludedInLiveDom(parent, document.defaultView)) {
          return { ok: false, status: 'target-hidden', message: 'parent-hidden' };
        }
        const grandParent = parent.parentElement;
        if (!grandParent || NON_ITEM_TAGS.has(grandParent.tagName)) {
          return { ok: false, status: 'no-parent', message: 'top-level-reached' };
        }
        ancestorTrail = [...ancestorTrail, new WeakRef(currentSample)];
        return applyDetectionResult(parent, token, messages, true);
      }

      // Step Down strictly replays the exact previous child element; never guesses a random child.
      if (ancestorTrail.length === 0) {
        return { ok: false, status: 'no-child-history', message: 'no-child-history' };
      }
      const nextTrail = ancestorTrail.slice(0, -1);
      const prevChild = ancestorTrail[ancestorTrail.length - 1]!.deref() ?? null;
      if (!prevChild || !prevChild.isConnected || !currentSample.contains(prevChild)) {
        ancestorTrail = [];
        return { ok: false, status: 'target-removed', message: 'child-removed' };
      }
      if (isNodeExcludedInLiveDom(prevChild, document.defaultView)) {
        return { ok: false, status: 'target-hidden', message: 'child-hidden' };
      }
      ancestorTrail = nextTrail;
      return applyDetectionResult(prevChild, token, messages, true);
    },
    updateIncluded(expectedScopeSessionId, excludedIds, includedAmbiguousIds) {
      if (hasUrlChanged()) {
        cancelAndCleanup('navigation');
        return { ok: false, status: 'stale-context', message: 'url-changed' };
      }
      if (!scopeSessionId || scopeSessionId !== expectedScopeSessionId) {
        return { ok: false, status: 'stale-context', message: 'scope-session-mismatch' };
      }
      const excludedSet = new Set(excludedIds);
      const includedAmbigSet = new Set(includedAmbiguousIds);
      for (const c of trackedCandidates.values()) {
        if (c.matchStatus === 'ambiguous') {
          c.included = includedAmbigSet.has(c.candidateId) && !excludedSet.has(c.candidateId);
        } else {
          c.included = !excludedSet.has(c.candidateId);
        }
      }
      updateBoxesGeometry();
      return {
        ok: true,
        status: 'updated',
        snapshot: buildSnapshot(),
      };
    },
    revalidate(expectedScopeSessionId, includedIds, confirmAndClearOverlay = false) {
      if (hasUrlChanged()) {
        cancelAndCleanup('navigation');
        return { ok: false, status: 'stale-context', message: 'url-changed' };
      }
      if (!scopeSessionId || scopeSessionId !== expectedScopeSessionId) {
        return { ok: false, status: 'stale-context', message: 'scope-session-mismatch' };
      }
      const parent = parentRef?.deref() ?? null;
      const includedSet = new Set(includedIds);
      const invalidCandidateIds: string[] = [];
      const win = document.defaultView;

      // Only compute relative order inversions among candidates the user intends to include,
      // so excluding or removing an ignored sibling never triggers a false reorder.
      const includedTargets = Array.from(trackedCandidates.values())
        .filter((c) => includedSet.has(c.candidateId))
        .map((c) => ({ candidateId: c.candidateId, tracked: c }));
      const includedIssues = evaluateTargetDrift(includedTargets, parent, win);
      const parentGone = !parent || !parent.isConnected;

      for (const c of trackedCandidates.values()) {
        let issue: ListCandidateIssue | undefined;
        if (includedSet.has(c.candidateId)) {
          issue = includedIssues.get(c.candidateId);
        } else {
          const el = c.ref.deref() ?? null;
          if (parentGone || !el || !el.isConnected) {
            issue = 'removed';
          } else if (el.parentElement !== parent) {
            issue = 'moved';
          } else if (isNodeExcludedInLiveDom(el, win)) {
            issue = 'hidden';
          } else if (!fingerprintsMatch(c.fingerprint, captureCandidateFingerprint(el))) {
            issue = 'replaced';
          }
        }
        if (issue) {
          c.issue = issue;
        } else {
          delete c.issue;
        }
        c.included = includedSet.has(c.candidateId) && !c.issue;
        if (c.issue && includedSet.has(c.candidateId)) {
          invalidCandidateIds.push(c.candidateId);
        }
      }

      if (invalidCandidateIds.length > 0) {
        updateBoxesGeometry();
        return {
          ok: false,
          status: 'stale-candidates',
          invalidCandidateIds,
          snapshot: buildSnapshot(),
          message: 'stale-candidates',
        };
      }

      const snapshot = buildSnapshot();
      if (snapshot.includedCount === 0) {
        updateBoxesGeometry();
        return {
          ok: false,
          status: 'stale-candidates',
          invalidCandidateIds: [],
          snapshot,
          message: 'no-valid-candidates',
        };
      }

      // Manual and repair scopes depend on a confirmed sample card for field picking,
      // container rule creation, and selector revalidation; never silently swap the sample.
      if (
        confirmAndClearOverlay &&
        scopePurpose !== 'template' &&
        (!sampleCandidateId || !includedSet.has(sampleCandidateId))
      ) {
        updateBoxesGeometry();
        return {
          ok: false,
          status: 'sample-excluded',
          invalidCandidateIds: [],
          snapshot,
          message: 'sample-excluded',
        };
      }

      if (confirmAndClearOverlay) {
        // Mark scope confirmed on the content side and retain only the exact validated IDs.
        isConfirmed = true;
        confirmedCandidateIds = new Set(
          Array.from(trackedCandidates.values())
            .filter((c) => c.included && !c.issue)
            .map((c) => c.candidateId),
        );
        unmountOverlayOnly();
      } else {
        updateBoxesGeometry();
      }

      return {
        ok: true,
        status: 'validated',
        snapshot,
      };
    },
    clear(expectedToken) {
      if (!isMatchingOverlayToken(activeToken, expectedToken)) {
        return { ok: false, removed: false, reason: 'token-mismatch' };
      }
      const removed = fullCleanup();
      return { ok: true, removed };
    },
    resolveListField(expectedScopeSessionId, targetElement, baseUrl) {
      if (hasUrlChanged()) {
        cancelAndCleanup('navigation');
        return { ok: false, status: 'stale-context', message: 'url-changed' };
      }
      if (!scopeSessionId || scopeSessionId !== expectedScopeSessionId || !isConfirmed) {
        return { ok: false, status: 'not-confirmed', message: 'scope-not-confirmed' };
      }
      const sampleCheck = validateConfirmedSample();
      if (!sampleCheck.ok) {
        return {
          ok: false,
          status:
            sampleCheck.reason === 'sample-hidden' || sampleCheck.reason === 'container-hidden'
              ? 'excluded-target'
              : 'not-confirmed',
          message: sampleCheck.reason,
        };
      }
      return resolveRelativeFieldSelector(targetElement, sampleCheck.sample, baseUrl);
    },
    extractRows(expectedScopeSessionId, requestedIds, fields, baseUrl, pageTitle) {
      if (hasUrlChanged()) {
        cancelAndCleanup('navigation');
        return { ok: false, status: 'stale-context', message: 'url-changed' };
      }
      if (!scopeSessionId || scopeSessionId !== expectedScopeSessionId || !isConfirmed) {
        return { ok: false, status: 'not-confirmed', message: 'scope-not-confirmed' };
      }
      // Strict trust boundary: manual extraction must run strictly on manual scopes.
      if (scopePurpose !== 'manual' || scopeTemplateBinding !== null) {
        return { ok: false, status: 'template-scope-mismatch', message: 'expected-manual-scope' };
      }
      const seenRequested = new Set<string>();
      for (const id of requestedIds) {
        if (seenRequested.has(id)) {
          return { ok: false, status: 'error', message: 'duplicate-candidate-id' };
        }
        seenRequested.add(id);
      }
      const parent = parentRef?.deref() ?? null;
      const win = document.defaultView;
      const confirmedTargets: Array<{ candidateId: string; tracked: TrackedCandidate }> = [];
      for (const cid of requestedIds) {
        if (!confirmedCandidateIds.has(cid)) {
          continue;
        }
        const tracked = trackedCandidates.get(cid);
        if (tracked) {
          confirmedTargets.push({ candidateId: cid, tracked });
        }
      }
      const driftIssues = evaluateTargetDrift(confirmedTargets, parent, win);
      const rowTargets: ListRowTarget[] = [];

      for (let i = 0; i < requestedIds.length; i += 1) {
        const cid = requestedIds[i]!;
        // Strictly reject unconfirmed, excluded, or newly added IDs not in the confirmed set.
        if (!confirmedCandidateIds.has(cid)) {
          rowTargets.push({ rowId: cid, index: i, element: null, issue: 'unconfirmed' });
          continue;
        }
        const issue = driftIssues.get(cid);
        if (issue) {
          rowTargets.push({ rowId: cid, index: i, element: null, issue });
          continue;
        }
        const tracked = trackedCandidates.get(cid);
        const el = tracked?.ref.deref() ?? null;
        if (!tracked || !el || !el.isConnected) {
          rowTargets.push({ rowId: cid, index: i, element: null, issue: 'removed' });
          continue;
        }
        rowTargets.push({ rowId: cid, index: i, element: el });
      }

      return extractListRows(rowTargets, fields, baseUrl, pageTitle, scopeSessionId);
    },
    detectByRule(rule, templateBinding, token, messages) {
      const outcome = detectRepeatedCandidatesForRule(rule, document);
      if (!outcome.ok) {
        return { ok: false, status: outcome.status, message: outcome.status };
      }
      const detected = outcome.result;
      const nextCandidates = new Map<string, TrackedCandidate>();
      let nextSampleCandidateId = '';
      for (let i = 0; i < detected.candidates.length; i += 1) {
        const raw = detected.candidates[i]!;
        const cid = nextScopeId('lc');
        if (raw.element === detected.sampleElement) {
          nextSampleCandidateId = cid;
        }
        nextCandidates.set(cid, {
          candidateId: cid,
          index: i,
          ref: new WeakRef(raw.element),
          tagName: raw.tagName,
          textPreview: raw.textPreview,
          matchStatus: raw.matchStatus,
          included: raw.included,
          score: raw.score,
          fingerprint: captureCandidateFingerprint(raw.element),
        });
      }
      if (!nextSampleCandidateId || !nextCandidates.has(nextSampleCandidateId)) {
        return { ok: false, status: 'no-matching-items', message: 'sample-candidate-missing' };
      }

      unmountOverlayOnly();
      trackedCandidates.clear();

      scopeSessionId = nextScopeId('lscope');
      parentRef = new WeakRef(detected.parentElement);
      sampleRef = new WeakRef(detected.sampleElement);
      parentSelector = detected.parentSelector;
      parentTag = detected.parentTag;
      itemTag = detected.itemTag;
      hiddenSkippedCount = detected.hiddenSkippedCount;
      scannedSiblingCount = detected.scannedSiblingCount;
      truncated = detected.truncated;
      scanLimitReason = detected.scanLimitReason;
      canStepUp = false;
      warnings = Array.from(
        new Set([
          ...detected.warnings,
          ...(Array.from(nextCandidates.values()).some((c) => c.fingerprint.incomplete)
            ? ['identity-fingerprint-incomplete']
            : []),
        ]),
      );
      ancestorTrail = [];
      sampleCandidateId = nextSampleCandidateId;
      isConfirmed = false;
      confirmedCandidateIds = new Set<string>();
      scopeTemplateBinding = templateBinding
        ? {
            templateId: templateBinding.templateId,
            templateRevision: templateBinding.templateRevision,
          }
        : null;
      scopePurpose = templateBinding ? 'template' : 'repair';

      for (const [cid, entry] of nextCandidates.entries()) {
        trackedCandidates.set(cid, entry);
      }

      mountOverlay(token, messages ?? activeMessages ?? DEFAULT_MESSAGES);
      return {
        ok: true,
        status: 'detected',
        snapshot: buildSnapshot(),
      };
    },
    revalidateFields(expectedScopeSessionId, fields, baseUrl) {
      if (hasUrlChanged()) {
        cancelAndCleanup('navigation');
        return { ok: false, status: 'stale-context', message: 'url-changed' };
      }
      if (!scopeSessionId || scopeSessionId !== expectedScopeSessionId || !isConfirmed) {
        return { ok: false, status: 'not-confirmed', message: 'scope-not-confirmed' };
      }
      // Strict trust boundary: template field revalidation runs strictly on repair scopes.
      if (scopePurpose !== 'repair') {
        return { ok: false, status: 'repair-scope-mismatch', message: 'expected-repair-scope' };
      }
      const sampleCheck = validateConfirmedSample();
      if (!sampleCheck.ok) {
        return { ok: false, status: 'not-confirmed', message: sampleCheck.reason };
      }
      return {
        ok: true,
        status: 'validated',
        scopeSessionId,
        results: revalidateListFieldRules(sampleCheck.sample, fields, baseUrl),
      };
    },
    buildContainerRule(expectedScopeSessionId) {
      if (hasUrlChanged()) {
        cancelAndCleanup('navigation');
        return { ok: false, status: 'stale-context', message: 'url-changed' };
      }
      if (!scopeSessionId || scopeSessionId !== expectedScopeSessionId || !isConfirmed) {
        return { ok: false, status: 'not-confirmed' };
      }
      if (scopePurpose === 'template') {
        return { ok: false, status: 'template-scope-mismatch' };
      }
      const sampleCheck = validateConfirmedSample();
      if (!sampleCheck.ok) {
        return { ok: false, status: 'not-confirmed', message: sampleCheck.reason };
      }
      return buildDurableContainerRule(sampleCheck.parent, sampleCheck.sample, document);
    },
    extractRowsForTemplate(
      expectedScopeSessionId,
      requestedIds,
      templateBinding,
      fields,
      baseUrl,
      pageTitle,
    ) {
      if (hasUrlChanged()) {
        cancelAndCleanup('navigation');
        return { ok: false, status: 'stale-context', message: 'url-changed' };
      }
      if (!scopeSessionId || scopeSessionId !== expectedScopeSessionId || !isConfirmed) {
        return { ok: false, status: 'not-confirmed', message: 'scope-not-confirmed' };
      }
      if (
        scopePurpose !== 'template' ||
        !scopeTemplateBinding ||
        scopeTemplateBinding.templateId !== templateBinding.templateId ||
        scopeTemplateBinding.templateRevision !== templateBinding.templateRevision
      ) {
        return { ok: false, status: 'template-scope-mismatch', message: 'template-scope-mismatch' };
      }
      const seenRequested = new Set<string>();
      for (const id of requestedIds) {
        if (seenRequested.has(id)) {
          return { ok: false, status: 'error', message: 'duplicate-candidate-id' };
        }
        seenRequested.add(id);
      }
      const parent = parentRef?.deref() ?? null;
      if (!parent || !parent.isConnected || isNodeExcludedInLiveDom(parent, document.defaultView)) {
        return { ok: false, status: 'container-mismatch', message: 'container-removed-or-hidden' };
      }
      // Re-verify the container DOM node uniquely matches the persisted selector AND
      // satisfies any required parentGuard structural signature before extracting rows.
      const containerCheck = verifyContainerRuleMatch(
        {
          selector: templateBinding.containerSelector,
          strategy: templateBinding.containerStrategy,
          warnings: templateBinding.containerWarnings,
          ...(templateBinding.parentGuard ? { parentGuard: templateBinding.parentGuard } : {}),
        },
        parent,
        document,
      );
      if (!containerCheck.ok) {
        return { ok: false, status: 'container-mismatch', message: containerCheck.status };
      }

      const win = document.defaultView;
      const confirmedTargets: Array<{ candidateId: string; tracked: TrackedCandidate }> = [];
      for (const cid of requestedIds) {
        if (!confirmedCandidateIds.has(cid)) {
          continue;
        }
        const tracked = trackedCandidates.get(cid);
        if (tracked) {
          confirmedTargets.push({ candidateId: cid, tracked });
        }
      }
      const driftIssues = evaluateTargetDrift(confirmedTargets, parent, win);
      const rowTargets: ListRowTarget[] = [];
      for (let i = 0; i < requestedIds.length; i += 1) {
        const cid = requestedIds[i]!;
        if (!confirmedCandidateIds.has(cid)) {
          rowTargets.push({ rowId: cid, index: i, element: null, issue: 'unconfirmed' });
          continue;
        }
        const issue = driftIssues.get(cid);
        if (issue) {
          rowTargets.push({ rowId: cid, index: i, element: null, issue });
          continue;
        }
        const tracked = trackedCandidates.get(cid);
        const el = tracked?.ref.deref() ?? null;
        if (!tracked || !el || !el.isConnected) {
          rowTargets.push({ rowId: cid, index: i, element: null, issue: 'removed' });
          continue;
        }
        rowTargets.push({ rowId: cid, index: i, element: el });
      }

      const res = extractListRows(rowTargets, fields, baseUrl, pageTitle, scopeSessionId);
      if (!res.ok) {
        return res;
      }
      return {
        ...res,
        template: {
          templateId: templateBinding.templateId,
          templateRevision: templateBinding.templateRevision,
          templateName: templateBinding.templateName,
        },
      };
    },
    isOverlayMounted() {
      return Boolean(ownedHost && ownedHost.isConnected);
    },
    isScopeConfirmed() {
      return isConfirmed;
    },
    getBoxCount() {
      return boxElements.size;
    },
    getScopeSessionId() {
      return scopeSessionId;
    },
  };
}
