import { Readability } from '@mozilla/readability';
import { sanitizePageUrl } from '../contracts/messages';

export const MAX_CAPTURE_CHARS = 100_000;
const MIN_READABILITY_CHARS = 20;

export type CaptureStrategy = 'readability' | 'main-fallback' | 'body-fallback' | 'selection';

export type TextCaptureErrorCode = 'empty-selection' | 'empty-content' | 'too-large';

export interface TextCaptureSuccess {
  ok: true;
  title: string;
  text: string;
  sanitizedUrl: string | null;
  strategy: CaptureStrategy;
  charCount: number;
  maxChars: number;
  warnings: string[];
}

export interface TextCaptureFailure {
  ok: false;
  error: TextCaptureErrorCode;
  charCount?: number;
  maxChars: number;
  message: string;
}

export type TextCaptureResult = TextCaptureSuccess | TextCaptureFailure;

const ALWAYS_EXCLUDED_TAGS = new Set([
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

const NOISE_SELECTOR = 'nav, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"]';

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DETAILS',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'SUMMARY',
  'TABLE',
  'TR',
  'UL',
]);

const TABLE_CELL_TAGS = new Set(['TD', 'TH']);

function isEditableElement(el: Element): boolean {
  const attr = el.getAttribute('contenteditable');
  if (attr === null) {
    return false;
  }
  const normalized = attr.trim().toLowerCase();
  return normalized === '' || normalized === 'true' || normalized === 'plaintext-only';
}

