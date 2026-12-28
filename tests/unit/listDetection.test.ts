import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_LIST_CANDIDATES,
  MAX_LIST_SIBLINGS_SCANNED,
  detectRepeatedCandidates,
} from '../../src/core/extraction/listDetection';

function loadFixture(name: string): Document {
  const html = fs.readFileSync(path.resolve(process.cwd(), 'tests/fixtures', name), 'utf8');
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  // Mount into jsdom's live document so getComputedStyle evaluates stylesheet rules.
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  return document;
}

describe('listDetection', () => {
  it('detects matching job cards, marks promo/ad siblings ambiguous (excluded by default), and skips hidden items', () => {
    const doc = loadFixture('job-list.html');
    const sample = doc.querySelector('.job-card')!;
    const res = detectRepeatedCandidates(sample, doc);

    expect(res).not.toBeNull();
    expect(res!.itemTag).toBe('article');
    expect(res!.parentTag).toBe('section');
    expect(res!.truncated).toBe(false);
    // jsdom evaluates display:none stylesheet rules; content-visibility:hidden is verified in Chromium E2E.
    expect(res!.hiddenSkippedCount).toBeGreaterThanOrEqual(1);

    const matched = res!.candidates.filter((c) => c.matchStatus === 'matched');
    const ambiguous = res!.candidates.filter((c) => c.matchStatus === 'ambiguous');
    expect(matched).toHaveLength(3);
    expect(matched.every((c) => c.included)).toBe(true);
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0]!.included).toBe(false);
    expect(ambiguous[0]!.textPreview).toContain('Sponsored Promo');
    expect(res!.candidates.some((c) => c.textPreview.includes('Hidden Role'))).toBe(false);
    expect(res!.candidates.some((c) => c.textPreview.includes('Other jobs below'))).toBe(false);
  });

  it('detects product grid cards and skips closed details and unrelated banners', () => {
    const doc = loadFixture('product-grid.html');
    const sample = doc.querySelector('.product-card')!;
    const res = detectRepeatedCandidates(sample, doc)!;

    expect(res.candidates).toHaveLength(3);
    expect(res.candidates.every((c) => c.matchStatus === 'matched' && c.included)).toBe(true);
    expect(res.candidates.some((c) => c.textPreview.includes('Closed Details Item'))).toBe(false);
  });

  it('detects table body rows, excludes thead/tfoot/hidden rows, and marks colspan spacer rows ambiguous', () => {
    const doc = loadFixture('data-table.html');
    const sample = doc.querySelector('tbody tr.data-row')!;
    const res = detectRepeatedCandidates(sample, doc)!;

    const matched = res.candidates.filter((c) => c.matchStatus === 'matched');
    const ambiguous = res.candidates.filter((c) => c.matchStatus === 'ambiguous');
    expect(matched).toHaveLength(3);
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous[0]!.included).toBe(false);
    expect(ambiguous[0]!.textPreview).toContain('Summary note');
    expect(res.hiddenSkippedCount).toBe(1);
  });

  it('does not double-count nested list items inside outer groups', () => {
    const doc = loadFixture('nested-list.html');
    const outerSample = doc.querySelector('.group-item')!;
    const outerRes = detectRepeatedCandidates(outerSample, doc)!;
    expect(outerRes.candidates).toHaveLength(2);
    expect(outerRes.candidates.map((c) => c.element)).not.toContain(
      doc.querySelector('.role-item'),
    );

    const innerSample = doc.querySelector('.role-item')!;
    const innerRes = detectRepeatedCandidates(innerSample, doc)!;
    expect(innerRes.candidates).toHaveLength(2);
    expect(innerRes.candidates.every((c) => c.matchStatus === 'matched')).toBe(true);
  });

  it('enforces MAX_LIST_CANDIDATES and MAX_LIST_SIBLINGS_SCANNED without claiming exact total count', () => {
    const doc = document.implementation.createHTMLDocument('Large DOM');
    const ul = doc.createElement('ul');
    for (let i = 0; i < 140; i += 1) {
      const li = doc.createElement('li');
      li.className = 'row';
      li.innerHTML = `<span class="name">Item ${i}</span>`;
      ul.appendChild(li);
    }
    doc.body.appendChild(ul);

    const resCandidates = detectRepeatedCandidates(ul.children[0]!, doc)!;
    expect(resCandidates.candidates).toHaveLength(MAX_LIST_CANDIDATES);
    expect(resCandidates.truncated).toBe(true);
    expect(resCandidates.scanLimitReason).toBe('candidates');
    expect(resCandidates.warnings).toContain('candidate-limit-reached');

    // Sibling scan cap when many unrelated siblings precede matching cards.
    const doc2 = document.implementation.createHTMLDocument('Large Siblings');
    const container = doc2.createElement('div');
    for (let i = 0; i < MAX_LIST_SIBLINGS_SCANNED + 40; i += 1) {
      const p = doc2.createElement('p');
      p.textContent = `Spacer ${i}`;
      container.appendChild(p);
    }
    const target = doc2.createElement('article');
    target.className = 'card';
    target.innerHTML = '<h3>Late Card</h3>';
    container.appendChild(target);
    doc2.body.appendChild(container);

    const resSiblings = detectRepeatedCandidates(target, doc2)!;
    expect(resSiblings.truncated).toBe(true);
    expect(resSiblings.scanLimitReason).toBe('siblings');
    expect(resSiblings.scannedSiblingCount).toBe(MAX_LIST_SIBLINGS_SCANNED);
    expect(resSiblings.warnings).toContain('sibling-scan-limit-reached');
    // Sample element is still included without fabricating an exact total count.
    expect(resSiblings.candidates.some((c) => c.element === target)).toBe(true);
  });

  it('skips duplicate DOM references and leaves host DOM completely unmodified', () => {
    const doc = loadFixture('job-list.html');
    const beforeHtml = doc.body.innerHTML;
    const sample = doc.querySelector('.job-card')!;
    const res = detectRepeatedCandidates(sample, doc)!;
    const uniqueEls = new Set(res.candidates.map((c) => c.element));
    expect(uniqueEls.size).toBe(res.candidates.length);
    expect(doc.body.innerHTML).toBe(beforeHtml);
  });

  it('always retains the selected sample when it is the 101st matching candidate or beyond 500 siblings', () => {
    const doc = document.implementation.createHTMLDocument('101st Sample');
    const ul = doc.createElement('ul');
    for (let i = 0; i < 120; i += 1) {
      const li = doc.createElement('li');
      li.className = 'row';
      li.innerHTML = `<span class="name">Item ${i}</span>`;
      ul.appendChild(li);
    }
    doc.body.appendChild(ul);

    // 101st matching item (index 100) sits at the exact MAX_LIST_CANDIDATES boundary.
    const sample101 = ul.children[100]!;
    const res101 = detectRepeatedCandidates(sample101, doc)!;
    expect(res101.candidates).toHaveLength(MAX_LIST_CANDIDATES);
    expect(res101.truncated).toBe(true);
    expect(res101.candidates.some((c) => c.element === sample101)).toBe(true);
    expect(new Set(res101.candidates.map((c) => c.element)).size).toBe(MAX_LIST_CANDIDATES);
  });

  it('rejects THEAD and TFOOT rows as sample items without returning an empty scope', () => {
    const doc = loadFixture('data-table.html');
    const theadRow = doc.querySelector('thead tr')!;
    const tfootRow = doc.querySelector('tfoot tr')!;
    expect(detectRepeatedCandidates(theadRow, doc)).toBeNull();
    expect(detectRepeatedCandidates(tfootRow, doc)).toBeNull();
  });

  it('classifies single colspan header/section rows inside tbody as ambiguous against th+td data rows', () => {
    const doc = document.implementation.createHTMLDocument('TH+TD Table');
    doc.body.innerHTML = `
      <table id="kv">
        <tbody>
          <tr class="kv-row"><th>Role</th><td>Frontend Engineer</td></tr>
          <tr class="kv-row"><th>Location</th><td>Remote</td></tr>
          <tr class="kv-row"><td colspan="2">Section Heading</td></tr>
          <tr class="kv-row"><th colspan="2">Group Heading</th></tr>
        </tbody>
      </table>
    `;
    const sample = doc.querySelector('tbody tr')!;
    const res = detectRepeatedCandidates(sample, doc)!;

    const matched = res.candidates.filter((c) => c.matchStatus === 'matched');
    const ambiguous = res.candidates.filter((c) => c.matchStatus === 'ambiguous');
    expect(matched).toHaveLength(2);
    expect(matched.every((c) => c.included)).toBe(true);
    expect(ambiguous).toHaveLength(2);
    expect(ambiguous.every((c) => !c.included)).toBe(true);
    expect(ambiguous.map((c) => c.textPreview)).toEqual(
      expect.arrayContaining(['Section Heading', 'Group Heading']),
    );
  });

  it('avoids unbounded Array.from and document-wide querySelectorAll during large DOM detection', () => {
    const doc = document.implementation.createHTMLDocument('Cost Bound');
    const container = doc.createElement('section');
    container.id = 'big-list';
    for (let i = 0; i < 650; i += 1) {
      const card = doc.createElement('article');
      card.className = 'card';
      card.innerHTML = '<span>Row</span>';
      container.appendChild(card);
    }
    doc.body.appendChild(container);

    const qsaSpy = vi.spyOn(doc, 'querySelectorAll');
    const res = detectRepeatedCandidates(container.children[0]!, doc)!;
    expect(res.candidates).toHaveLength(MAX_LIST_CANDIDATES);
    expect(res.parentSelector).toBe('#big-list');
    // Must not run unbounded document-wide querySelectorAll just to format parent selector.
    expect(qsaSpy).not.toHaveBeenCalled();
    qsaSpy.mockRestore();
  });

  it('bounds empty wrapper traversal, slices huge single text nodes before normalization, and marks truncated table profiles ambiguous', () => {
    const doc = document.implementation.createHTMLDocument('Bounded Preview');
    const ul = doc.createElement('ul');

    // Card 1: 120 empty <span> wrappers followed by text beyond the 64-node visit bound.
    const li1 = doc.createElement('li');
    li1.className = 'card';
    li1.innerHTML = `${'<span></span>'.repeat(120)}<span>SHOULD_NOT_BE_REACHED</span>`;
    // Card 2: single huge text node (50k spaces + tail) must stop raw inspection before full normalize.
    const li2 = doc.createElement('li');
    li2.className = 'card';
    li2.textContent = `${' '.repeat(2000)}${'A'.repeat(500)}`;

    ul.append(li1, li2);
    doc.body.appendChild(ul);

    const res = detectRepeatedCandidates(li1, doc)!;
    expect(res.candidates[0]!.textPreview).not.toContain('SHOULD_NOT_BE_REACHED');
    expect(res.candidates[1]!.textPreview).toBe('');
    // Truncated structural profile must NOT classify the sibling as definite `matched`.
    expect(res.candidates[1]!.matchStatus).toBe('ambiguous');
    expect(res.candidates[1]!.included).toBe(false);

    // Table row with >64 non-TH/TD direct siblings must truncate scan and classify sibling ambiguous.
    const table = doc.createElement('table');
    const tbody = doc.createElement('tbody');
    const tr1 = doc.createElement('tr');
    tr1.innerHTML = `${'<meta />'.repeat(70)}<td>A</td>`;
    const tr2 = doc.createElement('tr');
    tr2.innerHTML = `${'<meta />'.repeat(70)}<td>B</td>`;
    tbody.append(tr1, tr2);
    table.appendChild(tbody);
    doc.body.appendChild(table);

    const tableRes = detectRepeatedCandidates(tr1, doc)!;
    expect(tableRes.candidates[1]!.matchStatus).toBe('ambiguous');
    expect(tableRes.candidates[1]!.included).toBe(false);
  });
});
