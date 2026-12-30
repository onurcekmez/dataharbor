import {
  type RecordKind,
  type Run,
  type StoredRecord,
} from '../../core/contracts/storage';

export function generateId(prefix: string): string {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getRecordKind(record: StoredRecord | undefined): RecordKind | undefined {
  if (!record) {
    return undefined;
  }
  return record.recordKind ?? 'text';
}

export function getRunKind(run: Run | undefined): RecordKind | undefined {
  if (!run) {
    return undefined;
  }
  return (
    run.recordKind ??
    (run.mode === 'list' ? 'list' : run.mode === 'fields' ? 'fields' : 'text')
  );
}
