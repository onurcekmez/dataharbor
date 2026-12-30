import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import type { Dataset, StoredRecord } from '../core/contracts/storage';
import {
  AI_INSTRUCTIONS_MAX_CHARS,
  buildExportArtifact,
  type ExportArtifact,
  type ExportFormat,
} from '../core/export/formatters';

export const EXPORT_PREVIEW_MAX_CHARS = 16_000;

/**
 * Module-level clipboard write coordinator.
 * Invalidating UI feedback on context change does NOT cancel an underlying OS
 * `navigator.clipboard.writeText()` call, so we prevent overlapping writes across
 * dataset/record/format/instruction transitions and unmount/remount cycles.
 */
let clipboardWriteInFlight = false;
let clipboardWriteCounter = 0;
const clipboardListeners = new Set<() => void>();

function emitClipboardState(): void {
  for (const listener of clipboardListeners) {
    listener();
  }
}

function subscribeClipboardBusy(listener: () => void): () => void {
  clipboardListeners.add(listener);
  return () => {
    clipboardListeners.delete(listener);
  };
}

function getClipboardBusySnapshot(): boolean {
  return clipboardWriteInFlight;
}

interface ExportPanelProps {
  dataset: Dataset;
  records: StoredRecord[];
  scope: 'dataset' | 'record';
  selectedRecordId: string | null;
  recordsLoading: boolean;
  recordsError: string | null;
  recordsVersion: number;
}

type ArtifactState =
  | { status: 'unavailable' }
  | { status: 'error'; code: string }
  | { status: 'ready'; artifact: ExportArtifact };

