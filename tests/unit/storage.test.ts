import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataHarborDB } from '../../src/storage/db';
import { listDatasets, listRecordsByDataset, saveTextRecord } from '../../src/storage/repository';
import {
  MAX_STORED_TEXT_CHARS,
  normalizeDatasetName,
  type SaveTextRecordInput,
} from '../../src/core/contracts/storage';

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
    expect(stored[0]?.text).toBe('Edited final text.');
    expect(stored[0]?.isEdited).toBe(true);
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
