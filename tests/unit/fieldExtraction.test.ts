import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_FIELDS,
  MAX_FIELD_VALUE_CHARS,
  MAX_TOTAL_EXTRACTED_CHARS,
  extractAllFields,
  parseStrictNumber,
} from '../../src/core/extraction/fieldExtraction';
import { hasDuplicateFieldName, normalizeFieldName } from '../../src/core/contracts/fields';

function loadFixture(name: string): Document {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'tests/fixtures', name), 'utf8');
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('parseStrictNumber', () => {
  it('parses valid EN and TR formats strictly', () => {
    expect(parseStrictNumber('1234', 'en')).toEqual({ ok: true, value: 1234 });
    expect(parseStrictNumber('1,234.56', 'en')).toEqual({ ok: true, value: 1234.56 });
    expect(parseStrictNumber('-0.5', 'en')).toEqual({ ok: true, value: -0.5 });
    expect(parseStrictNumber('+42', 'en')).toEqual({ ok: true, value: 42 });
    expect(parseStrictNumber('-0', 'en')).toEqual({ ok: true, value: 0 });
    expect(parseStrictNumber('1\u00A0234', 'en')).toEqual({ ok: false });

    expect(parseStrictNumber('1234', 'tr')).toEqual({ ok: true, value: 1234 });
    expect(parseStrictNumber('1.234,56', 'tr')).toEqual({ ok: true, value: 1234.56 });
    expect(parseStrictNumber('-0,75', 'tr')).toEqual({ ok: true, value: -0.75 });
    expect(parseStrictNumber('1.000.000', 'tr')).toEqual({ ok: true, value: 1000000 });
  });

  it('rejects currencies, units, and mismatched locale separators without guessing', () => {
    const invalidEn = ['', '   ', '$100', '100 USD', '42 kg', '1.234,56', '1,23', '12..3', 'NaN', 'Infinity'];
    for (const raw of invalidEn) {
      expect(parseStrictNumber(raw, 'en')).toEqual({ ok: false });
    }

    const invalidTr = ['', '1.250 TL', '€99,90', '42 adet', '1,234.56', '1.23', '12,,3', 'NaN', 'Infinity'];
    for (const raw of invalidTr) {
      expect(parseStrictNumber(raw, 'tr')).toEqual({ ok: false });
    }
  });

  it('rejects unsafe integers and precision-losing decimals', () => {
    expect(parseStrictNumber('9007199254740993', 'en')).toEqual({ ok: false, reason: 'precision-loss' });
    expect(parseStrictNumber('10000000000000000', 'en')).toEqual({ ok: false, reason: 'precision-loss' });
    expect(parseStrictNumber('9.007.199.254.740.993', 'tr')).toEqual({ ok: false, reason: 'precision-loss' });
    expect(parseStrictNumber('123456789012345.6789', 'en')).toEqual({ ok: false, reason: 'precision-loss' });
    expect(parseStrictNumber('0.1234567890123456789', 'en')).toEqual({ ok: false, reason: 'precision-loss' });
    // Small exact decimal formatted with exponent in JS still passes.
    expect(parseStrictNumber('0.0000001', 'en')).toEqual({ ok: true, value: 0.0000001 });
    expect(parseStrictNumber('9007199254740991', 'en')).toEqual({ ok: true, value: 9007199254740991 });
  });
});

describe('field name normalization and duplicate detection', () => {
  it('normalizes whitespace/NFC and rejects case-insensitive duplicates', () => {
    expect(normalizeFieldName('  Job\t  Title ')).toBe('Job Title');
    const fields = [
      { id: 'f1', name: 'Price' },
      { id: 'f2', name: 'Title' },
    ];
    expect(hasDuplicateFieldName(fields, '  price  ')).toBe(true);
    expect(hasDuplicateFieldName(fields, 'price', 'f1')).toBe(false);
    expect(hasDuplicateFieldName(fields, 'Location')).toBe(false);
  });
});

