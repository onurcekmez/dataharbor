import type { PageContextToken } from '../core/contracts/messages';
import type { PickerMessages, SelectionPreview } from '../core/contracts/selection';
import {
  classifySelectorStrategy,
  extractElementPreview,
  generateAndVerifySelector,
  isFragilePersistedSelector,
  isValidPersistedSelector,
  validateSelector,
  type SelectorValidationResult,
} from '../core/extraction/selectorEngine';
import { isNodeExcludedInLiveDom } from '../core/extraction/visibility';
import { createOwnedHost, isMatchingOverlayToken, removeOwnedHost } from './overlayLifecycle';

export const PICKER_HOST_ID = 'dataharbor-picker-overlay-host';
const EXTENSION_OVERLAY_HOST_IDS = new Set([PICKER_HOST_ID, 'dataharbor-list-overlay-host']);
export const PICKER_LEASE_INTERVAL_MS = 5_000;
export const MAX_PICKER_LEASE_CHECKS = 36;

export type PickerCancelReason =
  | 'escape'
  | 'cancel'
  | 'navigation'
  | 'unsupported-target'
  | 'panel-closed'
  | 'lease-expired';

export interface LeaseCheckResult {
  active: boolean;
  reason?: PickerCancelReason;
}

export interface PickerCallbacks {
  onSelect: (token: PageContextToken, preview: SelectionPreview) => void;
  onCancel: (token: PageContextToken, reason: PickerCancelReason) => void;
  onLeaseCheck?: (token: PageContextToken) => Promise<LeaseCheckResult>;
}

export interface ResolveAdvancedSelectorResult {
  ok: boolean;
  status: 'unique' | 'ambiguous' | 'missing' | 'invalid' | 'excluded';
  selector: string;
  matchCount: number;
  preview?: SelectionPreview;
  warnings: string[];
}

export interface ElementPickerController {
  mount: (token: PageContextToken, messages?: PickerMessages) => { ok: boolean; overlayId: string };
  unmount: (expectedToken?: Partial<Pick<PageContextToken, 'requestId' | 'sessionGen' | 'documentId'>>) => {
    ok: boolean;
    removed: boolean;
    reason?: 'token-mismatch';
  };
  validate: (selector: string, selectionRefId?: string) => SelectorValidationResult;
  resolveSelector: (
    selector: string,
    options?: { bindRef?: boolean },
  ) => ResolveAdvancedSelectorResult;
  resolveRef: (selectionRefId: string) => Element | null;
  releaseRef: (selectionRefId: string) => void;
  isMounted: () => boolean;
  getHighlightedRect: () => { top: number; left: number; width: number; height: number } | null;
}

const DEFAULT_PICKER_MESSAGES: PickerMessages = {
  instruction: 'Hover and click an element to select (Esc to cancel)',
  cancel: 'Cancel',
  selectSpecific: 'Select a specific element inside the page (Esc to cancel)',
  unsupportedTarget: 'Embedded frames and canvas are not supported — pick another element',
  shadowRootUnsupported: 'Elements inside shadow roots are not supported yet — pick another element',
  excludedTarget: 'Hidden, editable, or form elements cannot be selected — pick visible content',
};

