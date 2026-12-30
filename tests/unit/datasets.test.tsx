import React from 'react';
import { act } from 'react';
import ReactDOM from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatasetsView } from '../../src/ui/DatasetsView';
import { initI18n } from '../../src/i18n';
import type { Dataset, StoredRecord, StoredTextRecord } from '../../src/core/contracts/storage';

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

function makeRecord(id: string, datasetId: string, title: string): StoredTextRecord {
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
    expect(getButton('Copy').disabled).toBe(true);
    expect(getButton('Download').disabled).toBe(true);

    act(() => {
      getButton('All datasets').click();
    });
    act(() => {
      getButton('Dataset Beta').click();
    });
    expect(getButton('Copy').disabled).toBe(true);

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
    expect(getButton('Copy').disabled).toBe(true);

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
    expect(getButton('Copy').disabled).toBe(false);
    expect(getButton('Show preview').getAttribute('aria-expanded')).toBe('false');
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
    expect(getButton('Copy').disabled).toBe(true);
    expect(getButton('Download').disabled).toBe(true);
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
    expect(getButton('Copy').disabled).toBe(false);

    await act(async () => {
      getButton('Row #3 · Jobs').click();
    });
    expect(container.textContent).toContain('Data Analyst');
    expect(container.textContent).toContain('https://example.com/jobs');
    expect(container.textContent).toContain('Captured at');
    expect(container.textContent).toContain('Saved at');
  });
});

