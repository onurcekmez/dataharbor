import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ListRecordsResponseSchema,
  type Dataset,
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
      ? records.filter((rec) => rec.datasetId === selectedDataset.id)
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
                  <span className="dh-list-item-title">{ds.name}</span>
                  <span className="dh-list-item-meta">{formatRecordCount(ds.recordCount)}</span>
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
        <h2 id="dh-dataset-detail-heading" className="dh-card-title">
          {selectedDataset.name}
        </h2>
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
                <span className="dh-list-item-title">{rec.title || t('datasets.untitled')}</span>
                <span className="dh-list-item-meta">
                  {rec.provenance.sanitizedUrl ?? rec.strategy}
                  {rec.isEdited ? ` · ${t('datasets.edited')}` : ''}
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
            {selectedRecord.provenance.sanitizedUrl && (
              <>
                <dt>{t('capture.sourceLabel')}</dt>
                <dd>{selectedRecord.provenance.sanitizedUrl}</dd>
              </>
            )}
          </dl>
          <pre className="dh-pre">{selectedRecord.text}</pre>
        </>
      )}
    </section>
  );
}
