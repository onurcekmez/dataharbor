import React from 'react';
import { act } from 'react';
import ReactDOM from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatasetsView } from '../../src/ui/DatasetsView';
import { initI18n } from '../../src/i18n';
import type { Dataset, StoredRecord } from '../../src/core/contracts/storage';

const dsA: Dataset = {
  id: 'ds_a',
  schemaVersion: 1,
  name: 'Dataset Alpha',
  normalizedKey: 'text:dataset alpha',
  kind: 'text',
  recordCount: 1,
  createdAt: '2026-12-26T15:00:00.000Z',
  updatedAt: '2026-12-26T15:00:00.000Z',
};

const dsB: Dataset = {
  id: 'ds_b',
  schemaVersion: 1,
  name: 'Dataset Beta',
  normalizedKey: 'text:dataset beta',
  kind: 'text',
  recordCount: 2,
  createdAt: '2026-12-26T15:00:00.000Z',
  updatedAt: '2026-12-26T15:01:00.000Z',
};

function makeRecord(id: string, datasetId: string, title: string): StoredRecord {
  return {
    id,
    schemaVersion: 1,
    datasetId,
    runId: `run_${id}`,
    operationId: `op_${id}`,
    payloadHash: `hash_${id}`,
    mode: 'page',
    strategy: 'readability',
    title,
    text: `Body for ${title}`,
    isEdited: false,
    warnings: [],
    provenance: {
      sanitizedUrl: 'https://example.com/item',
      capturedAt: '2026-12-26T15:00:00.000Z',
      savedAt: '2026-12-26T15:00:00.000Z',
    },
  };
}

let container: HTMLDivElement;
let root: ReactDOM.Root;
let sendMessageMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  await initI18n('en');
  sendMessageMock = vi.fn();
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { sendMessage: sendMessageMock },
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = ReactDOM.createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

async function flushPromises(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function getButton(label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(label),
  );
  if (!btn) {
    throw new Error(`Button not found: ${label}`);
  }
  return btn;
}

describe('DatasetsView response isolation', () => {
  it('ignores late Dataset A response after switching to Dataset B and shows singular/plural counts', async () => {
    let resolveA: ((val: unknown) => void) | null = null;
    let resolveB: ((val: unknown) => void) | null = null;

    sendMessageMock.mockImplementation((msg: { type: string; datasetId: string }) => {
      if (msg.datasetId === 'ds_a') {
        return new Promise((resolve) => {
          resolveA = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveB = resolve;
      });
    });

    await act(async () => {
      root.render(
        React.createElement(DatasetsView, {
          datasets: [dsA, dsB],
          loading: false,
          loadError: null,
          onRefresh: async () => undefined,
        }),
      );
    });

    expect(container.textContent).toContain('1 record');
    expect(container.textContent).toContain('2 records');

    // Open Dataset A (in flight), go back, open Dataset B.
    act(() => {
      getButton('Dataset Alpha').click();
    });
    expect(getButton('Copy JSON').disabled).toBe(true);

    act(() => {
      getButton('All datasets').click();
    });
    act(() => {
      getButton('Dataset Beta').click();
    });
    expect(getButton('Copy JSON').disabled).toBe(true);

    // Dataset A resolves late — must be completely ignored under Dataset B.
    await act(async () => {
      resolveA?.({
        ok: true,
        datasetId: 'ds_a',
        records: [makeRecord('rec_a', 'ds_a', 'ALPHA_LEAKED_RECORD')],
      });
    });
    await flushPromises();
    expect(container.textContent).not.toContain('ALPHA_LEAKED_RECORD');
    expect(getButton('Copy JSON').disabled).toBe(true);

    // Dataset B resolves cleanly — only B records appear and export unlocks.
    await act(async () => {
      resolveB?.({
        ok: true,
        datasetId: 'ds_b',
        records: [
          makeRecord('rec_b1', 'ds_b', 'Beta Record One'),
          makeRecord('rec_b2', 'ds_b', 'Beta Record Two'),
        ],
      });
    });
    await flushPromises();
    expect(container.textContent).toContain('Beta Record One');
    expect(container.textContent).not.toContain('ALPHA_LEAKED_RECORD');
    expect(getButton('Copy JSON').disabled).toBe(false);
  });

  it('rejects mismatched datasetId payloads and keeps export disabled', async () => {
    sendMessageMock.mockResolvedValue({
      ok: true,
      datasetId: 'ds_b',
      records: [makeRecord('rec_wrong', 'ds_a', 'WRONG_DATASET_RECORD')],
    });

    await act(async () => {
      root.render(
        React.createElement(DatasetsView, {
          datasets: [dsA, dsB],
          loading: false,
          loadError: null,
          onRefresh: async () => undefined,
        }),
      );
    });

    await act(async () => {
      getButton('Dataset Beta').click();
    });
    await flushPromises();

    expect(container.textContent).not.toContain('WRONG_DATASET_RECORD');
    expect(container.textContent).toContain('Could not load datasets.');
    expect(getButton('Copy JSON').disabled).toBe(true);
  });
});
