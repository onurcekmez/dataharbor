import Dexie, { type EntityTable } from 'dexie';
import {
  STORAGE_SCHEMA_VERSION,
  type Dataset,
  type OperationReceipt,
  type Run,
  type StoredRecord,
} from '../core/contracts/storage';
import type { Template } from '../core/contracts/templates';

/** IndexedDB migration version — kept separate from persisted entity and export schema versions. */
export const DB_SCHEMA_VERSION = 4;
export const DEFAULT_DB_NAME = 'dataharbor';

export class DataHarborDB extends Dexie {
  datasets!: EntityTable<Dataset, 'id'>;
  runs!: EntityTable<Run, 'id'>;
  records!: EntityTable<StoredRecord, 'id'>;
  templates!: EntityTable<Template, 'id'>;
  operationReceipts!: EntityTable<OperationReceipt, 'operationId'>;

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

    // v3 adds the `templates` store without rewriting existing datasets, runs, or records.
    this.version(3).stores({
      datasets: 'id, &normalizedKey, name, updatedAt',
      runs: 'id, datasetId, &operationId, createdAt',
      records: 'id, datasetId, runId, &operationId, [datasetId+savedAt]',
      templates: 'id, &normalizedKey, siteRule.origin, name, updatedAt',
    });

    // v4 adds the sparse `[datasetId+dedupeKey]` index on `records` and the immutable
    // `operationReceipts` store without rewriting any historical v1/v2/v3 rows.
    // Records without `dedupeKey` are omitted from the sparse index and remain matched
    // via synchronous canonical raw-key checks inside repository transactions.
    this.version(DB_SCHEMA_VERSION).stores({
      datasets: 'id, &normalizedKey, name, updatedAt',
      runs: 'id, datasetId, &operationId, createdAt',
      records: 'id, datasetId, runId, &operationId, [datasetId+savedAt], [datasetId+dedupeKey]',
      templates: 'id, &normalizedKey, siteRule.origin, name, updatedAt',
      operationReceipts: 'operationId, datasetId, createdAt',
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
