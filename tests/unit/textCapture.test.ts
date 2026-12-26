import { describe, expect, it } from 'vitest';
import {
  MAX_CAPTURE_CHARS,
  extractReadablePage,
  extractSelectedText,
  normalizeExtractedText,
} from '../../src/core/extraction/textCapture';

function createDoc(html: string, title = 'Fixture Page'): Document {
  const doc = document.implementation.createHTMLDocument(title);
  doc.body.innerHTML = html;
  return doc;
}

describe('textCapture engine', () => {
  it('extracts article-like pages via Readability without mutating the live DOM', () => {
    const doc = createDoc(
      `
      <header><nav>Top Nav Menu Item</nav></header>
      <article>
        <h1>Local-First Browser Research</h1>
        <p>First paragraph explains how local-first tools preserve user control over extracted data across modern web pages.</p>
        <p>Second paragraph adds enough meaningful content so Readability treats this page as a clear article structure with real paragraphs.</p>
        <p>Third paragraph confirms that Turkish characters like İstanbul, güneş, çağrı, and ördek remain completely intact.</p>
      </article>
      <footer>Copyright Notice Footer</footer>
      `,
      'Local-First Browser Research',
    );
    const beforeHtml = doc.body.innerHTML;

    const result = extractReadablePage(doc, 'https://example.com/blog/post?token=secret#comments');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.strategy).toBe('readability');
    expect(result.sanitizedUrl).toBe('https://example.com/blog/post');
    expect(result.text).toContain('First paragraph explains');
    expect(result.text).toContain('İstanbul, güneş, çağrı, and ördek');
    expect(result.text).not.toContain('Top Nav Menu Item');
    // Live DOM must remain untouched.
    expect(doc.body.innerHTML).toBe(beforeHtml);
  });

  it('uses main fallback on compact detail/listing pages and strips navigation noise', () => {
    const doc = createDoc(
      `
      <nav>Home | Jobs | About</nav>
      <main>
        <h1>Senior Frontend Engineer</h1>
        <p>Location: Remote (EU)</p>
        <p>Role: Design accessible tools.</p>
      </main>
      <footer>Footer links</footer>
      `,
      'Senior Frontend Engineer',
    );

    const result = extractReadablePage(doc, 'https://example.com/jobs/123');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(['readability', 'main-fallback']).toContain(result.strategy);
    expect(result.title).toBe('Senior Frontend Engineer');
    expect(result.text).toContain('Location: Remote (EU)');
    expect(result.text).not.toContain('Home | Jobs | About');
    expect(result.text).not.toContain('Footer links');
  });

  it('excludes hidden content, sensitive form fields, contenteditable, script, and style', () => {
    const doc = createDoc(
      `
      <main>
        <p>Visible public description for this listing.</p>
        <p hidden>HIDDEN_ATTR_SECRET</p>
        <p aria-hidden="true">ARIA_HIDDEN_SECRET</p>
        <p style="display: none">DISPLAY_NONE_SECRET</p>
        <p style="visibility: hidden">VISIBILITY_HIDDEN_SECRET</p>
        <p style="opacity: 0">OPACITY_ZERO_SECRET</p>
        <input type="password" value="SUPER_SECRET_PASSWORD" />
        <input type="text" value="USER_TYPED_INPUT" />
        <textarea>PRIVATE_DRAFT_TEXT</textarea>
        <select><option selected>PRIVATE_OPTION</option></select>
        <div contenteditable="true">EDITABLE_USER_NOTE</div>
        <script>window.__xss = 'SCRIPT_SECRET';</script>
        <style>.secret { content: 'STYLE_SECRET'; }</style>
      </main>
      `,
    );

    const result = extractReadablePage(doc, 'https://example.com/form');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.text).toContain('Visible public description');
    expect(result.text).not.toContain('HIDDEN_ATTR_SECRET');
    expect(result.text).not.toContain('ARIA_HIDDEN_SECRET');
    expect(result.text).not.toContain('DISPLAY_NONE_SECRET');
    expect(result.text).not.toContain('VISIBILITY_HIDDEN_SECRET');
    expect(result.text).not.toContain('OPACITY_ZERO_SECRET');
    expect(result.text).not.toContain('SUPER_SECRET_PASSWORD');
    expect(result.text).not.toContain('USER_TYPED_INPUT');
    expect(result.text).not.toContain('PRIVATE_DRAFT_TEXT');
    expect(result.text).not.toContain('PRIVATE_OPTION');
    expect(result.text).not.toContain('EDITABLE_USER_NOTE');
    expect(result.text).not.toContain('SCRIPT_SECRET');
    expect(result.text).not.toContain('STYLE_SECRET');
  });

  it('returns empty-selection error instead of silently capturing the full page', () => {
    document.body.innerHTML = '<main><p>Full page content should not be returned.</p></main>';
    window.getSelection()?.removeAllRanges();

    const result = extractSelectedText(document, 'https://example.com/article');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('empty-selection');
  });

  it('extracts only the selected range and preserves Turkish characters and paragraphs', () => {
    document.body.innerHTML = `
      <main>
        <p id="outside">Outside paragraph.</p>
        <div id="picked">
          <p>Birinci   paragraf:   İstanbul</p>
          <p>İkinci paragraf:<br/>şeker, ğ, ü, ö, ç</p>
          <span hidden>HIDDEN_SELECTION</span>
        </div>
      </main>
    `;

    const target = document.getElementById('picked')!;
    const range = document.createRange();
    range.selectNodeContents(target);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const result = extractSelectedText(document, 'https://example.com/tr?a=1#b');
    sel.removeAllRanges();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.strategy).toBe('selection');
    expect(result.sanitizedUrl).toBe('https://example.com/tr');
    expect(result.text).toContain('Birinci paragraf: İstanbul');
    expect(result.text).toContain('İkinci paragraf:\nşeker, ğ, ü, ö, ç');
    expect(result.text).not.toContain('Outside paragraph');
    expect(result.text).not.toContain('HIDDEN_SELECTION');
  });

  it('preserves paragraph breaks while normalizing excessive whitespace', () => {
    expect(normalizeExtractedText('  Hello   world  \r\n\r\n\r\nSecond\t\tline  ')).toBe(
      'Hello world\n\nSecond line',
    );
  });

  it('returns explicit too-large error when text exceeds MAX_CAPTURE_CHARS', () => {
    const oversized = 'A'.repeat(MAX_CAPTURE_CHARS + 50);
    const doc = createDoc(`<main><p>${oversized}</p></main>`);

    const result = extractReadablePage(doc, 'https://example.com/huge');
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe('too-large');
    expect(result.maxChars).toBe(MAX_CAPTURE_CHARS);
    expect(result.charCount).toBeGreaterThan(MAX_CAPTURE_CHARS);
  });

  it('returns untrusted HTML/JS literals as plain text only', () => {
    const doc = createDoc(
      `<main><p>&lt;img src=x onerror="alert(1)"&gt; literal text</p></main>`,
    );

    const result = extractReadablePage(doc, 'https://example.com/untrusted');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toContain('<img src=x onerror="alert(1)"> literal text');
  });

  it('excludes CSS-class-hidden, visibility:collapse, content-visibility:hidden, and closed details body in both modes', () => {
    document.head.innerHTML = `
      <style>
        .cls-none { display: none; }
        .cls-collapse { visibility: collapse; }
        .cls-cv-hidden { content-visibility: hidden; }
      </style>
    `;
    document.body.innerHTML = `
      <main id="scope">
        <p>Visible line one.</p>
        <p class="cls-none">CLASS_HIDDEN_SECRET</p>
        <p class="cls-collapse">COLLAPSE_HIDDEN_SECRET</p>
        <div class="cls-cv-hidden">CONTENT_VISIBILITY_SECRET</div>
        <details>
          <summary>Visible Summary</summary>
          <p>CLOSED_DETAILS_SECRET</p>
        </details>
      </main>
    `;

    const pageResult = extractReadablePage(document, 'https://example.com/css-hidden');
    expect(pageResult.ok).toBe(true);
    if (pageResult.ok) {
      expect(pageResult.text).toContain('Visible line one.');
      expect(pageResult.text).toContain('Visible Summary');
      expect(pageResult.text).not.toContain('CLASS_HIDDEN_SECRET');
      expect(pageResult.text).not.toContain('COLLAPSE_HIDDEN_SECRET');
      expect(pageResult.text).not.toContain('CONTENT_VISIBILITY_SECRET');
      expect(pageResult.text).not.toContain('CLOSED_DETAILS_SECRET');
    }

    const scope = document.getElementById('scope')!;
    const range = document.createRange();
    range.selectNodeContents(scope);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const selResult = extractSelectedText(document, 'https://example.com/css-hidden');
    sel.removeAllRanges();
    document.head.innerHTML = '';

    expect(selResult.ok).toBe(true);
    if (!selResult.ok) return;
    expect(selResult.text).toContain('Visible line one.');
    expect(selResult.text).toContain('Visible Summary');
    expect(selResult.text).not.toContain('CLASS_HIDDEN_SECRET');
    expect(selResult.text).not.toContain('COLLAPSE_HIDDEN_SECRET');
    expect(selResult.text).not.toContain('CONTENT_VISIBILITY_SECRET');
    expect(selResult.text).not.toContain('CLOSED_DETAILS_SECRET');
  });

  it('preserves exact partial-node selection boundaries', () => {
    document.body.innerHTML = `<p id="line">Alpha Beta Gamma Delta</p>`;
    const textNode = document.getElementById('line')!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 6);
    range.setEnd(textNode, 16);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const result = extractSelectedText(document, 'https://example.com/slice');
    sel.removeAllRanges();

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe('Beta Gamma');
  });

  it('preserves paragraph, heading, list, and table breaks in Readability output', () => {
    const doc = createDoc(
      `
      <article>
        <h1>Structured Report</h1>
        <p>Opening paragraph with enough length so that Readability parses the full article structure reliably.</p>
        <h2>Key Points</h2>
        <ul>
          <li>First list item with clear wording.</li>
          <li>Second list item with Turkish text: güneş ve çağrı.</li>
        </ul>
        <table>
          <tr><th>Metric</th><th>Value</th></tr>
          <tr><td>Speed</td><td>Fast</td></tr>
        </table>
        <p>Closing paragraph confirming that sections stay separated by meaningful line breaks.</p>
      </article>
      `,
      'Structured Report',
    );

    const result = extractReadablePage(doc, 'https://example.com/report');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toContain('Opening paragraph');
    expect(result.text).toContain('\n\nKey Points\n\n');
    expect(result.text).toContain('- First list item');
    expect(result.text).toContain('- Second list item');
    expect(result.text).toContain('Speed');
    expect(result.text).toContain('Fast');
    expect(result.text).toContain('\n\nClosing paragraph');
  });
});