describe('ExportPanel lifecycle, parity, truncation, and localization', () => {
  it('uses one identical artifact for preview, clipboard copy, and download across formats with explicit BOM toggle', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const capturedBlobs: Blob[] = [];
    const originalCreateObjectURL = URL.createObjectURL;
    const originalRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return 'blob:test-export';
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const rec = makeRecord('rec_p1', 'ds_a', 'Parity =Title');
    sendMessageMock.mockResolvedValue({ ok: true, datasetId: 'ds_a', records: [rec] });

    try {
      await act(async () => {
        root.render(
          React.createElement(DatasetsView, {
            datasets: [dsA],
            loading: false,
            loadError: null,
            onRefresh: async () => undefined,
          }),
        );
      });
      await act(async () => {
        getButton('Dataset Alpha').click();
      });
      await flushPromises();

      // Dataset preview starts collapsed by default.
      expect(getButton('Show preview').getAttribute('aria-expanded')).toBe('false');
      act(() => {
        getButton('Show preview').click();
      });

      const formatSelect = container.querySelector('.dh-export-panel select') as HTMLSelectElement;
      for (const fmt of ['json', 'csv', 'markdown', 'ai-markdown']) {
        await act(async () => {
          formatSelect.value = fmt;
          formatSelect.dispatchEvent(new Event('change', { bubbles: true }));
        });
        const previewText = container.querySelector('.dh-export-preview')?.textContent ?? '';
        expect(previewText.length).toBeGreaterThan(0);

        await act(async () => {
          getButton('Copy').click();
        });
        await flushPromises();
        const copiedText = writeText.mock.calls.at(-1)?.[0] as string;
        expect(copiedText).toBe(previewText);

        await act(async () => {
          getButton('Download').click();
        });
        const downloadedBlob = capturedBlobs.at(-1)!;
        expect(await downloadedBlob.text()).toBe(previewText);
      }

      // Toggle Excel UTF-8 BOM on CSV and verify \uFEFF prefix.
      await act(async () => {
        formatSelect.value = 'csv';
        formatSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const bomCheckbox = container.querySelector('.dh-export-panel input[type="checkbox"]') as HTMLInputElement;
      expect(bomCheckbox.checked).toBe(false);
      await act(async () => {
        bomCheckbox.click();
      });
      const bomPreview = container.querySelector('.dh-export-preview')?.textContent ?? '';
      expect(bomPreview.startsWith('\uFEFF')).toBe(true);
      await act(async () => {
        getButton('Copy').click();
      });
      await flushPromises();
      expect((writeText.mock.calls.at(-1)?.[0] as string).startsWith('\uFEFF')).toBe(true);
    } finally {
      URL.createObjectURL = originalCreateObjectURL;
      URL.revokeObjectURL = originalRevokeObjectURL;
      clickSpy.mockRestore();
    }
  });

  it('truncates only the preview display while Copy and Download keep the complete export', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const longBody = 'A'.repeat(20_000) + '_END_SENTINEL';
    const bigRec: StoredRecord = {
      ...makeRecord('rec_big', 'ds_a', 'Big Record'),
      text: longBody,
    };
    sendMessageMock.mockResolvedValue({ ok: true, datasetId: 'ds_a', records: [bigRec] });

    await act(async () => {
      root.render(
        React.createElement(DatasetsView, {
          datasets: [dsA],
          loading: false,
          loadError: null,
          onRefresh: async () => undefined,
        }),
      );
    });
    await act(async () => {
      getButton('Dataset Alpha').click();
    });
    await flushPromises();
    act(() => {
      getButton('Show preview').click();
    });

    expect(container.textContent).toContain('Copy and Download always export the complete file.');
    const preview = container.querySelector('.dh-export-preview')?.textContent ?? '';
    expect(preview.length).toBe(16_000);
    expect(preview).not.toContain('_END_SENTINEL');

    await act(async () => {
      getButton('Copy').click();
    });
    await flushPromises();
    const copied = writeText.mock.calls[0]?.[0] as string;
    expect(copied.length).toBeGreaterThan(20_000);
    expect(copied).toContain('_END_SENTINEL');
  });

  it('isolates AI instructions across dataset and record scope changes and ignores stale clipboard promises', async () => {
    let resolveCopy: (() => void) | null = null;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    sendMessageMock.mockImplementation((msg: { datasetId: string }) =>
      Promise.resolve({
        ok: true,
        datasetId: msg.datasetId,
        records: [makeRecord(`rec_${msg.datasetId}`, msg.datasetId, `Title ${msg.datasetId}`)],
      }),
    );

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
      getButton('Dataset Alpha').click();
    });
    await flushPromises();

    const formatSelect = container.querySelector('.dh-export-panel select') as HTMLSelectElement;
    await act(async () => {
      formatSelect.value = 'ai-markdown';
      formatSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const textarea = container.querySelector('.dh-export-textarea') as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'Alpha-only instruction');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Start pending clipboard copy, then switch Dataset A -> B -> A.
    act(() => {
      getButton('Copy').click();
    });
    act(() => {
      getButton('All datasets').click();
    });
    await act(async () => {
      getButton('Dataset Beta').click();
    });
    await flushPromises();
    await act(async () => {
      resolveCopy?.();
    });
    await flushPromises();

    // Stale clipboard feedback from Dataset A must NOT appear under Dataset B.
    expect(container.textContent).not.toContain('Copied to clipboard.');

    // Return to Dataset A: instructions must be cleared.
    act(() => {
      getButton('All datasets').click();
    });
    await act(async () => {
      getButton('Dataset Alpha').click();
    });
    await flushPromises();
    const selectAfter = container.querySelector('.dh-export-panel select') as HTMLSelectElement;
    await act(async () => {
      selectAfter.value = 'ai-markdown';
      selectAfter.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect((container.querySelector('.dh-export-textarea') as HTMLTextAreaElement).value).toBe('');
  });

  it('shows localized error on clipboard rejection and renders Turkish ExportPanel labels', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });
    sendMessageMock.mockResolvedValue({
      ok: true,
      datasetId: 'ds_a',
      records: [makeRecord('rec_e1', 'ds_a', 'Note')],
    });

    await act(async () => {
      root.render(
        React.createElement(DatasetsView, {
          datasets: [dsA],
          loading: false,
          loadError: null,
          onRefresh: async () => undefined,
        }),
      );
    });
    await act(async () => {
      getButton('Dataset Alpha').click();
    });
    await flushPromises();
    await act(async () => {
      getButton('Copy').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Clipboard copy failed. Try downloading instead.');

    await act(async () => {
      await initI18n('tr');
    });
    await flushPromises();
    expect(container.textContent).toContain('Dışa aktar');
    expect(container.textContent).toContain('CSV (güvenli)');
    expect(container.textContent).toContain('AI uyumlu Markdown');
  });

  it('disables Copy and Download and shows localized error when CSV generation detects a corrupted record', async () => {
    const listDs: Dataset = {
      id: 'ds_corrupt',
      schemaVersion: 1,
      name: 'Corrupt List',
      normalizedKey: 'list:corrupt list',
      kind: 'list',
      columns: [
        { id: 'c_a', name: 'A', extractionType: 'visible-text', dataType: 'text' },
        { id: 'c_b', name: 'B', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
      ],
      recordCount: 1,
      createdAt: '2026-12-29T00:00:00.000Z',
      updatedAt: '2026-12-29T00:00:00.000Z',
    };
    const corruptRec: StoredRecord = {
      id: 'rec_corrupt',
      schemaVersion: 1,
      recordKind: 'list',
      datasetId: 'ds_corrupt',
      runId: 'run_c',
      operationId: 'lrow:op_c:0',
      batchOperationId: 'op_c',
      rowIndex: 0,
      payloadHash: 'hash_c',
      mode: 'list',
      title: 'Row',
      // Missing c_b column entry — must NOT fabricate missing value.
      values: [{ fieldId: 'c_a', value: 'Only A', status: 'ok', rawValue: null, warnings: [] }],
      warnings: [],
      provenance: {
        sanitizedUrl: 'https://example.com/corrupt',
        capturedAt: '2026-12-29T00:00:00.000Z',
        savedAt: '2026-12-29T00:00:00.000Z',
      },
    };
    sendMessageMock.mockResolvedValue({ ok: true, datasetId: 'ds_corrupt', records: [corruptRec] });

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
    await act(async () => {
      getButton('Corrupt List').click();
    });
    await flushPromises();

    const formatSelect = container.querySelector('.dh-export-panel select') as HTMLSelectElement;
    await act(async () => {
      formatSelect.value = 'csv';
      formatSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.textContent).toContain('stored record does not match the dataset schema');
    expect(getButton('Copy').disabled).toBe(true);
    expect(getButton('Download').disabled).toBe(true);
  });

  it('does not resurrect completed feedback across dataset -> record -> dataset or record A -> B -> A', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const rec1 = makeRecord('rec_fb_1', 'ds_b', 'First Feedback Record');
    const rec2 = makeRecord('rec_fb_2', 'ds_b', 'Second Feedback Record');
    sendMessageMock.mockResolvedValue({ ok: true, datasetId: 'ds_b', records: [rec1, rec2] });

    await act(async () => {
      root.render(
        React.createElement(DatasetsView, {
          datasets: [dsB],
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

    // Copy at dataset scope -> shows feedback.
    await act(async () => {
      getButton('Copy').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Copied to clipboard.');

    // Enter record 1 -> hidden; return to dataset -> MUST NOT resurrect old feedback.
    act(() => {
      getButton('First Feedback Record').click();
    });
    expect(container.textContent).not.toContain('Copied to clipboard.');
    act(() => {
      getButton('Records').click();
    });
    expect(container.textContent).not.toContain('Copied to clipboard.');

    // Copy at record 1 -> enter dataset -> enter record 2 -> back to record 1 -> MUST NOT resurrect.
    act(() => {
      getButton('First Feedback Record').click();
    });
    await act(async () => {
      getButton('Copy').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Copied to clipboard.');
    act(() => {
      getButton('Records').click();
    });
    act(() => {
      getButton('Second Feedback Record').click();
    });
    expect(container.textContent).not.toContain('Copied to clipboard.');
    act(() => {
      getButton('Records').click();
    });
    act(() => {
      getButton('First Feedback Record').click();
    });
    expect(container.textContent).not.toContain('Copied to clipboard.');
  });

  it('isolates AI instructions across dataset <-> record transitions', async () => {
    const rec1 = makeRecord('rec_iso_1', 'ds_a', 'Isolated Record');
    sendMessageMock.mockResolvedValue({ ok: true, datasetId: 'ds_a', records: [rec1] });

    await act(async () => {
      root.render(
        React.createElement(DatasetsView, {
          datasets: [dsA],
          loading: false,
          loadError: null,
          onRefresh: async () => undefined,
        }),
      );
    });
    await act(async () => {
      getButton('Dataset Alpha').click();
    });
    await flushPromises();

    const formatSelect = container.querySelector('.dh-export-panel select') as HTMLSelectElement;
    await act(async () => {
      formatSelect.value = 'ai-markdown';
      formatSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const setInstructions = async (text: string) => {
      const ta = container.querySelector('.dh-export-textarea') as HTMLTextAreaElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, text);
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };

    await setInstructions('Dataset-level instruction');
    act(() => {
      getButton('Isolated Record').click();
    });
    expect((container.querySelector('.dh-export-textarea') as HTMLTextAreaElement).value).toBe('');
    await setInstructions('Record-level instruction');
    act(() => {
      getButton('Records').click();
    });
    expect((container.querySelector('.dh-export-textarea') as HTMLTextAreaElement).value).toBe('');
  });

  it('prevents overlapping clipboard writes across format, instruction, dataset changes, and unmount/remount', async () => {
    let resolveWrite: (() => void) | null = null;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    sendMessageMock.mockImplementation((msg: { datasetId: string }) =>
      Promise.resolve({
        ok: true,
        datasetId: msg.datasetId,
        records: [makeRecord(`rec_${msg.datasetId}`, msg.datasetId, `Title ${msg.datasetId}`)],
      }),
    );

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
      getButton('Dataset Alpha').click();
    });
    await flushPromises();

    // Start clipboard write #1 under JSON.
    act(() => {
      getButton('Copy').click();
    });
    expect(writeText).toHaveBeenCalledTimes(1);

    // Switch format -> navigation works, Copy stays disabled until write #1 settles.
    const formatSelect = container.querySelector('.dh-export-panel select') as HTMLSelectElement;
    await act(async () => {
      formatSelect.value = 'ai-markdown';
      formatSelect.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(getButton('Copying...').disabled).toBe(true);

    // Edit AI instructions -> Copy stays disabled.
    const ta = container.querySelector('.dh-export-textarea') as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'Changed');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(getButton('Copying...').disabled).toBe(true);

    // Navigate back (unmounts ExportPanel) and open Dataset B (remounts ExportPanel).
    act(() => {
      getButton('All datasets').click();
    });
    await act(async () => {
      getButton('Dataset Beta').click();
    });
    await flushPromises();
    expect(getButton('Copying...').disabled).toBe(true);
    expect(writeText).toHaveBeenCalledTimes(1);

    // Resolve write #1 -> lock releases without showing stale feedback under Dataset B.
    await act(async () => {
      resolveWrite?.();
    });
    await flushPromises();
    expect(container.textContent).not.toContain('Copied to clipboard.');
    expect(getButton('Copy').disabled).toBe(false);
  });

  it('disables export controls and displays empty notice when a dataset has zero records', async () => {
    const emptyDs: Dataset = { ...dsA, id: 'ds_empty', name: 'Empty Set', normalizedKey: 'text:empty set', recordCount: 0 };
    sendMessageMock.mockResolvedValue({ ok: true, datasetId: 'ds_empty', records: [] });

    await act(async () => {
      root.render(
        React.createElement(DatasetsView, {
          datasets: [emptyDs],
          loading: false,
          loadError: null,
          onRefresh: async () => undefined,
        }),
      );
    });
    await act(async () => {
      getButton('Empty Set').click();
    });
    await flushPromises();

    expect(container.textContent).toContain('No records available to export.');
    expect(getButton('Copy').disabled).toBe(true);
    expect(getButton('Download').disabled).toBe(true);
    expect(getButton('Show preview').disabled).toBe(true);
  });
});
