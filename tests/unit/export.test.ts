import { describe, expect, it } from 'vitest';
import {
  buildSafeExportFilename,
  formatExportJson,
  formatExportMarkdown,
} from '../../src/core/export/formatters';
import type { Dataset, StoredRecord } from '../../src/core/contracts/storage';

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

const record: StoredRecord = {
  id: 'rec_1',
  schemaVersion: 1,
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
});
