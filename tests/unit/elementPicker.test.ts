import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_EPHEMERAL_REFS,
  MAX_PICKER_LEASE_CHECKS,
  PICKER_HOST_ID,
  PICKER_LEASE_INTERVAL_MS,
  createElementPickerController,
} from '../../src/browser/elementPicker';
import { MAX_FIELDS } from '../../src/core/extraction/fieldExtraction';
import type { PageContextToken } from '../../src/core/contracts/messages';

const makeToken = (requestId: string, sessionGen = 1): PageContextToken => ({
  tabId: 1,
  frameId: 0,
  documentId: 'doc-1',
  pageUrl: 'https://example.com/job',
  requestId,
  sessionGen,
});

afterEach(() => {
  document.getElementById(PICKER_HOST_ID)?.remove();
  document.body.innerHTML = '';
});

describe('elementPicker controller', () => {
  it('suppresses link navigation, selects valid visible target, and cleans up DOM and listeners', () => {
    document.body.innerHTML = `
      <main>
        <a id="job-link" href="https://example.com/should-not-navigate">View job</a>
      </main>
    `;
    const onSelect = vi.fn();
    const onCancel = vi.fn();
    const picker = createElementPickerController({ onSelect, onCancel });

    picker.mount(makeToken('sel-1'));
    expect(picker.isMounted()).toBe(true);

    const link = document.getElementById('job-link')!;
    const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(clickEvent);

    expect(clickEvent.defaultPrevented).toBe(true);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0]?.[1].selector).toBe('#job-link');
    expect(onSelect.mock.calls[0]?.[1].status).toBe('unique');
    expect(picker.isMounted()).toBe(false);
    expect(document.getElementById(PICKER_HOST_ID)).toBeNull();
  });

  it('refuses hidden, editable, password, and iframe elements without closing picker', () => {
    document.body.innerHTML = `
      <main>
        <input id="pw" type="password" value="secret" />
        <div id="edit" contenteditable="true">draft</div>
        <p id="hid" hidden>hidden text</p>
        <iframe id="frame" src="about:blank"></iframe>
      </main>
    `;
    const onSelect = vi.fn();
    const onCancel = vi.fn();
    const picker = createElementPickerController({ onSelect, onCancel });
    picker.mount(makeToken('sel-2'));

    for (const id of ['pw', 'edit', 'hid', 'frame']) {
      const el = document.getElementById(id)!;
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    }

    expect(onSelect).not.toHaveBeenCalled();
    expect(picker.isMounted()).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(picker.isMounted()).toBe(false);
  });

  it('never deletes foreign host sharing PICKER_HOST_ID and respects token-matched unmount', () => {
    const foreign = document.createElement('div');
    foreign.id = PICKER_HOST_ID;
    foreign.setAttribute('data-foreign', 'true');
    document.body.appendChild(foreign);

    const picker = createElementPickerController({ onSelect: vi.fn(), onCancel: vi.fn() });
    picker.mount(makeToken('sel-active', 2));

    expect(picker.unmount({ requestId: 'sel-stale', sessionGen: 2 })).toEqual({
      ok: false,
      removed: false,
      reason: 'token-mismatch',
    });
    expect(picker.isMounted()).toBe(true);

    expect(picker.unmount({ requestId: 'sel-active', sessionGen: 2 })).toEqual({
      ok: true,
      removed: true,
    });
    expect(picker.isMounted()).toBe(false);
    expect(foreign.isConnected).toBe(true);
    foreign.remove();
  });

  it('suppresses form submit while selection is active and cleans up on hashchange', () => {
    document.body.innerHTML = `<form id="f"><button type="submit">Go</button></form>`;
    const onCancel = vi.fn();
    const picker = createElementPickerController({ onSelect: vi.fn(), onCancel });
    picker.mount(makeToken('sel-3'));

    const submitEvent = new Event('submit', { bubbles: true, cancelable: true });
    document.getElementById('f')!.dispatchEvent(submitEvent);
    expect(submitEvent.defaultPrevented).toBe(true);

    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(onCancel).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'sel-3' }), 'navigation');
    expect(picker.isMounted()).toBe(false);
  });

  it('renders localized Turkish picker banner and cancel button inside Shadow DOM', () => {
    const picker = createElementPickerController({ onSelect: vi.fn(), onCancel: vi.fn() });
    picker.mount(makeToken('sel-tr'), {
      instruction: 'Seçmek için tıklayın (İptal: Esc)',
      cancel: 'İptal',
      selectSpecific: 'Belirli bir eleman seçin',
      unsupportedTarget: 'Desteklenmiyor',
      shadowRootUnsupported: 'Shadow root desteklenmiyor',
      excludedTarget: 'Gizli eleman seçilemez',
    });

    const host = document.getElementById(PICKER_HOST_ID)!;
    expect(host.shadowRoot?.textContent).toContain('Seçmek için tıklayın');
    expect(host.shadowRoot?.querySelector('button')?.textContent).toBe('İptal');
    picker.unmount();
  });

  it('detects removed, replaced, and hidden original elements via ephemeral selectionRefId', () => {
    document.body.innerHTML = `<main><h1 id="target-heading">Original Title</h1></main>`;
    const onSelect = vi.fn();
    const picker = createElementPickerController({ onSelect, onCancel: vi.fn() });
    picker.mount(makeToken('sel-ref'));

    const original = document.getElementById('target-heading')!;
    original.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    const preview = onSelect.mock.calls[0]?.[1];
    expect(preview.selectionRefId).toBeTruthy();

    // Still intact and visible.
    expect(picker.validate(preview.selector, preview.selectionRefId).status).toBe('unique');

    // Hidden original element fails validation even though selector still matches 1 node.
    original.setAttribute('hidden', '');
    const hiddenCheck = picker.validate(preview.selector, preview.selectionRefId);
    expect(hiddenCheck.status).toBe('missing');
    expect(hiddenCheck.warnings).toContain('target-hidden');
    original.removeAttribute('hidden');

    // Replaced node with identical ID fails validation as target-removed.
    const replacement = document.createElement('h1');
    replacement.id = 'target-heading';
    replacement.textContent = 'Replaced Title';
    original.replaceWith(replacement);

    const replacedCheck = picker.validate(preview.selector, preview.selectionRefId);
    expect(replacedCheck.status).toBe('missing');
    expect(replacedCheck.warnings).toContain('target-removed');
  });

  it('cleans up automatically when lease check reports panel closed, fails, or exceeds max checks', async () => {
    vi.useFakeTimers();
    try {
      // 1. Panel closed via lease check.
      const onCancelClosed = vi.fn();
      const onLeaseClosed = vi.fn(async () => ({ active: false, reason: 'panel-closed' as const }));
      const picker1 = createElementPickerController({
        onSelect: vi.fn(),
        onCancel: onCancelClosed,
        onLeaseCheck: onLeaseClosed,
      });
      picker1.mount(makeToken('sel-lease-1'));
      await vi.advanceTimersByTimeAsync(PICKER_LEASE_INTERVAL_MS);
      expect(onLeaseClosed).toHaveBeenCalledTimes(1);
      expect(onCancelClosed).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'sel-lease-1' }),
        'panel-closed',
      );
      expect(picker1.isMounted()).toBe(false);

      // Timer must be stopped after cleanup.
      await vi.advanceTimersByTimeAsync(PICKER_LEASE_INTERVAL_MS * 3);
      expect(onLeaseClosed).toHaveBeenCalledTimes(1);

      // 2. Rejected lease check fails closed.
      const onCancelErr = vi.fn();
      const picker2 = createElementPickerController({
        onSelect: vi.fn(),
        onCancel: onCancelErr,
        onLeaseCheck: async () => {
          throw new Error('context-invalidated');
        },
      });
      picker2.mount(makeToken('sel-lease-2'));
      await vi.advanceTimersByTimeAsync(PICKER_LEASE_INTERVAL_MS);
      expect(onCancelErr).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'sel-lease-2' }),
        'panel-closed',
      );
      expect(picker2.isMounted()).toBe(false);

      // 3. Exceeding max lease checks expires cleanly.
      const onCancelExpire = vi.fn();
      const picker3 = createElementPickerController({
        onSelect: vi.fn(),
        onCancel: onCancelExpire,
        onLeaseCheck: async () => ({ active: true }),
      });
      picker3.mount(makeToken('sel-lease-3'));
      await vi.advanceTimersByTimeAsync(PICKER_LEASE_INTERVAL_MS * (MAX_PICKER_LEASE_CHECKS + 1));
      expect(onCancelExpire).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'sel-lease-3' }),
        'lease-expired',
      );
      expect(picker3.isMounted()).toBe(false);

      // 4. Never-resolving lease Promise still expires strictly at the hard deadline.
      const onCancelHang = vi.fn();
      const onLeaseHang = vi.fn(() => new Promise<{ active: boolean }>(() => {}));
      const picker4 = createElementPickerController({
        onSelect: vi.fn(),
        onCancel: onCancelHang,
        onLeaseCheck: onLeaseHang,
      });
      picker4.mount(makeToken('sel-lease-hang'));
      await vi.advanceTimersByTimeAsync(190_000);
      expect(onLeaseHang).toHaveBeenCalledTimes(1);
      expect(onCancelHang).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'sel-lease-hang' }),
        'lease-expired',
      );
      expect(picker4.isMounted()).toBe(false);

      // 5. Late resolution from a prior session must not affect a newly mounted session.
      const deferredOld: { resolve: (val: { active: boolean }) => void } = {
        resolve: () => undefined,
      };
      const onCancelLate = vi.fn();
      let callIndex = 0;
      const picker5 = createElementPickerController({
        onSelect: vi.fn(),
        onCancel: onCancelLate,
        onLeaseCheck: () => {
          callIndex += 1;
          if (callIndex === 1) {
            return new Promise((resolve) => {
              deferredOld.resolve = resolve;
            });
          }
          return Promise.resolve({ active: true });
        },
      });
      picker5.mount(makeToken('sel-old'));
      await vi.advanceTimersByTimeAsync(PICKER_LEASE_INTERVAL_MS);
      picker5.mount(makeToken('sel-new', 2));
      deferredOld.resolve({ active: false });
      await Promise.resolve();
      await Promise.resolve();
      expect(picker5.isMounted()).toBe(true);
      expect(onCancelLate).not.toHaveBeenCalled();
      picker5.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps ephemeral references alive for all MAX_FIELDS (25) plus reselection headroom', () => {
    expect(MAX_EPHEMERAL_REFS).toBeGreaterThanOrEqual(MAX_FIELDS);
    const elements: HTMLParagraphElement[] = [];
    const refIds: string[] = [];
    const picker = createElementPickerController({
      onSelect: (_tok, preview) => {
        if (preview.selectionRefId) {
          refIds.push(preview.selectionRefId);
        }
      },
      onCancel: vi.fn(),
    });

    for (let i = 0; i < MAX_FIELDS; i += 1) {
      const p = document.createElement('p');
      p.id = `field-el-${i}`;
      p.textContent = `Field ${i}`;
      document.body.appendChild(p);
      elements.push(p);

      picker.mount(makeToken(`sel-cap-${i}`));
      p.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    }

    expect(refIds).toHaveLength(MAX_FIELDS);
    // Perform 10 repeated reselections releasing each superseded ref: field #0 and all 25 active refs stay alive.
    const activeRefIds = [...refIds];
    for (let r = 0; r < 10; r += 1) {
      const idx = r % MAX_FIELDS;
      const oldRef = activeRefIds[idx]!;
      picker.mount(makeToken(`sel-cap-reselect-${r}`));
      elements[idx]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const latestRef = refIds[refIds.length - 1]!;
      expect(latestRef).not.toBe(oldRef);
      picker.releaseRef(oldRef);
      expect(picker.resolveRef(oldRef)).toBeNull();
      activeRefIds[idx] = latestRef;
    }

    // A cancelled reselection must NOT release the existing active reference.
    const keptRef = activeRefIds[0]!;
    picker.mount(makeToken('sel-cap-cancel'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(picker.resolveRef(keptRef)).toBe(elements[0]);

    for (let i = 0; i < MAX_FIELDS; i += 1) {
      expect(picker.resolveRef(activeRefIds[i]!)).toBe(elements[i]);
    }

    // Releasing a removed field frees its ref without affecting remaining fields.
    const removedRef = activeRefIds[1]!;
    picker.releaseRef(removedRef);
    expect(picker.resolveRef(removedRef)).toBeNull();
    expect(picker.resolveRef(activeRefIds[0]!)).toBe(elements[0]);
  });

  it('resolveSelector resolves fresh unique selectors, supports bindRef:false, rejects invalid/ambiguous/excluded targets, and preserves safe CSS escapes', () => {
    document.body.innerHTML = `
      <main>
        <h1 id="main-title">Hello World</h1>
        <h2 id="başlık">Türkçe Başlık</h2>
        <h3 id="1title">Escaped Start</h3>
        <span class="dup-item">One</span>
        <span class="dup-item">Two</span>
        <p id="hidden-node" hidden>Hidden secret</p>
        <p id="styled-hidden" style="display: none">Hidden style</p>
        <input id="pw-field" type="password" value="secret" />
        <div id="editable-node" contenteditable="true">Edit me</div>
        <details id="closed-details"><summary>More</summary><p id="inside-details">Collapsed</p></details>
        <iframe id="frame-el"></iframe>
        <canvas id="canvas-el"></canvas>
        <div id="shadow-host"></div>
        <div id="dataharbor-picker-overlay-host"><span id="ov-inner">Picker</span></div>
        <div id="dataharbor-list-overlay-host"><span id="list-ov-inner">List</span></div>
        <article class="card"><span>Fragile</span></article>
      </main>
    `;

    const shadowHost = document.getElementById('shadow-host')!;
    const openShadow = shadowHost.attachShadow({ mode: 'open' });
    const shadowInner = document.createElement('span');
    shadowInner.id = 'shadow-inner';
    openShadow.appendChild(shadowInner);

    const picker = createElementPickerController({
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });

    // Fresh controller without mount() resolves uniquely and binds WeakRef.
    const uniqueRes = picker.resolveSelector('#main-title');
    expect(uniqueRes.ok).toBe(true);
    expect(uniqueRes.status).toBe('unique');
    expect(uniqueRes.matchCount).toBe(1);
    expect(uniqueRes.preview?.selectionRefId).toBeTruthy();
    expect(uniqueRes.preview?.strategy).toBe('id');
    expect(uniqueRes.preview?.textPreview).toBe('Hello World');
    expect(picker.resolveRef(uniqueRes.preview!.selectionRefId!)).toBe(document.getElementById('main-title'));
    expect(picker.validate('#main-title', uniqueRes.preview!.selectionRefId!).matchesTarget).toBe(true);

    // bindRef: false resolves without consuming an ephemeral WeakRef slot.
    const unboundRes = picker.resolveSelector('#main-title', { bindRef: false });
    expect(unboundRes.ok).toBe(true);
    expect(unboundRes.status).toBe('unique');
    expect(unboundRes.preview?.selectionRefId).toBeUndefined();

    // Legitimate Unicode and CSS.escape selectors work.
    const unicodeRes = picker.resolveSelector('#başlık', { bindRef: false });
    expect(unicodeRes.ok).toBe(true);
    expect(unicodeRes.preview?.textPreview).toBe('Türkçe Başlık');
    const escapedRes = picker.resolveSelector('#\\31 title', { bindRef: false });
    expect(escapedRes.ok).toBe(true);
    expect(escapedRes.preview?.textPreview).toBe('Escaped Start');

    // Fragile bare-tag leaf carries fragile-selector warning.
    const fragileRes = picker.resolveSelector('.card span', { bindRef: false });
    expect(fragileRes.ok).toBe(true);
    expect(fragileRes.warnings).toContain('fragile-selector');

    // Missing and ambiguous matches.
    expect(picker.resolveSelector('#does-not-exist')).toMatchObject({ ok: false, status: 'missing', matchCount: 0 });
    expect(picker.resolveSelector('.dup-item')).toMatchObject({ ok: false, status: 'ambiguous', matchCount: 2 });

    // Invalid, oversized, escaped-sensitive, and disallowed selectors rejected without binding.
    expect(picker.resolveSelector('')).toMatchObject({ ok: false, status: 'invalid' });
    expect(picker.resolveSelector('div[')).toMatchObject({ ok: false, status: 'invalid' });
    expect(picker.resolveSelector(`.a${'b'.repeat(520)}`)).toMatchObject({ ok: false, status: 'invalid' });
    expect(picker.resolveSelector('#to\\6b en')).toMatchObject({ ok: false, status: 'invalid' });
    expect(picker.resolveSelector('input[value="123"]')).toMatchObject({ ok: false, status: 'invalid' });
    expect(picker.resolveSelector('javascript:alert(1)')).toMatchObject({ ok: false, status: 'invalid' });

    // Excluded targets rejected without registering refs.
    for (const sel of [
      'html',
      'body',
      '#frame-el',
      '#canvas-el',
      '#shadow-host',
      '#hidden-node',
      '#styled-hidden',
      '#editable-node',
      '#inside-details',
      '#ov-inner',
      '#list-ov-inner',
    ]) {
      const res = picker.resolveSelector(sel);
      expect(res.ok, sel).toBe(false);
      expect(res.status, sel).toBe('excluded');
      expect(res.preview, sel).toBeUndefined();
    }
    // Host IDs themselves are already rejected as invalid/suspicious (long hyphenated IDs).
    expect(picker.resolveSelector('#dataharbor-picker-overlay-host')).toMatchObject({ ok: false, status: 'invalid' });
    expect(picker.resolveSelector('#dataharbor-list-overlay-host')).toMatchObject({ ok: false, status: 'invalid' });
    // Note: input tag itself is already blocked by isValidPersistedSelector.
    expect(picker.resolveSelector('#pw-field')).toMatchObject({ ok: false, status: 'excluded' });
  });
});
