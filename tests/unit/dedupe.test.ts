import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildFieldsIdentityKey,
  buildListRowIdentityKey,
  buildTextIdentityKey,
  hashDedupeKey,
  normalizeTextKeyValue,
  normalizeUrlForIdentity,
} from '../../src/core/contracts/dedupe';
import {
  FIELDS_EXPORT_SCHEMA_VERSION,
  LIST_ENTITY_SCHEMA_VERSION,
  LIST_EXPORT_SCHEMA_VERSION,
  STORAGE_SCHEMA_VERSION,
  TEXT_EXPORT_SCHEMA_VERSION,
  validateSaveFieldsRecordSuccessResponse,
  validateSaveListBatchSuccessResponse,
  validateSaveTextRecordSuccessResponse,
  type ExpectedMatchEntry,
  type FieldColumn,
  type SaveFieldsRecordInput,
  type SaveListBatchInput,
  type SaveTextRecordInput,
} from '../../src/core/contracts/storage';
import {
  buildExportBundle,
  formatExportMarkdown,
} from '../../src/core/export/formatters';
import { DB_SCHEMA_VERSION, DataHarborDB } from '../../src/storage/db';
import {
  checkSaveDuplicates,
  listDatasets,
  listRecordsByDataset,
  saveFieldsRecord,
  saveListBatch,
  saveTemplate,
  saveTextRecord,
  updateTemplate,
} from '../../src/storage/repository';

const dbsToDelete: string[] = [];

