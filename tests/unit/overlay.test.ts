import { afterEach, describe, expect, it, vi } from 'vitest';
import { OVERLAY_HOST_ID, createProbeController } from '../../src/browser/probeOverlay';
import type { PageContextToken } from '../../src/core/contracts/messages';

const makeToken = (requestId: string, sessionGen = 1): PageContextToken => ({
  tabId: 1,
  frameId: 0,
  documentId: 'doc-1',
  pageUrl: 'https://example.com/page',
  requestId,
  sessionGen,
});

afterEach(() => {
  document.getElementById(OVERLAY_HOST_ID)?.remove();
});

describe('probe overlay lifecycle and ownership', () => {
  it('never deletes a pre-existing foreign host element sharing the same ID', () => {
    const foreign = document.createElement('div');
    foreign.id = OVERLAY_HOST_ID;
    foreign.setAttribute('data-foreign', 'true');
    document.body.appendChild(foreign);

    const controller = createProbeController();
    const mounted = controller.mount(makeToken('req-1'));
    expect(mounted.ok).toBe(true);
    expect(controller.isMounted()).toBe(true);

    const unmounted = controller.unmount({ requestId: 'req-1', sessionGen: 1, documentId: 'doc-1' });
    expect(unmounted).toEqual({ ok: true, removed: true });
    expect(controller.isMounted()).toBe(false);
    expect(foreign.isConnected).toBe(true);
    expect(foreign.getAttribute('data-foreign')).toBe('true');

    foreign.remove();
  });

  it('rejects unmount when expected token does not match the active overlay', () => {
    const controller = createProbeController();
    controller.mount(makeToken('req-active', 2));

    const mismatch = controller.unmount({ requestId: 'req-stale', sessionGen: 2, documentId: 'doc-1' });
    expect(mismatch).toEqual({ ok: false, removed: false, reason: 'token-mismatch' });
    expect(controller.isMounted()).toBe(true);

    const cleanup = controller.unmount({ requestId: 'req-active', sessionGen: 2, documentId: 'doc-1' });
    expect(cleanup).toEqual({ ok: true, removed: true });
    expect(controller.isMounted()).toBe(false);
  });

  it('handles repeated mount/cancel and clears on Escape and hashchange', () => {
    const onCancel = vi.fn();
    const controller = createProbeController(onCancel);

    controller.mount(makeToken('req-a'));
    controller.mount(makeToken('req-b'));
    expect(document.querySelectorAll('[data-dataharbor-owned="true"]')).toHaveLength(1);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(controller.isMounted()).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel.mock.calls[0]?.[0].requestId).toBe('req-b');

    controller.mount(makeToken('req-c'));
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(controller.isMounted()).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(onCancel.mock.calls[1]?.[0].requestId).toBe('req-c');
  });
});
