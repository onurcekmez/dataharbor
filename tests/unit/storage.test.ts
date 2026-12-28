import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataHarborDB } from '../../src/storage/db';
import {
  listDatasets,
  listRecordsByDataset,
  saveFieldsRecord,
  saveListBatch,
  saveTextRecord,
} from '../../src/storage/repository';
import {
  LIST_ENTITY_SCHEMA_VERSION,
  MAX_STORED_TEXT_CHARS,
  computeSavePayloadHash,
  deriveListRowOperationId,
  normalizeDatasetName,
  type SaveFieldsRecordInput,
  type SaveListBatchInput,
  type SaveTextRecordInput,
  type StoredListRecord,
} from '../../src/core/contracts/storage';
import { MAX_FIELD_VALUE_CHARS } from '../../src/core/extraction/fieldExtraction';

let db: DataHarborDB;
let dbCounter = 0;

beforeEach(() => {
  dbCounter += 1;
  db = new DataHarborDB(`dataharbor-test-${dbCounter}-${Date.now()}`);
});

afterEach(async () => {
  db.close();
  await db.delete();
});

function makeInput(overrides: Partial<SaveTextRecordInput> = {}): SaveTextRecordInput {
  return {
    operationId: 'op_test_1',
    target: { kind: 'new', name: 'Research Notes' },
    mode: 'page',
    strategy: 'readability',
    title: 'Sample Article',
    text: 'Approved visible text.',
    isEdited: false,
    warnings: [],
    sanitizedUrl: 'https://user:pass@example.com/articles/1?token=secret#top',
    capturedAt: '2026-12-26T15:00:00.000Z',
    ...overrides,
  };
}

describe('Dexie storage repository', () => {
  it('saves atomically, sanitizes provenance URLs, and never persists originalText', async () => {
    const raw = {
      ...makeInput({ isEdited: true, text: 'Edited final text.' }),
      originalText: 'Removed private original text.',
    };
    const res = await saveTextRecord(raw, db);
    expect(res.ok).toBe(true);
    expect(res.status).toBe('saved');
    expect(res.alreadySaved).toBe(false);
    expect(res.dataset?.recordCount).toBe(1);
    expect(res.record?.provenance.sanitizedUrl).toBe('https://example.com/articles/1');

    const stored = await db.records.toArray();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.recordKind).toBe('text');
    if (stored[0]?.recordKind === 'text') {
      expect(stored[0].text).toBe('Edited final text.');
      expect(stored[0].isEdited).toBe(true);
    }
    expect('originalText' in (stored[0] as Record<string, unknown>)).toBe(false);
    expect(JSON.stringify(stored[0])).not.toContain('token=secret');
    expect(JSON.stringify(stored[0])).not.toContain('user:pass');
    expect(JSON.stringify(stored[0])).not.toContain('Removed private original text.');
  });

  it('rejects empty, whitespace-only, oversized text, and invalid dataset names', async () => {
    expect((await saveTextRecord(makeInput({ text: '   \n\t  ' }), db)).status).toBe('validation-error');
    expect(
      (await saveTextRecord(makeInput({ text: 'x'.repeat(MAX_STORED_TEXT_CHARS + 1) }), db)).status,
    ).toBe('validation-error');
    expect(
      (await saveTextRecord(makeInput({ target: { kind: 'new', name: '   ' } }), db)).status,
    ).toBe('validation-error');
    expect(await listDatasets(db)).toHaveLength(0);
  });

  it('is idempotent for identical operationId and payload, and conflicts on different payload', async () => {
    const first = await saveTextRecord(makeInput({ operationId: 'op_same' }), db);
    expect(first.ok).toBe(true);

    const retry = await saveTextRecord(makeInput({ operationId: 'op_same' }), db);
    expect(retry.ok).toBe(true);
    expect(retry.alreadySaved).toBe(true);
    expect(retry.record?.id).toBe(first.record?.id);
    expect((await listDatasets(db))[0]?.recordCount).toBe(1);

    const mismatch = await saveTextRecord(
      makeInput({ operationId: 'op_same', text: 'Different tampered text.' }),
      db,
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.status).toBe('conflict');
    expect(await db.records.count()).toBe(1);
  });

  it('keeps distinct selections from the same URL as separate records', async () => {
    const first = await saveTextRecord(
      makeInput({ operationId: 'op_sel_1', mode: 'selection', strategy: 'selection', text: 'Selection A' }),
      db,
    );
    expect(first.ok).toBe(true);

    const second = await saveTextRecord(
      makeInput({
        operationId: 'op_sel_2',
        target: { kind: 'existing', datasetId: first.dataset!.id },
        mode: 'selection',
        strategy: 'selection',
        text: 'Selection B',
      }),
      db,
    );
    expect(second.ok).toBe(true);

    const records = await listRecordsByDataset(first.dataset!.id, db);
    expect(records).toHaveLength(2);
    expect((await listDatasets(db))[0]?.recordCount).toBe(2);
  });

  it('normalizes dataset names with trim + NFC and prevents concurrent duplicate datasets', async () => {
    expect(normalizeDatasetName('  Cafe\u0301   Notes ')).toBe('Café Notes');

    const [a, b] = await Promise.all([
      saveTextRecord(makeInput({ operationId: 'op_c1', target: { kind: 'new', name: 'Cafe\u0301 Notes' } }), db),
      saveTextRecord(makeInput({ operationId: 'op_c2', target: { kind: 'new', name: '  café   notes ' } }), db),
    ]);

    const successes = [a, b].filter((r) => r.ok && r.status === 'saved');
    const conflicts = [a, b].filter((r) => !r.ok && (r.status === 'name-conflict' || r.status === 'conflict'));
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(1);
    expect(await listDatasets(db)).toHaveLength(1);
  });

  it('rolls back dataset and run atomically if record insert fails', async () => {
    const spy = vi.spyOn(db.records, 'add').mockRejectedValueOnce(new Error('disk-full'));
    const res = await saveTextRecord(makeInput({ operationId: 'op_fail' }), db);
    spy.mockRestore();

    expect(res.ok).toBe(false);
    expect(res.status).toBe('storage-error');
    expect(await db.datasets.count()).toBe(0);
    expect(await db.runs.count()).toBe(0);
    expect(await db.records.count()).toBe(0);
  });
});