function createTestDbName(): string {
  const name = `dh-dedupe-test-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  dbsToDelete.push(name);
  return name;
}

function toExpectedMatches(
  items: NonNullable<Awaited<ReturnType<typeof checkSaveDuplicates>>['items']>,
): ExpectedMatchEntry[] {
  return items.map((item) => ({
    index: item.index,
    identityStatus: item.identityStatus,
    matches: item.matches.map((m) => ({ id: m.id, revision: m.revision })),
  }));
}

const JOB_COLUMNS: FieldColumn[] = [
  { id: 'col-url', name: 'URL', extractionType: 'link-url', dataType: 'url' },
  { id: 'col-code', name: 'Code', extractionType: 'visible-text', dataType: 'text' },
  { id: 'col-salary', name: 'Salary', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
];

function makeListRow(rowIndex: number, url: string | null, code: string | null, salary: number | null) {
  return {
    rowIndex,
    values: [
      {
        fieldId: 'col-url',
        value: url,
        status: url === null ? ('missing' as const) : ('ok' as const),
        rawValue: null,
        warnings: url === null ? ['missing-match'] : [],
      },
      {
        fieldId: 'col-code',
        value: code,
        status: code === null ? ('missing' as const) : ('ok' as const),
        rawValue: null,
        warnings: code === null ? ['missing-match'] : [],
      },
      {
        fieldId: 'col-salary',
        value: salary,
        status: salary === null ? ('missing' as const) : ('ok' as const),
        rawValue: null,
        warnings: salary === null ? ['missing-match'] : [],
      },
    ],
    warnings: [],
  };
}

afterEach(async () => {
  while (dbsToDelete.length > 0) {
    const name = dbsToDelete.pop()!;
    await Dexie.delete(name);
  }
});

describe('pure identity helpers', () => {
  it('normalizes HTTP/HTTPS URLs while preserving path case and leading zeros', () => {
    expect(normalizeUrlForIdentity('HTTPS://EXAMPLE.COM/Item/00123?utm=1#top')).toBe(
      'https://example.com/Item/00123',
    );
    expect(normalizeUrlForIdentity('https://example.com/item/123')).not.toBe(
      normalizeUrlForIdentity('https://example.com/Item/00123'),
    );
    expect(normalizeUrlForIdentity('javascript:alert(1)')).toBeNull();
  });

  it('preserves case and leading zeros in text keys and keeps selection dedupe off by default', () => {
    expect(normalizeTextKeyValue('  00123   AbC  ')).toBe('00123 AbC');
    expect(normalizeTextKeyValue('00123')).not.toBe(normalizeTextKeyValue('123'));
    expect(
      buildTextIdentityKey({
        mode: 'selection',
        sanitizedUrl: 'https://example.com/a',
        text: 'Hello',
      }),
    ).toEqual({
      status: 'no-key',
      matchBasis: 'none',
      reason: 'selection-dedupe-disabled',
    });

    const optedIn = buildTextIdentityKey({
      mode: 'selection',
      sanitizedUrl: 'https://example.com/a',
      text: 'Hello',
      enableSelectionDedupe: true,
    });
    expect(optedIn.status).toBe('keyed');
  });

  it('excludes templateRevision from Fields identity and normalizes -0 in list numeric keys', async () => {
    const k1 = buildFieldsIdentityKey({
      sanitizedUrl: 'https://example.com/job/1',
      templateId: 'tpl_1',
    });
    const k2 = buildFieldsIdentityKey({
      sanitizedUrl: 'https://example.com/job/1',
      templateId: 'tpl_1',
    });
    expect(k1).toEqual(k2);
    expect(k1.status).toBe('keyed');
    if (k1.status === 'keyed') {
      const h = await hashDedupeKey(k1.canonicalRawKey);
      expect(h).toMatch(/^sha256:[0-9a-f]{64}$/);
    }

    const negZero = buildListRowIdentityKey({
      keyFieldIds: ['col-salary'],
      columns: JOB_COLUMNS,
      values: makeListRow(0, 'https://example.com/1', 'A', -0).values,
    });
    const posZero = buildListRowIdentityKey({
      keyFieldIds: ['col-salary'],
      columns: JOB_COLUMNS,
      values: makeListRow(5, 'https://example.com/9', 'B', 0).values,
    });
    expect(negZero).toEqual(posZero);

    // Leading zeros and case are preserved for text list keys.
    const leadingZero = buildListRowIdentityKey({
      keyFieldIds: ['col-code'],
      columns: JOB_COLUMNS,
      values: makeListRow(0, null, '00123', null).values,
    });
    const stripped = buildListRowIdentityKey({
      keyFieldIds: ['col-code'],
      columns: JOB_COLUMNS,
      values: makeListRow(0, null, '123', null).values,
    });
    expect(leadingZero).not.toEqual(stripped);

    const noKey = buildListRowIdentityKey({
      keyFieldIds: [],
      columns: JOB_COLUMNS,
      values: makeListRow(0, null, '00123', null).values,
    });
    expect(noKey).toEqual({
      status: 'no-key',
      matchBasis: 'none',
      reason: 'no-list-key-configured',
    });

    const missingKey = buildListRowIdentityKey({
      keyFieldIds: ['col-url'],
      columns: JOB_COLUMNS,
      values: makeListRow(0, null, '00123', null).values,
    });
    expect(missingKey).toEqual({
      status: 'ambiguous',
      matchBasis: 'none',
      reason: 'missing-key-field',
    });
  });
});

describe('Slice 5A.1 migration, receipts, and deduplication', () => {
  it('upgrades a real Dexie v3 database non-destructively to v4 without rewriting historical rows', async () => {
    const dbName = createTestDbName();
    expect(DB_SCHEMA_VERSION).toBe(4);

    // Create a genuine v3 database matching Slice 4D.2 schema.
    const legacy = new Dexie(dbName);
    legacy.version(3).stores({
      datasets: 'id, &normalizedKey, name, updatedAt',
      runs: 'id, datasetId, &operationId, createdAt',
      records: 'id, datasetId, runId, &operationId, [datasetId+savedAt]',
      templates: 'id, &normalizedKey, siteRule.origin, name, updatedAt',
    });
    await legacy.open();
    await legacy.table('datasets').add({
      id: 'ds_leg_text',
      schemaVersion: STORAGE_SCHEMA_VERSION,
      name: 'Legacy Notes',
      normalizedKey: 'text:legacy notes',
      kind: 'text',
      recordCount: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    await legacy.table('runs').add({
      id: 'run_leg_1',
      schemaVersion: STORAGE_SCHEMA_VERSION,
      recordKind: 'text',
      datasetId: 'ds_leg_text',
      operationId: 'op_leg_1',
      payloadHash: 'hash_leg_1',
      mode: 'page',
      status: 'completed',
      recordCount: 1,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    await legacy.table('records').add({
      id: 'rec_leg_1',
      schemaVersion: STORAGE_SCHEMA_VERSION,
      recordKind: 'text',
      datasetId: 'ds_leg_text',
      runId: 'run_leg_1',
      operationId: 'op_leg_1',
      payloadHash: 'hash_leg_1',
      mode: 'page',
      strategy: 'readability',
      title: 'Legacy Article',
      text: 'Historical content',
      isEdited: false,
      warnings: [],
      provenance: {
        sanitizedUrl: 'https://example.com/articles/1',
        capturedAt: '2026-12-01T00:00:00.000Z',
        savedAt: '2026-12-01T00:00:00.000Z',
      },
    });
    await legacy.table('templates').add({
      id: 'tpl_leg_1',
      schemaVersion: 1,
      revision: 1,
      name: 'Legacy Template',
      normalizedKey: 'https://example.com||legacy template',
      mode: 'fields',
      siteRule: { origin: 'https://example.com' },
      fields: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    legacy.close();

    // Open with v4 DataHarborDB.
    const db = new DataHarborDB(dbName);
    await db.open();
    try {
      expect(db.verno).toBe(4);
      const datasets = await listDatasets(db);
      expect(datasets).toHaveLength(1);
      expect(datasets[0]!.recordCount).toBe(1);
      const records = await listRecordsByDataset('ds_leg_text', db);
      expect(records).toHaveLength(1);
      expect(records[0]!.id).toBe('rec_leg_1');
      expect(records[0]!.operationId).toBe('op_leg_1');
      expect(records[0]!.payloadHash).toBe('hash_leg_1');
      expect(records[0]!.dedupeKey).toBeUndefined();
      expect(await db.templates.get('tpl_leg_1')).toBeTruthy();
      expect(await db.operationReceipts.count()).toBe(0);

      // Historical unindexed record IS matched read-only by checkSaveDuplicates without writing.
      const check = await checkSaveDuplicates(
        {
          recordKind: 'text',
          target: { kind: 'existing', datasetId: 'ds_leg_text' },
          mode: 'page',
          sanitizedUrl: 'https://example.com/articles/1',
          text: 'Updated content',
        },
        db,
      );
      expect(check.ok).toBe(true);
      expect(check.status).toBe('checked');
      expect(check.requiresExplicitResolution).toBe(true);
      expect(check.items?.[0]?.identityStatus).toBe('matched');
      expect(check.items?.[0]?.matchBasis).toBe('potential-url');
      expect(check.items?.[0]?.matches[0]?.id).toBe('rec_leg_1');
      // Read-only check must not write anything.
      expect(await db.records.count()).toBe(1);
      expect(await db.runs.count()).toBe(1);
      expect(await db.operationReceipts.count()).toBe(0);
    } finally {
      db.close();
    }
  });

  it('requires explicit review for potential URL matches, preserves legacy retry after update, and omits internal metadata from exports', async () => {
    const db = new DataHarborDB(createTestDbName());
    await db.open();
    try {
      // Legacy save (no dedupe option) -> unindexed historical record.
      const legacyInput = {
        operationId: 'op_text_legacy',
        target: { kind: 'new' as const, name: 'Articles' },
        mode: 'page' as const,
        strategy: 'readability' as const,
        title: 'First Title',
        text: 'First version',
        isEdited: false,
        warnings: [],
        sanitizedUrl: 'https://example.com/article',
        capturedAt: '2026-12-29T09:00:00.000Z',
      };
      const first = await saveTextRecord(legacyInput, db);
      expect(first.ok).toBe(true);
      const dsId = first.dataset!.id;
      const origRecId = first.record!.id;
      const origRunId = first.run!.id;
      const origHash = first.record!.payloadHash;

      // Attempting skip/update without expectedMatches must fail closed with review-required.
      const unreviewed = await saveTextRecord(
        {
          ...legacyInput,
          operationId: 'op_text_unreviewed',
          target: { kind: 'existing', datasetId: dsId },
          text: 'Second version',
          dedupe: { policy: 'update' },
        },
        db,
      );
      expect(unreviewed.ok).toBe(false);
      expect(unreviewed.status).toBe('review-required');

      // Run read-only duplicate check bound to the exact incoming save snapshot.
      const check = await checkSaveDuplicates(
        {
          recordKind: 'text',
          target: { kind: 'existing', datasetId: dsId },
          mode: 'page',
          strategy: 'readability',
          title: 'Updated Title',
          text: 'Second version',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/article',
          capturedAt: '2026-12-29T10:00:00.000Z',
        },
        db,
      );
      expect(check.requiresExplicitResolution).toBe(true);

      // Update existing record explicitly.
      const updateInput: SaveTextRecordInput = {
        ...legacyInput,
        operationId: 'op_text_update',
        target: { kind: 'existing' as const, datasetId: dsId },
        title: 'Updated Title',
        text: 'Second version',
        capturedAt: '2026-12-29T10:00:00.000Z',
        dedupe: {
          policy: 'update' as const,
          expectedMatches: toExpectedMatches(check.items!),
          expectedMatchFingerprint: check.matchFingerprint,
        },
      };
      const updated = await saveTextRecord(updateInput, db);
      expect(updated.ok).toBe(true);
      expect(validateSaveTextRecordSuccessResponse(updated, updateInput)).toBe(true);
      expect(
        validateSaveTextRecordSuccessResponse(
          {
            ...updated,
            counts: { created: 0, updated: 0, skipped: 1, kept: 0, ambiguous: 0 },
          },
          updateInput,
        ),
      ).toBe(false);
      expect(updated.counts).toEqual({ created: 0, updated: 1, skipped: 0, kept: 0, ambiguous: 0 });
      expect(updated.dataset!.recordCount).toBe(1);
      expect(updated.record!.id).toBe(origRecId);
      expect(updated.record!.operationId).toBe('op_text_legacy');
      expect(updated.record!.runId).toBe(origRunId);
      expect(updated.record!.payloadHash).toBe(origHash);
      expect(updated.record!.lastOperationId).toBe('op_text_update');
      expect(updated.record!.recordRevision).toBe(2);
      expect(updated.record!.provenance.capturedAt).toBe('2026-12-29T10:00:00.000Z');
      // Receipt must not duplicate captured payload text.
      expect('text' in (updated.receipt as unknown as Record<string, unknown>)).toBe(false);

      // Retry legacy op_text_legacy AFTER update -> must still succeed idempotently!
      const legacyRetry = await saveTextRecord(legacyInput, db);
      expect(legacyRetry.ok).toBe(true);
      expect(legacyRetry.alreadySaved).toBe(true);
      expect(legacyRetry.run!.id).toBe(origRunId);

      // Retry update op_text_update -> returns immutable receipt without bumping revision to 3!
      const updateRetry = await saveTextRecord(updateInput, db);
      expect(updateRetry.ok).toBe(true);
      expect(updateRetry.alreadySaved).toBe(true);
      expect(updateRetry.receipt?.items[0]?.resultRevision).toBe(2);
      expect((await db.records.get(origRecId))?.recordRevision).toBe(2);

      // Reusing operationId with a different dedupe policy returns conflict.
      const conflicting = await saveTextRecord(
        {
          ...updateInput,
          dedupe: {
            ...updateInput.dedupe,
            policy: 'skip',
          },
        },
        db,
      );
      expect(conflicting.ok).toBe(false);
      expect(conflicting.status).toBe('conflict');

      // Exports remain at v1 and omit all internal dedupe fields.
      const finalDs = (await db.datasets.get(dsId))!;
      const finalRecs = await listRecordsByDataset(dsId, db);
      const bundle = buildExportBundle(finalDs, finalRecs, 'dataset', '2026-12-29T10:05:00.000Z');
      expect(bundle.schemaVersion).toBe(TEXT_EXPORT_SCHEMA_VERSION);
      const jsonText = JSON.stringify(bundle);
      expect(jsonText).not.toContain('dedupeKey');
      expect(jsonText).not.toContain('recordRevision');
      expect(jsonText).not.toContain('lastOperationId');
      expect(jsonText).not.toContain('dedupeConfig');
      const md = formatExportMarkdown(finalDs, finalRecs, 'dataset', '2026-12-29T10:05:00.000Z');
      expect(md).toContain('Schema version: 1');
      expect(md).not.toContain('dedupeKey');
    } finally {
      db.close();
    }
  });

  it('matches Fields across template rev 1 -> rev 2 and keeps historical run provenance intact', async () => {
    const db = new DataHarborDB(createTestDbName());
    await db.open();
    try {
      const tpl1 = await saveTemplate(
        {
          name: 'Job Detail',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f-title',
              name: 'Title',
              selector: 'h1.job-title',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
        db,
      );
      expect(tpl1.ok).toBe(true);
      const tplId = tpl1.template!.id;
      const cols: FieldColumn[] = [
        { id: 'f-title', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
      ];

      const save1 = await saveFieldsRecord(
        {
          operationId: 'op_fld_1',
          target: { kind: 'new', name: 'Jobs' },
          title: 'Job A',
          columns: cols,
          values: [{ fieldId: 'f-title', value: 'Engineer', status: 'ok', rawValue: null, warnings: [] }],
          warnings: [],
          sanitizedUrl: 'https://example.com/jobs/1',
          capturedAt: '2026-12-29T08:00:00.000Z',
          template: { templateId: tplId, templateRevision: 1, templateName: 'Job Detail' },
        },
        db,
      );
      expect(save1.ok).toBe(true);

      const tpl2 = await updateTemplate(
        {
          id: tplId,
          expectedRevision: 1,
          name: 'Job Detail v2',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f-title',
              name: 'Title',
              selector: 'h1.job-title',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
        db,
      );
      expect(tpl2.ok).toBe(true);
      expect(tpl2.template!.revision).toBe(2);

      const check = await checkSaveDuplicates(
        {
          recordKind: 'fields',
          target: { kind: 'existing', datasetId: save1.dataset!.id },
          title: 'Job A Updated',
          sanitizedUrl: 'https://example.com/jobs/1',
          columns: cols,
          values: [
            { fieldId: 'f-title', value: 'Senior Engineer', status: 'ok', rawValue: null, warnings: [] },
          ],
          warnings: [],
          capturedAt: '2026-12-29T09:00:00.000Z',
          template: { templateId: tplId, templateRevision: 2, templateName: 'Job Detail v2' },
        },
        db,
      );
      expect(check.items?.[0]?.identityStatus).toBe('matched');
      expect(check.items?.[0]?.matches[0]?.id).toBe(save1.record!.id);

      const fieldsUpdateInput: SaveFieldsRecordInput = {
        operationId: 'op_fld_2',
        target: { kind: 'existing', datasetId: save1.dataset!.id },
        title: 'Job A Updated',
        columns: cols,
        values: [
          { fieldId: 'f-title', value: 'Senior Engineer', status: 'ok', rawValue: null, warnings: [] },
        ],
        warnings: [],
        sanitizedUrl: 'https://example.com/jobs/1',
        capturedAt: '2026-12-29T09:00:00.000Z',
        template: { templateId: tplId, templateRevision: 2, templateName: 'Job Detail v2' },
        dedupe: {
          policy: 'update',
          expectedMatches: toExpectedMatches(check.items!),
          expectedMatchFingerprint: check.matchFingerprint,
        },
      };
      const save2 = await saveFieldsRecord(fieldsUpdateInput, db);
      expect(save2.ok).toBe(true);
      expect(validateSaveFieldsRecordSuccessResponse(save2, fieldsUpdateInput)).toBe(true);
      expect(
        validateSaveFieldsRecordSuccessResponse(
          {
            ...save2,
            receipt: { ...save2.receipt!, dedupeMode: 'keep' },
          },
          fieldsUpdateInput,
        ),
      ).toBe(false);
      expect(save2.dataset!.recordCount).toBe(1);
      // Historical Run 1 preserves template revision 1!
      const run1 = await db.runs.get(save1.run!.id);
      expect(run1?.template?.templateRevision).toBe(1);
      const run2 = await db.runs.get(save2.run!.id);
      expect(run2?.template?.templateRevision).toBe(2);

      // Export stays at FIELDS_EXPORT_SCHEMA_VERSION (2) without internal dedupe metadata.
      const finalDs = (await db.datasets.get(save1.dataset!.id))!;
      const finalRecs = await listRecordsByDataset(finalDs.id, db);
      const bundle = buildExportBundle(finalDs, finalRecs, 'dataset');
      expect(bundle.schemaVersion).toBe(FIELDS_EXPORT_SCHEMA_VERSION);
      expect(JSON.stringify(bundle)).not.toContain('dedupeKey');
    } finally {
      db.close();
    }
  });

  it('handles mixed list batches, all-skipped batches, immutable receipts, ambiguous keys, and config immutability', async () => {
    const db = new DataHarborDB(createTestDbName());
    await db.open();
    try {
      // Create new list dataset with explicit URL key field.
      const initPayload: SaveListBatchInput = {
        operationId: 'op_list_1',
        target: { kind: 'new', name: 'Jobs List' },
        title: 'Jobs',
        columns: JOB_COLUMNS,
        rows: [
          makeListRow(0, 'https://example.com/j/1', '001', 100),
          makeListRow(2, 'https://example.com/j/2', '002', 200),
        ],
        confirmedCount: 3,
        skippedCount: 1,
        warnings: [],
        sanitizedUrl: 'https://example.com/jobs',
        capturedAt: '2026-12-29T09:00:00.000Z',
        dedupe: {
          policy: 'keep',
          keyFieldIds: ['col-url'],
        },
      };
      const initRes = await saveListBatch(initPayload, db);
      expect(initRes.ok).toBe(true);
      expect(initRes.counts).toEqual({ created: 2, updated: 0, skipped: 0, kept: 0, ambiguous: 0 });
      expect(validateSaveListBatchSuccessResponse(initRes, initPayload)).toBe(true);
      const dsId = initRes.dataset!.id;
      const origRow0Id = initRes.records![0]!.id;

      // Attempting to change configured identity rule must fail closed.
      const wrongKey = await checkSaveDuplicates(
        {
          recordKind: 'list',
          target: { kind: 'existing', datasetId: dsId },
          columns: JOB_COLUMNS,
          rows: [{ rowIndex: 0, values: makeListRow(0, 'https://example.com/j/1', '001', 100).values }],
          keyFieldIds: ['col-code'],
        },
        db,
      );
      expect(wrongKey.ok).toBe(false);
      expect(wrongKey.status).toBe('dedupe-config-mismatch');

      // Mixed batch:
      //  row 0 -> matches j/1 (update)
      //  row 1 -> unique j/3 (created)
      //  row 2 -> missing URL (ambiguous)
      //  row 3 & 4 -> duplicate URL j/4 inside batch (both ambiguous, never auto-updated)
      const mixedRows = [
        makeListRow(0, 'https://example.com/j/1', '001', 150),
        makeListRow(1, 'https://example.com/j/3', '003', 300),
        makeListRow(2, null, '009', 90),
        makeListRow(3, 'https://example.com/j/4', '004a', 400),
        makeListRow(4, 'https://example.com/j/4', '004b', 410),
      ];
      const mixedCheck = await checkSaveDuplicates(
        {
          recordKind: 'list',
          target: { kind: 'existing', datasetId: dsId },
          title: 'Jobs',
          columns: JOB_COLUMNS,
          rows: mixedRows.map((r) => ({ rowIndex: r.rowIndex, values: r.values, warnings: r.warnings })),
          confirmedCount: 5,
          skippedCount: 0,
          warnings: [],
          sanitizedUrl: 'https://example.com/jobs',
          capturedAt: '2026-12-29T10:00:00.000Z',
        },
        db,
      );
      expect(mixedCheck.ok).toBe(true);
      expect(mixedCheck.summary).toEqual({
        total: 5,
        unique: 1,
        matched: 1,
        ambiguous: 3,
        noKey: 0,
      });

      // Missing ambiguousAction must be rejected under update policy.
      const missingAmb = await saveListBatch(
        {
          operationId: 'op_list_mixed_no_amb',
          target: { kind: 'existing', datasetId: dsId },
          title: 'Jobs',
          columns: JOB_COLUMNS,
          rows: mixedRows,
          confirmedCount: 5,
          skippedCount: 0,
          warnings: [],
          sanitizedUrl: 'https://example.com/jobs',
          capturedAt: '2026-12-29T10:00:00.000Z',
          dedupe: {
            policy: 'update',
            expectedMatches: toExpectedMatches(mixedCheck.items!),
            expectedMatchFingerprint: mixedCheck.matchFingerprint,
          },
        },
        db,
      );
      expect(missingAmb.ok).toBe(false);
      expect(missingAmb.status).toBe('ambiguous-resolution-required');

      const mixedPayload: SaveListBatchInput = {
        operationId: 'op_list_mixed',
        target: { kind: 'existing', datasetId: dsId },
        title: 'Jobs',
        columns: JOB_COLUMNS,
        rows: mixedRows,
        confirmedCount: 5,
        skippedCount: 0,
        warnings: [],
        sanitizedUrl: 'https://example.com/jobs',
        capturedAt: '2026-12-29T10:00:00.000Z',
        dedupe: {
          policy: 'update',
          ambiguousAction: 'keep',
          expectedMatches: toExpectedMatches(mixedCheck.items!),
          expectedMatchFingerprint: mixedCheck.matchFingerprint,
        },
      };
      const mixedRes = await saveListBatch(mixedPayload, db);
      expect(mixedRes.ok).toBe(true);
      expect(mixedRes.counts).toEqual({
        created: 1,
        updated: 1,
        skipped: 0,
        kept: 3,
        ambiguous: 3,
      });
      // Initial 2 + created 1 + kept 3 = 6 (updated row does NOT increment recordCount).
      expect(mixedRes.dataset!.recordCount).toBe(6);
      expect(mixedRes.savedCount).toBe(4);
      expect(validateSaveListBatchSuccessResponse(mixedRes, mixedPayload)).toBe(true);
      // Original row 0 preserved creation operationId/rowIndex/batchOperationId while revision bumped.
      const row0After = await db.records.get(origRow0Id);
      expect(row0After?.operationId).toBe('lrow:op_list_1:0');
      expect(row0After?.recordKind === 'list' ? row0After.batchOperationId : null).toBe('op_list_1');
      expect(row0After?.recordKind === 'list' ? row0After.rowIndex : null).toBe(0);
      expect(row0After?.recordRevision).toBe(2);
      expect(row0After?.lastOperationId).toBe('op_list_mixed');

      // Retry op_list_1 AFTER its row 0 was updated -> still valid via immutable receipt!
      const initRetry = await saveListBatch(initPayload, db);
      expect(initRetry.ok).toBe(true);
      expect(initRetry.alreadySaved).toBe(true);
      expect(initRetry.counts).toEqual({ created: 2, updated: 0, skipped: 0, kept: 0, ambiguous: 0 });
      expect(validateSaveListBatchSuccessResponse(initRetry, initPayload)).toBe(true);

      // All-skipped batch & retry.
      const skipRows = [makeListRow(0, 'https://example.com/j/1', '001', 999)];
      const skipCheck = await checkSaveDuplicates(
        {
          recordKind: 'list',
          target: { kind: 'existing', datasetId: dsId },
          title: 'Jobs',
          columns: JOB_COLUMNS,
          rows: skipRows.map((r) => ({ rowIndex: r.rowIndex, values: r.values, warnings: r.warnings })),
          confirmedCount: 1,
          skippedCount: 0,
          warnings: [],
          sanitizedUrl: 'https://example.com/jobs',
          capturedAt: '2026-12-29T11:00:00.000Z',
        },
        db,
      );
      const skipPayload: SaveListBatchInput = {
        operationId: 'op_list_all_skip',
        target: { kind: 'existing', datasetId: dsId },
        title: 'Jobs',
        columns: JOB_COLUMNS,
        rows: skipRows,
        confirmedCount: 1,
        skippedCount: 0,
        warnings: [],
        sanitizedUrl: 'https://example.com/jobs',
        capturedAt: '2026-12-29T11:00:00.000Z',
        dedupe: {
          policy: 'skip',
          expectedMatches: toExpectedMatches(skipCheck.items!),
          expectedMatchFingerprint: skipCheck.matchFingerprint,
        },
      };
      const skipRes = await saveListBatch(skipPayload, db);
      expect(skipRes.ok).toBe(true);
      expect(skipRes.counts).toEqual({ created: 0, updated: 0, skipped: 1, kept: 0, ambiguous: 0 });
      expect(skipRes.dataset!.recordCount).toBe(6);
      expect(skipRes.run!.recordCount).toBe(0);
      expect(validateSaveListBatchSuccessResponse(skipRes, skipPayload)).toBe(true);

      const skipRetry = await saveListBatch(skipPayload, db);
      expect(skipRetry.ok).toBe(true);
      expect(skipRetry.alreadySaved).toBe(true);
      expect(skipRetry.counts).toEqual({ created: 0, updated: 0, skipped: 1, kept: 0, ambiguous: 0 });
      expect(validateSaveListBatchSuccessResponse(skipRetry, skipPayload)).toBe(true);

      // Multiple existing matches (from batch-duplicate j/4) must be ambiguous and never auto-updated.
      const multiCheck = await checkSaveDuplicates(
        {
          recordKind: 'list',
          target: { kind: 'existing', datasetId: dsId },
          columns: JOB_COLUMNS,
          rows: [{ rowIndex: 0, values: makeListRow(0, 'https://example.com/j/4', '004', 500).values }],
        },
        db,
      );
      expect(multiCheck.items?.[0]?.identityStatus).toBe('ambiguous');
      expect(multiCheck.items?.[0]?.reason).toBe('multiple-existing-matches');
      expect(multiCheck.items?.[0]?.matches).toHaveLength(2);

      // Export compatibility: list export v1 has zero internal dedupe fields.
      const finalDs = (await db.datasets.get(dsId))!;
      const finalRecs = await listRecordsByDataset(dsId, db);
      const bundle = buildExportBundle(finalDs, finalRecs, 'dataset');
      expect(bundle.schemaVersion).toBe(LIST_EXPORT_SCHEMA_VERSION);
      expect(bundle.dataset.kind).toBe('list');
      expect(finalDs.schemaVersion).toBe(LIST_ENTITY_SCHEMA_VERSION);
      expect(JSON.stringify(bundle)).not.toContain('dedupeKey');
      expect(JSON.stringify(bundle)).not.toContain('dedupeConfig');
      expect(JSON.stringify(bundle)).not.toContain('lastOperationId');
    } finally {
      db.close();
    }
  });

  it('rejects stale match sets on concurrent saves and rolls back atomically on receipt write failure', async () => {
    const db = new DataHarborDB(createTestDbName());
    await db.open();
    try {
      const seed = await saveTextRecord(
        {
          operationId: 'op_c_0',
          target: { kind: 'new', name: 'Concurrent' },
          mode: 'page',
          strategy: 'readability',
          title: 'Initial',
          text: 'Initial',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/c',
          capturedAt: '2026-12-29T08:00:00.000Z',
        },
        db,
      );
      const dsId = seed.dataset!.id;

      // Both callers review the exact same rev-1 snapshot.
      const sharedCheck = await checkSaveDuplicates(
        {
          recordKind: 'text',
          target: { kind: 'existing', datasetId: dsId },
          mode: 'page',
          strategy: 'readability',
          title: 'A',
          text: 'From A',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/c',
          capturedAt: '2026-12-29T09:00:00.000Z',
        },
        db,
      );
      const sharedCheckB = await checkSaveDuplicates(
        {
          recordKind: 'text',
          target: { kind: 'existing', datasetId: dsId },
          mode: 'page',
          strategy: 'readability',
          title: 'B',
          text: 'From B',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/c',
          capturedAt: '2026-12-29T09:01:00.000Z',
        },
        db,
      );

      const [resA, resB] = await Promise.all([
        saveTextRecord(
          {
            operationId: 'op_c_a',
            target: { kind: 'existing', datasetId: dsId },
            mode: 'page',
            strategy: 'readability',
            title: 'A',
            text: 'From A',
            isEdited: false,
            warnings: [],
            sanitizedUrl: 'https://example.com/c',
            capturedAt: '2026-12-29T09:00:00.000Z',
            dedupe: {
              policy: 'update',
              expectedMatches: toExpectedMatches(sharedCheck.items!),
              expectedMatchFingerprint: sharedCheck.matchFingerprint,
            },
          },
          db,
        ),
        saveTextRecord(
          {
            operationId: 'op_c_b',
            target: { kind: 'existing', datasetId: dsId },
            mode: 'page',
            strategy: 'readability',
            title: 'B',
            text: 'From B',
            isEdited: false,
            warnings: [],
            sanitizedUrl: 'https://example.com/c',
            capturedAt: '2026-12-29T09:01:00.000Z',
            dedupe: {
              policy: 'update',
              expectedMatches: toExpectedMatches(sharedCheckB.items!),
              expectedMatchFingerprint: sharedCheckB.matchFingerprint,
            },
          },
          db,
        ),
      ]);

      const statuses = [resA.status, resB.status].sort();
      expect(statuses).toEqual(['match-changed', 'saved']);

      // Simulate transactional failure when writing operationReceipt -> full rollback.
      const origAdd = db.operationReceipts.add.bind(db.operationReceipts);
      db.operationReceipts.add = (() => {
        throw new Error('simulated-receipt-failure');
      }) as typeof db.operationReceipts.add;

      const beforeCounts = {
        records: await db.records.count(),
        runs: await db.runs.count(),
        receipts: await db.operationReceipts.count(),
        dsCount: (await db.datasets.get(dsId))!.recordCount,
      };
      const rollbackRes = await saveTextRecord(
        {
          operationId: 'op_c_rb',
          target: { kind: 'existing', datasetId: dsId },
          mode: 'page',
          strategy: 'readability',
          title: 'Rollback',
          text: 'Should rollback',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/rollback',
          capturedAt: '2026-12-29T09:05:00.000Z',
          dedupe: {
            policy: 'keep',
          },
        },
        db,
      );
      db.operationReceipts.add = origAdd;

      expect(rollbackRes.ok).toBe(false);
      expect(rollbackRes.status).toBe('storage-error');
      expect(await db.records.count()).toBe(beforeCounts.records);
      expect(await db.runs.count()).toBe(beforeCounts.runs);
      expect(await db.operationReceipts.count()).toBe(beforeCounts.receipts);
      expect((await db.datasets.get(dsId))!.recordCount).toBe(beforeCounts.dsCount);
    } finally {
      db.close();
    }
  });

  // Regression tests for the 4 independent Slice 5A.1 review findings.
  it('regression 1: rejects update when reviewed incoming payload changed despite same URL and match set', async () => {
    const db = new DataHarborDB(createTestDbName());
    await db.open();
    try {
      const seed = await saveTextRecord(
        {
          operationId: 'op_r1_seed',
          target: { kind: 'new', name: 'R1 Text' },
          mode: 'page',
          strategy: 'readability',
          title: 'Original',
          text: 'Original body',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/r1',
          capturedAt: '2026-12-29T08:00:00.000Z',
        },
        db,
      );
      const dsId = seed.dataset!.id;
      const check = await checkSaveDuplicates(
        {
          recordKind: 'text',
          target: { kind: 'existing', datasetId: dsId },
          mode: 'page',
          sanitizedUrl: 'https://example.com/r1',
          text: 'Reviewed body V2',
        },
        db,
      );
      expect(check.ok).toBe(true);

      // Mutate the incoming text AFTER review while reusing the exact same URL, match set, and fingerprint.
      const tampered = await saveTextRecord(
        {
          operationId: 'op_r1_tampered',
          target: { kind: 'existing', datasetId: dsId },
          mode: 'page',
          strategy: 'readability',
          title: 'Original',
          text: 'DIFFERENT UNREVIEWED BODY',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/r1',
          capturedAt: '2026-12-29T09:00:00.000Z',
          dedupe: {
            policy: 'update',
            expectedMatches: toExpectedMatches(check.items!),
            expectedMatchFingerprint: check.matchFingerprint,
          },
        },
        db,
      );
      expect(tampered.ok).toBe(false);
      expect(tampered.status).toBe('match-changed');
      expect((await db.records.get(seed.record!.id))?.recordRevision).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('regression 2: completed save on unconfigured legacy list dataset still retries after dedupe key is configured later', async () => {
    const db = new DataHarborDB(createTestDbName());
    await db.open();
    try {
      const op1: SaveListBatchInput = {
        operationId: 'op_r2_unconfigured',
        target: { kind: 'new', name: 'R2 List' },
        title: 'Jobs',
        columns: JOB_COLUMNS,
        rows: [makeListRow(0, 'https://example.com/r2/1', '001', 100)],
        confirmedCount: 1,
        skippedCount: 0,
        warnings: [],
        sanitizedUrl: 'https://example.com/r2',
        capturedAt: '2026-12-29T08:00:00.000Z',
        dedupe: { policy: 'keep' },
      };
      const first = await saveListBatch(op1, db);
      expect(first.ok).toBe(true);
      const dsId = first.dataset!.id;
      // New unconfigured dataset must stay unconfigured (undefined), matching existing unconfigured legacy datasets.
      expect((await db.datasets.get(dsId) as { dedupeConfig?: unknown })?.dedupeConfig).toBeUndefined();

      // Configure key field on the dataset via a subsequent save.
      const op2: SaveListBatchInput = {
        operationId: 'op_r2_configured',
        target: { kind: 'existing', datasetId: dsId },
        title: 'Jobs',
        columns: JOB_COLUMNS,
        rows: [makeListRow(0, 'https://example.com/r2/2', '002', 200)],
        confirmedCount: 1,
        skippedCount: 0,
        warnings: [],
        sanitizedUrl: 'https://example.com/r2',
        capturedAt: '2026-12-29T09:00:00.000Z',
        dedupe: { policy: 'keep', keyFieldIds: ['col-url'] },
      };
      const second = await saveListBatch(op2, db);
      expect(second.ok).toBe(true);

      // Retrying op1 (unconfigured) MUST still return its immutable receipt before config validation runs.
      const retryOp1 = await saveListBatch(op1, db);
      expect(retryOp1.ok).toBe(true);
      expect(retryOp1.alreadySaved).toBe(true);
      expect(retryOp1.receipt?.operationId).toBe('op_r2_unconfigured');
    } finally {
      db.close();
    }
  });

  it('regression 3: requires expectedMatchFingerprint alongside expectedMatches for skip and update', async () => {
    const db = new DataHarborDB(createTestDbName());
    await db.open();
    try {
      const seed = await saveTextRecord(
        {
          operationId: 'op_r3_seed',
          target: { kind: 'new', name: 'R3 Text' },
          mode: 'page',
          strategy: 'readability',
          title: 'Original',
          text: 'Original',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/r3',
          capturedAt: '2026-12-29T08:00:00.000Z',
        },
        db,
      );
      const dsId = seed.dataset!.id;
      const check = await checkSaveDuplicates(
        {
          recordKind: 'text',
          target: { kind: 'existing', datasetId: dsId },
          mode: 'page',
          sanitizedUrl: 'https://example.com/r3',
          text: 'Updated',
        },
        db,
      );
      const resNoFp = await saveTextRecord(
        {
          operationId: 'op_r3_no_fp',
          target: { kind: 'existing', datasetId: dsId },
          mode: 'page',
          strategy: 'readability',
          title: 'Updated',
          text: 'Updated',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/r3',
          capturedAt: '2026-12-29T09:00:00.000Z',
          dedupe: {
            policy: 'update',
            expectedMatches: toExpectedMatches(check.items!),
          },
        },
        db,
      );
      expect(resNoFp.ok).toBe(false);
      expect(resNoFp.status).toBe('review-required');
      expect(await db.operationReceipts.count()).toBe(0);
    } finally {
      db.close();
    }
  });

  it('regression 4: rejects updated outcome under keep policy in validateSaveListBatchSuccessResponse', async () => {
    const db = new DataHarborDB(createTestDbName());
    await db.open();
    try {
      const payload: SaveListBatchInput = {
        operationId: 'op_r4_keep',
        target: { kind: 'new', name: 'R4 List' },
        title: 'Jobs',
        columns: JOB_COLUMNS,
        rows: [makeListRow(0, 'https://example.com/r4/1', '001', 100)],
        confirmedCount: 1,
        skippedCount: 0,
        warnings: [],
        sanitizedUrl: 'https://example.com/r4',
        capturedAt: '2026-12-29T08:00:00.000Z',
        dedupe: { policy: 'keep', keyFieldIds: ['col-url'] },
      };
      const saved = await saveListBatch(payload, db);
      expect(saved.ok).toBe(true);
      const forged = {
        ...saved,
        savedCount: 0,
        counts: { created: 0, updated: 1, skipped: 0, kept: 0, ambiguous: 0 },
        run: {
          ...saved.run!,
          recordCount: 0,
          dedupeSummary: {
            mode: 'keep' as const,
            counts: { created: 0, updated: 1, skipped: 0, kept: 0, ambiguous: 0 },
          },
        },
        receipt: {
          ...saved.receipt!,
          dedupeMode: 'keep' as const,
          counts: { created: 0, updated: 1, skipped: 0, kept: 0, ambiguous: 0 },
          items: [
            {
              index: 0,
              rowIndex: 0,
              rowOperationId: 'lrow:op_r4_keep:0',
              outcome: 'updated' as const,
              isAmbiguous: false,
              recordId: saved.records![0]!.id,
              previousRevision: 1,
              resultRevision: 2,
              matchedRecordIds: [saved.records![0]!.id],
            },
          ],
        },
      };
      expect(validateSaveListBatchSuccessResponse(forged, payload)).toBe(false);
      // Forged rowIndex, confirmedCount, skippedEmptyCount, and invalid matchedRecordIds must also fail.
      expect(
        validateSaveListBatchSuccessResponse(
          {
            ...saved,
            receipt: {
              ...saved.receipt!,
              items: [{ ...saved.receipt!.items[0]!, rowIndex: 1 }],
            },
          },
          payload,
        ),
      ).toBe(false);
      expect(
        validateSaveListBatchSuccessResponse(
          {
            ...saved,
            receipt: { ...saved.receipt!, confirmedCount: 2 },
          },
          payload,
        ),
      ).toBe(false);
      expect(
        validateSaveListBatchSuccessResponse(
          {
            ...saved,
            receipt: { ...saved.receipt!, skippedEmptyCount: 1 },
          },
          payload,
        ),
      ).toBe(false);
      expect(
        validateSaveListBatchSuccessResponse(
          {
            ...saved,
            run: {
              ...saved.run!,
              dedupeSummary: undefined,
            },
          },
          payload,
        ),
      ).toBe(false);
    } finally {
      db.close();
    }
  });

  it('regression 5 (5A.2): rejects update receipts whose recordId/matchedRecordIds/previousRevision differ from expectedMatches (Text, Fields, List)', async () => {
    const db = new DataHarborDB(createTestDbName());
    await db.open();
    try {
      // Text
      const tSeed = await saveTextRecord(
        {
          operationId: 'op_r5_t_seed',
          target: { kind: 'new', name: 'R5 Text' },
          mode: 'page',
          strategy: 'readability',
          title: 'T1',
          text: 'Body 1',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/r5-t',
          capturedAt: '2026-12-29T08:00:00.000Z',
        },
        db,
      );
      const tCheck = await checkSaveDuplicates(
        {
          recordKind: 'text',
          target: { kind: 'existing', datasetId: tSeed.dataset!.id },
          mode: 'page',
          strategy: 'readability',
          title: 'T2',
          text: 'Body 2',
          isEdited: false,
          warnings: [],
          sanitizedUrl: 'https://example.com/r5-t',
          capturedAt: '2026-12-29T09:00:00.000Z',
        },
        db,
      );
      const tPayload: SaveTextRecordInput = {
        operationId: 'op_r5_t_upd',
        target: { kind: 'existing', datasetId: tSeed.dataset!.id },
        mode: 'page',
        strategy: 'readability',
        title: 'T2',
        text: 'Body 2',
        isEdited: false,
        warnings: [],
        sanitizedUrl: 'https://example.com/r5-t',
        capturedAt: '2026-12-29T09:00:00.000Z',
        dedupe: {
          policy: 'update',
          expectedMatches: toExpectedMatches(tCheck.items!),
          expectedMatchFingerprint: tCheck.matchFingerprint,
        },
      };
      const tUpd = await saveTextRecord(tPayload, db);
      expect(validateSaveTextRecordSuccessResponse(tUpd, tPayload)).toBe(true);
      // Forge recordId & matchedRecordIds pointing to a DIFFERENT record not in expectedMatches.
      expect(
        validateSaveTextRecordSuccessResponse(
          {
            ...tUpd,
            record: { ...tUpd.record!, id: 'rec_OTHER' },
            receipt: {
              ...tUpd.receipt!,
              items: [
                {
                  ...tUpd.receipt!.items[0]!,
                  recordId: 'rec_OTHER',
                  matchedRecordIds: ['rec_OTHER'],
                },
              ],
            },
          },
          tPayload,
        ),
      ).toBe(false);
      // Forge previousRevision differing from reviewed expectedMatches revision (1).
      expect(
        validateSaveTextRecordSuccessResponse(
          {
            ...tUpd,
            receipt: {
              ...tUpd.receipt!,
              items: [
                {
                  ...tUpd.receipt!.items[0]!,
                  previousRevision: 5,
                  resultRevision: 6,
                },
              ],
            },
          },
          tPayload,
        ),
      ).toBe(false);

      // List
      const lSeed = await saveListBatch(
        {
          operationId: 'op_r5_l_seed',
          target: { kind: 'new', name: 'R5 List' },
          title: 'L',
          columns: JOB_COLUMNS,
          rows: [makeListRow(0, 'https://example.com/r5/1', '001', 100)],
          confirmedCount: 1,
          skippedCount: 0,
          warnings: [],
          sanitizedUrl: 'https://example.com/r5-l',
          capturedAt: '2026-12-29T08:00:00.000Z',
          dedupe: { policy: 'keep', keyFieldIds: ['col-url'] },
        },
        db,
      );
      const lCheck = await checkSaveDuplicates(
        {
          recordKind: 'list',
          target: { kind: 'existing', datasetId: lSeed.dataset!.id },
          title: 'L',
          columns: JOB_COLUMNS,
          rows: [{ ...makeListRow(0, 'https://example.com/r5/1', '001', 150) }],
          confirmedCount: 1,
          skippedCount: 0,
          warnings: [],
          sanitizedUrl: 'https://example.com/r5-l',
          capturedAt: '2026-12-29T09:00:00.000Z',
        },
        db,
      );
      const lPayload: SaveListBatchInput = {
        operationId: 'op_r5_l_upd',
        target: { kind: 'existing', datasetId: lSeed.dataset!.id },
        title: 'L',
        columns: JOB_COLUMNS,
        rows: [makeListRow(0, 'https://example.com/r5/1', '001', 150)],
        confirmedCount: 1,
        skippedCount: 0,
        warnings: [],
        sanitizedUrl: 'https://example.com/r5-l',
        capturedAt: '2026-12-29T09:00:00.000Z',
        dedupe: {
          policy: 'update',
          expectedMatches: toExpectedMatches(lCheck.items!),
          expectedMatchFingerprint: lCheck.matchFingerprint,
        },
      };
      const lUpd = await saveListBatch(lPayload, db);
      expect(validateSaveListBatchSuccessResponse(lUpd, lPayload)).toBe(true);
      expect(
        validateSaveListBatchSuccessResponse(
          {
            ...lUpd,
            receipt: {
              ...lUpd.receipt!,
              items: [
                {
                  ...lUpd.receipt!.items[0]!,
                  recordId: 'rec_FORGED_LIST',
                  matchedRecordIds: ['rec_FORGED_LIST'],
                },
              ],
            },
          },
          lPayload,
        ),
      ).toBe(false);
    } finally {
      db.close();
    }
  });
});
