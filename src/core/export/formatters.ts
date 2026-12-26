import {
  STORAGE_SCHEMA_VERSION,
  sanitizeStoredProvenanceUrl,
  type Dataset,
  type StoredRecord,
} from '../contracts/storage';

export interface ExportedRecord {
  id: string;
  mode: StoredRecord['mode'];
  strategy: StoredRecord['strategy'];
  title: string;
  text: string;
  isEdited: boolean;
  warnings: string[];
  provenance: {
    sanitizedUrl: string | null;
    capturedAt: string;
    savedAt: string;
  };
}

export interface DatasetJsonExport {
  schemaVersion: typeof STORAGE_SCHEMA_VERSION;
  exportedAt: string;
  scope: 'dataset' | 'record';
  dataset: {
    id: string;
    name: string;
    kind: Dataset['kind'];
    recordCount: number;
    createdAt: string;
    updatedAt: string;
  };
  records: ExportedRecord[];
}

function assertRecordsBelongToDataset(dataset: Dataset, records: StoredRecord[]): void {
  if (records.some((record) => record.datasetId !== dataset.id)) {
    throw new Error('dataset-record-mismatch');
  }
}

function toExportedRecord(record: StoredRecord): ExportedRecord {
  // Intentionally omit internal operationId, payloadHash, and runId from user exports.
  return {
    id: record.id,
    mode: record.mode,
    strategy: record.strategy,
    title: record.title,
    text: record.text,
    isEdited: record.isEdited,
    warnings: [...record.warnings],
    provenance: {
      sanitizedUrl: sanitizeStoredProvenanceUrl(record.provenance.sanitizedUrl),
      capturedAt: record.provenance.capturedAt,
      savedAt: record.provenance.savedAt,
    },
  };
}

export function buildExportBundle(
  dataset: Dataset,
  records: StoredRecord[],
  scope: 'dataset' | 'record',
  exportedAt = new Date().toISOString(),
): DatasetJsonExport {
  assertRecordsBelongToDataset(dataset, records);
  return {
    schemaVersion: STORAGE_SCHEMA_VERSION,
    exportedAt,
    scope,
    dataset: {
      id: dataset.id,
      name: dataset.name,
      kind: dataset.kind,
      recordCount: records.length,
      createdAt: dataset.createdAt,
      updatedAt: dataset.updatedAt,
    },
    records: records.map(toExportedRecord),
  };
}

export function formatExportJson(
  dataset: Dataset,
  records: StoredRecord[],
  scope: 'dataset' | 'record',
  exportedAt?: string,
): string {
  return JSON.stringify(buildExportBundle(dataset, records, scope, exportedAt), null, 2);
}

/**
 * Escapes raw HTML and Markdown structural syntax in metadata while preserving Unicode text.
 */
function escapeMarkdownMetadata(value: string): string {
  return value
    .replace(/\r?\n/g, ' ')
    .replace(/[\\`*_{}[\]()#+\-.!|<>]/g, '\\$&')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatSafeTimestamp(raw: string): string {
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) {
    return 'invalid-date';
  }
  return new Date(parsed).toISOString();
}

function fenceTextSafely(text: string): string {
  const longestRun = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 2);
  const fence = '`'.repeat(longestRun + 1);
  return `${fence}text\n${text}\n${fence}`;
}

export function formatExportMarkdown(
  dataset: Dataset,
  records: StoredRecord[],
  scope: 'dataset' | 'record',
  exportedAt = new Date().toISOString(),
): string {
  assertRecordsBelongToDataset(dataset, records);

  const lines: string[] = [];
  lines.push(`# ${escapeMarkdownMetadata(dataset.name)}`);
  lines.push('');
  lines.push(`- Schema version: ${STORAGE_SCHEMA_VERSION}`);
  lines.push(`- Export scope: ${scope}`);
  lines.push(`- Record count: ${records.length}`);
  lines.push(`- Exported at: ${formatSafeTimestamp(exportedAt)}`);

  for (const raw of records) {
    const record = toExportedRecord(raw);
    lines.push('');
    lines.push('---');
    lines.push('');
    lines.push(`## ${escapeMarkdownMetadata(record.title || 'Untitled record')}`);
    lines.push('');
    if (record.provenance.sanitizedUrl) {
      lines.push(`- Source: \`${record.provenance.sanitizedUrl.replace(/`/g, '')}\``);
    }
    lines.push(`- Mode: ${record.mode}`);
    lines.push(`- Strategy: ${record.strategy}`);
    lines.push(`- Edited: ${record.isEdited ? 'yes' : 'no'}`);
    lines.push(`- Captured at: ${formatSafeTimestamp(record.provenance.capturedAt)}`);
    lines.push(`- Saved at: ${formatSafeTimestamp(record.provenance.savedAt)}`);
    lines.push('');
    // Fence captured content as literal text so untrusted markup/headings cannot alter Markdown structure.
    lines.push(fenceTextSafely(record.text));
  }

  lines.push('');
  return lines.join('\n');
}

export function buildSafeExportFilename(datasetName: string, extension: 'json' | 'md'): string {
  const slug = datasetName
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `dataharbor-${slug || 'dataset'}.${extension}`;
}
