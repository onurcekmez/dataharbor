import {
  sanitizeStoredProvenanceUrl,
  validateStructuredRecordValues,
  type Dataset,
  type FieldColumn,
  type StoredFieldValue,
  type StoredFieldsRecord,
  type StoredListRecord,
  type StoredRecord,
  type StoredTextRecord,
} from '../contracts/storage';

export interface CsvExportOptions {
  /** Prepend UTF-8 BOM (\uFEFF) for desktop Excel compatibility. Defaults to false. */
  includeBom?: boolean;
}

export const DEFAULT_CSV_OPTIONS: Required<CsvExportOptions> = {
  includeBom: false,
};

export interface CsvFormatResult {
  content: string;
  delimiter: ',';
  bomIncluded: boolean;
  neutralizedCellCount: number;
  neutralizedHeaderCount: number;
}

const UNICODE_WS_OR_FORMAT = /^[\s\p{Cf}]/u;
const FORMULA_INITIATORS = new Set(['=', '+', '-', '@', '\uFF1D', '\uFF0B', '\uFF0D', '\uFF20']);

function isControlCodePoint(codePoint: number): boolean {
  return (codePoint >= 0x00 && codePoint <= 0x1f) || (codePoint >= 0x7f && codePoint <= 0x9f);
}

/**
 * Returns true if an untrusted string could be interpreted as a spreadsheet formula
 * or control prefix when imported into Excel, Google Sheets, LibreOffice, or similar tools:
 * - Standalone or leading tab (\t), CR (\r), LF (\n), or BOM (\uFEFF), including when
 *   preceded by Unicode whitespace, format characters (Cf, BMP and supplementary), or
 *   C0/C1 control characters.
 * - Optional leading Unicode whitespace, format characters (Cf: zero-width/bidi/BOM/
 *   supplementary format controls), and C0/C1 control characters followed by ASCII or
 *   full-width formula initiators (=, +, -, @, ＝, ＋, －, ＠).
 *
 * Uses code-point-aware iteration so supplementary Unicode format characters (e.g.
 * U+110BD, U+1BCA0, U+1D173, U+E0001) are never split across UTF-16 surrogates.
 *
 * Note: Leading apostrophe neutralization is a conservative defense, not a universal
 * guarantee across every spreadsheet application, locale-dependent delimiter import,
 * or save/reopen cycle.
 */
function startsWithFormulaTrigger(raw: string): boolean {
  if (raw.length === 0) {
    return false;
  }
  for (const ch of raw) {
    if (ch === '\t' || ch === '\r' || ch === '\n' || ch === '\uFEFF') {
      return true;
    }
    const codePoint = ch.codePointAt(0)!;
    if (isControlCodePoint(codePoint) || UNICODE_WS_OR_FORMAT.test(ch)) {
      continue;
    }
    return FORMULA_INITIATORS.has(ch);
  }
  return false;
}

const TEXT_RESERVED_HEADERS = [
  'record_id',
  'title',
  'text',
  'mode',
  'strategy',
  'is_edited',
  'warnings',
  'source_url',
  'captured_at',
  'saved_at',
] as const;

const FIELDS_RESERVED_HEADERS = [
  'record_id',
  'title',
  'source_url',
  'captured_at',
  'saved_at',
  'template_name',
  'template_revision',
  'record_warnings',
] as const;

const LIST_RESERVED_HEADERS = [
  'row_index',
  'row_number',
  ...FIELDS_RESERVED_HEADERS,
] as const;

interface NeutralizeResult {
  value: string;
  neutralized: boolean;
}

function neutralizeUntrustedString(raw: string): NeutralizeResult {
  if (startsWithFormulaTrigger(raw)) {
    return { value: `'${raw}`, neutralized: true };
  }
  return { value: raw, neutralized: false };
}

function quoteCsvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatSafeTimestamp(raw: string): string {
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) {
    return 'invalid-date';
  }
  return new Date(parsed).toISOString();
}

function formatFiniteNumberBare(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error('corrupted-record-value');
  }
  return Object.is(value, -0) ? '0' : String(value);
}

function formatPositiveIntegerBare(value: number): string {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error('invalid-row-index');
  }
  return String(value);
}

function allocateUniqueHeader(
  rawHeader: string,
  usedKeys: Set<string>,
  counters: { headers: number },
): string {
  const normalizedBase = rawHeader.normalize('NFC');
  const first = neutralizeUntrustedString(normalizedBase);
  let candidate = first.value;
  let wasNeutralized = first.neutralized;
  let suffix = 2;

  while (usedKeys.has(candidate.toLocaleLowerCase('en-US'))) {
    const suffixed = neutralizeUntrustedString(`${normalizedBase} (${suffix})`);
    candidate = suffixed.value;
    wasNeutralized = wasNeutralized || suffixed.neutralized;
    suffix += 1;
  }

  usedKeys.add(candidate.toLocaleLowerCase('en-US'));
  if (wasNeutralized) {
    counters.headers += 1;
  }
  return candidate;
}

function assertValidStructuredValues(
  columns: ReadonlyArray<FieldColumn>,
  values: ReadonlyArray<StoredFieldValue>,
): Map<string, StoredFieldValue> {
  const err = validateStructuredRecordValues(columns, values);
  if (err !== null) {
    throw new Error(err);
  }
  return new Map(values.map((entry) => [entry.fieldId, entry]));
}

