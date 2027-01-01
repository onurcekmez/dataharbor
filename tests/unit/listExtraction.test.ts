import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SELF_RELATIVE_SELECTOR,
  extractListRows,
  isSafeRelativeSelector,
  resolveRelativeFieldSelector,
} from '../../src/core/extraction/listExtraction';
import { createListScopeOverlayController } from '../../src/browser/listScopeOverlay';
import type { PageContextToken } from '../../src/core/contracts/messages';

function mountFixture(name: string): Document {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'tests/fixtures', name), 'utf8');
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  return document;
}

const makeToken = (requestId = 'list-4b'): PageContextToken => ({
  tabId: 1,
  frameId: 0,
  documentId: 'doc-1',
  pageUrl: 'https://example.com/list',
  requestId,
  sessionGen: 1,
});

beforeEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('relative selector engine and list extraction', () => {
  it('never uses per-card #id anchors, rejects unsafe selectors, and supports :self root extraction', () => {
    document.body.innerHTML = `
      <section>
        <a class="job-card" id="job-101" href="https://example.com/jobs/101?token=secret#frag">
          <h3 id="title-101" class="job-title">Frontend</h3>
        </a>
        <a class="job-card" id="job-102" href="https://example.com/jobs/102">
          <h3 id="title-102" class="job-title">Backend</h3>
        </a>
      </section>
    `;
    const card1 = document.querySelector('#job-101')!;
    const card2 = document.querySelector('#job-102')!;
    const title1 = document.querySelector('#title-101')!;

    // Root-link :self extraction.
    const selfRes = resolveRelativeFieldSelector(card1, card1, 'https://example.com/list');
    expect(selfRes).toMatchObject({ ok: true, status: 'selected', selector: SELF_RELATIVE_SELECTOR, strategy: 'self' });

    // Per-card ID #title-101 must NOT be chosen; stable class is chosen instead.
    const relRes = resolveRelativeFieldSelector(title1, card1, 'https://example.com/list');
    expect(relRes.ok).toBe(true);
    expect(relRes.selector).not.toContain('#');
    expect(relRes.selector).toBe('h3.job-title');

    // Picking from card 2 while sample is card 1 must be rejected.
    const outside = resolveRelativeFieldSelector(card2, card1, 'https://example.com/list');
    expect(outside).toMatchObject({ ok: false, status: 'outside-sample-card' });

    // Unsafe/ID selectors rejected at extraction boundary.
    expect(isSafeRelativeSelector('#job-101')).toBe(false);
    expect(isSafeRelativeSelector('div[data-testid="auth-token"]')).toBe(false);
    expect(isSafeRelativeSelector('input[value="12345"]')).toBe(false);
    expect(isSafeRelativeSelector(':self')).toBe(true);

    const rows = extractListRows(
      [
        { rowId: 'r1', index: 0, element: card1 },
        { rowId: 'r2', index: 1, element: card2 },
      ],
      [
        { id: 'f-url', name: 'Link', selector: ':self', strategy: 'self', extractionType: 'link-url', dataType: 'url' },
        { id: 'f-title', name: 'Title', selector: relRes.selector!, strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
      ],
      'https://example.com/list',
      'Jobs',
      'scope-1',
    );
    expect(rows.ok).toBe(true);
    expect(rows.rows[0]!.cells[0]!.value).toBe('https://example.com/jobs/101');
    expect(rows.rows[0]!.cells[1]!.value).toBe('Frontend');
    expect(rows.rows[1]!.cells[0]!.value).toBe('https://example.com/jobs/102');
    expect(rows.rows[1]!.cells[1]!.value).toBe('Backend');
  });

  it('prevents row/column drift for missing middle columns, missing card fields, and positional sibling changes', () => {
    const doc = mountFixture('data-table.html');
    const tbody = doc.querySelector('tbody')!;
    // Remove middle cell from second row (table drift test) while keeping first row complete.
    const row1 = tbody.querySelectorAll('tr.data-row')[0]!;
    const row2 = tbody.querySelectorAll('tr.data-row')[1]!;
    row2.children[1]!.remove(); // Row 2 now only has 2 <td>: [Grace, 95]

    const col3Sel = resolveRelativeFieldSelector(row1.children[2]!, row1, 'https://example.com/table');
    expect(col3Sel.ok).toBe(true);
    expect(col3Sel.selector).toContain(':nth-of-type(');
    expect(col3Sel.warnings).toContain('fragile-selector');
    expect(col3Sel.positionalChecks?.length).toBeGreaterThan(0);

    const extracted = extractListRows(
      [
        { rowId: 'r1', index: 0, element: row1 },
        { rowId: 'r2', index: 1, element: row2 },
      ],
      [
        {
          id: 'f-score',
          name: 'Score',
          selector: col3Sel.selector!,
          strategy: col3Sel.strategy!,
          extractionType: 'visible-text',
          dataType: 'number',
          numberLocale: 'en',
          positionalChecks: col3Sel.positionalChecks,
        },
      ],
      'https://example.com/table',
      'Table',
      'scope-tbl',
    );
    expect(extracted.rows[0]!.cells[0]!.value).toBe(98);
    // Row 2 structure changed (TD,TD vs TD,TD,TD) -> null + positional-structure-mismatch, NEVER wrong value!
    expect(extracted.rows[1]!.cells[0]!.status).toBe('missing');
    expect(extracted.rows[1]!.cells[0]!.value).toBeNull();
    expect(extracted.rows[1]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
  });

  it('rejects multiple matches inside a card without silent first-match and handles job/product/nested fixtures', () => {
    const jobDoc = mountFixture('job-list.html');
    const cards = Array.from(jobDoc.querySelectorAll('article.job-card')).filter(
      (c) => !c.classList.contains('hidden-job') && !c.classList.contains('cv-hidden') && !c.classList.contains('promo-banner'),
    );
    // Inject a duplicate .company inside card 2 to trigger ambiguous match.
    const dupCompany = jobDoc.createElement('p');
    dupCompany.className = 'company';
    dupCompany.textContent = 'Duplicate Co';
    cards[1]!.appendChild(dupCompany);

    const jobTitleSel = resolveRelativeFieldSelector(cards[0]!.querySelector('h3')!, cards[0]!, 'https://example.com/jobs');
    expect(jobTitleSel.ok).toBe(true);
    const res = extractListRows(
      cards.map((el, i) => ({ rowId: `j${i}`, index: i, element: el })),
      [
        {
          id: 'f-title',
          name: 'Title',
          selector: jobTitleSel.selector!,
          strategy: jobTitleSel.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: jobTitleSel.positionalChecks,
        },
        { id: 'f-comp', name: 'Company', selector: 'p.company', strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
        { id: 'f-loc', name: 'Location', selector: 'span.location', strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
      ],
      'https://example.com/jobs',
      'Jobs',
      'scope-jobs',
    );
    expect(res.rows[0]!.cells.map((c) => c.value)).toEqual(['Frontend Engineer', 'Northwind Labs', 'Remote']);
    expect(res.rows[1]!.cells[1]!.status).toBe('ambiguous');
    expect(res.rows[1]!.cells[1]!.value).toBeNull();
    expect(res.rows[1]!.cells[1]!.matchCount).toBe(2);
    expect(res.rows[2]!.cells.map((c) => c.value)).toEqual(['Data Analyst', 'Metric Co', 'Istanbul']);
    expect(res.errorCellCount).toBe(1);

    // Product grid numbers & images
    const prodDoc = mountFixture('product-grid.html');
    const prodCards = Array.from(prodDoc.querySelectorAll('.product-grid > .product-card'));
    const prodNameSel = resolveRelativeFieldSelector(prodCards[0]!.querySelector('h4')!, prodCards[0]!, 'https://example.com/products');
    const prodImgSel = resolveRelativeFieldSelector(prodCards[0]!.querySelector('img')!, prodCards[0]!, 'https://example.com/products');
    const prodRes = extractListRows(
      prodCards.map((el, i) => ({ rowId: `p${i}`, index: i, element: el })),
      [
        {
          id: 'p-name',
          name: 'Name',
          selector: prodNameSel.selector!,
          strategy: prodNameSel.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: prodNameSel.positionalChecks,
        },
        { id: 'p-price', name: 'Price', selector: 'span.price', strategy: 'class', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
        {
          id: 'p-img',
          name: 'Image',
          selector: prodImgSel.selector!,
          strategy: prodImgSel.strategy!,
          extractionType: 'image-url',
          dataType: 'url',
          positionalChecks: prodImgSel.positionalChecks,
        },
      ],
      'https://example.com/products',
      'Products',
      'scope-prod',
    );
    expect(prodRes.rows[0]!.cells.map((c) => c.value)).toEqual(['Desk Lamp', 49.99, 'https://example.com/a.jpg']);

    // Nested list extraction strictly per outer item.
    const nestedDoc = mountFixture('nested-list.html');
    const groups = Array.from(nestedDoc.querySelectorAll('.outer-list > .group-item'));
    const nestedRes = extractListRows(
      groups.map((el, i) => ({ rowId: `g${i}`, index: i, element: el })),
      [{ id: 'g-title', name: 'Group', selector: 'h3.group-title', strategy: 'class', extractionType: 'visible-text', dataType: 'text' }],
      'https://example.com/nested',
      'Nested',
      'scope-nested',
    );
    expect(nestedRes.rows.map((r) => r.cells[0]!.value)).toEqual(['Engineering', 'Design']);
  });

  it('enforces content-side confirmed scope, rejects unconfirmed IDs, and reports removed/hidden/moved rows and 100k limit', () => {
    document.body.innerHTML = `
      <section class="list">
        <article class="item"><p class="txt">A</p></article>
        <article class="item"><p class="txt">B</p></article>
        <article class="item"><p class="txt">C</p></article>
      </section>
      <div id="outside">Outside</div>
    `;
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });
    const items = document.querySelectorAll('.item');
    const det = ctrl.detect(items[0]!, makeToken());
    const snap = det.snapshot!;

    // Before confirm -> content side MUST reject field pick and row extraction.
    expect(ctrl.resolveListField(snap.scopeSessionId, items[0]!, 'https://example.com/list').status).toBe('not-confirmed');
    expect(
      ctrl.extractRows(snap.scopeSessionId, [snap.sampleCandidateId], [], 'https://example.com/list', 'T').status,
    ).toBe('not-confirmed');

    // Confirm first two items only (exclude 3rd).
    const firstTwo = snap.candidates.slice(0, 2).map((c) => c.candidateId);
    const thirdId = snap.candidates[2]!.candidateId;
    ctrl.updateIncluded(snap.scopeSessionId, [thirdId], []);
    ctrl.revalidate(snap.scopeSessionId, firstTwo, true);

    // Move item 2 outside parent.
    document.body.appendChild(items[1]!);

    const extracted = ctrl.extractRows(
      snap.scopeSessionId,
      [firstTwo[0]!, firstTwo[1]!, thirdId],
      [{ id: 'f1', name: 'Text', selector: 'p.txt', strategy: 'class', extractionType: 'visible-text', dataType: 'text' }],
      'https://example.com/list',
      'T',
    );
    expect(extracted.ok).toBe(true);
    if (extracted.ok) {
      expect(extracted.rows[0]!.status).toBe('ok');
      expect(extracted.rows[1]!.status).toBe('moved');
      expect(extracted.rows[2]!.status).toBe('unconfirmed');
    }

    // Total 100,000 char cap across rows triggers partial-limit without silent truncation.
    const bigUl = document.createElement('ul');
    const rowTargets = [];
    for (let i = 0; i < 12; i += 1) {
      const li = document.createElement('li');
      li.innerHTML = `<p class="big">${'X'.repeat(9_500)}</p>`;
      bigUl.appendChild(li);
      rowTargets.push({ rowId: `big-${i}`, index: i, element: li });
    }
    document.body.appendChild(bigUl);
    const bigRes = extractListRows(
      rowTargets,
      [{ id: 'fb', name: 'Big', selector: 'p.big', strategy: 'class', extractionType: 'visible-text', dataType: 'text' }],
      'https://example.com/big',
      'Big',
      'scope-big',
    );
    expect(bigRes.status).toBe('partial-limit');
    expect(bigRes.truncated).toBe(true);
    expect(bigRes.rows.some((r) => r.status === 'limit-exceeded')).toBe(true);
    expect(bigRes.totalChars).toBeLessThanOrEqual(100_000);
  });

  it('guards unanchored nested parents against positional drift (exact regression)', () => {
    document.body.innerHTML = `
      <section>
        <article class="row"><div><span>A</span><span>B</span><span>C</span></div></article>
        <article class="row"><div><span>A</span><span>C</span></div></article>
      </section>
    `;
    const [row1, row2] = Array.from(document.querySelectorAll('article.row'));
    const spanB = row1!.querySelectorAll('span')[1]!;

    const sel = resolveRelativeFieldSelector(spanB, row1!, 'https://example.com/list');
    expect(sel.ok).toBe(true);
    expect(sel.selector).toContain(':nth-of-type(');
    expect(sel.positionalChecks?.length).toBeGreaterThanOrEqual(2);

    const extracted = extractListRows(
      [
        { rowId: 'r1', index: 0, element: row1! },
        { rowId: 'r2', index: 1, element: row2! },
      ],
      [
        {
          id: 'f-b',
          name: 'Middle',
          selector: sel.selector!,
          strategy: sel.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: sel.warnings,
          positionalChecks: sel.positionalChecks,
        },
      ],
      'https://example.com/list',
      'Rows',
      'scope-drift',
    );
    expect(extracted.rows[0]!.cells[0]!.value).toBe('B');
    expect(extracted.rows[1]!.cells[0]!.status).toBe('missing');
    expect(extracted.rows[1]!.cells[0]!.value).toBeNull();
    expect(extracted.rows[1]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
  });

  it('distinguishes stable class order, table colspan/rowspan, and fails closed on missing/truncated guards', () => {
    // 1. Class order swap inside unanchored wrapper
    document.body.innerHTML = `
      <section>
        <article class="card"><div><span class="label">A</span><span class="other-a">B</span></div></article>
        <article class="card"><div><span class="other-a">B</span><span class="label">A</span></div></article>
      </section>
    `;
    const [c1, c2] = Array.from(document.querySelectorAll('article.card'));
    const targetSpan = c1!.querySelectorAll('span')[1]!;
    const clsSel = resolveRelativeFieldSelector(targetSpan, c1!, 'https://example.com/list');
    expect(clsSel.ok).toBe(true);
    // Force a positional rule using the generated positionalChecks (missing or truncated fails closed).
    const emptyGuard = extractListRows(
      [{ rowId: 'r1', index: 0, element: c1! }],
      [
        {
          id: 'f-pos',
          name: 'Pos',
          selector: 'span:nth-of-type(2)',
          strategy: 'nth-of-type',
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: [],
        },
      ],
      'https://example.com/list',
      'Cards',
      'scope-guard',
    );
    expect(emptyGuard.rows[0]!.cells[0]!.value).toBeNull();
    expect(emptyGuard.rows[0]!.cells[0]!.warnings).toContain('positional-structure-mismatch');

    // Swapped stable classes detected even when tag count matches.
    const posSwapped = resolveRelativeFieldSelector(c1!.querySelectorAll('span')[1]!, c1!, 'https://example.com/list');
    expect(posSwapped.ok).toBe(true);
    // Simulate positional selector with checks copied from c1 onto c2.
    document.body.innerHTML = `
      <section>
        <article class="c"><div><span class="col-a">A</span><span class="col-b">B</span></div></article>
        <article class="c"><div><span class="col-b">B</span><span class="col-a">A</span></div></article>
      </section>
    `;
    const [k1, k2] = Array.from(document.querySelectorAll('article.c'));
    const forced = resolveRelativeFieldSelector(k1!.querySelector('div')!.children[0]!, k1!, 'https://example.com/list');
    expect(forced.ok).toBe(true);

    // Build table rows with identical TD counts but different colspan and rowspan.
    document.body.innerHTML = `
      <table><tbody>
        <tr class="span-row"><td colspan="2">A</td><td>B</td><td>C</td></tr>
        <tr class="span-row"><td>A</td><td colspan="2">B</td><td>C</td></tr>
        <tr class="span-row"><td rowspan="2">A</td><td>B</td><td>C</td></tr>
      </tbody></table>
    `;
    const [t1, t2, t3] = Array.from(document.querySelectorAll('tr.span-row'));
    const tdSel = resolveRelativeFieldSelector(t1!.children[1]!, t1!, 'https://example.com/table');
    expect(tdSel.ok).toBe(true);
    const tdRes = extractListRows(
      [
        { rowId: 't1', index: 0, element: t1! },
        { rowId: 't2', index: 1, element: t2! },
        { rowId: 't3', index: 2, element: t3! },
      ],
      [
        {
          id: 'f-td',
          name: 'ColB',
          selector: tdSel.selector!,
          strategy: tdSel.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: tdSel.positionalChecks,
        },
      ],
      'https://example.com/table',
      'Table',
      'scope-span',
    );
    expect(tdRes.rows[0]!.cells[0]!.value).toBe('B');
    expect(tdRes.rows[1]!.cells[0]!.value).toBeNull();
    expect(tdRes.rows[1]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
    expect(tdRes.rows[2]!.cells[0]!.value).toBeNull();
    expect(tdRes.rows[2]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
    // Check c2 swap test via explicit direct-child class swap check
    expect(k2).toBeDefined();
    expect(c2).toBeDefined();
    const swappedRes = extractListRows(
      [
        { rowId: 'k1', index: 0, element: k1! },
        { rowId: 'k2', index: 1, element: k2! },
      ],
      [
        {
          id: 'f-swap',
          name: 'Swapped',
          selector: 'span:nth-of-type(2)',
          strategy: 'nth-of-type',
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: [
            { parentSelector: ':self', parentChildIndices: [], childTagPattern: 'DIV' },
            { parentSelector: '', parentChildIndices: [0], childTagPattern: 'SPAN.col-a|SPAN.col-b' },
          ],
        },
      ],
      'https://example.com/list',
      'Cards',
      'scope-swap',
    );
    expect(swappedRes.rows[0]!.cells[0]!.value).toBe('B');
    expect(swappedRes.rows[1]!.cells[0]!.value).toBeNull();
    expect(swappedRes.rows[1]!.cells[0]!.warnings).toContain('positional-structure-mismatch');

    // Truncated/incomplete guard (missing intermediate parent [0]) must fail closed.
    document.body.innerHTML = `
      <article class="trunc"><div><span>A</span><span>B</span><span>C</span></div></article>
    `;
    const truncEl = document.querySelector('article.trunc')!;
    const truncRes = extractListRows(
      [{ rowId: 'tr1', index: 0, element: truncEl }],
      [
        {
          id: 'f-trunc',
          name: 'Trunc',
          selector: 'span:nth-of-type(2)',
          strategy: 'nth-of-type',
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: [{ parentSelector: ':self', parentChildIndices: [], childTagPattern: 'DIV' }],
        },
      ],
      'https://example.com/list',
      'Trunc',
      'scope-trunc',
    );
    expect(truncRes.rows[0]!.cells[0]!.value).toBeNull();
    expect(truncRes.rows[0]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
  });

  it('prevents relative selectors from matching ancestors outside the card root', () => {
    document.body.innerHTML = `
      <section class="outer-wrap">
        <article class="card">
          <p class="title">Item 1</p>
        </article>
      </section>
    `;
    const card = document.querySelector('article.card')!;
    const res = extractListRows(
      [{ rowId: 'r1', index: 0, element: card }],
      [
        { id: 'f1', name: 'Outer', selector: '.outer-wrap .title', strategy: 'parent-relative', extractionType: 'visible-text', dataType: 'text' },
        { id: 'f2', name: 'SelfTag', selector: 'article p.title', strategy: 'parent-relative', extractionType: 'visible-text', dataType: 'text' },
        { id: 'f3', name: 'Valid', selector: 'p.title', strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
      ],
      'https://example.com/list',
      'Cards',
      'scope-iso',
    );
    expect(res.rows[0]!.cells[0]!.status).toBe('missing');
    expect(res.rows[0]!.cells[0]!.value).toBeNull();
    expect(res.rows[0]!.cells[1]!.status).toBe('missing');
    expect(res.rows[0]!.cells[1]!.value).toBeNull();
    expect(res.rows[0]!.cells[2]!.status).toBe('ok');
    expect(res.rows[0]!.cells[2]!.value).toBe('Item 1');
  });

  it('rejects duplicate row/field IDs and separates per-field value-too-large from total-size-limit', () => {
    document.body.innerHTML = `
      <section class="list">
        <article class="item"><p class="txt">${'A'.repeat(10_500)}</p></article>
        <article class="item"><p class="txt">Small OK</p></article>
      </section>
    `;
    const [r1, r2] = Array.from(document.querySelectorAll('article.item'));

    // Duplicate rowId must fail explicitly.
    const dupRow = extractListRows(
      [
        { rowId: 'same', index: 0, element: r1! },
        { rowId: 'same', index: 1, element: r2! },
      ],
      [{ id: 'f1', name: 'Text', selector: 'p.txt', strategy: 'class', extractionType: 'visible-text', dataType: 'text' }],
      'https://example.com/list',
      'List',
      'scope-dup',
    );
    expect(dupRow.ok).toBe(false);
    expect(dupRow.status).toBe('error');

    // Duplicate fieldId must fail explicitly.
    const dupField = extractListRows(
      [{ rowId: 'r1', index: 0, element: r1! }],
      [
        { id: 'f1', name: 'A', selector: 'p.txt', strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
        { id: 'f1', name: 'B', selector: 'p.txt', strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
      ],
      'https://example.com/list',
      'List',
      'scope-dup',
    );
    expect(dupField.ok).toBe(false);
    expect(dupField.status).toBe('error');

    // Duplicate candidate IDs in controller extractRows must also fail explicitly.
    // Use r2 (within bounded fingerprint limits) because oversized r1 intentionally fails closed.
    const dupCtrl = createListScopeOverlayController({ onCancel: vi.fn() });
    const det = dupCtrl.detect(r2!, makeToken('dup-ctrl'));
    const cid = det.snapshot!.sampleCandidateId;
    expect(dupCtrl.revalidate(det.snapshot!.scopeSessionId, [cid], true).ok).toBe(true);
    const dupCtrlRes = dupCtrl.extractRows(
      det.snapshot!.scopeSessionId,
      [cid, cid],
      [{ id: 'f1', name: 'Text', selector: 'p.txt', strategy: 'class', extractionType: 'visible-text', dataType: 'text' }],
      'https://example.com/list',
      'List',
    );
    expect(dupCtrlRes.ok).toBe(false);
    expect(dupCtrlRes.status).toBe('error');

    // Per-field > 10,000 chars must NOT mark total preview truncated / total-size-limit-exceeded.
    const singleBig = extractListRows(
      [
        { rowId: 'r1', index: 0, element: r1! },
        { rowId: 'r2', index: 1, element: r2! },
      ],
      [{ id: 'f1', name: 'Text', selector: 'p.txt', strategy: 'class', extractionType: 'visible-text', dataType: 'text' }],
      'https://example.com/list',
      'List',
      'scope-per-field',
    );
    expect(singleBig.ok).toBe(true);
    expect(singleBig.status).toBe('extracted');
    expect(singleBig.truncated).toBe(false);
    expect(singleBig.warnings).toContain('value-too-large');
    expect(singleBig.warnings).not.toContain('total-size-limit-exceeded');
    expect(singleBig.rows[0]!.status).toBe('partial');
    expect(singleBig.rows[0]!.cells[0]!.status).toBe('limit-exceeded');
    expect(singleBig.rows[0]!.cells[0]!.warnings).toContain('value-too-large');
    expect(singleBig.rows[1]!.status).toBe('ok');
    expect(singleBig.rows[1]!.cells[0]!.value).toBe('Small OK');
  });

  it('guards bare-tag fallback (h3) and parent-anchored bare-tag (div.details h3) against swapped structure', () => {
    // Case 1: bare-tag fallback (h3)
    document.body.innerHTML = `
      <section>
        <article class="r"><div><h3>Title A</h3></div><div><p>Company A</p></div></article>
        <article class="r"><div><p>Company B</p></div><div><h3>Unrelated B</h3></div></article>
        <article class="r"><div><h3>Title C</h3></div><div><p>Company C</p></div></article>
      </section>
    `;
    const [a1, a2, a3] = Array.from(document.querySelectorAll('article.r'));
    const h3Sel = resolveRelativeFieldSelector(a1!.querySelector('h3')!, a1!, 'https://example.com/list');
    expect(h3Sel.ok).toBe(true);
    expect(h3Sel.selector).toBe('h3');
    expect(h3Sel.positionalChecks?.length).toBeGreaterThanOrEqual(2);

    const bareRes = extractListRows(
      [
        { rowId: 'a1', index: 0, element: a1! },
        { rowId: 'a2', index: 1, element: a2! },
        { rowId: 'a3', index: 2, element: a3! },
      ],
      [
        {
          id: 'f-h3',
          name: 'Title',
          selector: h3Sel.selector!,
          strategy: h3Sel.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: h3Sel.warnings,
          positionalChecks: h3Sel.positionalChecks,
        },
      ],
      'https://example.com/list',
      'List',
      'scope-bare',
    );
    expect(bareRes.rows[0]!.cells[0]!.value).toBe('Title A');
    expect(bareRes.rows[1]!.cells[0]!.value).toBeNull();
    expect(bareRes.rows[1]!.cells[0]!.status).toBe('missing');
    expect(bareRes.rows[1]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
    expect(bareRes.rows[2]!.cells[0]!.value).toBe('Title C');

    // Empty guard on bare-tag selector must fail closed.
    const bareEmptyGuard = extractListRows(
      [{ rowId: 'a1', index: 0, element: a1! }],
      [
        {
          id: 'f-h3',
          name: 'Title',
          selector: 'h3',
          strategy: 'nth-of-type',
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: [],
        },
      ],
      'https://example.com/list',
      'List',
      'scope-bare-empty',
    );
    expect(bareEmptyGuard.rows[0]!.cells[0]!.value).toBeNull();
    expect(bareEmptyGuard.rows[0]!.cells[0]!.warnings).toContain('positional-structure-mismatch');

    // Case 2: parent-anchored bare-tag selector (div.details h3)
    document.body.innerHTML = `
      <section>
        <article class="p"><div class="details"><h3>Title A</h3></div><div><p>Company A</p></div></article>
        <article class="p"><div><p>Company B</p></div><div class="details"><h3>Unrelated B</h3></div></article>
        <article class="p"><div class="details"><h3>Title C</h3></div><div><p>Company C</p></div></article>
      </section>
    `;
    const [p1, p2, p3] = Array.from(document.querySelectorAll('article.p'));
    const anchoredSel = resolveRelativeFieldSelector(p1!.querySelector('h3')!, p1!, 'https://example.com/list');
    expect(anchoredSel.ok).toBe(true);
    expect(anchoredSel.selector).toBe('div.details h3');
    expect(anchoredSel.strategy).toBe('parent-relative');
    expect(anchoredSel.positionalChecks?.length).toBeGreaterThanOrEqual(2);

    const anchoredRes = extractListRows(
      [
        { rowId: 'p1', index: 0, element: p1! },
        { rowId: 'p2', index: 1, element: p2! },
        { rowId: 'p3', index: 2, element: p3! },
      ],
      [
        {
          id: 'f-ah3',
          name: 'Title',
          selector: anchoredSel.selector!,
          strategy: anchoredSel.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: anchoredSel.warnings,
          positionalChecks: anchoredSel.positionalChecks,
        },
      ],
      'https://example.com/list',
      'List',
      'scope-anchored',
    );
    expect(anchoredRes.rows[0]!.cells[0]!.value).toBe('Title A');
    expect(anchoredRes.rows[1]!.cells[0]!.value).toBeNull();
    expect(anchoredRes.rows[1]!.cells[0]!.status).toBe('missing');
    expect(anchoredRes.rows[1]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
    expect(anchoredRes.rows[2]!.cells[0]!.value).toBe('Title C');

    // Empty guard on parent-anchored bare-tag selector must fail closed.
    const anchoredEmptyGuard = extractListRows(
      [{ rowId: 'p1', index: 0, element: p1! }],
      [
        {
          id: 'f-ah3',
          name: 'Title',
          selector: 'div.details h3',
          strategy: 'parent-relative',
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: [],
        },
      ],
      'https://example.com/list',
      'List',
      'scope-anchored-empty',
    );
    expect(anchoredEmptyGuard.rows[0]!.cells[0]!.value).toBeNull();
    expect(anchoredEmptyGuard.rows[0]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
  });

  it('keeps safe semantic attribute, class, and :self selectors working across optional siblings', () => {
    document.body.innerHTML = `
      <section>
        <a class="job" href="https://example.com/1">
          <span data-testid="salary">100</span>
          <p class="company">Northwind</p>
        </a>
        <a class="job" href="https://example.com/2">
          <span class="badge">New</span>
          <p class="company">Harbor</p>
          <span data-testid="salary">200</span>
        </a>
      </section>
    `;
    const [j1, j2] = Array.from(document.querySelectorAll('a.job'));
    const selfSel = resolveRelativeFieldSelector(j1!, j1!, 'https://example.com/list');
    const attrSel = resolveRelativeFieldSelector(j1!.querySelector('[data-testid="salary"]')!, j1!, 'https://example.com/list');
    const clsSel = resolveRelativeFieldSelector(j1!.querySelector('p.company')!, j1!, 'https://example.com/list');
    expect(selfSel.positionalChecks).toEqual([]);
    expect(attrSel.positionalChecks).toEqual([]);
    expect(clsSel.positionalChecks).toEqual([]);

    const res = extractListRows(
      [
        { rowId: 'j1', index: 0, element: j1! },
        { rowId: 'j2', index: 1, element: j2! },
      ],
      [
        { id: 'f1', name: 'Link', selector: selfSel.selector!, strategy: selfSel.strategy!, extractionType: 'link-url', dataType: 'url', positionalChecks: selfSel.positionalChecks },
        { id: 'f2', name: 'Salary', selector: attrSel.selector!, strategy: attrSel.strategy!, extractionType: 'visible-text', dataType: 'number', numberLocale: 'en', positionalChecks: attrSel.positionalChecks },
        { id: 'f3', name: 'Company', selector: clsSel.selector!, strategy: clsSel.strategy!, extractionType: 'visible-text', dataType: 'text', positionalChecks: clsSel.positionalChecks },
      ],
      'https://example.com/list',
      'List',
      'scope-safe',
    );
    expect(res.rows[0]!.cells.map((c) => c.value)).toEqual(['https://example.com/1', 100, 'Northwind']);
    expect(res.rows[1]!.cells.map((c) => c.value)).toEqual(['https://example.com/2', 200, 'Harbor']);
  });

  it('preserves semantic snake_case and long-word classes instead of falling back to nth-of-type', () => {
    const doc = mountFixture('catalog-grid.html');
    const sample = doc.querySelector('article.product_pod')!;

    const priceSel = resolveRelativeFieldSelector(
      sample.querySelector('.price_color')!,
      sample,
      'https://example.com/catalog',
    );
    expect(priceSel.ok).toBe(true);
    expect(priceSel.strategy).toBe('class');
    expect(priceSel.selector).toBe('p.price_color');
    expect(priceSel.positionalChecks).toEqual([]);
    expect(priceSel.warnings).not.toContain('fragile-selector');

    const availSel = resolveRelativeFieldSelector(
      sample.querySelector('.availability')!,
      sample,
      'https://example.com/catalog',
    );
    expect(availSel.ok).toBe(true);
    expect(availSel.strategy).toBe('class');
    expect(availSel.positionalChecks).toEqual([]);

    // Dynamic/hash classes must still be rejected in favor of safe selectors/fallbacks.
    document.body.innerHTML = `
      <section>
        <article class="card">
          <span class="css-9z8y7x">A</span>
          <span class="card_a1b2c3">B</span>
        </article>
      </section>
    `;
    const dynCard = document.querySelector('article.card')!;
    const dynSel1 = resolveRelativeFieldSelector(dynCard.children[0]!, dynCard, 'https://example.com/list');
    const dynSel2 = resolveRelativeFieldSelector(dynCard.children[1]!, dynCard, 'https://example.com/list');
    expect(dynSel1.selector).not.toContain('css-9z8y7x');
    expect(dynSel2.selector).not.toContain('card_a1b2c3');
  });

  it('tolerates variable sibling presentation classes in guarded selectors without weakening drift guards', () => {
    const doc = mountFixture('catalog-grid.html');
    const cards = Array.from(doc.querySelectorAll('article.product_pod'));
    expect(cards.length).toBe(5);
    const sample = cards[0]!;

    // Guarded bare-tag selector (h3 > a) must succeed across cards whose unrelated star-rating modifier varies.
    const titleLinkSel = resolveRelativeFieldSelector(
      sample.querySelector('h3 > a')!,
      sample,
      'https://example.com/catalog',
    );
    expect(titleLinkSel.ok).toBe(true);
    expect(titleLinkSel.positionalChecks!.length).toBeGreaterThanOrEqual(2);

    const extracted = extractListRows(
      cards.map((el, index) => ({ rowId: `cat-${index}`, index, element: el })),
      [
        {
          id: 'f-title',
          name: 'Title',
          selector: titleLinkSel.selector!,
          strategy: titleLinkSel.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: titleLinkSel.warnings,
          positionalChecks: titleLinkSel.positionalChecks,
        },
      ],
      'https://example.com/catalog',
      'Catalog',
      'scope-catalog',
    );
    expect(extracted.ok).toBe(true);
    expect(extracted.rows.map((r) => r.cells[0]!.value)).toEqual([
      'Alpha Guide',
      'Beta Handbook',
      'Gamma Notes',
      'Delta Manual',
      'Epsilon Primer',
    ]);

    // Fail-closed protections: compound-class swap, non-target sibling swap, target-slot class change,
    // disjoint sibling class replacement, and malformed persisted childTagPattern must all mismatch.
    document.body.innerHTML = `
      <section>
        <article class="sw"><div class="cell col-a">A</div><div class="cell col-b">B</div><h3><a>T1</a></h3></article>
        <article class="sw"><div class="cell col-b">B</div><div class="cell col-a">A</div><h3><a>T2</a></h3></article>
        <article class="sw"><div class="cell col-a">A</div><div class="cell col-b">B</div><h3 class="alt"><a>T3</a></h3></article>
      </section>
    `;
    const [s1, s2, s3] = Array.from(document.querySelectorAll('article.sw'));
    const sLink = resolveRelativeFieldSelector(s1!.querySelector('h3 > a')!, s1!, 'https://example.com/list');
    expect(sLink.ok).toBe(true);
    const swapGuardRes = extractListRows(
      [
        { rowId: 's1', index: 0, element: s1! },
        { rowId: 's2', index: 1, element: s2! },
        { rowId: 's3', index: 2, element: s3! },
      ],
      [
        {
          id: 'f-t',
          name: 'Title',
          selector: sLink.selector!,
          strategy: sLink.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: sLink.warnings,
          positionalChecks: sLink.positionalChecks,
        },
      ],
      'https://example.com/list',
      'Swap',
      'scope-sw',
    );
    expect(swapGuardRes.rows[0]!.cells[0]!.value).toBe('T1');
    expect(swapGuardRes.rows[1]!.cells[0]!.value).toBeNull();
    expect(swapGuardRes.rows[1]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
    expect(swapGuardRes.rows[2]!.cells[0]!.value).toBeNull();
    expect(swapGuardRes.rows[2]!.cells[0]!.warnings).toContain('positional-structure-mismatch');

    // Disjoint single-class sibling replacement and malformed persisted pattern.
    document.body.innerHTML = `
      <section>
        <article class="dj"><p class="featured">F</p><h3><a>D1</a></h3></article>
        <article class="dj"><p class="regular">R</p><h3><a>D2</a></h3></article>
      </section>
    `;
    const [d1, d2] = Array.from(document.querySelectorAll('article.dj'));
    const djLink = resolveRelativeFieldSelector(d1!.querySelector('h3 > a')!, d1!, 'https://example.com/list');
    const djRes = extractListRows(
      [
        { rowId: 'd1', index: 0, element: d1! },
        { rowId: 'd2', index: 1, element: d2! },
      ],
      [
        {
          id: 'f-d',
          name: 'Title',
          selector: djLink.selector!,
          strategy: djLink.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: djLink.warnings,
          positionalChecks: djLink.positionalChecks,
        },
      ],
      'https://example.com/list',
      'Disjoint',
      'scope-dj',
    );
    expect(djRes.rows[0]!.cells[0]!.value).toBe('D1');
    expect(djRes.rows[1]!.cells[0]!.value).toBeNull();
    expect(djRes.rows[1]!.cells[0]!.warnings).toContain('positional-structure-mismatch');

    const malformedRes = extractListRows(
      [{ rowId: 'd1', index: 0, element: d1! }],
      [
        {
          id: 'f-m',
          name: 'Bad',
          selector: 'h3 > a',
          strategy: 'nth-of-type',
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: [
            { parentSelector: ':self', parentChildIndices: [], childTagPattern: 'DIV{value=Private text}' },
          ],
        },
      ],
      'https://example.com/list',
      'Bad',
      'scope-bad',
    );
    expect(malformedRes.rows[0]!.cells[0]!.value).toBeNull();
    expect(malformedRes.rows[0]!.cells[0]!.warnings).toContain('positional-structure-mismatch');
  });
});
