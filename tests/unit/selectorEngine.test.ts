import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_PREVIEW_TEXT_CHARS,
  MAX_SELECTOR_LENGTH,
  classifySelectorStrategy,
  extractElementPreview,
  generateAndVerifySelector,
  isFragilePersistedSelector,
  validateSelector,
} from '../../src/core/extraction/selectorEngine';

function loadFixture(name: string): Document {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'tests/fixtures', name), 'utf8');
  const parser = new DOMParser();
  return parser.parseFromString(html, 'text/html');
}

describe('selectorEngine', () => {
  it('prefers semantic attributes and stable classes on job listing detail fixture', () => {
    const doc = loadFixture('job-detail.html');
    const title = doc.querySelector('[data-testid="job-title"]')!;
    const company = doc.querySelector('[itemprop="hiringOrganization"]')!;
    const location = doc.querySelector('.job-location')!;

    const titleSel = generateAndVerifySelector(title, doc);
    expect(titleSel.status).toBe('unique');
    expect(titleSel.strategy).toBe('attribute');
    expect(titleSel.matchesTarget).toBe(true);
    expect(titleSel.selector).toBe('h1[data-testid="job-title"]');

    const companySel = generateAndVerifySelector(company, doc);
    expect(companySel.status).toBe('unique');
    expect(companySel.strategy).toBe('attribute');

    const locSel = generateAndVerifySelector(location, doc);
    expect(locSel.status).toBe('unique');
    expect(locSel.strategy).toBe('class');
  });

  it('skips dynamic hash classes and uses parent-relative or structural fallback with fragile warning', () => {
    const doc = loadFixture('profile-page.html');
    const headline = doc.querySelector('.css-9z8y7x')!;
    const firstSkill = doc.querySelectorAll('.skill-chip')[0]!;

    const headlineSel = generateAndVerifySelector(headline, doc);
    expect(headlineSel.status).toBe('unique');
    expect(headlineSel.matchesTarget).toBe(true);
    expect(headlineSel.selector).not.toContain('css-9z8y7x');
    expect(headlineSel.warnings).toContain('fragile-selector');

    const skillSel = generateAndVerifySelector(firstSkill, doc);
    expect(skillSel.status).toBe('unique');
    expect(skillSel.matchesTarget).toBe(true);
    expect(skillSel.selector).toContain(':nth-of-type(1)');
    expect(skillSel.warnings).toContain('fragile-selector');
  });

  it('escapes special CSS ID characters, rejects duplicate IDs as ambiguous, and respects container root', () => {
    const doc = loadFixture('product-detail.html');
    const specialId = doc.getElementById('prod:title.v2')!;
    const sel = generateAndVerifySelector(specialId, doc);
    expect(sel.status).toBe('unique');
    expect(sel.strategy).toBe('id');
    expect(sel.selector).toContain('\\:');
    expect(sel.selector).toContain('\\.');
    expect(doc.querySelectorAll(sel.selector)[0]).toBe(specialId);

    const dupCheck = validateSelector('#dup', doc);
    expect(dupCheck.status).toBe('ambiguous');
    expect(dupCheck.matchCount).toBe(2);
    expect(dupCheck.matchesTarget).toBe(false);

    // Container-relative scope cannot match or target an element outside root.
    const root = doc.querySelector('#product-card')!;
    const outsideCheck = generateAndVerifySelector(doc.body, root);
    expect(outsideCheck.status).toBe('invalid');
    expect(outsideCheck.warnings).toContain('outside-root');
  });

  it('skips suspicious token/URL/email attributes and rejects invalid or oversized selectors', () => {
    const doc = new DOMParser().parseFromString(
      `
      <main>
        <div data-testid="https://example.com?token=secret123" aria-label="user@example.com">Sensitive attr node</div>
      </main>
      `,
      'text/html',
    );
    const el = doc.querySelector('div')!;
    const sel = generateAndVerifySelector(el, doc);
    expect(sel.status).toBe('unique');
    expect(sel.selector).not.toContain('token=secret123');
    expect(sel.selector).not.toContain('user@example.com');

    expect(validateSelector('div >', doc).status).toBe('invalid');
    expect(validateSelector('a'.repeat(MAX_SELECTOR_LENGTH + 1), doc).status).toBe('invalid');
    expect(validateSelector('.does-not-exist', doc).status).toBe('missing');
  });

  it('extracts safe bounded previews and skips unsafe link/image URL schemes', () => {
    const doc = loadFixture('product-detail.html');
    const unsafeLink = doc.getElementById('unsafe-link')!;
    const linkPreview = extractElementPreview(unsafeLink, 'https://example.com/product');
    expect(linkPreview.linkUrl).toBeNull();
    expect(linkPreview.warnings).toContain('unsafe-link-skipped');

    const img = doc.getElementById('product-image')!;
    const imgPreview = extractElementPreview(img, 'https://example.com/product');
    expect(imgPreview.imageUrl).toBe('https://example.com/lamp.png');

    const longDiv = doc.createElement('div');
    longDiv.textContent = 'A'.repeat(MAX_PREVIEW_TEXT_CHARS + 100);
    doc.body.appendChild(longDiv);
    const truncated = extractElementPreview(longDiv, 'https://example.com');
    expect(truncated.textPreview.length).toBeLessThanOrEqual(MAX_PREVIEW_TEXT_CHARS + 1);
  });

  it('excludes hidden descendant URLs, skips ambiguous multiple candidates, and strips query/fragment/credentials', () => {
    const doc = new DOMParser().parseFromString(
      `
      <main>
        <div id="hidden-urls">
          Visible label
          <a hidden href="https://example.com/hidden?token=secret">Hidden link</a>
          <img style="display: none" src="https://example.com/hidden.png?sig=abc" />
        </div>
        <div id="single-sanitized">
          <a href="https://user:pass@example.com/item?token=secret#frag">Open</a>
        </div>
        <div id="multi-links">
          <a href="https://example.com/one">One</a>
          <a href="https://example.com/two">Two</a>
        </div>
      </main>
      `,
      'text/html',
    );

    const hiddenPreview = extractElementPreview(doc.getElementById('hidden-urls')!, 'https://example.com');
    expect(hiddenPreview.linkUrl).toBeNull();
    expect(hiddenPreview.imageUrl).toBeNull();

    const sanitizedPreview = extractElementPreview(doc.getElementById('single-sanitized')!, 'https://example.com');
    expect(sanitizedPreview.linkUrl).toBe('https://example.com/item');

    const multiPreview = extractElementPreview(doc.getElementById('multi-links')!, 'https://example.com');
    expect(multiPreview.linkUrl).toBeNull();
    expect(multiPreview.warnings).toContain('multiple-links-skipped');
  });

  it('classifies persisted selector strategies and flags fragile selectors accurately', () => {
    expect(classifySelectorStrategy('#title')).toBe('id');
    expect(classifySelectorStrategy('h1[data-testid="job-title"]')).toBe('attribute');
    expect(classifySelectorStrategy('.product-price')).toBe('class');
    expect(classifySelectorStrategy('.card .name')).toBe('parent-relative');
    expect(classifySelectorStrategy('div > span:nth-of-type(2)')).toBe('nth-of-type');
    expect(classifySelectorStrategy('h1')).toBe('parent-relative');

    expect(isFragilePersistedSelector('#title')).toBe(false);
    expect(isFragilePersistedSelector('[data-testid="price"]')).toBe(false);
    expect(isFragilePersistedSelector('.product-price')).toBe(false);
    expect(isFragilePersistedSelector('.card .name')).toBe(false);
    expect(isFragilePersistedSelector('h1')).toBe(true);
    expect(isFragilePersistedSelector('.card h2')).toBe(true);
    expect(isFragilePersistedSelector('ul > li > span')).toBe(true);
    expect(isFragilePersistedSelector('div > span:nth-of-type(1)')).toBe(true);
  });
});
