import Dexie, { type EntityTable } from 'dexie';
import {
  STORAGE_SCHEMA_VERSION,
  type Dataset,
  type Run,
  type StoredRecord,
} from '../core/contracts/storage';

export const DEFAULT_DB_NAME = 'dataharbor';

export class DataHarborDB extends Dexie {
  datasets!: EntityTable<Dataset, 'id'>;
  runs!: EntityTable<Run, 'id'>;
  records!: EntityTable<StoredRecord, 'id'>;

  constructor(name = DEFAULT_DB_NAME) {
    super(name);
    this.version(STORAGE_SCHEMA_VERSION).stores({
      datasets: 'id, &normalizedKey, name, updatedAt',
      runs: 'id, datasetId, &operationId, createdAt',
      records: 'id, datasetId, runId, &operationId, [datasetId+savedAt]',
    });
  }
}

let sharedDb: DataHarborDB | null = null;

export function getSharedDb(): DataHarborDB {
  if (!sharedDb) {
    sharedDb = new DataHarborDB();
  }
  return sharedDb;
}
