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
    recordKind: 'text',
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

  it('localizes structured record dataType, status, and known warning codes in EN and TR', async () => {
    const fieldsDs: Dataset = {
      id: 'ds_fields',
      schemaVersion: 2,
      name: 'Products',
      normalizedKey: 'fields:products',
      kind: 'fields',
      columns: [
        { id: 'c_price', name: 'Price', extractionType: 'visible-text', dataType: 'number', numberLocale: 'tr' },
      ],
      recordCount: 1,
      createdAt: '2026-12-27T14:00:00.000Z',
      updatedAt: '2026-12-27T14:01:00.000Z',
    };
    const fieldsRec: StoredRecord = {
      id: 'rec_f1',
      schemaVersion: 2,
      recordKind: 'fields',
      datasetId: 'ds_fields',
      runId: 'run_f1',
      operationId: 'fop_f1',
      payloadHash: 'hash_f1',
      mode: 'fields',
      title: 'Lamp',
      values: [
        {
          fieldId: 'c_price',
          value: null,
          status: 'invalid-number',
          rawValue: '1.250 TL',
          warnings: ['invalid-number'],
        },
      ],
      warnings: [],
      provenance: {
        sanitizedUrl: 'https://example.com/lamp',
        capturedAt: '2026-12-27T14:00:00.000Z',
        savedAt: '2026-12-27T14:01:00.000Z',
      },
    };

    sendMessageMock.mockResolvedValue({ ok: true, datasetId: 'ds_fields', records: [fieldsRec] });
    await act(async () => {
      root.render(
        React.createElement(DatasetsView, {
          datasets: [fieldsDs],
          loading: false,
          loadError: null,
          onRefresh: async () => undefined,
        }),
      );
    });
    await act(async () => {
      getButton('Products').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Lamp').click();
    });

    expect(container.textContent).toContain('Number');
    expect(container.textContent).toContain('Invalid number');
    expect(container.textContent).toContain('Value does not strictly match the selected number format');
    expect(container.textContent).not.toContain('invalid-number');

    await act(async () => {
      await initI18n('tr');
    });
    await flushPromises();
    await act(async () => {
      getButton('Lamp').click();
    });
    expect(container.textContent).toContain('Sayı');
    expect(container.textContent).toContain('Geçersiz sayı');
  });

  it('displays list datasets with preserved row numbers, provenance, and single-record detail', async () => {
    const listDs: Dataset = {
      id: 'ds_list_ui',
      schemaVersion: 1,
      name: 'Saved Jobs',
      normalizedKey: 'list:saved jobs',
      kind: 'list',
      columns: [
        { id: 'c_title', name: 'Role', extractionType: 'visible-text', dataType: 'text' },
      ],
      recordCount: 2,
      createdAt: '2026-12-28T15:00:00.000Z',
      updatedAt: '2026-12-28T15:01:00.000Z',
    };
    const listRecs: StoredRecord[] = [
      {
        id: 'rec_lr1',
        schemaVersion: 1,
        recordKind: 'list',
        datasetId: 'ds_list_ui',
        runId: 'run_lr',
        operationId: 'lrow:lop_lr:0',
        batchOperationId: 'lop_lr',
        rowIndex: 0,
        payloadHash: 'hash_lr',
        mode: 'list',
        title: 'Jobs',
        values: [{ fieldId: 'c_title', value: 'Frontend Engineer', status: 'ok', rawValue: null, warnings: [] }],
        warnings: [],
        provenance: {
          sanitizedUrl: 'https://example.com/jobs',
          capturedAt: '2026-12-28T15:00:00.000Z',
          savedAt: '2026-12-28T15:01:00.000Z',
        },
      },
      {
        id: 'rec_lr2',
        schemaVersion: 1,
        recordKind: 'list',
        datasetId: 'ds_list_ui',
        runId: 'run_lr',
        operationId: 'lrow:lop_lr:2',
        batchOperationId: 'lop_lr',
        rowIndex: 2,
        payloadHash: 'hash_lr',
        mode: 'list',
        title: 'Jobs',
        values: [{ fieldId: 'c_title', value: 'Data Analyst', status: 'ok', rawValue: null, warnings: [] }],
        warnings: [],
        provenance: {
          sanitizedUrl: 'https://example.com/jobs',
          capturedAt: '2026-12-28T15:00:00.000Z',
          savedAt: '2026-12-28T15:01:00.000Z',
        },
      },
    ];

    sendMessageMock.mockResolvedValue({ ok: true, datasetId: 'ds_list_ui', records: listRecs });
    await act(async () => {
      root.render(
        React.createElement(DatasetsView, {
          datasets: [listDs],
          loading: false,
          loadError: null,
          onRefresh: async () => undefined,
        }),
      );
    });
    expect(container.textContent).toContain('List');
    expect(container.textContent).toContain('1 columns');

    await act(async () => {
      getButton('Saved Jobs').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Row #1 · Jobs');
    expect(container.textContent).toContain('Row #3 · Jobs');
    expect(getButton('Copy JSON').disabled).toBe(false);

    await act(async () => {
      getButton('Row #3 · Jobs').click();
    });
    expect(container.textContent).toContain('Data Analyst');
    expect(container.textContent).toContain('https://example.com/jobs');
    expect(container.textContent).toContain('Captured at');
    expect(container.textContent).toContain('Saved at');
  });
});
