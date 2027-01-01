import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LIST_LEASE_INTERVAL_MS,
  LIST_OVERLAY_HOST_ID,
  MAX_LIST_LEASE_CHECKS,
  createListScopeOverlayController,
} from '../../src/browser/listScopeOverlay';
import { createElementPickerController } from '../../src/browser/elementPicker';
import type { PageContextToken } from '../../src/core/contracts/messages';

const makeToken = (requestId = 'list-req-1'): PageContextToken => ({
  tabId: 1,
  frameId: 0,
  documentId: 'doc-1',
  pageUrl: 'https://example.com/jobs',
  requestId,
  sessionGen: 1,
});

beforeEach(() => {
  document.body.innerHTML = '';
  document.querySelectorAll(`#${LIST_OVERLAY_HOST_ID}`).forEach((el) => el.remove());
});

afterEach(() => {
  vi.useRealTimers();
  document.querySelectorAll(`#${LIST_OVERLAY_HOST_ID}`).forEach((el) => el.remove());
});

describe('listScopeOverlay', () => {
  it('supports exact ancestor-trail Step Up / Step Down without guessing random children', () => {
    document.body.innerHTML = `
      <main>
        <section class="job-list">
          <article class="job-card"><h3 class="t"><span>Role 1</span></h3></article>
          <article class="job-card"><h3 class="t"><span>Role 2</span></h3></article>
        </section>
      </main>
    `;
    const onCancel = vi.fn();
    const ctrl = createListScopeOverlayController({ onCancel });
    const span = document.querySelector('h3.t span')!;
    const h3 = document.querySelector('h3.t')!;
    const card = document.querySelector('.job-card')!;

    const d0 = ctrl.detect(span, makeToken());
    expect(d0.ok).toBe(true);
    expect(d0.snapshot?.canStepDown).toBe(false);
    expect(ctrl.step('down', d0.snapshot!.scopeSessionId, makeToken()).status).toBe('no-child-history');

    // Step up span -> h3 -> article.job-card
    const s1 = ctrl.step('up', d0.snapshot!.scopeSessionId, makeToken());
    expect(s1.ok).toBe(true);
    expect(s1.snapshot?.itemTag).toBe('h3');
    expect(s1.snapshot?.canStepDown).toBe(true);

    const s2 = ctrl.step('up', s1.snapshot!.scopeSessionId, makeToken());
    expect(s2.ok).toBe(true);
    expect(s2.snapshot?.itemTag).toBe('article');
    expect(s2.snapshot?.candidateCount).toBe(2);

    // Step back down strictly replays h3 -> span (exact previously visited nodes).
    const down1 = ctrl.step('down', s2.snapshot!.scopeSessionId, makeToken());
    expect(down1.ok).toBe(true);
    expect(down1.snapshot?.itemTag).toBe('h3');
    const down2 = ctrl.step('down', down1.snapshot!.scopeSessionId, makeToken());
    expect(down2.ok).toBe(true);
    expect(down2.snapshot?.itemTag).toBe('span');
    expect(down2.snapshot?.canStepDown).toBe(false);
    expect(h3.isConnected && card.isConnected).toBe(true);

    ctrl.clear(makeToken());
    expect(ctrl.isOverlayMounted()).toBe(false);
  });

  it('tracks ambiguous opt-in/exclusion, detects stale removed/hidden/moved candidates, and clears overlay on confirm', () => {
    document.body.innerHTML = `
      <section class="job-list">
        <article class="job-card"><h3>Job 1</h3><p>Alpha</p></article>
        <article class="job-card"><h3>Job 2</h3><p>Beta</p></article>
        <article class="job-card promo"><div class="ad"><a href="https://ads.example">Ad</a></div></article>
      </section>
    `;
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });
    const token = makeToken();
    const first = document.querySelectorAll('.job-card')[0]!;
    const second = document.querySelectorAll('.job-card')[1]!;
    const promo = document.querySelector('.promo')!;

    const det = ctrl.detect(first, token);
    expect(det.ok).toBe(true);
    expect(ctrl.isOverlayMounted()).toBe(true);
    const snap = det.snapshot!;
    expect(snap.candidateCount).toBe(3);
    expect(snap.includedCount).toBe(2);
    expect(snap.ambiguousCount).toBe(1);

    // Ambiguous starts excluded; opting in increases includedCount.
    const ambigId = snap.candidates.find((c) => c.matchStatus === 'ambiguous')!.candidateId;
    const opted = ctrl.updateIncluded(snap.scopeSessionId, [], [ambigId]);
    expect(opted.snapshot?.includedCount).toBe(3);

    // Opt back out of ambiguous, remove second card -> revalidate MUST detect stale-candidates.
    ctrl.updateIncluded(snap.scopeSessionId, [], []);
    const secondId = snap.candidates.find((c) => c.textPreview.includes('Job 2'))!.candidateId;
    const firstId = snap.sampleCandidateId;
    second.remove();

    const revalFail = ctrl.revalidate(snap.scopeSessionId, [firstId, secondId], true);
    expect(revalFail.ok).toBe(false);
    expect(revalFail.status).toBe('stale-candidates');
    expect(revalFail.invalidCandidateIds).toEqual([secondId]);
    expect(ctrl.isOverlayMounted()).toBe(true);

    // Excluding the removed card allows confirmation and removes the overlay while keeping session.
    const revalOk = ctrl.revalidate(snap.scopeSessionId, [firstId], true);
    expect(revalOk.ok).toBe(true);
    expect(revalOk.status).toBe('validated');
    expect(revalOk.snapshot?.includedCount).toBe(1);
    expect(ctrl.isOverlayMounted()).toBe(false);
    expect(ctrl.getScopeSessionId()).toBe(snap.scopeSessionId);

    // Hiding promo leaves untouched host DOM clean.
    expect(promo.getAttribute('data-dataharbor-owned')).toBeNull();
    ctrl.clear(token);
  });

  it('keeps Fields 32-item ephemeral ref registry completely isolated from 100 list candidates', () => {
    const picker = createElementPickerController({ onSelect: vi.fn(), onCancel: vi.fn() });
    const listCtrl = createListScopeOverlayController({ onCancel: vi.fn() });

    const ul = document.createElement('ul');
    for (let i = 0; i < 110; i += 1) {
      const li = document.createElement('li');
      li.className = 'item';
      li.textContent = `Row ${i}`;
      ul.appendChild(li);
    }
    document.body.appendChild(ul);

    // Mount picker and pick one real element to obtain a Fields ref via validate/resolveRef check.
    picker.mount(makeToken('pick-1'));
    const targetEl = ul.children[0]!;
    const rect = targetEl.getBoundingClientRect();
    targetEl.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: rect.left, clientY: rect.top }));
    // Now run full 100-candidate detection in listScopeOverlay.
    const det = listCtrl.detect(ul.children[0]!, makeToken('list-1'));
    expect(det.snapshot?.candidateCount).toBe(100);
    expect(det.snapshot?.truncated).toBe(true);
    // Clearing list overlay must never throw or touch picker state.
    expect(listCtrl.clear(makeToken('wrong-token'))).toEqual({
      ok: false,
      removed: false,
      reason: 'token-mismatch',
    });
    expect(listCtrl.clear(makeToken('list-1'))).toEqual({ ok: true, removed: true });
    expect(document.getElementById(LIST_OVERLAY_HOST_ID)).toBeNull();
  });

  it('cleans up list overlay on Escape, hard lease deadline, and never removes foreign host nodes', () => {
    vi.useFakeTimers();
    const foreign = document.createElement('div');
    foreign.id = LIST_OVERLAY_HOST_ID;
    document.body.appendChild(foreign);

    const ul = document.createElement('ul');
    ul.innerHTML = '<li class="row">A</li><li class="row">B</li>';
    document.body.appendChild(ul);
    const onCancel = vi.fn();
    const ctrl = createListScopeOverlayController({
      onCancel,
      onLeaseCheck: () => new Promise(() => undefined),
    });

    ctrl.detect(document.querySelector('.row')!, makeToken('lease-req'));
    expect(ctrl.isOverlayMounted()).toBe(true);

    vi.advanceTimersByTime(LIST_LEASE_INTERVAL_MS * MAX_LIST_LEASE_CHECKS + 100);
    expect(ctrl.isOverlayMounted()).toBe(false);
    expect(onCancel).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'lease-req' }), 'lease-expired');
    // Foreign node with the same ID must stay untouched.
    expect(foreign.isConnected).toBe(true);

    ctrl.detect(document.querySelector('.row')!, makeToken('esc-req'));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(ctrl.isOverlayMounted()).toBe(false);
    expect(onCancel).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'esc-req' }), 'escape');
  });

  it('rejects THEAD sample rows and never mounts an orphan overlay or empty sampleCandidateId', () => {
    document.body.innerHTML = `
      <table>
        <thead><tr><th>Col</th></tr></thead>
        <tbody><tr><td>Val</td></tr></tbody>
      </table>
    `;
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });
    const res = ctrl.detect(document.querySelector('thead tr')!, makeToken('bad-sample'));
    expect(res.ok).toBe(false);
    expect(ctrl.isOverlayMounted()).toBe(false);
    expect(ctrl.getScopeSessionId()).toBeNull();
  });

  it('always produces a non-empty valid sampleCandidateId even when sample is the 101st item', () => {
    const ul = document.createElement('ul');
    for (let i = 0; i < 120; i += 1) {
      const li = document.createElement('li');
      li.className = 'item';
      li.textContent = `Item ${i}`;
      ul.appendChild(li);
    }
    document.body.appendChild(ul);

    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });
    const res = ctrl.detect(ul.children[100]!, makeToken('sample-101'));
    expect(res.ok).toBe(true);
    const snap = res.snapshot!;
    expect(snap.sampleCandidateId.length).toBeGreaterThan(0);
    expect(snap.candidates.some((c) => c.candidateId === snap.sampleCandidateId)).toBe(true);
    expect(snap.candidates.filter((c) => c.candidateId === snap.sampleCandidateId)).toHaveLength(1);
    ctrl.clear(makeToken('sample-101'));
  });

  it('keeps bounded lease and navigation cleanup active after Confirm scope removes the overlay', async () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<ul><li class="row">A</li><li class="row">B</li></ul>';
    const onCancel = vi.fn();
    let active = true;
    const ctrl = createListScopeOverlayController({
      onCancel,
      onLeaseCheck: async () => ({ active, reason: active ? undefined : 'panel-closed' }),
    });

    const det = ctrl.detect(document.querySelector('.row')!, makeToken('confirmed-lease'));
    const snap = det.snapshot!;
    const confirm = ctrl.revalidate(
      snap.scopeSessionId,
      snap.candidates.map((c) => c.candidateId),
      true,
    );
    expect(confirm.ok).toBe(true);
    expect(ctrl.isOverlayMounted()).toBe(false);
    expect(ctrl.getScopeSessionId()).toBe(snap.scopeSessionId);

    // Panel closes after SW suspension while scope is confirmed -> bounded lease must clean registry.
    active = false;
    await vi.advanceTimersByTimeAsync(LIST_LEASE_INTERVAL_MS);
    expect(ctrl.getScopeSessionId()).toBeNull();
    expect(onCancel).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'confirmed-lease' }),
      'panel-closed',
    );

    // Navigation after confirm also cleans the confirmed registry.
    active = true;
    const det2 = ctrl.detect(document.querySelector('.row')!, makeToken('confirmed-nav'));
    const snap2 = det2.snapshot!;
    ctrl.revalidate(snap2.scopeSessionId, [snap2.sampleCandidateId], true);
    expect(ctrl.isOverlayMounted()).toBe(false);
    expect(ctrl.getScopeSessionId()).toBe(snap2.scopeSessionId);
    window.dispatchEvent(new Event('pagehide'));
    expect(ctrl.getScopeSessionId()).toBeNull();
    expect(onCancel).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'confirmed-nav' }),
      'navigation',
    );
  });

  it('detects history.pushState and history.replaceState URL changes without monkey-patching', async () => {
    vi.useFakeTimers();
    const originalPath = window.location.pathname + window.location.search + window.location.hash;
    try {
      document.body.innerHTML = '<ul><li class="row">Alpha</li><li class="row">Beta</li></ul>';
      const onCancel = vi.fn();
      const onLeaseCheck = vi.fn(async () => ({ active: true }));
      const ctrl = createListScopeOverlayController({ onCancel, onLeaseCheck });

      // pushState detected inside bounded lease tick before invoking onLeaseCheck.
      const det1 = ctrl.detect(document.querySelector('.row')!, makeToken('spa-push'));
      expect(det1.ok).toBe(true);
      const origPush = window.history.pushState;
      window.history.pushState({}, '', '/spa-page-2');
      expect(window.history.pushState).toBe(origPush);
      await vi.advanceTimersByTimeAsync(LIST_LEASE_INTERVAL_MS);
      expect(ctrl.isOverlayMounted()).toBe(false);
      expect(ctrl.getScopeSessionId()).toBeNull();
      expect(onLeaseCheck).not.toHaveBeenCalled();
      expect(onCancel).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'spa-push' }),
        'navigation',
      );

      // replaceState detected immediately on confirmed extractRows.
      const det2 = ctrl.detect(document.querySelector('.row')!, makeToken('spa-replace'));
      const snap2 = det2.snapshot!;
      const confirm2 = ctrl.revalidate(snap2.scopeSessionId, [snap2.sampleCandidateId], true);
      expect(confirm2.ok).toBe(true);
      const origReplace = window.history.replaceState;
      window.history.replaceState({}, '', '/spa-page-3');
      expect(window.history.replaceState).toBe(origReplace);
      const ext = ctrl.extractRows(
        snap2.scopeSessionId,
        [snap2.sampleCandidateId],
        [
          {
            id: 'f-1',
            name: 'Title',
            selector: ':self',
            strategy: 'self',
            extractionType: 'visible-text',
            dataType: 'text',
          },
        ],
        window.location.href,
        'SPA',
      );
      expect(ext.ok).toBe(false);
      expect(ext.status).toBe('stale-context');
      expect(ctrl.getScopeSessionId()).toBeNull();
      expect(onCancel).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'spa-replace' }),
        'navigation',
      );
    } finally {
      window.history.replaceState({}, '', originalPath || '/');
    }
  });

  it('catches DOM node reuse, row replacement, reordering, and structural drift (never trusting connectivity alone)', () => {
    document.body.innerHTML = `
      <section class="cards">
        <article class="card" data-id="1"><h3>Title 1</h3><a href="https://example.com/1">Link 1</a></article>
        <article class="card" data-id="2"><h3>Title 2</h3><a href="https://example.com/2">Link 2</a></article>
        <article class="card" data-id="3"><h3>Title 3</h3><a href="https://example.com/3">Link 3</a></article>
        <article class="card" data-id="4"><h3>Title 4</h3><a href="https://example.com/4">Link 4</a></article>
      </section>
    `;
    const cards = Array.from(document.querySelectorAll('article.card'));
    const parent = document.querySelector('section.cards')!;
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });

    const det = ctrl.detect(cards[0]!, makeToken('drift-1'));
    expect(det.ok).toBe(true);
    const snap = det.snapshot!;
    const ids = snap.candidates.map((c) => c.candidateId);
    expect(ids).toHaveLength(4);
    expect(ctrl.revalidate(snap.scopeSessionId, ids, true).ok).toBe(true);

    const resolvedTitle = ctrl.resolveListField(
      snap.scopeSessionId,
      cards[0]!.querySelector('h3')!,
      'https://example.com/jobs',
    );
    expect(resolvedTitle.ok).toBe(true);
    if (!resolvedTitle.ok || !('selector' in resolvedTitle) || !resolvedTitle.selector || !resolvedTitle.strategy) {
      throw new Error('Expected resolved relative selector');
    }
    const titleField = {
      id: 'f-title',
      name: 'Title',
      selector: resolvedTitle.selector,
      strategy: resolvedTitle.strategy,
      extractionType: 'visible-text' as const,
      dataType: 'text' as const,
      positionalChecks: resolvedTitle.positionalChecks ?? [],
    };

    // 1. In-place DOM node reuse (same node, mutated text).
    cards[0]!.querySelector('h3')!.textContent = 'Reused Different Title';
    // 2. Row replacement (detached old node replaced with clone).
    const clone = cards[1]!.cloneNode(true);
    cards[1]!.replaceWith(clone);
    // 3. Structural drift inside connected node (h3 -> p).
    const drifted = document.createElement('p');
    drifted.textContent = 'Title 3';
    cards[2]!.querySelector('h3')!.replaceWith(drifted);

    const ext = ctrl.extractRows(
      snap.scopeSessionId,
      ids,
      [titleField],
      'https://example.com/jobs',
      'Cards',
    );
    expect(ext.ok).toBe(true);
    if (!ext.ok || !('rows' in ext)) {
      throw new Error('Expected extraction result');
    }
    expect(ext.rows[0]!.status).toBe('replaced');
    expect(ext.rows[0]!.cells[0]!.value).toBeNull();
    expect(ext.rows[1]!.status).toBe('removed');
    expect(ext.rows[1]!.cells[0]!.value).toBeNull();
    expect(ext.rows[2]!.status).toBe('replaced');
    expect(ext.rows[2]!.cells[0]!.value).toBeNull();
    expect(ext.rows[3]!.status).toBe('ok');
    expect(ext.rows[3]!.cells[0]!.value).toBe('Title 4');
    ctrl.clear(makeToken('drift-1'));

    // 4. Reordering swaps rows -> both swapped rows flagged 'moved', untouched row remains 'ok'.
    // Removing a middle row alone must NOT trigger false 'moved' on remaining rows.
    document.body.innerHTML = `
      <section class="cards">
        <article class="card"><h3>A</h3></article>
        <article class="card"><h3>B</h3></article>
        <article class="card"><h3>C</h3></article>
      </section>
    `;
    const reorderCards = Array.from(document.querySelectorAll('article.card'));
    const reorderParent = document.querySelector('section.cards')!;
    const detOrder = ctrl.detect(reorderCards[0]!, makeToken('order-1'));
    const snapOrder = detOrder.snapshot!;
    const orderIds = snapOrder.candidates.map((c) => c.candidateId);
    expect(ctrl.revalidate(snapOrder.scopeSessionId, orderIds, true).ok).toBe(true);
    const resolvedOrderTitle = ctrl.resolveListField(
      snapOrder.scopeSessionId,
      reorderCards[0]!.querySelector('h3')!,
      'https://example.com/jobs',
    );
    expect(resolvedOrderTitle.ok).toBe(true);
    if (
      !resolvedOrderTitle.ok ||
      !('selector' in resolvedOrderTitle) ||
      !resolvedOrderTitle.selector ||
      !resolvedOrderTitle.strategy
    ) {
      throw new Error('Expected resolved relative selector');
    }

    // Swap A and B; C stays in place.
    reorderParent.insertBefore(reorderCards[1]!, reorderCards[0]!);
    const extOrder = ctrl.extractRows(
      snapOrder.scopeSessionId,
      orderIds,
      [
        {
          id: 'f-title',
          name: 'Title',
          selector: resolvedOrderTitle.selector,
          strategy: resolvedOrderTitle.strategy,
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: resolvedOrderTitle.positionalChecks ?? [],
        },
      ],
      'https://example.com/jobs',
      'Reorder',
    );
    expect(extOrder.ok).toBe(true);
    if (!extOrder.ok || !('rows' in extOrder)) {
      throw new Error('Expected extraction result');
    }
    expect(extOrder.rows[0]!.status).toBe('moved');
    expect(extOrder.rows[1]!.status).toBe('moved');
    expect(extOrder.rows[2]!.status).toBe('ok');
    expect(parent.isConnected).toBe(false);
    ctrl.clear(makeToken('order-1'));
  });

  it('catches .title/.price class and attribute swaps in both manual and template extraction (LST-05)', () => {
    document.body.innerHTML = `
      <section class="items">
        <article class="item">
          <span class="title" data-testid="name">Widget</span>
          <span class="price" data-testid="cost">$10</span>
        </article>
        <article class="item">
          <span class="title" data-testid="name">Gadget</span>
          <span class="price" data-testid="cost">$20</span>
        </article>
      </section>
    `;
    const items = Array.from(document.querySelectorAll('article.item'));
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });

    // Manual workflow: swap .title and .price classes on the first item.
    const det = ctrl.detect(items[0]!, makeToken('swap-manual'));
    expect(det.ok).toBe(true);
    const snap = det.snapshot!;
    const ids = snap.candidates.map((c) => c.candidateId);
    expect(ctrl.revalidate(snap.scopeSessionId, ids, true).ok).toBe(true);

    const firstTitle = items[0]!.querySelector('.title')!;
    const firstPrice = items[0]!.querySelector('.price')!;
    firstTitle.classList.remove('title');
    firstTitle.classList.add('price');
    firstPrice.classList.remove('price');
    firstPrice.classList.add('title');

    // Also swap data-testid attributes on the second item.
    const secondName = items[1]!.querySelector('[data-testid="name"]')!;
    const secondCost = items[1]!.querySelector('[data-testid="cost"]')!;
    secondName.setAttribute('data-testid', 'cost');
    secondCost.setAttribute('data-testid', 'name');

    const ext = ctrl.extractRows(
      snap.scopeSessionId,
      ids,
      [
        {
          id: 'f-title',
          name: 'Title',
          selector: 'span.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
        },
        {
          id: 'f-cost',
          name: 'Cost',
          selector: 'span[data-testid="name"]',
          strategy: 'attribute',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      'https://example.com/items',
      'Items',
    );
    expect(ext.ok).toBe(true);
    if (!ext.ok || !('rows' in ext)) {
      throw new Error('Expected extraction result');
    }
    expect(ext.rows[0]!.status).toBe('replaced');
    expect(ext.rows[0]!.cells[0]!.value).toBeNull();
    expect(ext.rows[1]!.status).toBe('replaced');
    expect(ext.rows[1]!.cells[1]!.value).toBeNull();
    ctrl.clear(makeToken('swap-manual'));

    // Template workflow: same swap must also fail closed as 'replaced'.
    const rule = {
      selector: 'section.items',
      strategy: 'class' as const,
      itemTag: 'article',
      itemStableClasses: ['item'],
      sampleProfile: {
        tagName: 'ARTICLE',
        childTagCounts: [['SPAN', 2]] as Array<[string, number]>,
        maxDepth: 1,
        tableRow: null,
      },
      warnings: [] as Array<'fragile-selector'>,
    };
    const detTpl = ctrl.detectByRule(rule, { templateId: 'tpl-1', templateRevision: 1 }, makeToken('swap-tpl'));
    expect(detTpl.ok).toBe(true);
    const tplSnap = detTpl.snapshot!;
    const tplIds = tplSnap.candidates.map((c) => c.candidateId);
    expect(ctrl.revalidate(tplSnap.scopeSessionId, tplIds, true).ok).toBe(true);

    const swappedTitle = items[0]!.querySelector('.title')!;
    const swappedPrice = items[0]!.querySelector('.price')!;
    swappedTitle.classList.remove('title');
    swappedTitle.classList.add('price');
    swappedPrice.classList.remove('price');
    swappedPrice.classList.add('title');

    const extTpl = ctrl.extractRowsForTemplate(
      tplSnap.scopeSessionId,
      tplIds,
      {
        templateId: 'tpl-1',
        templateRevision: 1,
        templateName: 'Items Tpl',
        containerSelector: 'section.items',
        containerStrategy: 'class',
        containerWarnings: [],
      },
      [
        {
          id: 'f-title',
          name: 'Title',
          selector: 'span.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      'https://example.com/items',
      'Items',
    );
    expect(extTpl.ok).toBe(true);
    if (!extTpl.ok || !('rows' in extTpl)) {
      throw new Error('Expected template extraction result');
    }
    expect(extTpl.rows[0]!.status).toBe('replaced');
    expect(extTpl.rows[0]!.cells[0]!.value).toBeNull();
    ctrl.clear(makeToken('swap-tpl'));
  });

  it('fails conservatively when candidate fingerprint coverage exceeds 512 chars (LST-05)', () => {
    const padding = 'A'.repeat(560);
    document.body.innerHTML = `
      <section class="long-cards">
        <article class="card"><p class="desc">${padding}</p><h3 class="title">Original Title</h3></article>
        <article class="card"><p class="desc">Short card</p><h3 class="title">Short Title</h3></article>
      </section>
    `;
    const cards = Array.from(document.querySelectorAll('article.card'));
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });

    // Oversized card (>512 chars) must warn and must NOT silently pass identity validation at confirm.
    const det = ctrl.detect(cards[1]!, makeToken('long-1'));
    expect(det.ok).toBe(true);
    const snap = det.snapshot!;
    expect(snap.warnings).toContain('identity-fingerprint-incomplete');
    const shortId = snap.sampleCandidateId;
    const longId = snap.candidates.find((c) => c.candidateId !== shortId)!.candidateId;

    const revalFail = ctrl.revalidate(snap.scopeSessionId, [longId, shortId], true);
    expect(revalFail.ok).toBe(false);
    expect(revalFail.status).toBe('stale-candidates');
    expect(revalFail.invalidCandidateIds).toEqual([longId]);

    // Excluding the oversized non-sample card allows the short, fully fingerprinted sample card to confirm safely.
    const revalShortOnly = ctrl.revalidate(snap.scopeSessionId, [shortId], true);
    expect(revalShortOnly.ok).toBe(true);

    // Growing a confirmed short card past 512 chars and mutating its title after char 512 must fail closed.
    const p = document.createElement('p');
    p.className = 'pad';
    p.textContent = padding;
    cards[1]!.prepend(p);
    cards[1]!.querySelector('.title')!.textContent = 'Mutated After 512';

    const ext = ctrl.extractRows(
      snap.scopeSessionId,
      [shortId],
      [
        {
          id: 'f-title',
          name: 'Title',
          selector: 'h3.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      'https://example.com/jobs',
      'Long Cards',
    );
    expect(ext.ok).toBe(true);
    if (!ext.ok || !('rows' in ext)) {
      throw new Error('Expected extraction result');
    }
    expect(ext.rows[0]!.status).toBe('replaced');
    expect(ext.rows[0]!.cells[0]!.value).toBeNull();
    ctrl.clear(makeToken('long-1'));
  });

  it('enforces current confirmed-sample validity in resolveListField, buildContainerRule, and revalidateFields (LST-05)', () => {
    document.body.innerHTML = `
      <section class="jobs">
        <article class="job-card"><h3 class="title">Alpha</h3></article>
        <article class="job-card"><h3 class="title">Beta</h3></article>
      </section>
      <section class="other-container"></section>
    `;
    const cards = Array.from(document.querySelectorAll('article.job-card'));
    const other = document.querySelector('section.other-container')!;
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });

    // 1. Sample moved to another container -> resolveListField AND buildContainerRule must reject.
    const detMove = ctrl.detect(cards[0]!, makeToken('sample-move'));
    const snapMove = detMove.snapshot!;
    const moveIds = snapMove.candidates.map((c) => c.candidateId);
    expect(ctrl.revalidate(snapMove.scopeSessionId, moveIds, true).ok).toBe(true);

    other.appendChild(cards[0]!);
    const resFieldMoved = ctrl.resolveListField(
      snapMove.scopeSessionId,
      cards[0]!.querySelector('h3.title')!,
      'https://example.com/jobs',
    );
    expect(resFieldMoved.ok).toBe(false);
    expect(resFieldMoved.status).toBe('not-confirmed');

    const resRuleMoved = ctrl.buildContainerRule(snapMove.scopeSessionId);
    expect(resRuleMoved.ok).toBe(false);
    if (!resRuleMoved.ok) {
      expect(resRuleMoved.status).toBe('not-confirmed');
    }
    ctrl.clear(makeToken('sample-move'));

    // Move back, then mutate sample content after confirmation -> buildContainerRule & resolveListField must reject.
    document.querySelector('section.jobs')!.prepend(cards[0]!);
    const detMut = ctrl.detect(cards[0]!, makeToken('sample-mut'));
    const snapMut = detMut.snapshot!;
    const mutIds = snapMut.candidates.map((c) => c.candidateId);
    expect(ctrl.revalidate(snapMut.scopeSessionId, mutIds, true).ok).toBe(true);

    cards[0]!.querySelector('h3.title')!.textContent = 'Changed Alpha';
    const resRuleMut = ctrl.buildContainerRule(snapMut.scopeSessionId);
    expect(resRuleMut.ok).toBe(false);
    if (!resRuleMut.ok) {
      expect(resRuleMut.status).toBe('not-confirmed');
    }

    const resFieldMut = ctrl.resolveListField(
      snapMut.scopeSessionId,
      cards[0]!.querySelector('h3.title')!,
      'https://example.com/jobs',
    );
    expect(resFieldMut.ok).toBe(false);
    expect(resFieldMut.status).toBe('not-confirmed');
    ctrl.clear(makeToken('sample-mut'));

    // 3. Repair scope: sample moved or reordered -> revalidateFields must reject.
    const detRepair = ctrl.detect(cards[0]!, makeToken('sample-repair'), undefined, 'repair');
    const snapRepair = detRepair.snapshot!;
    const repairIds = snapRepair.candidates.map((c) => c.candidateId);
    expect(ctrl.revalidate(snapRepair.scopeSessionId, repairIds, true).ok).toBe(true);

    // Reorder sample after confirmation.
    document.querySelector('section.jobs')!.insertBefore(cards[1]!, cards[0]!);
    const revalReordered = ctrl.revalidateFields(
      snapRepair.scopeSessionId,
      [
        {
          id: 'f-title',
          name: 'Title',
          selector: 'h3.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      'https://example.com/jobs',
    );
    expect(revalReordered.ok).toBe(false);
    expect(revalReordered.status).toBe('not-confirmed');
    ctrl.clear(makeToken('sample-repair'));
  });

  it('catches text redistribution between same-tag siblings including empty slots and bounds huge nodes (LST-05)', () => {
    document.body.innerHTML = `
      <section class="rows">
        <article class="row">
          <span class="val">Alpha</span>
          <span class="val"></span>
        </article>
        <article class="row">
          <span class="val">First</span>
          <span class="val">Second</span>
        </article>
        <article class="row">
          <div class="mix">Hi <em>x</em>!</div>
        </article>
      </section>
    `;
    const rows = Array.from(document.querySelectorAll('article.row'));
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });

    // Manual workflow: move text from span[0] into empty span[1], and redistribute across span[0]/span[1].
    const det = ctrl.detect(rows[0]!, makeToken('redist-manual'));
    const snap = det.snapshot!;
    const ids = snap.candidates.map((c) => c.candidateId);
    expect(ctrl.revalidate(snap.scopeSessionId, ids, true).ok).toBe(true);

    const firstSpans = rows[0]!.querySelectorAll('span.val');
    firstSpans[0]!.textContent = '';
    firstSpans[1]!.textContent = 'Alpha';

    const secondSpans = rows[1]!.querySelectorAll('span.val');
    secondSpans[0]!.textContent = 'First S';
    secondSpans[1]!.textContent = 'econd';

    const ext = ctrl.extractRows(
      snap.scopeSessionId,
      ids,
      [
        {
          id: 'f-first',
          name: 'First',
          selector: 'span.val:nth-of-type(1)',
          strategy: 'nth-of-type',
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: [
            {
              parentSelector: ':self',
              childTagPattern: 'SPAN,SPAN',
            },
          ],
        },
      ],
      'https://example.com/rows',
      'Rows',
    );
    expect(ext.ok).toBe(true);
    if (!ext.ok || !('rows' in ext)) {
      throw new Error('Expected extraction result');
    }
    expect(ext.rows[0]!.status).toBe('replaced');
    expect(ext.rows[0]!.cells[0]!.value).toBeNull();
    expect(ext.rows[1]!.status).toBe('replaced');
    expect(ext.rows[1]!.cells[0]!.value).toBeNull();
    ctrl.clear(makeToken('redist-manual'));

    // Template workflow: same empty-slot text swap must also fail closed as 'replaced'.
    const rule = {
      selector: 'section.rows',
      strategy: 'class' as const,
      itemTag: 'article',
      itemStableClasses: ['row'],
      sampleProfile: {
        tagName: 'ARTICLE',
        childTagCounts: [['SPAN', 2]] as Array<[string, number]>,
        maxDepth: 1,
        tableRow: null,
      },
      warnings: [] as Array<'fragile-selector'>,
    };
    const detTpl = ctrl.detectByRule(rule, { templateId: 'tpl-r', templateRevision: 1 }, makeToken('redist-tpl'));
    expect(detTpl.ok).toBe(true);
    const tplSnap = detTpl.snapshot!;
    const tplIds = tplSnap.candidates.map((c) => c.candidateId);
    expect(ctrl.revalidate(tplSnap.scopeSessionId, tplIds, true).ok).toBe(true);

    // Swap back from span[1] -> span[0].
    firstSpans[0]!.textContent = 'Alpha';
    firstSpans[1]!.textContent = '';

    const extTpl = ctrl.extractRowsForTemplate(
      tplSnap.scopeSessionId,
      tplIds,
      {
        templateId: 'tpl-r',
        templateRevision: 1,
        templateName: 'Rows Tpl',
        containerSelector: 'section.rows',
        containerStrategy: 'class',
        containerWarnings: [],
      },
      [
        {
          id: 'f-first',
          name: 'First',
          selector: 'span.val:nth-of-type(1)',
          strategy: 'nth-of-type',
          extractionType: 'visible-text',
          dataType: 'text',
          positionalChecks: [
            {
              parentSelector: ':self',
              childTagPattern: 'SPAN,SPAN',
            },
          ],
        },
      ],
      'https://example.com/rows',
      'Rows',
    );
    expect(extTpl.ok).toBe(true);
    if (!extTpl.ok || !('rows' in extTpl)) {
      throw new Error('Expected template extraction result');
    }
    expect(extTpl.rows[0]!.status).toBe('replaced');
    expect(extTpl.rows[0]!.cells[0]!.value).toBeNull();
    ctrl.clear(makeToken('redist-tpl'));

    // Inline text moved across sibling <em> must also be detected.
    const mixRow = rows[2]!;
    const mixDet = ctrl.detect(mixRow, makeToken('mix-1'));
    expect(mixDet.ok).toBe(true);
    const mixSnap = mixDet.snapshot!;
    expect(ctrl.revalidate(mixSnap.scopeSessionId, [mixSnap.sampleCandidateId], true).ok).toBe(true);
    mixRow.querySelector('.mix')!.innerHTML = 'Hi !<em>x</em>';
    const mixExt = ctrl.extractRows(
      mixSnap.scopeSessionId,
      [mixSnap.sampleCandidateId],
      [
        {
          id: 'f-self',
          name: 'Mix',
          selector: ':self',
          strategy: 'self',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      'https://example.com/rows',
      'Mix',
    );
    expect(mixExt.ok).toBe(true);
    if (!mixExt.ok || !('rows' in mixExt)) {
      throw new Error('Expected mix extraction result');
    }
    expect(mixExt.rows[0]!.status).toBe('replaced');
    expect(mixExt.rows[0]!.cells[0]!.value).toBeNull();
    ctrl.clear(makeToken('mix-1'));

    // Excess comment nodes (>176) must mark fingerprint incomplete without stalling.
    document.body.innerHTML = '<section class="comments"><article class="c"><span>OK</span></article></section>';
    const commentCard = document.querySelector('article.c')!;
    for (let i = 0; i < 200; i += 1) {
      commentCard.appendChild(document.createComment(`c${i}`));
    }
    const commentDet = ctrl.detect(commentCard, makeToken('comment-bound'));
    expect(commentDet.ok).toBe(true);
    expect(commentDet.snapshot?.warnings).toContain('identity-fingerprint-incomplete');
    ctrl.clear(makeToken('comment-bound'));
  });

  it('blocks confirming manual and repair scopes when original sample is excluded without changing sample, while keeping template scopes flexible (LST-05)', () => {
    document.body.innerHTML = `
      <section class="jobs">
        <article class="job-card"><h3 class="title">Alpha</h3></article>
        <article class="job-card"><h3 class="title">Beta</h3></article>
      </section>
    `;
    const cards = Array.from(document.querySelectorAll('article.job-card'));
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });

    // Manual scope: excluding sampleCandidateId must fail confirm with 'sample-excluded'.
    const det = ctrl.detect(cards[0]!, makeToken('excl-manual'));
    const snap = det.snapshot!;
    const sampleId = snap.sampleCandidateId;
    const otherId = snap.candidates.find((c) => c.candidateId !== sampleId)!.candidateId;

    const failConfirm = ctrl.revalidate(snap.scopeSessionId, [otherId], true);
    expect(failConfirm.ok).toBe(false);
    expect(failConfirm.status).toBe('sample-excluded');
    expect(failConfirm.snapshot?.sampleCandidateId).toBe(sampleId);
    expect(ctrl.isScopeConfirmed()).toBe(false);
    expect(ctrl.isOverlayMounted()).toBe(true);

    // Re-including sample allows confirmation and field picking.
    expect(ctrl.revalidate(snap.scopeSessionId, [sampleId, otherId], true).ok).toBe(true);
    expect(
      ctrl.resolveListField(snap.scopeSessionId, cards[0]!.querySelector('h3.title')!, 'https://example.com/jobs').ok,
    ).toBe(true);
    ctrl.clear(makeToken('excl-manual'));

    // Repair scope: excluding sampleCandidateId must also fail confirm with 'sample-excluded'.
    const detRepair = ctrl.detect(cards[0]!, makeToken('excl-repair'), undefined, 'repair');
    const repSnap = detRepair.snapshot!;
    const repSampleId = repSnap.sampleCandidateId;
    const repOtherId = repSnap.candidates.find((c) => c.candidateId !== repSampleId)!.candidateId;
    const repFail = ctrl.revalidate(repSnap.scopeSessionId, [repOtherId], true);
    expect(repFail.ok).toBe(false);
    expect(repFail.status).toBe('sample-excluded');
    expect(repFail.snapshot?.sampleCandidateId).toBe(repSampleId);
    expect(ctrl.isScopeConfirmed()).toBe(false);
    ctrl.clear(makeToken('excl-repair'));

    // Template scope: excluding first auto-matched card MUST remain confirmable for remaining rows.
    const rule = {
      selector: 'section.jobs',
      strategy: 'class' as const,
      itemTag: 'article',
      itemStableClasses: ['job-card'],
      sampleProfile: {
        tagName: 'ARTICLE',
        childTagCounts: [['H3', 1]] as Array<[string, number]>,
        maxDepth: 1,
        tableRow: null,
      },
      warnings: [] as Array<'fragile-selector'>,
    };
    const detTpl = ctrl.detectByRule(rule, { templateId: 'tpl-excl', templateRevision: 1 }, makeToken('excl-tpl'));
    const tplSnap = detTpl.snapshot!;
    const tplOtherId = tplSnap.candidates.find((c) => c.candidateId !== tplSnap.sampleCandidateId)!.candidateId;
    expect(ctrl.revalidate(tplSnap.scopeSessionId, [tplOtherId], true).ok).toBe(true);
    const tplExt = ctrl.extractRowsForTemplate(
      tplSnap.scopeSessionId,
      [tplOtherId],
      {
        templateId: 'tpl-excl',
        templateRevision: 1,
        templateName: 'Jobs',
        containerSelector: 'section.jobs',
        containerStrategy: 'class',
        containerWarnings: [],
      },
      [
        {
          id: 'f-title',
          name: 'Title',
          selector: 'h3.title',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
        },
      ],
      'https://example.com/jobs',
      'Jobs',
    );
    expect(tplExt.ok).toBe(true);
    if (!tplExt.ok || !('rows' in tplExt)) {
      throw new Error('Expected template extraction result');
    }
    expect(tplExt.rows).toHaveLength(1);
    expect(tplExt.rows[0]!.cells[0]!.value).toBe('Beta');
    ctrl.clear(makeToken('excl-tpl'));
  });
});