function isHiddenByStyle(el: Element, win: Window | null): boolean {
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

function isHiddenInsideClosedDetails(el: Element): boolean {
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

function isElementExcluded(el: Element, win: Window | null): boolean {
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

function isNodeExcludedInLiveDom(node: Node, win: Window | null): boolean {
  let current: Element | null = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  while (current) {
    if (isElementExcluded(current, win)) {
      return true;
    }
    current = current.parentElement;
  }
  return false;
}

function cloneAndPruneNode(source: Node, targetDoc: Document, win: Window | null): Node | null {
  if (source.nodeType === Node.TEXT_NODE) {
    return targetDoc.createTextNode(source.textContent ?? '');
  }
  if (source.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }
  const el = source as Element;
  if (isElementExcluded(el, win)) {
    return null;
  }

  const clone = targetDoc.createElement(el.tagName.toLowerCase());
  const id = el.getAttribute('id');
  if (id) {
    clone.setAttribute('id', id);
  }
  const role = el.getAttribute('role');
  if (role) {
    clone.setAttribute('role', role);
  }

  const isClosedDetails = el.tagName === 'DETAILS' && !(el as HTMLDetailsElement).open;
  let keptSummary = false;

  for (let i = 0; i < el.childNodes.length; i += 1) {
    const child = el.childNodes[i];
    if (!child) {
      continue;
    }
    if (isClosedDetails) {
      if (child.nodeType !== Node.ELEMENT_NODE) {
        continue;
      }
      const childEl = child as Element;
      if (childEl.tagName !== 'SUMMARY' || keptSummary) {
        continue;
      }
      keptSummary = true;
    }
    const clonedChild = cloneAndPruneNode(child, targetDoc, win);
    if (clonedChild) {
      clone.appendChild(clonedChild);
    }
  }

  return clone;
}

function buildSanitizedCloneDocument(sourceDoc: Document): Document {
  const impl = sourceDoc.implementation;
  const cloneDoc = impl.createHTMLDocument(sourceDoc.title || '');
  const win = sourceDoc.defaultView;

  if (sourceDoc.body) {
    const cleanBody = cloneAndPruneNode(sourceDoc.body, cloneDoc, win);
    if (cleanBody && cleanBody.nodeType === Node.ELEMENT_NODE) {
      cloneDoc.body.replaceWith(cleanBody);
    }
  }

  return cloneDoc;
}

function serializeNodeToText(node: Node): string {
  const parts: string[] = [];

  const walk = (current: Node): void => {
    if (current.nodeType === Node.TEXT_NODE) {
      parts.push(current.textContent ?? '');
      return;
    }
    if (current.nodeType !== Node.ELEMENT_NODE) {
      return;
    }
    const el = current as Element;
    if (ALWAYS_EXCLUDED_TAGS.has(el.tagName) || isEditableElement(el)) {
      return;
    }
    if (el.tagName === 'BR') {
      parts.push('\n');
      return;
    }

    const isBlock = BLOCK_TAGS.has(el.tagName);
    const isListItem = el.tagName === 'LI';
    const isCell = TABLE_CELL_TAGS.has(el.tagName);

    if (isBlock) {
      parts.push('\n\n');
    }
    if (isListItem) {
      parts.push('- ');
    }

    for (let i = 0; i < el.childNodes.length; i += 1) {
      const child = el.childNodes[i];
      if (child) {
        walk(child);
      }
    }

    if (isCell) {
      parts.push('\t');
    } else if (isBlock) {
      parts.push('\n\n');
    }
  };

  walk(node);
  return normalizeExtractedText(parts.join(''));
}

export function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function finalizeResult(
  rawTitle: string,
  rawText: string,
  sourceUrl: string,
  strategy: CaptureStrategy,
  warnings: string[],
  emptyError: 'empty-content' | 'empty-selection',
): TextCaptureResult {
  const text = normalizeExtractedText(rawText);
  if (!text) {
    return {
      ok: false,
      error: emptyError,
      charCount: 0,
      maxChars: MAX_CAPTURE_CHARS,
      message: emptyError,
    };
  }
  if (text.length > MAX_CAPTURE_CHARS) {
    return {
      ok: false,
      error: 'too-large',
      charCount: text.length,
      maxChars: MAX_CAPTURE_CHARS,
      message: 'too-large',
    };
  }

  return {
    ok: true,
    title: normalizeExtractedText(rawTitle) || '',
    text,
    sanitizedUrl: sanitizePageUrl(sourceUrl),
    strategy,
    charCount: text.length,
    maxChars: MAX_CAPTURE_CHARS,
    warnings,
  };
}

function extractReadableHtmlAsText(html: string, sourceDoc: Document): string {
  const parsedDoc = sourceDoc.implementation.createHTMLDocument('');
  parsedDoc.body.innerHTML = html;
  return serializeNodeToText(parsedDoc.body);
}

export function extractReadablePage(sourceDoc: Document, sourceUrl: string): TextCaptureResult {
  const warnings: string[] = [];
  const sanitizedDoc = buildSanitizedCloneDocument(sourceDoc);
  const fallbackTitle = sourceDoc.title || '';

  // Try Readability on a separate clone of our visibility-filtered document,
  // then serialize article.content structurally so paragraphs, headings, lists,
  // and tables keep meaningful line breaks instead of collapsing together.
  try {
    const readabilityClone = sanitizedDoc.cloneNode(true) as Document;
    const article = new Readability(readabilityClone, {
      charThreshold: 100,
    }).parse();
    const structuredText = article?.content
      ? extractReadableHtmlAsText(article.content, sourceDoc)
      : '';
    const fallbackArticleText = article?.textContent
      ? normalizeExtractedText(article.textContent)
      : '';
    const articleText = structuredText || fallbackArticleText;
    if (articleText.length >= MIN_READABILITY_CHARS) {
      return finalizeResult(
        article?.title || fallbackTitle,
        articleText,
        sourceUrl,
        'readability',
        warnings,
        'empty-content',
      );
    }
  } catch {
    warnings.push('readability-fallback');
  }

  // Fallback: remove common navigation/chrome wrappers on the detached clone only.
  const mainCandidate = sanitizedDoc.querySelector('article, main, [role="main"]');
  if (mainCandidate) {
    mainCandidate.querySelectorAll(NOISE_SELECTOR).forEach((el) => el.remove());
    const mainText = serializeNodeToText(mainCandidate);
    if (mainText.length > 0) {
      return finalizeResult(
        fallbackTitle,
        mainText,
        sourceUrl,
        'main-fallback',
        warnings,
        'empty-content',
      );
    }
  }

  sanitizedDoc.body.querySelectorAll(NOISE_SELECTOR).forEach((el) => el.remove());
  const bodyText = serializeNodeToText(sanitizedDoc.body);
  return finalizeResult(
    fallbackTitle,
    bodyText,
    sourceUrl,
    'body-fallback',
    warnings,
    'empty-content',
  );
}

function getNearestBlockAncestor(node: Node): Element | null {
  let current: Element | null = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  while (current) {
    if (BLOCK_TAGS.has(current.tagName)) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function sliceTextNodeForRange(node: Text, range: Range): string {
  const full = node.textContent ?? '';
  const start = node === range.startContainer ? range.startOffset : 0;
  const end = node === range.endContainer ? range.endOffset : full.length;
  return full.slice(Math.max(0, start), Math.max(0, end));
}

function extractRangeTextFromLiveDom(range: Range, sourceDoc: Document, win: Window | null): string {
  const parts: string[] = [];
  let lastBlock: Element | null = null;

  const root = range.commonAncestorContainer;
  if (root.nodeType === Node.TEXT_NODE) {
    if (isNodeExcludedInLiveDom(root, win)) {
      return '';
    }
    return sliceTextNodeForRange(root as Text, range);
  }

  const walker = sourceDoc.createTreeWalker(
    root,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
  );

  let current: Node | null = walker.nextNode();
  while (current) {
    if (!range.intersectsNode(current)) {
      current = walker.nextNode();
      continue;
    }

    if (current.nodeType === Node.ELEMENT_NODE) {
      const el = current as Element;
      if (el.tagName === 'BR' && !isNodeExcludedInLiveDom(el, win)) {
        parts.push('\n');
      }
      current = walker.nextNode();
      continue;
    }

    // Evaluate visibility against the LIVE DOM so stylesheet rules (classes,
    // content-visibility: hidden, visibility: collapse, closed details) apply accurately.
    if (isNodeExcludedInLiveDom(current, win)) {
      current = walker.nextNode();
      continue;
    }

    const slice = sliceTextNodeForRange(current as Text, range);
    if (slice.length > 0) {
      const block = getNearestBlockAncestor(current);
      if (lastBlock && block && block !== lastBlock) {
        parts.push('\n\n');
      }
      lastBlock = block;
      parts.push(slice);
    }

    current = walker.nextNode();
  }

  return parts.join('');
}

export function extractSelectedText(sourceDoc: Document, sourceUrl: string): TextCaptureResult {
  const win = sourceDoc.defaultView;
  const selection = win?.getSelection ? win.getSelection() : null;

  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return {
      ok: false,
      error: 'empty-selection',
      charCount: 0,
      maxChars: MAX_CAPTURE_CHARS,
      message: 'empty-selection',
    };
  }

  const rangeTexts: string[] = [];
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    if (range.collapsed) {
      continue;
    }
    const text = extractRangeTextFromLiveDom(range, sourceDoc, win);
    if (text.trim().length > 0) {
      rangeTexts.push(text);
    }
  }

  return finalizeResult(
    sourceDoc.title || '',
    rangeTexts.join('\n\n'),
    sourceUrl,
    'selection',
    [],
    'empty-selection',
  );
}
