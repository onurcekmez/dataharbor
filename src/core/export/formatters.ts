import {
  FIELDS_EXPORT_SCHEMA_VERSION,
  LIST_EXPORT_SCHEMA_VERSION,
  TEXT_EXPORT_SCHEMA_VERSION,
  sanitizeStoredProvenanceUrl,
  type Dataset,
  type FieldColumn,
  type FieldsDataset,
  type ListDataset,
  type StoredFieldValue,
  type StoredFieldsRecord,
  type StoredListRecord,
  type StoredRecord,
  type StoredTextRecord,
  type TextDataset,
} from '../contracts/storage';

export interface ExportedTextRecord {
  id: string;
  mode: StoredTextRecord['mode'];
  strategy: StoredTextRecord['strategy'];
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

export interface ExportedFieldsRecord {
  id: string;
  mode: 'fields';
  title: string;
  values: StoredFieldValue[];
  warnings: string[];
  provenance: {
    sanitizedUrl: string | null;
    capturedAt: string;
    savedAt: string;
  };
  template?: {
    templateId: string;
    templateRevision: number;
    templateName: string;
  };
}

export interface TextDatasetJsonExport {
  schemaVersion: typeof TEXT_EXPORT_SCHEMA_VERSION;
  exportedAt: string;
  scope: 'dataset' | 'record';
  dataset: {
    id: string;
    name: string;
    kind: 'text';
    recordCount: number;
    createdAt: string;
    updatedAt: string;
  };
  records: ExportedTextRecord[];
}

export interface FieldsDatasetJsonExport {
  schemaVersion: typeof FIELDS_EXPORT_SCHEMA_VERSION;
  exportedAt: string;
  scope: 'dataset' | 'record';
  dataset: {
    id: string;
    name: string;
    kind: 'fields';
    columns: FieldColumn[];
    recordCount: number;
    createdAt: string;
    updatedAt: string;
  };
  records: ExportedFieldsRecord[];
}

export interface ExportedListRecord {
  id: string;
  mode: 'list';
  rowIndex: number;
  title: string;
  values: StoredFieldValue[];
  warnings: string[];
  provenance: {
    sanitizedUrl: string | null;
    capturedAt: string;
    savedAt: string;
  };
  template?: {
    templateId: string;
    templateRevision: number;
    templateName: string;
  };
}

export interface ListDatasetJsonExport {
  schemaVersion: typeof LIST_EXPORT_SCHEMA_VERSION;
  exportedAt: string;
  scope: 'dataset' | 'record';
  dataset: {
    id: string;
    name: string;
    kind: 'list';
    columns: FieldColumn[];
    recordCount: number;
    createdAt: string;
    updatedAt: string;
  };
  records: ExportedListRecord[];
}

export type DatasetJsonExport =
  | TextDatasetJsonExport
  | FieldsDatasetJsonExport
  | ListDatasetJsonExport;

function assertRecordsBelongToDataset(dataset: Dataset, records: StoredRecord[]): void {
  for (const record of records) {
    if (record.datasetId !== dataset.id) {
      throw new Error('dataset-record-mismatch');
    }
    const recordKind = record.recordKind ?? 'text';
    if (recordKind !== dataset.kind) {
      throw new Error('dataset-record-kind-mismatch');
    }
  }
}

function toExportedTextRecord(record: StoredTextRecord): ExportedTextRecord {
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

function toExportedFieldsRecord(record: StoredFieldsRecord): ExportedFieldsRecord {
  // Intentionally omit internal operationId, payloadHash, runId, selectors, and ephemeral refs.
  return {
    id: record.id,
    mode: 'fields',
    title: record.title,
    values: record.values.map((v) => ({
      fieldId: v.fieldId,
      value: v.value,
      status: v.status,
      rawValue: v.rawValue,
      warnings: [...v.warnings],
    })),
    warnings: [...record.warnings],
    provenance: {
      sanitizedUrl: sanitizeStoredProvenanceUrl(record.provenance.sanitizedUrl),
      capturedAt: record.provenance.capturedAt,
      savedAt: record.provenance.savedAt,
    },
    ...(record.template ? { template: { ...record.template } } : {}),
  };
}

function toExportedListRecord(record: StoredListRecord): ExportedListRecord {
  // Intentionally omit internal operationId, batchOperationId, payloadHash, runId,
  // selectors, and ephemeral picker/scope identifiers from user exports.
  return {
    id: record.id,
    mode: 'list',
    rowIndex: record.rowIndex,
    title: record.title,
    values: record.values.map((v) => ({
      fieldId: v.fieldId,
      value: v.value,
      status: v.status,
      rawValue: v.rawValue,
      warnings: [...v.warnings],
    })),
    warnings: [...record.warnings],
    provenance: {
      sanitizedUrl: sanitizeStoredProvenanceUrl(record.provenance.sanitizedUrl),
      capturedAt: record.provenance.capturedAt,
      savedAt: record.provenance.savedAt,
    },
    ...(record.template ? { template: { ...record.template } } : {}),
  };
}

export function buildExportBundle(
  dataset: Dataset,
  records: StoredRecord[],
  scope: 'dataset' | 'record',
  exportedAt = new Date().toISOString(),
): DatasetJsonExport {
  assertRecordsBelongToDataset(dataset, records);

  if (dataset.kind === 'list') {
    const listDataset: ListDataset = dataset;
    return {
      schemaVersion: LIST_EXPORT_SCHEMA_VERSION,
      exportedAt,
      scope,
      dataset: {
        id: listDataset.id,
        name: listDataset.name,
        kind: 'list',
        columns: listDataset.columns.map((c) => ({ ...c })),
        recordCount: records.length,
        createdAt: listDataset.createdAt,
        updatedAt: listDataset.updatedAt,
      },
      records: (records as StoredListRecord[]).map(toExportedListRecord),
    };
  }

  if (dataset.kind === 'fields') {
    const fieldsDataset: FieldsDataset = dataset;
    return {
      schemaVersion: FIELDS_EXPORT_SCHEMA_VERSION,
      exportedAt,
      scope,
      dataset: {
        id: fieldsDataset.id,
        name: fieldsDataset.name,
        kind: 'fields',
        columns: fieldsDataset.columns.map((c) => ({ ...c })),
        recordCount: records.length,
        createdAt: fieldsDataset.createdAt,
        updatedAt: fieldsDataset.updatedAt,
      },
      records: (records as StoredFieldsRecord[]).map(toExportedFieldsRecord),
    };
  }

  const textDataset: TextDataset = dataset;
  // Preserve legacy text JSON export schemaVersion (1) and shape unchanged.
  return {
    schemaVersion: TEXT_EXPORT_SCHEMA_VERSION,
    exportedAt,
    scope,
    dataset: {
      id: textDataset.id,
      name: textDataset.name,
      kind: 'text',
      recordCount: records.length,
      createdAt: textDataset.createdAt,
      updatedAt: textDataset.updatedAt,
    },
    records: (records as StoredTextRecord[]).map(toExportedTextRecord),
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

  const schemaVersion =
    dataset.kind === 'list'
      ? LIST_EXPORT_SCHEMA_VERSION
      : dataset.kind === 'fields'
        ? FIELDS_EXPORT_SCHEMA_VERSION
        : TEXT_EXPORT_SCHEMA_VERSION;
  const lines: string[] = [];
  lines.push(`# ${escapeMarkdownMetadata(dataset.name)}`);
  lines.push('');
  lines.push(`- Dataset kind: ${dataset.kind}`);
  lines.push(`- Schema version: ${schemaVersion}`);
  lines.push(`- Export scope: ${scope}`);
  lines.push(`- Record count: ${records.length}`);
  lines.push(`- Exported at: ${formatSafeTimestamp(exportedAt)}`);

  if (dataset.kind === 'list') {
    const colMap = new Map<string, FieldColumn>(dataset.columns.map((c) => [c.id, c]));
    lines.push(`- Columns: ${dataset.columns.map((c) => escapeMarkdownMetadata(c.name)).join(', ')}`);

    for (const raw of records as StoredListRecord[]) {
      const record = toExportedListRecord(raw);
      lines.push('');
      lines.push('---');
      lines.push('');
      lines.push(`## Row ${record.rowIndex + 1} — ${escapeMarkdownMetadata(record.title || 'Untitled record')}`);
      lines.push('');
      if (record.provenance.sanitizedUrl) {
        lines.push(`- Source: \`${record.provenance.sanitizedUrl.replace(/`/g, '')}\``);
      }
      lines.push(`- Mode: list`);
      if (record.template) {
        lines.push(
          `- Template: ${escapeMarkdownMetadata(record.template.templateName)} (rev ${record.template.templateRevision})`,
        );
      }
      lines.push(`- Row index: ${record.rowIndex}`);
      lines.push(`- Captured at: ${formatSafeTimestamp(record.provenance.capturedAt)}`);
      lines.push(`- Saved at: ${formatSafeTimestamp(record.provenance.savedAt)}`);
      if (record.warnings.length > 0) {
        lines.push(`- Record warnings: ${record.warnings.map(escapeMarkdownMetadata).join(', ')}`);
      }

      for (const entry of record.values) {
        const col = colMap.get(entry.fieldId);
        const colLabel = escapeMarkdownMetadata(col?.name ?? entry.fieldId);
        const typeLabel = col?.dataType ?? 'text';
        lines.push('');
        lines.push(`### ${colLabel} (${typeLabel})`);
        lines.push(`- Status: ${escapeMarkdownMetadata(entry.status)}`);
        if (entry.warnings.length > 0) {
          lines.push(`- Warnings: ${entry.warnings.map(escapeMarkdownMetadata).join(', ')}`);
        }
        if (entry.value === null) {
          lines.push(`- Value: null`);
        } else if (typeof entry.value === 'number') {
          lines.push(`- Value: ${String(entry.value)}`);
        } else {
          lines.push('');
          lines.push(fenceTextSafely(entry.value));
        }
        if (entry.rawValue !== null) {
          lines.push('');
          lines.push('Raw value:');
          lines.push(fenceTextSafely(entry.rawValue));
        }
      }
    }

    lines.push('');
    return lines.join('\n');
  }

  if (dataset.kind === 'fields') {
    const colMap = new Map<string, FieldColumn>(dataset.columns.map((c) => [c.id, c]));
    lines.push(`- Columns: ${dataset.columns.map((c) => escapeMarkdownMetadata(c.name)).join(', ')}`);

    for (const raw of records as StoredFieldsRecord[]) {
      const record = toExportedFieldsRecord(raw);
      lines.push('');
      lines.push('---');
      lines.push('');
      lines.push(`## ${escapeMarkdownMetadata(record.title || 'Untitled record')}`);
      lines.push('');
      if (record.provenance.sanitizedUrl) {
        lines.push(`- Source: \`${record.provenance.sanitizedUrl.replace(/`/g, '')}\``);
      }
      lines.push(`- Mode: fields`);
      if (record.template) {
        lines.push(
          `- Template: ${escapeMarkdownMetadata(record.template.templateName)} (rev ${record.template.templateRevision})`,
        );
      }
      lines.push(`- Captured at: ${formatSafeTimestamp(record.provenance.capturedAt)}`);
      lines.push(`- Saved at: ${formatSafeTimestamp(record.provenance.savedAt)}`);
      if (record.warnings.length > 0) {
        lines.push(`- Record warnings: ${record.warnings.map(escapeMarkdownMetadata).join(', ')}`);
      }

      for (const entry of record.values) {
        const col = colMap.get(entry.fieldId);
        const colLabel = escapeMarkdownMetadata(col?.name ?? entry.fieldId);
        const typeLabel = col?.dataType ?? 'text';
        lines.push('');
        lines.push(`### ${colLabel} (${typeLabel})`);
        lines.push(`- Status: ${escapeMarkdownMetadata(entry.status)}`);
        if (entry.warnings.length > 0) {
          lines.push(`- Warnings: ${entry.warnings.map(escapeMarkdownMetadata).join(', ')}`);
        }
        if (entry.value === null) {
          lines.push(`- Value: null`);
        } else if (typeof entry.value === 'number') {
          lines.push(`- Value: ${String(entry.value)}`);
        } else {
          // Fence captured string content as literal text so untrusted markup cannot alter Markdown structure.
          lines.push('');
          lines.push(fenceTextSafely(entry.value));
        }
        if (entry.rawValue !== null) {
          lines.push('');
          lines.push('Raw value:');
          lines.push(fenceTextSafely(entry.rawValue));
        }
      }
    }

    lines.push('');
    return lines.join('\n');
  }

  for (const raw of records as StoredTextRecord[]) {
    const record = toExportedTextRecord(raw);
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
