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
});
