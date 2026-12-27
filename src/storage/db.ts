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
    // Keep v1 definition intact so Dexie upgrades existing databases non-destructively.
    this.version(1).stores({
      datasets: 'id, &normalizedKey, name, updatedAt',
      runs: 'id, datasetId, &operationId, createdAt',
      records: 'id, datasetId, runId, &operationId, [datasetId+savedAt]',
    });

    this.version(STORAGE_SCHEMA_VERSION)
      .stores({
        datasets: 'id, &normalizedKey, name, updatedAt',
        runs: 'id, datasetId, &operationId, createdAt',
        records: 'id, datasetId, runId, &operationId, [datasetId+savedAt]',
      })
      .upgrade(async (tx) => {
        // Non-destructive in-place upgrade: preserve IDs, operationId, payloadHash,
        // timestamps, provenance, and recordCount on legacy v1 rows.
        await tx
          .table('datasets')
          .toCollection()
          .modify((ds: Record<string, unknown>) => {
            if (!ds.kind) {
              ds.kind = 'text';
            }
          });
        await tx
          .table('runs')
          .toCollection()
          .modify((run: Record<string, unknown>) => {
            if (!run.recordKind) {
              run.recordKind = 'text';
            }
          });
        await tx
          .table('records')
          .toCollection()
          .modify((rec: Record<string, unknown>) => {
            if (!rec.recordKind) {
              rec.recordKind = 'text';
            }
          });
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