describe('extractAllFields across synthetic fixtures', () => {
  it('extracts multiple fields on job-detail fixture and preserves missing/fragile warnings', () => {
    const doc = loadFixture('job-detail.html');
    const res = extractAllFields(
      [
        {
          id: 'id-title',
          name: 'Title',
          selector: 'h1[data-testid="job-title"]',
          extractionType: 'visible-text',
          dataType: 'text',
        },
        {
          id: 'id-org',
          name: 'Company',
          selector: 'p[itemprop="hiringOrganization"]',
          extractionType: 'visible-text',
          dataType: 'text',
        },
        {
          id: 'id-link',
          name: 'Apply URL',
          selector: 'a.apply-link',
          extractionType: 'link-url',
          dataType: 'url',
          warnings: ['fragile-selector'],
        },
        {
          id: 'id-missing',
          name: 'Salary',
          selector: '.does-not-exist',
          extractionType: 'visible-text',
          dataType: 'number',
          numberLocale: 'en',
        },
        {
          id: 'id-hidden',
          name: 'Hidden',
          selector: 'p[hidden]',
          extractionType: 'visible-text',
          dataType: 'text',
        },
        {
          id: 'id-pw',
          name: 'Password',
          selector: 'input[type="password"]',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      doc,
      'https://example.com/jobs/123?token=secret#apply',
      'Job Listing Detail Fixture',
    );

    expect(res.ok).toBe(true);
    expect(res.sanitizedUrl).toBe('https://example.com/jobs/123');
    expect(res.fields).toHaveLength(6);
    expect(res.fields[0]).toMatchObject({ fieldId: 'id-title', status: 'ok', value: 'Senior Frontend Engineer' });
    expect(res.fields[1]).toMatchObject({ fieldId: 'id-org', status: 'ok', value: 'Harbor Labs' });
    expect(res.fields[2]).toMatchObject({
      fieldId: 'id-link',
      status: 'ok',
      value: 'https://example.com/jobs/apply',
      warnings: ['fragile-selector'],
    });
    expect(res.fields[3]).toMatchObject({
      fieldId: 'id-missing',
      status: 'missing',
      value: null,
      warnings: ['missing-match'],
    });
    expect(res.fields[4]).toMatchObject({
      fieldId: 'id-hidden',
      status: 'excluded-target',
      value: null,
    });
    expect(res.fields[5]).toMatchObject({
      fieldId: 'id-pw',
      status: 'excluded-target',
      value: null,
    });
  });

  it('rejects ambiguous matches and excluded editable content on profile fixture', () => {
    const doc = loadFixture('profile-page.html');
    const res = extractAllFields(
      [
        {
          id: 'p-name',
          name: 'Name',
          selector: '.profile-name',
          extractionType: 'visible-text',
          dataType: 'text',
        },
        {
          id: 'p-skill',
          name: 'Skill',
          selector: 'li.skill-chip',
          extractionType: 'visible-text',
          dataType: 'text',
        },
        {
          id: 'p-editable',
          name: 'Draft',
          selector: '[contenteditable="true"]',
          extractionType: 'visible-text',
          dataType: 'text',
        },
        {
          id: 'p-invalid',
          name: 'Broken',
          selector: 'div[[[invalid',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      doc,
      'https://example.com/profile/deniz',
      'Profile',
    );

    expect(res.fields[0]).toMatchObject({ status: 'ok', value: 'Deniz Yılmaz' });
    expect(res.fields[1]).toMatchObject({
      status: 'ambiguous',
      matchCount: 2,
      value: null,
      warnings: ['multiple-matches'],
    });
    expect(res.fields[2]).toMatchObject({ status: 'excluded-target', value: null });
    expect(res.fields[3]).toMatchObject({ status: 'invalid-selector', value: null });
  });

  it('handles image URL, unsafe javascript URL, duplicate IDs, and numbers on product fixture', () => {
    const doc = loadFixture('product-detail.html');
    const img = doc.querySelector('#product-image')!;
    img.setAttribute('src', 'https://user:pass@example.com/lamp.png?size=lg#top');

    const numericEl = doc.createElement('p');
    numericEl.id = 'price-tr';
    numericEl.textContent = '1.249,90';
    doc.body.appendChild(numericEl);

    const invalidNumEl = doc.createElement('p');
    invalidNumEl.id = 'price-currency';
    invalidNumEl.textContent = '$1,249.90';
    doc.body.appendChild(invalidNumEl);

    const res = extractAllFields(
      [
        {
          id: 'prod-img',
          name: 'Image',
          selector: '#product-image',
          extractionType: 'image-url',
          dataType: 'url',
        },
        {
          id: 'prod-unsafe',
          name: 'Unsafe Link',
          selector: '#unsafe-link',
          extractionType: 'link-url',
          dataType: 'url',
        },
        {
          id: 'prod-dup',
          name: 'Duplicate',
          selector: '#dup',
          extractionType: 'visible-text',
          dataType: 'text',
        },
        {
          id: 'prod-num-tr',
          name: 'TR Price',
          selector: '#price-tr',
          extractionType: 'visible-text',
          dataType: 'number',
          numberLocale: 'tr',
        },
        {
          id: 'prod-num-bad',
          name: 'Currency Price',
          selector: '#price-currency',
          extractionType: 'visible-text',
          dataType: 'number',
          numberLocale: 'en',
        },
      ],
      doc,
      'https://example.com/product/lamp',
      'Product',
    );

    expect(res.fields[0]).toMatchObject({
      status: 'ok',
      value: 'https://example.com/lamp.png',
    });
    expect(res.fields[1]).toMatchObject({
      status: 'invalid-url',
      value: null,
      rawValue: null,
      warnings: ['unsafe-link-skipped'],
    });
    expect(res.fields[2]).toMatchObject({
      status: 'ambiguous',
      matchCount: 2,
      value: null,
    });
    expect(res.fields[3]).toMatchObject({
      status: 'ok',
      value: 1249.9,
      numberLocale: 'tr',
    });
    expect(res.fields[4]).toMatchObject({
      status: 'invalid-number',
      value: null,
      rawValue: '$1,249.90',
      warnings: ['invalid-number'],
    });
  });

  it('extracts full visible text beyond 240 chars and excludes hidden descendants', () => {
    const doc = document.implementation.createHTMLDocument('Long Text');
    const longParagraph = 'A'.repeat(420);
    doc.body.innerHTML = `
      <div id="desc">
        <p>${longParagraph}</p>
        <span style="display:none">HIDDEN_DESCENDANT</span>
        <p>Second paragraph.</p>
      </div>
    `;
    const res = extractAllFields(
      [
        {
          id: 'f-long',
          name: 'Description',
          selector: '#desc',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      doc,
      'https://example.com/long',
      'Long',
    );

    const val = res.fields[0]?.value;
    expect(typeof val).toBe('string');
    expect((val as string).length).toBeGreaterThan(430);
    expect(val).toContain(longParagraph);
    expect(val).toContain('Second paragraph.');
    expect(val).not.toContain('HIDDEN_DESCENDANT');
  });

  it('enforces max fields, per-field size, and total extracted size limits', () => {
    const doc = document.implementation.createHTMLDocument('Limits');
    doc.body.innerHTML = `<div id="huge">${'X'.repeat(MAX_FIELD_VALUE_CHARS + 50)}</div><div id="chunk">${'Y'.repeat(9_500)}</div>`;

    const tooMany = Array.from({ length: MAX_FIELDS + 1 }, (_, i) => ({
      id: `f-${i}`,
      name: `Field ${i}`,
      selector: '#chunk',
      extractionType: 'visible-text' as const,
      dataType: 'text' as const,
    }));
    expect(extractAllFields(tooMany, doc, 'https://example.com').status).toBe('limit-exceeded');

    const perFieldExceeded = extractAllFields(
      [
        {
          id: 'huge',
          name: 'Huge',
          selector: '#huge',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      doc,
      'https://example.com',
    );
    expect(perFieldExceeded.fields[0]).toMatchObject({
      status: 'limit-exceeded',
      value: null,
      warnings: ['value-too-large'],
    });

    const totalFields = Array.from({ length: 11 }, (_, i) => ({
      id: `c-${i}`,
      name: `Chunk ${i}`,
      selector: '#chunk',
      extractionType: 'visible-text' as const,
      dataType: 'text' as const,
    }));
    const totalRes = extractAllFields(totalFields, doc, 'https://example.com');
    expect(totalRes.ok).toBe(true);
    expect(totalRes.totalChars).toBeLessThanOrEqual(MAX_TOTAL_EXTRACTED_CHARS);
    expect(totalRes.warnings).toContain('total-size-limit-exceeded');
    expect(totalRes.fields[10]).toMatchObject({
      status: 'limit-exceeded',
      value: null,
      warnings: ['total-size-limit-exceeded'],
    });
  });

  it('skips multiple visible links or images instead of silently picking the first', () => {
    const doc = document.implementation.createHTMLDocument('Multi');
    doc.body.innerHTML = `
      <div id="box">
        <a href="https://example.com/a">A</a>
        <a href="https://example.com/b">B</a>
      </div>
    `;
    const res = extractAllFields(
      [
        {
          id: 'lnk',
          name: 'Link',
          selector: '#box',
          extractionType: 'link-url',
          dataType: 'url',
        },
      ],
      doc,
      'https://example.com',
    );
    expect(res.fields[0]).toMatchObject({
      status: 'ambiguous',
      value: null,
      warnings: ['multiple-links-skipped'],
    });
  });

  it('rejects replaced, removed, or hidden elements even when CSS selector still matches uniquely', () => {
    const doc = document.implementation.createHTMLDocument('Identity');
    doc.body.innerHTML = `<div id="target">Original</div>`;
    const original = doc.querySelector('#target')!;
    const refs = new Map<string, Element>([['ref-1', original]]);
    const opts = { resolveElementRef: (id: string) => refs.get(id) ?? null };

    // Replace node with a different element sharing the exact same ID/selector.
    const replacement = doc.createElement('div');
    replacement.id = 'target';
    replacement.textContent = 'Replacement';
    original.replaceWith(replacement);

    const removedRes = extractAllFields(
      [{ id: 'f1', name: 'Target', selector: '#target', selectionRefId: 'ref-1', extractionType: 'visible-text', dataType: 'text' }],
      doc,
      'https://example.com',
      'Identity',
      opts,
    );
    expect(removedRes.fields[0]).toMatchObject({
      status: 'missing',
      value: null,
      warnings: ['target-removed'],
    });

    // If original stays connected elsewhere while replacement takes the selector, detect target-replaced.
    doc.body.appendChild(original);
    replacement.id = 'target';
    original.id = 'other';
    const replacedRes = extractAllFields(
      [{ id: 'f1', name: 'Target', selector: '#target', selectionRefId: 'ref-1', extractionType: 'visible-text', dataType: 'text' }],
      doc,
      'https://example.com',
      'Identity',
      opts,
    );
    expect(replacedRes.fields[0]).toMatchObject({
      status: 'missing',
      value: null,
      warnings: ['target-replaced'],
    });

    // Hidden original element returns excluded-target + target-hidden.
    original.id = 'target';
    replacement.remove();
    original.setAttribute('hidden', '');
    const hiddenRes = extractAllFields(
      [{ id: 'f1', name: 'Target', selector: '#target', selectionRefId: 'ref-1', extractionType: 'visible-text', dataType: 'text' }],
      doc,
      'https://example.com',
      'Identity',
      opts,
    );
    expect(hiddenRes.fields[0]).toMatchObject({
      status: 'excluded-target',
      value: null,
      warnings: ['target-hidden'],
    });
  });

  it('requires explicit HTTP/HTTPS for visible-text URLs while still resolving relative href/src', () => {
    const doc = document.implementation.createHTMLDocument('URLs');
    doc.body.innerHTML = `
      <span id="plain">pricing</span>
      <span id="explicit">https://example.com/path?token=1#frag</span>
      <span id="unsafe-text">javascript:alert(1)</span>
      <a id="rel-link" href="/jobs/42?ref=home#top">Apply</a>
      <img id="rel-img" src="/images/item.png?v=2" alt="Item" />
      <a id="data-link" href="data:text/html,<script>alert(1)</script>">Bad</a>
    `;

    const res = extractAllFields(
      [
        { id: 'u1', name: 'Plain', selector: '#plain', extractionType: 'visible-text', dataType: 'url' },
        { id: 'u2', name: 'Explicit', selector: '#explicit', extractionType: 'visible-text', dataType: 'url' },
        { id: 'u3', name: 'UnsafeText', selector: '#unsafe-text', extractionType: 'visible-text', dataType: 'url' },
        { id: 'u4', name: 'RelLink', selector: '#rel-link', extractionType: 'link-url', dataType: 'url' },
        { id: 'u5', name: 'RelImg', selector: '#rel-img', extractionType: 'image-url', dataType: 'url' },
        { id: 'u6', name: 'DataLink', selector: '#data-link', extractionType: 'link-url', dataType: 'url' },
      ],
      doc,
      'https://example.com/list/page',
    );

    expect(res.fields[0]).toMatchObject({ status: 'invalid-url', value: null, rawValue: 'pricing', warnings: ['invalid-url'] });
    expect(res.fields[1]).toMatchObject({ status: 'ok', value: 'https://example.com/path' });
    expect(res.fields[2]).toMatchObject({ status: 'invalid-url', value: null, rawValue: null, warnings: ['unsafe-link-skipped'] });
    expect(res.fields[3]).toMatchObject({ status: 'ok', value: 'https://example.com/jobs/42' });
    expect(res.fields[4]).toMatchObject({ status: 'ok', value: 'https://example.com/images/item.png' });
    expect(res.fields[5]).toMatchObject({ status: 'invalid-url', value: null, rawValue: null, warnings: ['unsafe-link-skipped'] });
  });

  it('counts rawValue against size limits and never silently truncates', () => {
    const doc = document.implementation.createHTMLDocument('RawLimits');
    doc.body.innerHTML = `
      <span id="ok-big">${'A'.repeat(9_500)}</span>
      <span id="bad-num">${'1'.repeat(600)}</span>
      <span id="unsafe-huge">javascript:${'x'.repeat(MAX_FIELD_VALUE_CHARS + 50)}</span>
      <span id="precision">9007199254740993</span>
    `;

    const precRes = extractAllFields(
      [{ id: 'p', name: 'Prec', selector: '#precision', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' }],
      doc,
      'https://example.com',
    );
    expect(precRes.fields[0]).toMatchObject({
      status: 'invalid-number',
      value: null,
      rawValue: '9007199254740993',
      warnings: ['invalid-number', 'number-precision-loss'],
    });
    expect(precRes.totalChars).toBe('9007199254740993'.length);

    const unsafeRes = extractAllFields(
      [{ id: 'u', name: 'Unsafe', selector: '#unsafe-huge', extractionType: 'visible-text', dataType: 'url' }],
      doc,
      'https://example.com',
    );
    expect(unsafeRes.fields[0]).toMatchObject({
      status: 'limit-exceeded',
      value: null,
      rawValue: null,
      warnings: ['value-too-large'],
    });

    const fields = [
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `b-${i}`,
        name: `Big ${i}`,
        selector: '#ok-big',
        extractionType: 'visible-text' as const,
        dataType: 'text' as const,
      })),
      // Consumed: 95,000 -> remaining: 5,000 -> another 9,500 overflows total.
      { id: 'overflow', name: 'Overflow', selector: '#ok-big', extractionType: 'visible-text' as const, dataType: 'number' as const, numberLocale: 'en' as const },
    ];
    const limitRes = extractAllFields(fields, doc, 'https://example.com');
    expect(limitRes.fields[10]).toMatchObject({
      status: 'limit-exceeded',
      value: null,
      rawValue: null,
      warnings: ['total-size-limit-exceeded'],
    });
  });
});