const UNSUPPORTED_TAGS = new Set(['IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'CANVAS']);
// Must be >= MAX_FIELDS (25) with headroom so reselecting one field does not evict other active refs.
export const MAX_EPHEMERAL_REFS = 32;

function createRefId(): string {
  if (globalThis.crypto?.randomUUID) {
    return `ref_${globalThis.crypto.randomUUID()}`;
  }
  return `ref_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createElementPickerController(callbacks: PickerCallbacks): ElementPickerController {
  let activeToken: PageContextToken | null = null;
  let activeMessages: PickerMessages = DEFAULT_PICKER_MESSAGES;
  let ownedHost: HTMLElement | null = null;
  let highlightBox: HTMLDivElement | null = null;
  let bannerText: HTMLSpanElement | null = null;
  let hoveredElement: Element | null = null;
  let rafId: number | null = null;
  let observer: MutationObserver | null = null;
  let leaseTimerId: ReturnType<typeof setInterval> | null = null;
  let leaseDeadlineId: ReturnType<typeof setTimeout> | null = null;
  let leaseDeadlineAt = 0;
  let leaseCheckCount = 0;
  let leaseCheckInFlight = false;
  let mountSequence = 0;

  // Ephemeral WeakRef registry so validation verifies the exact original element without DOM mutation.
  const elementRefs = new Map<string, WeakRef<Element>>();

  let pointerMoveHandler: ((event: PointerEvent) => void) | null = null;
  let pointerDownHandler: ((event: PointerEvent | MouseEvent) => void) | null = null;
  let clickHandler: ((event: MouseEvent) => void) | null = null;
  let submitHandler: ((event: SubmitEvent) => void) | null = null;
  let keydownHandler: ((event: KeyboardEvent) => void) | null = null;
  let scrollOrResizeHandler: (() => void) | null = null;
  let navigationHandler: (() => void) | null = null;

  const rememberElement = (el: Element): string => {
    // First remove garbage-collected refs, then enforce capacity strictly on oldest entries.
    for (const [key, ref] of elementRefs.entries()) {
      if (!ref.deref()) {
        elementRefs.delete(key);
      }
    }
    while (elementRefs.size >= MAX_EPHEMERAL_REFS) {
      const oldestKey = elementRefs.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      elementRefs.delete(oldestKey);
    }
    const id = createRefId();
    elementRefs.set(id, new WeakRef(el));
    return id;
  };

  const updateHighlightRect = (): void => {
    if (!highlightBox) {
      return;
    }
    if (!hoveredElement || !hoveredElement.isConnected) {
      highlightBox.style.display = 'none';
      return;
    }
    const rect = hoveredElement.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      highlightBox.style.display = 'none';
      return;
    }
    highlightBox.style.display = 'block';
    highlightBox.style.top = `${rect.top}px`;
    highlightBox.style.left = `${rect.left}px`;
    highlightBox.style.width = `${rect.width}px`;
    highlightBox.style.height = `${rect.height}px`;
  };

  const scheduleHighlightUpdate = (): void => {
    if (rafId !== null) {
      return;
    }
    if (typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updateHighlightRect();
      });
    } else {
      updateHighlightRect();
    }
  };

  const detachListeners = (): void => {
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
    if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (pointerMoveHandler) {
      window.removeEventListener('pointermove', pointerMoveHandler, true);
      pointerMoveHandler = null;
    }
    if (pointerDownHandler) {
      window.removeEventListener('pointerdown', pointerDownHandler, true);
      window.removeEventListener('mousedown', pointerDownHandler, true);
      pointerDownHandler = null;
    }
    if (clickHandler) {
      window.removeEventListener('click', clickHandler, true);
      clickHandler = null;
    }
    if (submitHandler) {
      window.removeEventListener('submit', submitHandler, true);
      submitHandler = null;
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
    if (navigationHandler) {
      window.removeEventListener('pagehide', navigationHandler);
      window.removeEventListener('hashchange', navigationHandler);
      window.removeEventListener('popstate', navigationHandler);
      navigationHandler = null;
    }
  };

  const cleanup = (): boolean => {
    detachListeners();
    hoveredElement = null;
    highlightBox = null;
    bannerText = null;
    const removed = removeOwnedHost(ownedHost);
    ownedHost = null;
    activeToken = null;
    return removed;
  };

  const cancelAndCleanup = (reason: PickerCancelReason): void => {
    const token = activeToken;
    cleanup();
    if (token) {
      callbacks.onCancel(token, reason);
    }
  };

  const findPickableTarget = (x: number, y: number, fallback: EventTarget | null): Element | null => {
    if (typeof document.elementsFromPoint === 'function') {
      const stack = document.elementsFromPoint(x, y);
      for (const el of stack) {
        if (ownedHost && (el === ownedHost || ownedHost.contains(el))) {
          continue;
        }
        return el;
      }
    }
    if (fallback instanceof Element) {
      if (ownedHost && (fallback === ownedHost || ownedHost.contains(fallback))) {
        return null;
      }
      return fallback;
    }
    return null;
  };

  const isInsidePicker = (target: EventTarget | null): boolean => {
    if (!ownedHost || !(target instanceof Node)) {
      return false;
    }
    return target === ownedHost || ownedHost.contains(target);
  };

  const setBannerStatus = (message: string): void => {
    if (bannerText) {
      bannerText.textContent = message;
    }
  };

  const isExtensionOverlayNode = (node: Node): boolean => {
    let current: Node | null = node;
    while (current) {
      if (ownedHost && (current === ownedHost || ownedHost.contains(current))) {
        return true;
      }
      if (current instanceof Element && EXTENSION_OVERLAY_HOST_IDS.has(current.id)) {
        return true;
      }
      if (current.parentNode) {
        current = current.parentNode;
        continue;
      }
      const root: Node | null =
        typeof current.getRootNode === 'function' ? current.getRootNode() : null;
      if (root instanceof ShadowRoot && root.host) {
        current = root.host;
        continue;
      }
      break;
    }
    return false;
  };

  type PickableClassification =
    | { ok: true }
    | { ok: false; reason: 'overlay' | 'root' | 'unsupported' | 'shadow-root' | 'excluded' };

  const classifyPickableTarget = (target: Element): PickableClassification => {
    if (isExtensionOverlayNode(target)) {
      return { ok: false, reason: 'overlay' };
    }
    if (target.tagName === 'HTML' || target.tagName === 'BODY') {
      return { ok: false, reason: 'root' };
    }
    if (UNSUPPORTED_TAGS.has(target.tagName)) {
      return { ok: false, reason: 'unsupported' };
    }
    if (target.shadowRoot && target.shadowRoot.mode === 'open') {
      return { ok: false, reason: 'shadow-root' };
    }
    if (isNodeExcludedInLiveDom(target, document.defaultView)) {
      return { ok: false, reason: 'excluded' };
    }
    return { ok: true };
  };

  const handleTargetSelection = (target: Element): void => {
    const token = activeToken;
    if (!token) {
      cleanup();
      return;
    }

    const classification = classifyPickableTarget(target);
    if (!classification.ok) {
      if (classification.reason === 'overlay') {
        return;
      }
      if (classification.reason === 'root') {
        setBannerStatus(activeMessages.selectSpecific);
        return;
      }
      if (classification.reason === 'unsupported') {
        setBannerStatus(activeMessages.unsupportedTarget);
        return;
      }
      if (classification.reason === 'shadow-root') {
        setBannerStatus(activeMessages.shadowRootUnsupported);
        return;
      }
      setBannerStatus(activeMessages.excludedTarget);
      return;
    }

    const selectionRefId = rememberElement(target);
    const generated = generateAndVerifySelector(target, document);
    const previewData = extractElementPreview(target, window.location.href);
    const preview: SelectionPreview = {
      selectionRefId,
      selector: generated.selector,
      strategy: generated.strategy,
      status: generated.status,
      matchCount: generated.matchCount,
      matchesTarget: generated.matchesTarget,
      tagName: previewData.tagName,
      textPreview: previewData.textPreview,
      linkUrl: previewData.linkUrl,
      imageUrl: previewData.imageUrl,
      warnings: Array.from(new Set([...generated.warnings, ...previewData.warnings])),
    };

    cleanup();
    callbacks.onSelect(token, preview);
  };

  return {
    mount(token: PageContextToken, messages?: PickerMessages) {
      cleanup();
      activeToken = token;
      activeMessages = messages ?? DEFAULT_PICKER_MESSAGES;

      const { host, shadow } = createOwnedHost(PICKER_HOST_ID, token);
      const style = document.createElement('style');
      style.textContent = `
        :host {
          all: initial;
          position: fixed;
          inset: 0;
          z-index: 2147483647;
          pointer-events: none;
          font-family: system-ui, -apple-system, sans-serif;
        }
        .highlight {
          position: fixed;
          display: none;
          border: 2px solid #4338ca;
          background: rgba(67, 56, 202, 0.12);
          border-radius: 3px;
          box-sizing: border-box;
          pointer-events: none;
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

      highlightBox = document.createElement('div');
      highlightBox.className = 'highlight';
      highlightBox.setAttribute('aria-hidden', 'true');

      const banner = document.createElement('div');
      banner.className = 'banner';
      banner.setAttribute('role', 'status');

      bannerText = document.createElement('span');
      bannerText.textContent = activeMessages.instruction;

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
      shadow.append(style, highlightBox, banner);
      document.documentElement.appendChild(host);
      ownedHost = host;

      pointerMoveHandler = (event: PointerEvent) => {
        if (isInsidePicker(event.target)) {
          return;
        }
        const target = findPickableTarget(event.clientX, event.clientY, event.target);
        hoveredElement = target;
        updateHighlightRect();
      };

      pointerDownHandler = (event: PointerEvent | MouseEvent) => {
        if (isInsidePicker(event.target)) {
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
      };

      clickHandler = (event: MouseEvent) => {
        if (isInsidePicker(event.target)) {
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        const target = findPickableTarget(event.clientX, event.clientY, event.target) ?? hoveredElement;
        if (target) {
          handleTargetSelection(target);
        }
      };

      submitHandler = (event: SubmitEvent) => {
        event.preventDefault();
        event.stopImmediatePropagation();
      };

      keydownHandler = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation();
          cancelAndCleanup('escape');
        }
      };

      scrollOrResizeHandler = () => {
        scheduleHighlightUpdate();
      };

      navigationHandler = () => {
        cancelAndCleanup('navigation');
      };

      window.addEventListener('pointermove', pointerMoveHandler, true);
      window.addEventListener('pointerdown', pointerDownHandler, true);
      window.addEventListener('mousedown', pointerDownHandler, true);
      window.addEventListener('click', clickHandler, true);
      window.addEventListener('submit', submitHandler, true);
      window.addEventListener('keydown', keydownHandler, true);
      window.addEventListener('scroll', scrollOrResizeHandler, { capture: true, passive: true });
      window.addEventListener('resize', scrollOrResizeHandler);
      window.addEventListener('pagehide', navigationHandler);
      window.addEventListener('hashchange', navigationHandler);
      window.addEventListener('popstate', navigationHandler);

      if (typeof MutationObserver === 'function' && document.body) {
        observer = new MutationObserver(() => {
          scheduleHighlightUpdate();
        });
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'hidden', 'open'],
        });
      }

      // Bounded lease check runs only while the picker is actively mounted so an orphaned
      // overlay cleans itself up even after MV3 service worker suspension breaks the port.
      if (callbacks.onLeaseCheck) {
        const expectedRequestId = token.requestId;
        const currentMountSeq = mountSequence;
        const maxLeaseMs = PICKER_LEASE_INTERVAL_MS * MAX_PICKER_LEASE_CHECKS;
        leaseDeadlineAt = Date.now() + maxLeaseMs;
        leaseCheckCount = 0;

        // Hard deadline guarantees cleanup even if an in-flight lease Promise never settles.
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
          if (Date.now() >= leaseDeadlineAt || leaseCheckCount >= MAX_PICKER_LEASE_CHECKS) {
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
        }, PICKER_LEASE_INTERVAL_MS);
      }

      return { ok: true, overlayId: PICKER_HOST_ID };
    },
    unmount(expectedToken) {
      if (!isMatchingOverlayToken(activeToken, expectedToken)) {
        return { ok: false, removed: false, reason: 'token-mismatch' };
      }
      const removed = cleanup();
      return { ok: true, removed };
    },
    validate(selector: string, selectionRefId?: string): SelectorValidationResult {
      if (selectionRefId) {
        const original = elementRefs.get(selectionRefId)?.deref() ?? null;
        if (!original || !original.isConnected) {
          return {
            selector,
            status: 'missing',
            matchCount: 0,
            matchesTarget: false,
            warnings: ['target-removed'],
          };
        }
        if (isNodeExcludedInLiveDom(original, document.defaultView)) {
          return {
            selector,
            status: 'missing',
            matchCount: 0,
            matchesTarget: false,
            warnings: ['target-hidden'],
          };
        }
        const checked = validateSelector(selector, document, original);
        if (checked.status === 'missing' && checked.warnings.includes('target-mismatch')) {
          return {
            ...checked,
            warnings: ['target-replaced'],
          };
        }
        return checked;
      }

      return validateSelector(selector, document);
    },
    resolveSelector(
      selector: string,
      options?: { bindRef?: boolean },
    ): ResolveAdvancedSelectorResult {
      const trimmed = selector.trim();
      if (!trimmed) {
        return {
          ok: false,
          status: 'invalid',
          selector: '',
          matchCount: 0,
          warnings: ['empty-selector'],
        };
      }
      if (!isValidPersistedSelector(trimmed)) {
        return {
          ok: false,
          status: 'invalid',
          selector: trimmed.slice(0, 512),
          matchCount: 0,
          warnings: ['invalid-selector'],
        };
      }

      let nodes: NodeListOf<Element>;
      try {
        nodes = document.querySelectorAll(trimmed);
      } catch {
        return {
          ok: false,
          status: 'invalid',
          selector: trimmed,
          matchCount: 0,
          warnings: ['invalid-selector-syntax'],
        };
      }

      if (nodes.length === 0) {
        return {
          ok: false,
          status: 'missing',
          selector: trimmed,
          matchCount: 0,
          warnings: ['no-match'],
        };
      }
      if (nodes.length > 1) {
        return {
          ok: false,
          status: 'ambiguous',
          selector: trimmed,
          matchCount: nodes.length,
          warnings: ['multiple-matches'],
        };
      }

      const target = nodes[0]!;
      const classification = classifyPickableTarget(target);
      if (!classification.ok) {
        const warning =
          classification.reason === 'overlay'
            ? 'excluded-overlay'
            : classification.reason === 'root'
              ? 'excluded-root'
              : classification.reason === 'unsupported'
                ? 'excluded-unsupported-tag'
                : classification.reason === 'shadow-root'
                  ? 'excluded-shadow-root'
                  : 'excluded-target';
        return {
          ok: false,
          status: 'excluded',
          selector: trimmed,
          matchCount: 1,
          warnings: [warning],
        };
      }

      const bindRef = options?.bindRef !== false;
      const selectionRefId = bindRef ? rememberElement(target) : undefined;
      const previewData = extractElementPreview(target, window.location.href);
      const strategy = classifySelectorStrategy(trimmed);
      const warnings = Array.from(
        new Set([
          ...(isFragilePersistedSelector(trimmed) ? ['fragile-selector'] : []),
          ...previewData.warnings,
        ]),
      );
      const preview: SelectionPreview = {
        ...(selectionRefId ? { selectionRefId } : {}),
        selector: trimmed,
        strategy,
        status: 'unique',
        matchCount: 1,
        matchesTarget: true,
        tagName: previewData.tagName,
        textPreview: previewData.textPreview,
        linkUrl: previewData.linkUrl,
        imageUrl: previewData.imageUrl,
        warnings,
      };
      return {
        ok: true,
        status: 'unique',
        selector: trimmed,
        matchCount: 1,
        preview,
        warnings,
      };
    },
    resolveRef(selectionRefId: string): Element | null {
      const el = elementRefs.get(selectionRefId)?.deref() ?? null;
      if (!el) {
        elementRefs.delete(selectionRefId);
        return null;
      }
      return el;
    },
    releaseRef(selectionRefId: string): void {
      elementRefs.delete(selectionRefId);
    },
    isMounted() {
      return Boolean(ownedHost && ownedHost.isConnected);
    },
    getHighlightedRect() {
      if (!highlightBox || highlightBox.style.display === 'none') {
        return null;
      }
      return {
        top: parseFloat(highlightBox.style.top || '0'),
        left: parseFloat(highlightBox.style.left || '0'),
        width: parseFloat(highlightBox.style.width || '0'),
        height: parseFloat(highlightBox.style.height || '0'),
      };
    },
  };
}
