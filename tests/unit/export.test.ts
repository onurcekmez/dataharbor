import { describe, expect, it } from 'vitest';
import {
  buildSafeExportFilename,
  formatExportJson,
  formatExportMarkdown,
} from '../../src/core/export/formatters';
import type {
  Dataset,
  FieldsDataset,
  ListDataset,
  StoredFieldsRecord,
  StoredListRecord,
  StoredRecord,
  StoredTextRecord,
} from '../../src/core/contracts/storage';

const dataset: Dataset = {
  id: 'ds_1',
  schemaVersion: 1,
  name: 'Türkçe Notlar',
  normalizedKey: 'text:türkçe notlar',
  kind: 'text',
  recordCount: 1,
  createdAt: '2026-12-26T15:00:00.000Z',
  updatedAt: '2026-12-26T15:05:00.000Z',
};

const record: StoredTextRecord = {
  id: 'rec_1',
  schemaVersion: 1,
  recordKind: 'text',
  datasetId: 'ds_1',
  runId: 'run_internal_secret',
  operationId: 'op_internal_secret',
  payloadHash: 'hash_internal_secret',
  mode: 'page',
  strategy: 'readability',
  title: 'İstanbul <script>alert(1)</script>',
  text: 'Satır 1: güneş\n\n```js\nconsole.log("hi");\n```',
  isEdited: true,
  warnings: [],
  provenance: {
    sanitizedUrl: 'https://example.com/page',
    capturedAt: '2026-12-26T15:00:00.000Z',
    savedAt: '2026-12-26T15:05:00.000Z',
  },
};

const fieldsDataset: FieldsDataset = {
  id: 'ds_fields_1',
  schemaVersion: 2,
  name: 'Ürünler <img src=x>',
  normalizedKey: 'fields:ürünler <img src=x>',
  kind: 'fields',
  columns: [
    { id: 'c_title', name: 'Title ## Inject', extractionType: 'visible-text', dataType: 'text' },
    { id: 'c_price', name: 'Price', extractionType: 'visible-text', dataType: 'number', numberLocale: 'tr' },
    { id: 'c_link', name: 'Link', extractionType: 'link-url', dataType: 'url' },
  ],
  recordCount: 1,
  createdAt: '2026-12-27T14:00:00.000Z',
  updatedAt: '2026-12-27T14:05:00.000Z',
};

const fieldsRecord: StoredFieldsRecord = {
  id: 'rec_fields_1',
  schemaVersion: 2,
  recordKind: 'fields',
  datasetId: 'ds_fields_1',
  runId: 'run_fields_internal',
  operationId: 'fop_fields_internal',
  payloadHash: 'hash_fields_internal',
  mode: 'fields',
  title: 'Desk Lamp [x](javascript:alert(1))',
  values: [
    { fieldId: 'c_title', value: '### Literal\n```md\ntext\n```', status: 'ok', rawValue: null, warnings: [] },
    { fieldId: 'c_price', value: null, status: 'invalid-number', rawValue: '1.250 TL', warnings: ['invalid-number'] },
    { fieldId: 'c_link', value: null, status: 'missing', rawValue: null, warnings: ['missing-match'] },
  ],
  warnings: [],
  provenance: {
    sanitizedUrl: 'https://example.com/lamp',
    capturedAt: '2026-12-27T14:00:00.000Z',
    savedAt: '2026-12-27T14:05:00.000Z',
  },
};