function assertRecordsBelongToDataset(dataset: Dataset, records: ReadonlyArray<StoredRecord>): void {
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

export function formatExportCsv(
  dataset: Dataset,
  records: ReadonlyArray<StoredRecord>,
  options: CsvExportOptions = {},
): CsvFormatResult {
  assertRecordsBelongToDataset(dataset, records);

  const includeBom = options.includeBom === true;
  const counters = { cells: 0, headers: 0 };

  const formatUntrustedCell = (raw: string): string => {
    const res = neutralizeUntrustedString(raw);
    if (res.neutralized) {
      counters.cells += 1;
    }
    return quoteCsvField(res.value);
  };

  const formatSanitizedUrlCell = (rawUrl: string | null): string => {
    const sanitized = sanitizeStoredProvenanceUrl(rawUrl);
    if (!sanitized) {
      return '';
    }
    return formatUntrustedCell(sanitized);
  };

  const headers: string[] = [];
  const rows: string[][] = [];

  if (dataset.kind === 'text') {
    const usedKeys = new Set<string>();
    for (const h of TEXT_RESERVED_HEADERS) {
      headers.push(allocateUniqueHeader(h, usedKeys, counters));
    }

    for (const record of records as ReadonlyArray<StoredTextRecord>) {
      // Allowlist projection only — never read operationId, payloadHash, runId,
      // dedupeKey, recordRevision, updatedAt, lastOperationId, or originalText.
      rows.push([
        formatUntrustedCell(record.id),
        formatUntrustedCell(record.title),
        formatUntrustedCell(record.text),
        formatUntrustedCell(record.mode),
        formatUntrustedCell(record.strategy),
        record.isEdited ? 'true' : 'false',
        formatUntrustedCell(record.warnings.join('; ')),
        formatSanitizedUrlCell(record.provenance.sanitizedUrl),
        formatUntrustedCell(formatSafeTimestamp(record.provenance.capturedAt)),
        formatUntrustedCell(formatSafeTimestamp(record.provenance.savedAt)),
      ]);
    }
  } else {
    const isList = dataset.kind === 'list';
    const reserved = isList ? LIST_RESERVED_HEADERS : FIELDS_RESERVED_HEADERS;
    const usedKeys = new Set<string>();

    for (const h of reserved) {
      headers.push(allocateUniqueHeader(h, usedKeys, counters));
    }

    // Reserve and deduplicate every column and companion metadata header AFTER
    // normalization and formula neutralization.
    for (const col of dataset.columns) {
      const colName = col.name.normalize('NFC');
      headers.push(allocateUniqueHeader(colName, usedKeys, counters));
      headers.push(allocateUniqueHeader(`${colName} [status]`, usedKeys, counters));
      headers.push(allocateUniqueHeader(`${colName} [raw]`, usedKeys, counters));
      headers.push(allocateUniqueHeader(`${colName} [warnings]`, usedKeys, counters));
    }

    for (const record of records as ReadonlyArray<StoredFieldsRecord | StoredListRecord>) {
      const entryMap = assertValidStructuredValues(dataset.columns, record.values);
      const row: string[] = [];

      if (isList) {
        const listRec = record as StoredListRecord;
        row.push(formatPositiveIntegerBare(listRec.rowIndex));
        row.push(formatPositiveIntegerBare(listRec.rowIndex + 1));
      }

      const templateName = record.template ? record.template.templateName : '';
      const templateRevision = record.template
        ? Number.isInteger(record.template.templateRevision) && record.template.templateRevision > 0
          ? String(record.template.templateRevision)
          : (() => {
              throw new Error('corrupted-record-value');
            })()
        : '';

      // Allowlist projection only — omit operationId, batchOperationId, payloadHash,
      // runId, dedupeKey, recordRevision, updatedAt, lastOperationId, selectors, refs.
      row.push(formatUntrustedCell(record.id));
      row.push(formatUntrustedCell(record.title));
      row.push(formatSanitizedUrlCell(record.provenance.sanitizedUrl));
      row.push(formatUntrustedCell(formatSafeTimestamp(record.provenance.capturedAt)));
      row.push(formatUntrustedCell(formatSafeTimestamp(record.provenance.savedAt)));
      row.push(formatUntrustedCell(templateName));
      row.push(templateRevision);
      row.push(formatUntrustedCell(record.warnings.join('; ')));

      for (const col of dataset.columns) {
        const entry = entryMap.get(col.id)!;
        if (entry.value === null) {
          row.push('');
        } else if (
          col.dataType === 'number' &&
          entry.status === 'ok' &&
          typeof entry.value === 'number'
        ) {
          // Legitimate validated finite numbers stay bare numeric literals (including negative values).
          row.push(formatFiniteNumberBare(entry.value));
        } else if (typeof entry.value === 'string') {
          row.push(formatUntrustedCell(entry.value));
        } else {
          throw new Error('corrupted-record-value');
        }

        row.push(formatUntrustedCell(entry.status));
        row.push(entry.rawValue === null ? '' : formatUntrustedCell(entry.rawValue));
        row.push(formatUntrustedCell(entry.warnings.join('; ')));
      }

      rows.push(row);
    }
  }

  const lines = [headers.map(quoteCsvField).join(','), ...rows.map((row) => row.join(','))];
  const body = `${lines.join('\r\n')}\r\n`;

  return {
    content: includeBom ? `\uFEFF${body}` : body,
    delimiter: ',',
    bomIncluded: includeBom,
    neutralizedCellCount: counters.cells,
    neutralizedHeaderCount: counters.headers,
  };
}
