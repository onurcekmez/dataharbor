import {
  type Dataset,
  type StoredRecord,
} from '../../core/contracts/storage';
import {
  type DataHarborDB,
  getSharedDb,
} from '../db';
import { getRecordKind } from './shared';

export async function listDatasets(db: DataHarborDB = getSharedDb()): Promise<Dataset[]> {
  return db.datasets.orderBy('updatedAt').reverse().toArray();
}

export async function listRecordsByDataset(
  datasetId: string,
  db: DataHarborDB = getSharedDb(),
): Promise<StoredRecord[]> {
  const records = await db.records.where('datasetId').equals(datasetId).toArray();
  const hasListRecords = records.some((rec) => getRecordKind(rec) === 'list');
  if (!hasListRecords) {
    return records.sort((a, b) => b.provenance.savedAt.localeCompare(a.provenance.savedAt));
  }
  // Keep list batches grouped together without interleaving even when two batches share savedAt,
  // and preserve original rowIndex order ascending inside each batch.
  return records.sort((a, b) => {
    const savedDiff = b.provenance.savedAt.localeCompare(a.provenance.savedAt);
    if (savedDiff !== 0) {
      return savedDiff;
    }
    if (a.runId !== b.runId) {
      return b.runId.localeCompare(a.runId);
    }
    if (a.recordKind === 'list' && b.recordKind === 'list') {
      return a.rowIndex - b.rowIndex;
    }
    return a.id.localeCompare(b.id);
  });
}