describe('export formatters', () => {
  it('exports versioned JSON without internal operation metadata or originalText', () => {
    const raw = formatExportJson(dataset, [record], 'dataset', '2026-12-26T16:00:00.000Z');
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.scope).toBe('dataset');
    expect(raw).toContain('İstanbul <script>alert(1)</script>');
    expect(raw).toContain('https://example.com/page');
    expect(raw).not.toContain('op_internal_secret');
    expect(raw).not.toContain('run_internal_secret');
    expect(raw).not.toContain('hash_internal_secret');
    expect(raw).not.toContain('originalText');
  });

  it('exports readable Markdown with safe dynamic fencing and provenance', () => {
    const md = formatExportMarkdown(dataset, [record], 'record', '2026-12-26T16:00:00.000Z');

    expect(md).toContain('# Türkçe Notlar');
    expect(md).toContain('- Schema version: 1');
    expect(md).toContain('- Export scope: record');
    expect(md).toContain('- Source: `https://example.com/page`');
    expect(md).toContain('- Edited: yes');
    // Text contains triple backticks, so outer fence must use at least 4 backticks.
    expect(md).toContain('````text');
    expect(md).toContain('Satır 1: güneş');
    expect(md).not.toContain('op_internal_secret');
  });

  it('builds safe export filenames preserving basic Turkish letters', () => {
    expect(buildSafeExportFilename('Türkçe Notlar!', 'md')).toBe('dataharbor-türkçe-notlar.md');
    expect(buildSafeExportFilename('   ', 'json')).toBe('dataharbor-dataset.json');
  });

  it('escapes adversarial HTML/Markdown metadata and validates timestamps', () => {
    const adversarialDataset: Dataset = {
      ...dataset,
      name: 'Notes <script>alert(1)</script> [link](javascript:alert(1))',
    };
    const adversarialRecord: StoredRecord = {
      ...record,
      title: '## Fake Heading ![img](x) <b>bold</b>',
      provenance: {
        sanitizedUrl: 'https://example.com/safe',
        capturedAt: 'not-a-real-date',
        savedAt: '2026-12-26T15:05:00.000Z',
      },
    };

    const md = formatExportMarkdown(adversarialDataset, [adversarialRecord], 'record', 'bad-ts');
    expect(md).not.toContain('<script>');
    expect(md).toContain('\\<script\\>alert\\(1\\)\\</script\\>');
    expect(md).toContain('\\[link\\]\\(javascript:alert\\(1\\)\\)');
    expect(md).toContain('\\#\\# Fake Heading \\!\\[img\\]\\(x\\)');
    expect(md).toContain('- Exported at: invalid-date');
    expect(md).toContain('- Captured at: invalid-date');
    expect(md).toContain('- Source: `https://example.com/safe`');

    // JSON keeps exact unescaped values for data fidelity.
    const jsonParsed = JSON.parse(formatExportJson(adversarialDataset, [adversarialRecord], 'record'));
    expect(jsonParsed.dataset.name).toBe('Notes <script>alert(1)</script> [link](javascript:alert(1))');
    expect(jsonParsed.records[0].title).toBe('## Fake Heading ![img](x) <b>bold</b>');
  });

  it('rejects exporting records that belong to a different dataset', () => {
    const foreignRecord: StoredRecord = { ...record, datasetId: 'ds_other' };
    expect(() => formatExportJson(dataset, [foreignRecord], 'dataset')).toThrow(
      'dataset-record-mismatch',
    );
    expect(() => formatExportMarkdown(dataset, [foreignRecord], 'dataset')).toThrow(
      'dataset-record-mismatch',
    );
  });

  it('exports structured fields JSON (schemaVersion 2) and safe Markdown without internal metadata', () => {
    const rawJson = formatExportJson(fieldsDataset, [fieldsRecord], 'dataset', '2026-12-27T15:00:00.000Z');
    const parsed = JSON.parse(rawJson) as {
      schemaVersion: number;
      dataset: { kind: string; columns: Array<{ id: string }> };
      records: Array<{ values: Array<{ value: unknown; rawValue: string | null; status: string }> }>;
    };

    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.dataset.kind).toBe('fields');
    expect(parsed.dataset.columns.map((c) => c.id)).toEqual(['c_title', 'c_price', 'c_link']);
    expect(parsed.records[0]?.values[1]).toMatchObject({
      value: null,
      status: 'invalid-number',
      rawValue: '1.250 TL',
    });
    expect(rawJson).not.toContain('fop_fields_internal');
    expect(rawJson).not.toContain('run_fields_internal');
    expect(rawJson).not.toContain('hash_fields_internal');

    const md = formatExportMarkdown(fieldsDataset, [fieldsRecord], 'record', '2026-12-27T15:00:00.000Z');
    expect(md).toContain('- Schema version: 2');
    expect(md).toContain('- Dataset kind: fields');
    expect(md).not.toContain('<img src=x>');
    expect(md).toContain('\\<img src\\=x\\>'.replace('\\=', '='));
    expect(md).toContain('Title \\#\\# Inject');
    expect(md).toContain('````text');
    expect(md).toContain('- Value: null');
    expect(md).toContain('1.250 TL');
    expect(md).not.toContain('fop_fields_internal');

    // Reject cross-kind export mismatches.
    const mismatched = { ...record, datasetId: fieldsDataset.id };
    expect(() => formatExportJson(fieldsDataset, [mismatched], 'dataset')).toThrow(
      'dataset-record-kind-mismatch',
    );
  });

  it('formats List v1 JSON and Markdown exports with row order, safe fencing, and no internal metadata', () => {
    const listDataset: ListDataset = {
      id: 'ds_list',
      schemaVersion: 1,
      name: 'Jobs List',
      normalizedKey: 'list:jobs list',
      kind: 'list',
      columns: [
        { id: 'c_role', name: 'Role', extractionType: 'visible-text', dataType: 'text' },
        { id: 'c_pay', name: 'Pay', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
      ],
      recordCount: 2,
      createdAt: '2026-12-28T15:00:00.000Z',
      updatedAt: '2026-12-28T15:01:00.000Z',
    };
    const listRecords: StoredListRecord[] = [
      {
        id: 'rec_l1',
        schemaVersion: 1,
        recordKind: 'list',
        datasetId: 'ds_list',
        runId: 'run_list_secret',
        operationId: 'lrow:lop_secret:0',
        batchOperationId: 'lop_secret',
        rowIndex: 0,
        payloadHash: 'hash_list_secret',
        mode: 'list',
        title: 'Jobs Page',
        values: [
          { fieldId: 'c_role', value: '```md\nEngineer', status: 'ok', rawValue: null, warnings: [] },
          { fieldId: 'c_pay', value: null, status: 'invalid-number', rawValue: '$120k', warnings: ['invalid-number'] },
        ],
        warnings: [],
        provenance: {
          sanitizedUrl: 'https://example.com/jobs',
          capturedAt: '2026-12-28T15:00:00.000Z',
          savedAt: '2026-12-28T15:01:00.000Z',
        },
      },
      {
        id: 'rec_l2',
        schemaVersion: 1,
        recordKind: 'list',
        datasetId: 'ds_list',
        runId: 'run_list_secret',
        operationId: 'lrow:lop_secret:2',
        batchOperationId: 'lop_secret',
        rowIndex: 2,
        payloadHash: 'hash_list_secret',
        mode: 'list',
        title: 'Jobs Page',
        values: [
          { fieldId: 'c_role', value: 'Analyst', status: 'ok', rawValue: null, warnings: [] },
          { fieldId: 'c_pay', value: 95000, status: 'ok', rawValue: null, warnings: [] },
        ],
        warnings: [],
        provenance: {
          sanitizedUrl: 'https://example.com/jobs',
          capturedAt: '2026-12-28T15:00:00.000Z',
          savedAt: '2026-12-28T15:01:00.000Z',
        },
      },
    ];

    const rawJson = formatExportJson(listDataset, listRecords, 'dataset', '2026-12-28T15:05:00.000Z');
    const parsed = JSON.parse(rawJson);
    expect(parsed.schemaVersion).toBe(1);
    expect(parsed.dataset.kind).toBe('list');
    expect(parsed.records.map((r: { rowIndex: number }) => r.rowIndex)).toEqual([0, 2]);
    expect(parsed.records[0].values[1]).toMatchObject({ value: null, status: 'invalid-number', rawValue: '$120k' });
    expect(rawJson).not.toContain('lop_secret');
    expect(rawJson).not.toContain('batchOperationId');
    expect(rawJson).not.toContain('run_list_secret');
    expect(rawJson).not.toContain('hash_list_secret');

    const md = formatExportMarkdown(listDataset, listRecords, 'dataset', '2026-12-28T15:05:00.000Z');
    expect(md).toContain('- Dataset kind: list');
    expect(md).toContain('- Schema version: 1');
    expect(md).toContain('## Row 1 — Jobs Page');
    expect(md).toContain('## Row 3 — Jobs Page');
    expect(md).toContain('````text');
    expect(md).toContain('$120k');
    expect(md).not.toContain('lop_secret');

    // Single-record scope export works cleanly.
    const single = JSON.parse(formatExportJson(listDataset, [listRecords[1]!], 'record', '2026-12-28T15:05:00.000Z'));
    expect(single.scope).toBe('record');
    expect(single.records.length).toBe(1);
    expect(single.records[0].rowIndex).toBe(2);
  });
});
