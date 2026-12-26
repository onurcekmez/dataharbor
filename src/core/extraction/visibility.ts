export const ALWAYS_EXCLUDED_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'IFRAME',
  'OBJECT',
  'EMBED',
  'SVG',
  'CANVAS',
  'HEAD',
  'INPUT',
  'TEXTAREA',
  'SELECT',
  'OPTION',
  'OPTGROUP',
  'BUTTON',
]);

export function isEditableElement(el: Element): boolean {
  const attr = el.getAttribute('contenteditable');
  if (attr === null) {
    return false;
  }
  const normalized = attr.trim().toLowerCase();
  return normalized === '' || normalized === 'true' || normalized === 'plaintext-only';
}

export function isHiddenByStyle(el: Element, win: Window | null): boolean {
  if (el.hasAttribute('hidden')) {
    return true;
  }
  if (el.getAttribute('aria-hidden')?.trim().toLowerCase() === 'true') {
    return true;
  }
  const htmlEl = el as HTMLElement;
  const inlineStyle = htmlEl.style;
  if (inlineStyle) {
    if (
      inlineStyle.display === 'none' ||
      inlineStyle.visibility === 'hidden' ||
      inlineStyle.visibility === 'collapse' ||
      inlineStyle.opacity === '0' ||
      inlineStyle.getPropertyValue('content-visibility') === 'hidden'
    ) {
      return true;
    }
  }
  if (win && typeof win.getComputedStyle === 'function') {
    const computed = win.getComputedStyle(el);
    if (
      computed.display === 'none' ||
      computed.visibility === 'hidden' ||
      computed.visibility === 'collapse' ||
      computed.opacity === '0' ||
      computed.getPropertyValue('content-visibility') === 'hidden'
    ) {
      return true;
    }
  }
  return false;
}

function isDirectSummaryOfClosedDetails(el: Element, details: HTMLDetailsElement): boolean {
  if (el.tagName !== 'SUMMARY') {
    return false;
  }
  if (el.parentElement !== details) {
    return false;
  }
  // Only the first SUMMARY child of a closed DETAILS element is rendered visibly.
  const firstSummary = Array.from(details.children).find((child) => child.tagName === 'SUMMARY');
  return firstSummary === el;
}

export function isHiddenInsideClosedDetails(el: Element): boolean {
  let child: Element = el;
  let parent: Element | null = el.parentElement;
  while (parent) {
    if (parent.tagName === 'DETAILS') {
      const details = parent as HTMLDetailsElement;
      if (!details.open && !isDirectSummaryOfClosedDetails(child, details)) {
        return true;
      }
    }
    child = parent;
    parent = parent.parentElement;
  }
  return false;
}

export function isElementExcluded(el: Element, win: Window | null): boolean {
  if (ALWAYS_EXCLUDED_TAGS.has(el.tagName)) {
    return true;
  }
  if (isEditableElement(el)) {
    return true;
  }
  if (isHiddenByStyle(el, win)) {
    return true;
  }
  if (isHiddenInsideClosedDetails(el)) {
    return true;
  }
  return false;
}

export function isNodeExcludedInLiveDom(node: Node, win: Window | null): boolean {
  let current: Element | null =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  while (current) {
    if (isElementExcluded(current, win)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}