function makeFieldsInput(overrides: Partial<SaveFieldsRecordInput> = {}): SaveFieldsRecordInput {
  return {
    operationId: 'fop_test_1',
    target: { kind: 'new', name: 'Job Listings' },
    title: 'Senior Engineer',
    columns: [
      { id: 'col-title', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
      {
        id: 'col-salary',
        name: 'Salary',
        extractionType: 'visible-text',
        dataType: 'number',
        numberLocale: 'en',
      },
      { id: 'col-url', name: 'Apply URL', extractionType: 'link-url', dataType: 'url' },
    ],
    values: [
      { fieldId: 'col-title', value: 'Senior Frontend Engineer', status: 'ok', rawValue: null, warnings: [] },
      { fieldId: 'col-salary', value: 125000.5, status: 'ok', rawValue: null, warnings: [] },
      { fieldId: 'col-url', value: null, status: 'missing', rawValue: null, warnings: ['missing-match'] },
    ],
    warnings: [],
    sanitizedUrl: 'https://user:pass@example.com/jobs/1?token=secret#apply',
    capturedAt: '2026-12-27T14:00:00.000Z',
    ...overrides,
  };
}

describe('Dexie v1 -> v2 migration and structured persistence', () => {
  it('migrates legacy v1 text records non-destructively and preserves idempotency hash', async () => {
    const migName = `dataharbor-mig-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const legacyInput = makeInput({ operationId: 'op_legacy_1', text: 'Legacy v1 body.' });
    const legacyHash = await computeSavePayloadHash(legacyInput);

    // Seed an authentic schema v1 database without `recordKind`.
    const v1Db = new Dexie(migName);
    v1Db.version(1).stores({
      datasets: 'id, &normalizedKey, name, updatedAt',
      runs: 'id, datasetId, &operationId, createdAt',
      records: 'id, datasetId, runId, &operationId, [datasetId+savedAt]',
    });
    await v1Db.open();
    await v1Db.table('datasets').add({
      id: 'ds_legacy',
      schemaVersion: 1,
      name: 'Research Notes',
      normalizedKey: 'text:research notes',
      kind: 'text',
      recordCount: 1,
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T10:00:00.000Z',
    });
    await v1Db.table('runs').add({
      id: 'run_legacy',
      schemaVersion: 1,
      datasetId: 'ds_legacy',
      operationId: 'op_legacy_1',
      payloadHash: legacyHash,
      mode: 'page',
      status: 'completed',
      recordCount: 1,
      createdAt: '2026-12-26T10:00:00.000Z',
    });
    await v1Db.table('records').add({
      id: 'rec_legacy',
      schemaVersion: 1,
      datasetId: 'ds_legacy',
      runId: 'run_legacy',
      operationId: 'op_legacy_1',
      payloadHash: legacyHash,
      mode: 'page',
      strategy: 'readability',
      title: 'Sample Article',
      text: 'Legacy v1 body.',
      isEdited: false,
      warnings: [],
      provenance: {
        sanitizedUrl: 'https://example.com/articles/1',
        capturedAt: '2026-12-26T15:00:00.000Z',
        savedAt: '2026-12-26T10:00:00.000Z',
      },
    });
    v1Db.close();

    // Reopen using v2 DataHarborDB to trigger in-place upgrade.
    const v2Db = new DataHarborDB(migName);
    try {
      const datasets = await listDatasets(v2Db);
      expect(datasets).toHaveLength(1);
      expect(datasets[0]).toMatchObject({
        id: 'ds_legacy',
        kind: 'text',
        recordCount: 1,
        createdAt: '2026-12-26T10:00:00.000Z',
      });

      const records = await listRecordsByDataset('ds_legacy', v2Db);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        id: 'rec_legacy',
        recordKind: 'text',
        operationId: 'op_legacy_1',
        payloadHash: legacyHash,
        text: 'Legacy v1 body.',
      });

      // Retry of the legacy v1 save operation must remain idempotent.
      const retry = await saveTextRecord(legacyInput, v2Db);
      expect(retry.ok).toBe(true);
      expect(retry.alreadySaved).toBe(true);
      expect(retry.record?.id).toBe('rec_legacy');
      expect((await listDatasets(v2Db))[0]?.recordCount).toBe(1);
    } finally {
      v2Db.close();
      await v2Db.delete();
    }
  });

  it('saves structured records atomically, strips sensitive URL parts, and rejects selectors/cross-kind/incompatible schemas', async () => {
    const raw = {
      ...makeFieldsInput(),
      selector: '#secret-selector',
      selectionRefId: 'ref_ephemeral',
      pageUrl: 'https://example.com/jobs/1?token=raw',
    };
    const first = await saveFieldsRecord(raw, db);
    expect(first.ok).toBe(true);
    expect(first.dataset?.kind).toBe('fields');
    expect(first.record?.recordKind).toBe('fields');
    expect(first.record?.provenance.sanitizedUrl).toBe('https://example.com/jobs/1');
    const serialized = JSON.stringify(first.record);
    expect(serialized).not.toContain('secret-selector');
    expect(serialized).not.toContain('ref_ephemeral');
    expect(serialized).not.toContain('token=secret');
    expect(serialized).not.toContain('token=raw');

    // Append compatible record succeeds.
    const second = await saveFieldsRecord(
      makeFieldsInput({
        operationId: 'fop_test_2',
        target: { kind: 'existing', datasetId: first.dataset!.id },
        values: [
          { fieldId: 'col-title', value: 'Staff Engineer', status: 'ok', rawValue: null, warnings: [] },
          { fieldId: 'col-salary', value: null, status: 'invalid-number', rawValue: '$150,000', warnings: ['invalid-number'] },
          { fieldId: 'col-url', value: 'https://example.com/apply', status: 'ok', rawValue: null, warnings: [] },
        ],
      }),
      db,
    );
    expect(second.ok).toBe(true);
    expect(second.dataset?.recordCount).toBe(2);

    // Incompatible schema (reordered / renamed / changed locale) rejected without mutation.
    const reorderedCols = [
      makeFieldsInput().columns[1]!,
      makeFieldsInput().columns[0]!,
      makeFieldsInput().columns[2]!,
    ];
    const reorderedRes = await saveFieldsRecord(
      makeFieldsInput({
        operationId: 'fop_incompat_order',
        target: { kind: 'existing', datasetId: first.dataset!.id },
        columns: reorderedCols,
        values: [
          makeFieldsInput().values[1]!,
          makeFieldsInput().values[0]!,
          makeFieldsInput().values[2]!,
        ],
      }),
      db,
    );
    expect(reorderedRes).toMatchObject({ ok: false, status: 'schema-mismatch' });

    const localeMismatchCols = makeFieldsInput().columns.map((c) =>
      c.id === 'col-salary' ? { ...c, numberLocale: 'tr' as const } : c,
    );
    const localeRes = await saveFieldsRecord(
      makeFieldsInput({
        operationId: 'fop_incompat_locale',
        target: { kind: 'existing', datasetId: first.dataset!.id },
        columns: localeMismatchCols,
      }),
      db,
    );
    expect(localeRes).toMatchObject({ ok: false, status: 'schema-mismatch' });

    // Cross-kind saves rejected in both directions.
    const textDs = await saveTextRecord(makeInput({ operationId: 'op_text_only' }), db);
    expect(textDs.ok).toBe(true);
    expect(
      (await saveFieldsRecord(makeFieldsInput({ operationId: 'fop_cross', target: { kind: 'existing', datasetId: textDs.dataset!.id } }), db)).status,
    ).toBe('schema-mismatch');
    expect(
      (await saveTextRecord(makeInput({ operationId: 'op_cross', target: { kind: 'existing', datasetId: first.dataset!.id } }), db)).status,
    ).toBe('schema-mismatch');
  });

  it('validates boundaries, rejects empty records, rolls back atomically, and enforces cross-kind operationId conflicts', async () => {
    // All-null / meaningless record rejected.
    expect(
      (
        await saveFieldsRecord(
          makeFieldsInput({
            operationId: 'fop_empty',
            values: [
              { fieldId: 'col-title', value: null, status: 'missing', rawValue: null, warnings: [] },
              { fieldId: 'col-salary', value: null, status: 'missing', rawValue: null, warnings: [] },
              { fieldId: 'col-url', value: null, status: 'missing', rawValue: null, warnings: [] },
            ],
          }),
          db,
        )
      ).status,
    ).toBe('validation-error');

    // Duplicate field ID, oversized value, unsafe raw URL scheme rejected.
    const dupCols = [makeFieldsInput().columns[0]!, makeFieldsInput().columns[0]!];
    expect((await saveFieldsRecord(makeFieldsInput({ operationId: 'fop_dup', columns: dupCols, values: [makeFieldsInput().values[0]!, makeFieldsInput().values[0]!] }), db)).status).toBe('validation-error');
    expect(
      (
        await saveFieldsRecord(
          makeFieldsInput({
            operationId: 'fop_huge',
            values: [
              { fieldId: 'col-title', value: 'x'.repeat(MAX_FIELD_VALUE_CHARS + 1), status: 'ok', rawValue: null, warnings: [] },
              makeFieldsInput().values[1]!,
              makeFieldsInput().values[2]!,
            ],
          }),
          db,
        )
      ).status,
    ).toBe('validation-error');
    expect(
      (
        await saveFieldsRecord(
          makeFieldsInput({
            operationId: 'fop_unsafe_raw',
            values: [
              makeFieldsInput().values[0]!,
              makeFieldsInput().values[1]!,
              { fieldId: 'col-url', value: null, status: 'invalid-url', rawValue: 'javascript:alert(1)', warnings: [] },
            ],
          }),
          db,
        )
      ).status,
    ).toBe('validation-error');

    // Atomic rollback when record insert fails.
    const spy = vi.spyOn(db.records, 'add').mockRejectedValueOnce(new Error('disk-full'));
    const failed = await saveFieldsRecord(makeFieldsInput({ operationId: 'fop_rollback' }), db);
    spy.mockRestore();
    expect(failed.status).toBe('storage-error');
    expect(await db.datasets.count()).toBe(0);
    expect(await db.runs.count()).toBe(0);
    expect(await db.records.count()).toBe(0);

    // Concurrent new structured dataset creation prevents duplicates.
    const [c1, c2] = await Promise.all([
      saveFieldsRecord(makeFieldsInput({ operationId: 'fop_c1', target: { kind: 'new', name: 'Cafe\u0301 Jobs' } }), db),
      saveFieldsRecord(makeFieldsInput({ operationId: 'fop_c2', target: { kind: 'new', name: '  café jobs  ' } }), db),
    ]);
    expect([c1, c2].filter((r) => r.ok && r.status === 'saved')).toHaveLength(1);
    expect([c1, c2].filter((r) => !r.ok && (r.status === 'name-conflict' || r.status === 'conflict'))).toHaveLength(1);

    // Idempotent retry + cross-kind operationId conflict.
    const saved = c1.ok ? c1 : c2;
    const retryOpId = saved.operationId;
    const retryInput = c1.ok
      ? makeFieldsInput({ operationId: 'fop_c1', target: { kind: 'new', name: 'Cafe\u0301 Jobs' } })
      : makeFieldsInput({ operationId: 'fop_c2', target: { kind: 'new', name: '  café jobs  ' } });
    const retry = await saveFieldsRecord(retryInput, db);
    expect(retry.ok).toBe(true);
    expect(retry.alreadySaved).toBe(true);

    const crossOp = await saveTextRecord(makeInput({ operationId: retryOpId }), db);
    expect(crossOp.ok).toBe(false);
    expect(crossOp.status).toBe('conflict');
  });

  it('enforces safe numbers, URL sanitization for link/image even with dataType text, and status/rawValue consistency', async () => {
    // Unsafe integer / out-of-range number rejected.
    expect(
      (
        await saveFieldsRecord(
          makeFieldsInput({
            operationId: 'fop_unsafe_num',
            values: [
              makeFieldsInput().values[0]!,
              { fieldId: 'col-salary', value: Number.MAX_SAFE_INTEGER + 2, status: 'ok', rawValue: null, warnings: [] },
              makeFieldsInput().values[2]!,
            ],
          }),
          db,
        )
      ).status,
    ).toBe('validation-error');

    // link-url / image-url with dataType 'text' must still enforce clean HTTP/HTTPS URLs.
    const urlAsTextCols = [
      { id: 'c_link_txt', name: 'Link', extractionType: 'link-url' as const, dataType: 'text' as const },
      { id: 'c_img_txt', name: 'Image', extractionType: 'image-url' as const, dataType: 'text' as const },
    ];
    for (const badUrl of [
      'javascript:alert(1)',
      'https://user:pass@example.com/a',
      'https://example.com/a?token=secret',
      'https://example.com/a#frag',
    ]) {
      const res = await saveFieldsRecord(
        makeFieldsInput({
          operationId: `fop_url_txt_${badUrl.slice(0, 12)}`,
          columns: urlAsTextCols,
          values: [
            { fieldId: 'c_link_txt', value: badUrl, status: 'ok', rawValue: null, warnings: [] },
            { fieldId: 'c_img_txt', value: 'https://example.com/ok.png', status: 'ok', rawValue: null, warnings: [] },
          ],
        }),
        db,
      );
      expect(res.status, badUrl).toBe('validation-error');
    }

    // Bypass attempt: spoofing status to smuggle unsafe or unsanitized URLs inside rawValue rejected.
    expect(
      (
        await saveFieldsRecord(
          makeFieldsInput({
            operationId: 'fop_bypass_raw_1',
            columns: urlAsTextCols,
            values: [
              { fieldId: 'c_link_txt', value: null, status: 'missing', rawValue: 'javascript:alert(1)', warnings: [] },
              { fieldId: 'c_img_txt', value: 'https://example.com/ok.png', status: 'ok', rawValue: null, warnings: [] },
            ],
          }),
          db,
        )
      ).status,
    ).toBe('validation-error');

    expect(
      (
        await saveFieldsRecord(
          makeFieldsInput({
            operationId: 'fop_bypass_raw_2',
            columns: urlAsTextCols,
            values: [
              { fieldId: 'c_link_txt', value: null, status: 'invalid-url', rawValue: 'https://user:pass@example.com/a?token=1#h', warnings: [] },
              { fieldId: 'c_img_txt', value: 'https://example.com/ok.png', status: 'ok', rawValue: null, warnings: [] },
            ],
          }),
          db,
        )
      ).status,
    ).toBe('validation-error');

    // Status / dataType / rawValue consistency enforced.
    expect(
      (
        await saveFieldsRecord(
          makeFieldsInput({
            operationId: 'fop_consistency_1',
            values: [
              { fieldId: 'col-title', value: null, status: 'invalid-number', rawValue: 'abc', warnings: [] },
              makeFieldsInput().values[1]!,
              makeFieldsInput().values[2]!,
            ],
          }),
          db,
        )
      ).status,
    ).toBe('validation-error');
    expect(
      (
        await saveFieldsRecord(
          makeFieldsInput({
            operationId: 'fop_consistency_2',
            values: [
              makeFieldsInput().values[0]!,
              { fieldId: 'col-salary', value: null, status: 'invalid-number', rawValue: null, warnings: [] },
              makeFieldsInput().values[2]!,
            ],
          }),
          db,
        )
      ).status,
    ).toBe('validation-error');

    // Normal visible text containing URL/query and valid invalid-number rawValue remain allowed.
    const valid = await saveFieldsRecord(
      makeFieldsInput({
        operationId: 'fop_valid_normal',
        values: [
          { fieldId: 'col-title', value: 'Docs at https://example.com?ref=home', status: 'ok', rawValue: null, warnings: [] },
          { fieldId: 'col-salary', value: null, status: 'invalid-number', rawValue: '$1,250.00', warnings: ['invalid-number'] },
          { fieldId: 'col-url', value: 'https://example.com/apply', status: 'ok', rawValue: null, warnings: [] },
        ],
      }),
      db,
    );
    expect(valid.ok).toBe(true);
    expect(valid.status).toBe('saved');
  });

  function makeListBatchInput(overrides: Partial<SaveListBatchInput> = {}): SaveListBatchInput {
    return {
      operationId: 'lop_batch_1',
      target: { kind: 'new', name: 'Job Listings' },
      title: 'Job Board',
      columns: [
        { id: 'c-title', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
        { id: 'c-salary', name: 'Salary', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
        { id: 'c-url', name: 'Link', extractionType: 'link-url', dataType: 'url' },
      ],
      rows: [
        {
          rowIndex: 0,
          values: [
            { fieldId: 'c-title', value: 'Frontend', status: 'ok', rawValue: null, warnings: [] },
            { fieldId: 'c-salary', value: 120000, status: 'ok', rawValue: null, warnings: [] },
            { fieldId: 'c-url', value: 'https://example.com/jobs/1', status: 'ok', rawValue: null, warnings: [] },
          ],
          warnings: [],
        },
        {
          // Skipped row 1 intentionally leaves gap -> preserves original rowIndex = 2.
          rowIndex: 2,
          values: [
            { fieldId: 'c-title', value: null, status: 'missing', rawValue: null, warnings: ['missing-match'] },
            { fieldId: 'c-salary', value: null, status: 'invalid-number', rawValue: '$130k', warnings: ['invalid-number'] },
            { fieldId: 'c-url', value: null, status: 'missing', rawValue: null, warnings: ['missing-match'] },
          ],
          warnings: [],
        },
        {
          rowIndex: 4,
          values: [
            { fieldId: 'c-title', value: 'Analyst', status: 'ok', rawValue: null, warnings: [] },
            { fieldId: 'c-salary', value: null, status: 'missing', rawValue: null, warnings: ['missing-match'] },
            { fieldId: 'c-url', value: 'https://example.com/jobs/4', status: 'ok', rawValue: null, warnings: [] },
          ],
          warnings: [],
        },
      ],
      confirmedCount: 5,
      skippedCount: 2,
      warnings: [],
      sanitizedUrl: 'https://example.com/jobs',
      capturedAt: '2026-12-28T15:00:00.000Z',
      ...overrides,
    };
  }

  it('saves list batches atomically preserving rowIndex gaps, invalid-number-only rows, and legacy text/fields data', async () => {
    // Seed legacy text + fields records first to prove zero side effects.
    const txt = await saveTextRecord(
      {
        operationId: 'top_legacy_1',
        target: { kind: 'new', name: 'Text Notes' },
        mode: 'page',
        strategy: 'readability',
        title: 'Legacy Text',
        text: 'Preserved text content',
        isEdited: false,
        warnings: [],
        sanitizedUrl: 'https://example.com/text',
        capturedAt: '2026-12-26T10:00:00.000Z',
      },
      db,
    );
    const fld = await saveFieldsRecord(
      makeFieldsInput({ operationId: 'fop_legacy_1', target: { kind: 'new', name: 'Detail Fields' } }),
      db,
    );
    expect(txt.ok && fld.ok).toBe(true);

    // Fields still strictly rejects invalid-number-only records (behavior unchanged).
    const invalidOnlyField = await saveFieldsRecord(
      makeFieldsInput({
        operationId: 'fop_invalid_only',
        values: [
          { fieldId: 'col-title', value: null, status: 'missing', rawValue: null, warnings: [] },
          { fieldId: 'col-salary', value: null, status: 'invalid-number', rawValue: '$130k', warnings: ['invalid-number'] },
          { fieldId: 'col-url', value: null, status: 'missing', rawValue: null, warnings: [] },
        ],
      }),
      db,
    );
    expect(invalidOnlyField.status).toBe('validation-error');

    // List batch accepts invalid-number-only row (rowIndex 2) and preserves original indices 0, 2, 4.
    const res = await saveListBatch(makeListBatchInput(), db);
    expect(res.ok).toBe(true);
    expect(res.status).toBe('saved');
    expect(res.dataset?.kind).toBe('list');
    expect(res.dataset?.schemaVersion).toBe(LIST_ENTITY_SCHEMA_VERSION);
    expect(res.dataset?.recordCount).toBe(3);
    expect(res.run?.mode).toBe('list');
    expect(res.run?.recordCount).toBe(3);
    expect(res.records?.map((r) => r.rowIndex)).toEqual([0, 2, 4]);
    expect(res.records?.[1]?.values[1]).toMatchObject({
      value: null,
      status: 'invalid-number',
      rawValue: '$130k',
    });

    // Cross-kind dataset writes rejected in all directions.
    expect(
      (
        await saveListBatch(
          makeListBatchInput({
            operationId: 'lop_cross_text',
            target: { kind: 'existing', datasetId: txt.dataset!.id },
          }),
          db,
        )
      ).status,
    ).toBe('schema-mismatch');
    expect(
      (
        await saveListBatch(
          makeListBatchInput({
            operationId: 'lop_cross_fields',
            target: { kind: 'existing', datasetId: fld.dataset!.id },
          }),
          db,
        )
      ).status,
    ).toBe('schema-mismatch');
    expect(
      (
        await saveTextRecord(
          {
            operationId: 'top_cross_list',
            target: { kind: 'existing', datasetId: res.dataset!.id },
            mode: 'page',
            strategy: 'readability',
            title: 'Bad',
            text: 'No',
            isEdited: false,
            warnings: [],
            sanitizedUrl: 'https://example.com',
            capturedAt: '2026-12-28T15:00:00.000Z',
          },
          db,
        )
      ).status,
    ).toBe('schema-mismatch');
    expect(
      (
        await saveFieldsRecord(
          makeFieldsInput({
            operationId: 'fop_cross_list',
            target: { kind: 'existing', datasetId: res.dataset!.id },
          }),
          db,
        )
      ).status,
    ).toBe('schema-mismatch');

    // Legacy text & fields datasets remain completely intact.
    expect((await listRecordsByDataset(txt.dataset!.id, db)).length).toBe(1);
    expect((await listRecordsByDataset(fld.dataset!.id, db)).length).toBe(1);
  });

  it('enforces list idempotency, inconsistent retry rejection, operationId collisions, and rollback', async () => {
    const input = makeListBatchInput({ operationId: 'lop_idem' });
    const first = await saveListBatch(input, db);
    expect(first.ok).toBe(true);

    // Identical retry -> alreadySaved: true, zero duplicates.
    const retry = await saveListBatch(input, db);
    expect(retry.ok).toBe(true);
    expect(retry.alreadySaved).toBe(true);
    expect(retry.records?.map((r) => r.rowIndex)).toEqual([0, 2, 4]);
    expect((await db.records.where('datasetId').equals(first.dataset!.id).count())).toBe(3);

    // Same operationId with different payload (changed rowIndex/skip count) -> conflict.
    const diff = await saveListBatch(makeListBatchInput({ operationId: 'lop_idem', skippedCount: 3, confirmedCount: 6 }), db);
    expect(diff.status).toBe('conflict');

    // Tamper one stored row to simulate incomplete/inconsistent persisted batch -> retry must NOT claim success.
    const recToDelete = first.records![1]!;
    await db.records.delete(recToDelete.id);
    const badRetry = await saveListBatch(input, db);
    expect(badRetry.ok).toBe(false);
    expect(badRetry.status).toBe('conflict');
    expect(badRetry.message).toBe('incomplete-or-inconsistent-batch');

    // Derived row operationId collision against records table -> conflict.
    const seedText = await saveTextRecord(
      {
        operationId: deriveListRowOperationId('lop_row_coll', 0),
        target: { kind: 'new', name: 'Collision Text' },
        mode: 'page',
        strategy: 'readability',
        title: 'Collision',
        text: 'Occupied key',
        isEdited: false,
        warnings: [],
        sanitizedUrl: 'https://example.com',
        capturedAt: '2026-12-28T15:00:00.000Z',
      },
      db,
    );
    expect(seedText.ok).toBe(true);
    const rowColl = await saveListBatch(makeListBatchInput({ operationId: 'lop_row_coll' }), db);
    expect(rowColl.ok).toBe(false);
    expect(rowColl.status).toBe('conflict');

    // Batch operationId collision against existing text record -> conflict.
    const batchColl = await saveListBatch(
      makeListBatchInput({ operationId: deriveListRowOperationId('lop_row_coll', 0) }),
      db,
    );
    expect(batchColl.ok).toBe(false);
    expect(batchColl.status).toBe('conflict');

    // Transaction rollback: failing bulkAdd leaves zero datasets/runs/records written.
    const dsBefore = await db.datasets.count();
    const runsBefore = await db.runs.count();
    const recsBefore = await db.records.count();
    const bulkSpy = vi.spyOn(db.records, 'bulkAdd').mockRejectedValueOnce(
      Object.assign(new Error('Constraint violation'), { name: 'ConstraintError' }),
    );
    const rolledBack = await saveListBatch(
      makeListBatchInput({ operationId: 'lop_rollback', target: { kind: 'new', name: 'Rollback List' } }),
      db,
    );
    bulkSpy.mockRestore();
    expect(rolledBack.ok).toBe(false);
    expect(rolledBack.status).toBe('conflict');
    expect(await db.datasets.count()).toBe(dsBefore);
    expect(await db.runs.count()).toBe(runsBefore);
    expect(await db.records.count()).toBe(recsBefore);
  });

  it('rejects ephemeral keys, bad rowIndex/counts, empty rows, and keeps concurrent/same-timestamp batches ordered', async () => {
    // Reject ephemeral fields at strict storage boundary.
    const withEphemeral = {
      ...makeListBatchInput({ operationId: 'lop_ephem' }),
      scopeSessionId: 'lscope_bad',
    };
    expect((await saveListBatch(withEphemeral, db)).status).toBe('validation-error');

    const withSelector = makeListBatchInput({ operationId: 'lop_ephem2' });
    (withSelector.columns[0] as Record<string, unknown>).selector = 'h3';
    expect((await saveListBatch(withSelector, db)).status).toBe('validation-error');

    // Reject duplicate rowIndex, unsorted rowIndex, and count mismatch.
    const dupIdx = makeListBatchInput({ operationId: 'lop_dup_idx' });
    dupIdx.rows[1]!.rowIndex = 0;
    expect((await saveListBatch(dupIdx, db)).status).toBe('validation-error');

    const unsortedIdx = makeListBatchInput({ operationId: 'lop_unsorted' });
    unsortedIdx.rows[0]!.rowIndex = 3;
    unsortedIdx.rows[1]!.rowIndex = 2;
    expect((await saveListBatch(unsortedIdx, db)).status).toBe('validation-error');

    expect(
      (await saveListBatch(makeListBatchInput({ operationId: 'lop_bad_cnt', confirmedCount: 99 }), db)).status,
    ).toBe('validation-error');

    // Reject completely empty row (all missing/null).
    const emptyRow = makeListBatchInput({
      operationId: 'lop_empty_row',
      rows: [
        {
          rowIndex: 0,
          values: [
            { fieldId: 'c-title', value: '   ', status: 'ok', rawValue: null, warnings: [] },
            { fieldId: 'c-salary', value: null, status: 'missing', rawValue: null, warnings: [] },
            { fieldId: 'c-url', value: null, status: 'missing', rawValue: null, warnings: [] },
          ],
          warnings: [],
        },
      ],
      confirmedCount: 1,
      skippedCount: 0,
    });
    expect((await saveListBatch(emptyRow, db)).status).toBe('validation-error');

    // Reject unsanitized provenance URL.
    expect(
      (
        await saveListBatch(
          makeListBatchInput({ operationId: 'lop_bad_url', sanitizedUrl: 'https://example.com/jobs?token=secret' }),
          db,
        )
      ).status,
    ).toBe('validation-error');

    // Concurrent creates with same normalized dataset name yield 1 saved + 1 name-conflict.
    const [c1, c2] = await Promise.all([
      saveListBatch(makeListBatchInput({ operationId: 'lop_conc_1', target: { kind: 'new', name: 'Same List' } }), db),
      saveListBatch(makeListBatchInput({ operationId: 'lop_conc_2', target: { kind: 'new', name: '  same   list ' } }), db),
    ]);
    expect([c1.status, c2.status].sort()).toEqual(['name-conflict', 'saved']);

    const createdDs = c1.ok ? c1.dataset! : c2.dataset!;
    const secondBatch = await saveListBatch(
      makeListBatchInput({
        operationId: 'lop_batch_same_ts',
        target: { kind: 'existing', datasetId: createdDs.id },
      }),
      db,
    );
    expect(secondBatch.ok).toBe(true);

    // Force identical savedAt timestamp across both batches and verify zero interleaving.
    const sameTs = '2026-12-28T16:00:00.000Z';
    const allBefore = (await db.records.where('datasetId').equals(createdDs.id).toArray()) as StoredListRecord[];
    for (const rec of allBefore) {
      await db.records.put({ ...rec, provenance: { ...rec.provenance, savedAt: sameTs } });
    }

    const ordered = (await listRecordsByDataset(createdDs.id, db)) as StoredListRecord[];
    expect(ordered.length).toBe(6);
    expect(ordered.slice(0, 3).every((r) => r.runId === ordered[0]!.runId)).toBe(true);
    expect(ordered.slice(3, 6).every((r) => r.runId === ordered[3]!.runId)).toBe(true);
    expect(ordered.slice(0, 3).map((r) => r.rowIndex)).toEqual([0, 2, 4]);
    expect(ordered.slice(3, 6).map((r) => r.rowIndex)).toEqual([0, 2, 4]);
  });
});