interface ScopedFeedback {
  contextKey: string;
  kind: 'success' | 'error';
  message: string;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerDownload(artifact: ExportArtifact): void {
  const blob = new Blob([artifact.content], { type: artifact.mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = artifact.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportPanel({
  dataset,
  records,
  scope,
  selectedRecordId,
  recordsLoading,
  recordsError,
  recordsVersion,
}: ExportPanelProps) {
  const { t } = useTranslation();

  const scopeKey = `${dataset.id}|${scope}|${selectedRecordId ?? ''}`;
  const [format, setFormat] = useState<ExportFormat>('json');
  const [csvIncludeBom, setCsvIncludeBom] = useState(false);
  const [instructionsState, setInstructionsState] = useState<{ scopeKey: string; text: string }>({
    scopeKey,
    text: '',
  });
  const [previewState, setPreviewState] = useState<{ scopeKey: string; expanded: boolean }>({
    scopeKey,
    expanded: false,
  });
  const [feedback, setFeedback] = useState<ScopedFeedback | null>(null);

  const isClipboardBusy = useSyncExternalStore(
    subscribeClipboardBusy,
    getClipboardBusySnapshot,
    getClipboardBusySnapshot,
  );

  const effectiveInstructions =
    instructionsState.scopeKey === scopeKey ? instructionsState.text : '';
  const previewExpanded = previewState.scopeKey === scopeKey ? previewState.expanded : false;

  const contextKey = `${scopeKey}|v${recordsVersion}|${format}|bom:${csvIncludeBom ? 1 : 0}|ai:${effectiveInstructions}`;
  const contextKeyRef = useRef(contextKey);
  const actionSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Explicitly clear completed/error feedback on EVERY context change so returning
  // to an earlier dataset/record/format/instruction state never resurrects stale feedback.
  useEffect(() => {
    contextKeyRef.current = contextKey;
    actionSeqRef.current += 1;
    setFeedback(null);
  }, [contextKey]);

  // Clear isolated AI instructions and collapse preview whenever dataset or record scope changes.
  useEffect(() => {
    setInstructionsState((prev) =>
      prev.scopeKey === scopeKey ? prev : { scopeKey, text: '' },
    );
    setPreviewState((prev) =>
      prev.scopeKey === scopeKey ? prev : { scopeKey, expanded: false },
    );
  }, [scopeKey]);

  const canBuild = !recordsLoading && !recordsError && records.length > 0;

  const artifactState: ArtifactState = useMemo(() => {
    if (!canBuild) {
      return { status: 'unavailable' };
    }
    try {
      // Tie artifact generation strictly to the current scope/options/recordsVersion snapshot
      // so preview, clipboard copy, and download share one immutable artifact and timestamp.
      void recordsVersion;
      const artifact = buildExportArtifact(dataset, records, scope, format, {
        csvIncludeBom,
        aiInstructions: format === 'ai-markdown' ? effectiveInstructions : undefined,
      });
      return { status: 'ready', artifact };
    } catch (err) {
      const code = err instanceof Error ? err.message : 'export-error';
      return { status: 'error', code };
    }
  }, [canBuild, dataset, records, scope, format, csvIncludeBom, effectiveInstructions, recordsVersion]);

  const activeFeedback =
    feedback && feedback.contextKey === contextKey ? feedback : null;
  const canExport = artifactState.status === 'ready';

  const errorMessage = (code: string): string => {
    if (code === 'ai-instructions-too-long') {
      return t('export.errorInstructionsTooLong', { max: AI_INSTRUCTIONS_MAX_CHARS });
    }
    if (
      code === 'corrupted-record-schema' ||
      code === 'corrupted-record-value' ||
      code === 'corrupted-dataset-schema' ||
      code === 'invalid-row-index' ||
      code === 'column-value-length-mismatch' ||
      code === 'field-id-mismatch' ||
      code === 'unsafe-raw-url' ||
      code === 'unsanitized-raw-url' ||
      code === 'unsanitized-url-value' ||
      code === 'ok-value-null' ||
      code === 'ok-value-has-raw' ||
      code === 'invalid-typed-number' ||
      code === 'invalid-typed-url' ||
      code === 'invalid-typed-text' ||
      code === 'non-ok-value-must-be-null' ||
      code === 'status-type-mismatch' ||
      code === 'missing-raw-value' ||
      code === 'unexpected-raw-value' ||
      code === 'value-too-large'
    ) {
      return t('export.errorCorruptedRecord');
    }
    return t('export.errorGenerate');
  };

  const handleCopy = async () => {
    if (artifactState.status !== 'ready' || clipboardWriteInFlight) {
      return;
    }
    const targetContextKey = contextKey;
    const seq = actionSeqRef.current + 1;
    actionSeqRef.current = seq;
    const writeId = clipboardWriteCounter + 1;
    clipboardWriteCounter = writeId;
    const artifact = artifactState.artifact;

    clipboardWriteInFlight = true;
    emitClipboardState();
    setFeedback(null);

    try {
      await navigator.clipboard.writeText(artifact.content);
      if (
        mountedRef.current &&
        actionSeqRef.current === seq &&
        contextKeyRef.current === targetContextKey
      ) {
        setFeedback({
          contextKey: targetContextKey,
          kind: 'success',
          message: t('datasets.copied'),
        });
      }
    } catch {
      if (
        mountedRef.current &&
        actionSeqRef.current === seq &&
        contextKeyRef.current === targetContextKey
      ) {
        setFeedback({
          contextKey: targetContextKey,
          kind: 'error',
          message: t('datasets.copyFailed'),
        });
      }
    } finally {
      if (clipboardWriteCounter === writeId) {
        clipboardWriteInFlight = false;
        emitClipboardState();
      }
    }
  };

  const handleDownload = () => {
    if (artifactState.status !== 'ready') {
      return;
    }
    const targetContextKey = contextKey;
    const artifact = artifactState.artifact;

    setFeedback(null);
    try {
      triggerDownload(artifact);
      if (mountedRef.current && contextKeyRef.current === targetContextKey) {
        setFeedback({
          contextKey: targetContextKey,
          kind: 'success',
          message: t('datasets.downloaded'),
        });
      }
    } catch {
      if (mountedRef.current && contextKeyRef.current === targetContextKey) {
        setFeedback({
          contextKey: targetContextKey,
          kind: 'error',
          message: t('datasets.downloadFailed'),
        });
      }
    }
  };

  const artifact = artifactState.status === 'ready' ? artifactState.artifact : null;
  const isPreviewTruncated =
    artifact !== null && artifact.content.length > EXPORT_PREVIEW_MAX_CHARS;
  const previewText =
    artifact === null
      ? ''
      : isPreviewTruncated
        ? artifact.content.slice(0, EXPORT_PREVIEW_MAX_CHARS)
        : artifact.content;

  const formatLabel = (value: ExportFormat): string => {
    if (value === 'csv') return t('export.formatCsv');
    if (value === 'markdown') return t('export.formatMarkdown');
    if (value === 'ai-markdown') return t('export.formatAiMarkdown');
    return t('export.formatJson');
  };

  const previewRegionId = `dh-export-preview-${dataset.id}`;

  return (
    <div className="dh-export-panel" aria-label={t('export.heading')}>
      <div className="dh-card-header">
        <h3 className="dh-export-heading">{t('export.heading')}</h3>
        <span className="dh-status dh-status-neutral">
          {scope === 'record'
            ? t('export.scopeBadgeRecord')
            : records.length === 1
              ? t('export.scopeBadgeDatasetOne')
              : t('export.scopeBadgeDataset', { count: records.length })}
        </span>
      </div>

      <label className="dh-field">
        <span>{t('export.formatLabel')}</span>
        <select
          className="dh-select"
          value={format}
          onChange={(event) => {
            setFormat(event.target.value as ExportFormat);
            setFeedback(null);
          }}
        >
          <option value="json">{t('export.formatJson')}</option>
          <option value="csv">{t('export.formatCsv')}</option>
          <option value="markdown">{t('export.formatMarkdown')}</option>
          <option value="ai-markdown">{t('export.formatAiMarkdown')}</option>
        </select>
      </label>

      {format === 'csv' && (
        <div className="dh-export-options">
          <label className="dh-checkbox-row">
            <input
              type="checkbox"
              checked={csvIncludeBom}
              onChange={(event) => {
                setCsvIncludeBom(event.target.checked);
                setFeedback(null);
              }}
            />
            <span>{t('export.csvBomOption')}</span>
          </label>
          <p className="dh-text-muted">{t('export.csvSafetyNotice')}</p>
          {artifact?.csvMeta &&
            (artifact.csvMeta.neutralizedCellCount > 0 ||
              artifact.csvMeta.neutralizedHeaderCount > 0) && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('export.csvNeutralizedSummary', {
                  cells: artifact.csvMeta.neutralizedCellCount,
                  headers: artifact.csvMeta.neutralizedHeaderCount,
                })}
              </p>
            )}
        </div>
      )}

      {format === 'ai-markdown' && (
        <div className="dh-export-options">
          <label className="dh-field">
            <span>{t('export.aiInstructionsLabel')}</span>
            <textarea
              className="dh-textarea dh-export-textarea"
              rows={3}
              maxLength={AI_INSTRUCTIONS_MAX_CHARS}
              placeholder={t('export.aiInstructionsPlaceholder')}
              value={effectiveInstructions}
              onChange={(event) => {
                setInstructionsState({ scopeKey, text: event.target.value });
                setFeedback(null);
              }}
            />
          </label>
          <div className="dh-preview-footer">
            <span className="dh-text-muted">
              {t('export.aiInstructionsCount', {
                count: effectiveInstructions.length,
                max: AI_INSTRUCTIONS_MAX_CHARS,
              })}
            </span>
          </div>
          <p className="dh-alert dh-alert-warning" role="status">
            {t('export.aiSafetyNotice')}
          </p>
        </div>
      )}

      {artifact && (
        <dl className="dh-export-meta">
          <dt>{t('export.metaFormat')}</dt>
          <dd className="dh-meta-plain">
            {formatLabel(artifact.format)} · v{artifact.schemaVersion}
          </dd>
          <dt>{t('export.metaSize')}</dt>
          <dd className="dh-meta-plain">
            {formatByteSize(artifact.byteSize)} · {artifact.filename}
          </dd>
        </dl>
      )}

      <div className="dh-actions">
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={!canExport || isClipboardBusy}
          onClick={() => void handleCopy()}
        >
          {isClipboardBusy ? t('export.copying') : t('export.copyButton')}
        </button>
        <button
          type="button"
          className="dh-btn dh-btn-small dh-btn-primary"
          disabled={!canExport}
          onClick={handleDownload}
        >
          {t('export.downloadButton')}
        </button>
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={!canExport}
          aria-expanded={previewExpanded}
          aria-controls={previewRegionId}
          onClick={() =>
            setPreviewState({ scopeKey, expanded: !previewExpanded })
          }
        >
          {previewExpanded ? t('export.hidePreview') : t('export.showPreview')}
        </button>
      </div>

      {artifactState.status === 'error' && (
        <p className="dh-alert dh-alert-error" role="alert">
          {errorMessage(artifactState.code)}
        </p>
      )}

      {!recordsLoading && !recordsError && records.length === 0 && (
        <p className="dh-text-muted">{t('export.emptyNotice')}</p>
      )}

      {activeFeedback && (
        <p
          className={`dh-alert ${
            activeFeedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'
          }`}
          role={activeFeedback.kind === 'error' ? 'alert' : 'status'}
        >
          {activeFeedback.message}
        </p>
      )}

      {canExport && previewExpanded && (
        <div
          id={previewRegionId}
          className="dh-export-preview-wrap"
          role="region"
          aria-label={t('export.previewAriaLabel')}
        >
          {isPreviewTruncated && artifact && (
            <p className="dh-alert dh-alert-warning" role="status">
              {t('export.previewTruncated', {
                shown: EXPORT_PREVIEW_MAX_CHARS.toLocaleString(),
                total: artifact.content.length.toLocaleString(),
                size: formatByteSize(artifact.byteSize),
              })}
            </p>
          )}
          <pre className="dh-export-preview" tabIndex={0}>
            {previewText}
          </pre>
        </div>
      )}
    </div>
  );
}
