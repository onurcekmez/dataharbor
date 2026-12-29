import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ListRecordsResponseSchema,
  type Dataset,
  type FieldColumn,
  type StoredFieldsRecord,
  type StoredListRecord,
  type StoredRecord,
} from '../core/contracts/storage';
import {
  buildSafeExportFilename,
  formatExportJson,
  formatExportMarkdown,
} from '../core/export/formatters';

interface DatasetsViewProps {
  datasets: Dataset[];
  loading: boolean;
  loadError: string | null;
  onRefresh: () => Promise<void>;
}

function triggerDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DatasetsView({ datasets, loading, loadError, onRefresh }: DatasetsViewProps) {
  const { t } = useTranslation();
  const [selectedDatasetId, setSelectedDatasetId] = useState<string | null>(null);
  const [records, setRecords] = useState<StoredRecord[]>([]);
  const [recordsLoading, setRecordsLoading] = useState(false);
  const [recordsError, setRecordsError] = useState<string | null>(null);
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);

  const selectedDatasetIdRef = useRef<string | null>(null);
  const recordsRequestIdRef = useRef(0);

  const selectedDataset = datasets.find((ds) => ds.id === selectedDatasetId) ?? null;
  const scopedRecords =
    selectedDataset && !recordsLoading && !recordsError
      ? records.filter(
          (rec) =>
            rec.datasetId === selectedDataset.id &&
            (rec.recordKind ?? 'text') === selectedDataset.kind,
        )
      : [];
  const selectedRecord = scopedRecords.find((rec) => rec.id === selectedRecordId) ?? null;

  const loadRecords = useCallback(
    async (datasetId: string) => {
      const reqId = recordsRequestIdRef.current + 1;
      recordsRequestIdRef.current = reqId;
      selectedDatasetIdRef.current = datasetId;
      setRecords([]);
      setSelectedRecordId(null);
      setRecordsError(null);
      setRecordsLoading(true);
      setFeedback(null);

      try {
        const raw = await chrome.runtime.sendMessage({
          type: 'LIST_RECORDS',
          datasetId,
        });

        // Ignore stale responses from a previously opened dataset.
        if (reqId !== recordsRequestIdRef.current || selectedDatasetIdRef.current !== datasetId) {
          return;
        }

        const parsed = ListRecordsResponseSchema.safeParse(raw);
        if (
          !parsed.success ||
          !parsed.data.ok ||
          parsed.data.datasetId !== datasetId ||
          parsed.data.records.some((rec) => rec.datasetId !== datasetId)
        ) {
          setRecords([]);
          setRecordsError(t('datasets.loadError'));
          return;
        }

        setRecords(parsed.data.records);
      } catch {
        if (reqId !== recordsRequestIdRef.current || selectedDatasetIdRef.current !== datasetId) {
          return;
        }
        setRecords([]);
        setRecordsError(t('datasets.loadError'));
      } finally {
        if (reqId === recordsRequestIdRef.current && selectedDatasetIdRef.current === datasetId) {
          setRecordsLoading(false);
        }
      }
    },
    [t],
  );

  useEffect(() => {
    if (selectedDatasetId) {
      void loadRecords(selectedDatasetId);
    } else {
      recordsRequestIdRef.current += 1;
      selectedDatasetIdRef.current = null;
      setRecords([]);
      setSelectedRecordId(null);
      setRecordsError(null);
      setRecordsLoading(false);
    }
  }, [loadRecords, selectedDatasetId]);

  const handleCopy = async (content: string) => {
    setFeedback(null);
    try {
      await navigator.clipboard.writeText(content);
      setFeedback({ kind: 'success', message: t('datasets.copied') });
    } catch {
      setFeedback({ kind: 'error', message: t('datasets.copyFailed') });
    }
  };

  const handleDownload = (content: string, extension: 'json' | 'md', datasetName: string) => {
    setFeedback(null);
    try {
      const mimeType =
        extension === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8';
      triggerDownload(content, buildSafeExportFilename(datasetName, extension), mimeType);
      setFeedback({ kind: 'success', message: t('datasets.downloaded') });
    } catch {
      setFeedback({ kind: 'error', message: t('datasets.downloadFailed') });
    }
  };

  const formatRecordCount = (count: number) =>
    count === 1 ? t('datasets.recordCountOne') : t('datasets.recordCount', { count });

  const kindBadge = (kind: Dataset['kind']) => (
    <span
      className={`dh-status ${
        kind === 'fields' || kind === 'list' ? 'dh-status-ready' : 'dh-status-neutral'
      }`}
    >
      {kind === 'list'
        ? t('datasets.kindList')
        : kind === 'fields'
          ? t('datasets.kindFields')
          : t('datasets.kindText')}
    </span>
  );

  const dataTypeLabel = (dataType: FieldColumn['dataType']): string => {
    if (dataType === 'number') return t('fields.typeNumber');
    if (dataType === 'url') return t('fields.typeUrl');
    return t('fields.typeText');
  };

  const fieldStatusLabel = (status: StoredFieldsRecord['values'][number]['status']): string => {
    if (status === 'ok') return t('fields.resultOk');
    if (status === 'missing') return t('fields.resultMissing');
    if (status === 'ambiguous') return t('fields.resultAmbiguous');
    if (status === 'invalid-number') return t('fields.resultInvalidNumber');
    if (status === 'invalid-url') return t('fields.resultInvalidUrl');
    if (status === 'excluded-target') return t('fields.resultExcluded');
    if (status === 'limit-exceeded') return t('fields.resultLimitExceeded');
    return t('fields.matchInvalid');
  };

  const warningLabel = (warning: string): string => {
    if (warning === 'fragile-selector') return t('fields.warningFragile');
    if (warning === 'target-removed') return t('fields.warningTargetRemoved');
    if (warning === 'target-hidden') return t('fields.warningTargetHidden');
    if (warning === 'target-replaced') return t('fields.warningTargetReplaced');
    if (warning === 'multiple-links-skipped') return t('fields.warningMultipleLinks');
    if (warning === 'multiple-images-skipped') return t('fields.warningMultipleImages');
    if (warning === 'unsafe-link-skipped') return t('fields.warningUnsafeLink');
    if (warning === 'unsafe-image-skipped') return t('fields.warningUnsafeImage');
    if (warning === 'missing-match') return t('fields.warningMissingMatch');
    if (warning === 'missing-value') return t('fields.warningMissingValue');
    if (warning === 'multiple-matches') return t('fields.warningMultipleMatches');
    if (warning === 'invalid-number') return t('fields.warningInvalidNumber');
    if (warning === 'number-precision-loss') return t('fields.warningNumberPrecision');
    if (warning === 'invalid-url') return t('fields.warningInvalidUrl');
    if (warning === 'excluded-target') return t('fields.warningExcludedTarget');
    if (warning === 'value-too-large') return t('fields.warningValueTooLarge');
    if (warning === 'total-size-limit-exceeded') return t('fields.warningTotalLimit');
    if (
      warning === 'invalid-selector-syntax' ||
      warning === 'empty-selector' ||
      warning === 'selector-too-long'
    ) {
      return t('fields.matchInvalid');
    }
    return warning;
  };

  const renderStructuredRecord = (
    record: StoredFieldsRecord | StoredListRecord,
    columns: FieldColumn[],
  ) => {
    const colMap = new Map(columns.map((c) => [c.id, c]));
    return (
      <ul className="dh-field-list">
        {record.values.map((entry) => {
          const col = colMap.get(entry.fieldId);
          const label = col?.name ?? entry.fieldId;
          const dataType = col?.dataType ?? 'text';
          const isOk = entry.status === 'ok';
          const isError =
            entry.status === 'ambiguous' ||
            entry.status === 'excluded-target' ||
            entry.status === 'invalid-selector' ||
            entry.status === 'limit-exceeded';
          return (
            <li key={entry.fieldId} className="dh-result-row">
              <div className="dh-card-header">
                <strong className="dh-list-item-title">{label}</strong>
                <div className="dh-badge-group">
                  <span className="dh-status dh-status-neutral">{dataTypeLabel(dataType)}</span>
                  <span
                    className={`dh-status ${
                      isOk ? 'dh-status-ready' : isError ? 'dh-status-error' : 'dh-status-warning'
                    }`}
                  >
                    {fieldStatusLabel(entry.status)}
                  </span>
                </div>
              </div>
              <div className="dh-result-value">
                {entry.value === null ? (
                  <span className="dh-null-value">null</span>
                ) : typeof entry.value === 'number' ? (
                  <code className="dh-code-block">{String(entry.value)}</code>
                ) : dataType === 'url' ? (
                  <code className="dh-code-block">{entry.value}</code>
                ) : (
                  <pre className="dh-pre dh-pre-compact">{entry.value}</pre>
                )}
              </div>
              {entry.rawValue !== null && (
                <dl className="dh-meta">
                  <dt>{t('fields.rawValueLabel')}</dt>
                  <dd className="dh-meta-plain">{entry.rawValue}</dd>
                </dl>
              )}
              {entry.warnings.length > 0 && (
                <p className="dh-text-muted">{entry.warnings.map(warningLabel).join(' · ')}</p>
              )}
            </li>
          );
        })}
      </ul>
    );
  };

  if (!selectedDataset) {
    return (
      <section className="dh-card" aria-labelledby="dh-datasets-heading">
        <div className="dh-card-header">
          <h2 id="dh-datasets-heading" className="dh-card-title">
            {t('datasets.heading')}
          </h2>
          <button
            type="button"
            className="dh-btn dh-btn-small"
            disabled={loading}
            onClick={() => void onRefresh()}
          >
            {t('datasets.refresh')}
          </button>
        </div>

        {loading && <p className="dh-text-muted">{t('datasets.loading')}</p>}
        {loadError && (
          <p className="dh-alert dh-alert-error" role="alert">
            {loadError}
          </p>
        )}
        {!loading && !loadError && datasets.length === 0 && (
          <p className="dh-text-muted">{t('datasets.empty')}</p>
        )}

        {datasets.length > 0 && (
          <ul className="dh-list">
            {datasets.map((ds) => (
              <li key={ds.id}>
                <button
                  type="button"
                  className="dh-list-item-btn"
                  onClick={() => {
                    setRecords([]);
                    setSelectedRecordId(null);
                    setRecordsError(null);
                    setSelectedDatasetId(ds.id);
                  }}
                >
                  <div className="dh-card-header">
                    <span className="dh-list-item-title">{ds.name}</span>
                    {kindBadge(ds.kind)}
                  </div>
                  <span className="dh-list-item-meta">
                    {formatRecordCount(ds.recordCount)}
                    {ds.kind === 'fields' || ds.kind === 'list'
                      ? ` · ${t('datasets.columnCount', { count: ds.columns.length })}`
                      : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    );
  }

  const exportRecords = selectedRecord ? [selectedRecord] : scopedRecords;
  const exportScope = selectedRecord ? 'record' : 'dataset';
  const canExport = !recordsLoading && !recordsError && exportRecords.length > 0;

  return (
    <section className="dh-card" aria-labelledby="dh-dataset-detail-heading">
      <div className="dh-card-header">
        <div className="dh-badge-group">
          <h2 id="dh-dataset-detail-heading" className="dh-card-title">
            {selectedDataset.name}
          </h2>
          {kindBadge(selectedDataset.kind)}
        </div>
        <button
          type="button"
          className="dh-btn dh-btn-small"
          onClick={() => {
            if (selectedRecord) {
              setSelectedRecordId(null);
              setFeedback(null);
            } else {
              recordsRequestIdRef.current += 1;
              selectedDatasetIdRef.current = null;
              setRecords([]);
              setRecordsError(null);
              setSelectedDatasetId(null);
              setFeedback(null);
            }
          }}
        >
          {selectedRecord ? t('datasets.recordsHeading') : t('datasets.backToList')}
        </button>
      </div>

      {(selectedDataset.kind === 'fields' || selectedDataset.kind === 'list') && !selectedRecord && (
        <p className="dh-text-muted">
          {t('datasets.columnsLabel')}: {selectedDataset.columns.map((c) => c.name).join(', ')}
        </p>
      )}

      <p className="dh-text-muted">
        {selectedRecord
          ? t('datasets.scopeRecord')
          : scopedRecords.length === 1
            ? t('datasets.scopeDatasetOne', { name: selectedDataset.name })
            : t('datasets.scopeDataset', { name: selectedDataset.name, count: scopedRecords.length })}
      </p>

      <div className="dh-actions">
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={!canExport}
          onClick={() =>
            void handleCopy(formatExportJson(selectedDataset, exportRecords, exportScope))
          }
        >
          {t('datasets.copyJson')}
        </button>
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={!canExport}
          onClick={() =>
            handleDownload(
              formatExportJson(selectedDataset, exportRecords, exportScope),
              'json',
              selectedDataset.name,
            )
          }
        >
          {t('datasets.downloadJson')}
        </button>
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={!canExport}
          onClick={() =>
            void handleCopy(formatExportMarkdown(selectedDataset, exportRecords, exportScope))
          }
        >
          {t('datasets.copyMarkdown')}
        </button>
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={!canExport}
          onClick={() =>
            handleDownload(
              formatExportMarkdown(selectedDataset, exportRecords, exportScope),
              'md',
              selectedDataset.name,
            )
          }
        >
          {t('datasets.downloadMarkdown')}
        </button>
      </div>

      {recordsError && (
        <p className="dh-alert dh-alert-error" role="alert">
          {recordsError}
        </p>
      )}

      {feedback && (
        <p
          className={`dh-alert ${feedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'}`}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          {feedback.message}
        </p>
      )}

      {recordsLoading && <p className="dh-text-muted">{t('datasets.loading')}</p>}

      {!recordsLoading && !recordsError && !selectedRecord && scopedRecords.length === 0 && (
        <p className="dh-text-muted">{t('datasets.emptyRecords')}</p>
      )}

      {!recordsLoading && !recordsError && !selectedRecord && scopedRecords.length > 0 && (
        <ul className="dh-list">
          {scopedRecords.map((rec) => (
            <li key={rec.id}>
              <button
                type="button"
                className="dh-list-item-btn"
                onClick={() => {
                  setFeedback(null);
                  setSelectedRecordId(rec.id);
                }}
              >
                <span className="dh-list-item-title">
                  {rec.recordKind === 'list'
                    ? `${t('datasets.rowLabel', { index: rec.rowIndex + 1 })} · ${rec.title || t('datasets.untitled')}`
                    : rec.title || t('datasets.untitled')}
                </span>
                <span className="dh-list-item-meta">
                  {rec.recordKind === 'list'
                    ? `${rec.provenance.sanitizedUrl ?? 'list'} · ${t('datasets.fieldsSummary', {
                        ok: rec.values.filter((v) => v.status === 'ok').length,
                        total: rec.values.length,
                      })}`
                    : rec.recordKind === 'fields'
                      ? `${rec.provenance.sanitizedUrl ?? 'fields'} · ${t('datasets.fieldsSummary', {
                          ok: rec.values.filter((v) => v.status === 'ok').length,
                          total: rec.values.length,
                        })}`
                      : `${rec.provenance.sanitizedUrl ?? rec.strategy}${rec.isEdited ? ` · ${t('datasets.edited')}` : ''}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {selectedRecord && (
        <>
          <dl className="dh-meta">
            <dt>{t('capture.titleLabel')}</dt>
            <dd className="dh-meta-plain">{selectedRecord.title || t('datasets.untitled')}</dd>
            {selectedRecord.recordKind === 'list' && (
              <>
                <dt>{t('datasets.recordsHeading')}</dt>
                <dd className="dh-meta-plain">
                  {t('datasets.rowLabel', { index: selectedRecord.rowIndex + 1 })}
                </dd>
              </>
            )}
            {(selectedRecord.recordKind === 'fields' || selectedRecord.recordKind === 'list') &&
              selectedRecord.template && (
                <>
                  <dt>{t('templates.provenanceLabel')}</dt>
                  <dd className="dh-meta-plain">
                    {selectedRecord.template.templateName} (
                    {t('templates.revisionLabel', { rev: selectedRecord.template.templateRevision })})
                  </dd>
                </>
              )}
            {selectedRecord.provenance.sanitizedUrl && (
              <>
                <dt>{t('capture.sourceLabel')}</dt>
                <dd>{selectedRecord.provenance.sanitizedUrl}</dd>
              </>
            )}
            {selectedRecord.recordKind === 'list' && (
              <>
                <dt>{t('datasets.capturedAtLabel')}</dt>
                <dd className="dh-meta-plain">{selectedRecord.provenance.capturedAt}</dd>
                <dt>{t('datasets.savedAtLabel')}</dt>
                <dd className="dh-meta-plain">{selectedRecord.provenance.savedAt}</dd>
              </>
            )}
          </dl>
          {selectedRecord.recordKind === 'list' && selectedDataset.kind === 'list' ? (
            renderStructuredRecord(selectedRecord, selectedDataset.columns)
          ) : selectedRecord.recordKind === 'fields' && selectedDataset.kind === 'fields' ? (
            renderStructuredRecord(selectedRecord, selectedDataset.columns)
          ) : selectedRecord.recordKind !== 'fields' && selectedRecord.recordKind !== 'list' ? (
            <pre className="dh-pre">{selectedRecord.text}</pre>
          ) : null}
        </>
      )}
    </section>
  );
}
