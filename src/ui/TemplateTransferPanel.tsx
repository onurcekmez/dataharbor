import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ListTemplatesResponseSchema,
  MAX_TEMPLATE_NAME_CHARS,
  buildTemplateNormalizedKey,
  normalizeTemplateName,
  type Template,
} from '../core/contracts/templates';
import {
  ExportTemplatesResponseSchema,
  ImportTemplatesResponseSchema,
  MAX_TEMPLATE_IMPORT_BYTES,
  MAX_TEMPLATE_IMPORT_COUNT,
  MAX_TEMPLATE_IMPORT_DEPTH,
  MAX_TOTAL_IMPORT_FIELDS,
  validateImportTemplatesSuccessResponse,
  validateTemplateImportJson,
  type TemplateImportConflict,
  type TemplateImportDecision,
  type TemplateTransferBundle,
} from '../core/contracts/templateTransfer';
import {
  releaseClipboardWrite,
  tryAcquireClipboardWrite,
  useSharedClipboardBusy,
} from './clipboardCoordinator';
import {
  clearTemplateImportUncertainIfEpoch,
  getTemplateRecoveryEpoch,
  getUncertainImportEpoch,
  markTemplateImportUncertain,
  releaseTemplateImport,
  releaseTemplateRefresh,
  tryAcquireTemplateImport,
  tryAcquireTemplateRefresh,
  useTemplateImportCoordinator,
} from './templateImportCoordinator';

export const TEMPLATE_PREVIEW_MAX_CHARS = 16_000;

interface ExportArtifactState {
  requestKey: string;
  bundle: TemplateTransferBundle;
  json: string;
  byteLength: number;
  templateCount: number;
  totalFields: number;
  filename: string;
}

interface ScopedFeedback {
  contextKey: string;
  kind: 'success' | 'error';
  message: string;
}

interface DraftConflictDecision {
  action: 'skip' | 'save-as-copy' | 'rename';
  newName: string;
  /** Original template's colliding DB ID (never the rename target's ID). */
  expectedExistingTemplateId?: string;
}

interface ConflictRecord {
  existingTemplateId?: string;
  targetExistingTemplateId?: string;
  reason: string;
}

interface ImportPreviewState {
  rawJson: string;
  bundle: TemplateTransferBundle;
  byteLength: number;
  totalFields: number;
  bundleFingerprint: string;
  /** Safe index-keyed map of conflicts against fresh persisted templates + commit response. */
  conflicts: Map<number, ConflictRecord>;
  /** Safe index-keyed map preserving explicit user decisions across conflict refreshes. */
  decisions: Map<number, DraftConflictDecision>;
  requiresFreshReview: boolean;
  /** Recovery epoch captured when this preview was built; invalidated if any panel recovers uncertainty. */
  createdAtRecoveryEpoch: number;
}

export interface TemplateTransferPanelProps {
  templates: Template[];
  selectedIds: Set<string>;
  busy: boolean;
  singleExportRequest: { seq: number; templateId: string } | null;
  onTemplatesImported: () => Promise<void> | void;
  onClearSelection: () => void;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerJsonDownload(json: string, filename: string): void {
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function computeExistingKeyMap(templates: ReadonlyArray<Template>): Map<string, string> {
  const map = new Map<string, string>();
  for (const tpl of templates) {
    map.set(tpl.normalizedKey, tpl.id);
  }
  return map;
}

async function fetchFreshTemplatesStrict(): Promise<
  { ok: true; templates: Template[] } | { ok: false }
> {
  try {
    const raw = await chrome.runtime.sendMessage({ type: 'LIST_TEMPLATES' });
    const parsed = ListTemplatesResponseSchema.safeParse(raw);
    if (parsed.success && parsed.data.ok) {
      return { ok: true, templates: parsed.data.templates };
    }
  } catch {
    // Fail closed: callers must never clear uncertainty or approve conflicts on stale data.
  }
  return { ok: false };
}

export function TemplateTransferPanel({
  templates,
  selectedIds,
  busy,
  singleExportRequest,
  onTemplatesImported,
  onClearSelection,
}: TemplateTransferPanelProps) {
  const { t } = useTranslation();

  const [exportArtifact, setExportArtifact] = useState<ExportArtifactState | null>(null);
  const [exportLoading, setExportLoading] = useState(false);
  const [exportPreviewExpanded, setExportPreviewExpanded] = useState(false);
  const [exportFullJsonExpanded, setExportFullJsonExpanded] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<ScopedFeedback | null>(null);

  const [pasteExpanded, setPasteExpanded] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [importPreview, setImportPreview] = useState<ImportPreviewState | null>(null);
  const [importValidating, setImportValidating] = useState(false);
  const [importFeedback, setImportFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [freshTemplatesSnapshot, setFreshTemplatesSnapshot] = useState<Template[] | null>(null);

  const isClipboardBusy = useSharedClipboardBusy();
  const importCoordinator = useTemplateImportCoordinator();
  const mountedRef = useRef(true);
  const exportReqSeqRef = useRef(0);
  const copySeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const exportContextKeyRef = useRef('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastHandledSingleSeqRef = useRef(0);

  const exportContextKey = exportArtifact ? `${exportArtifact.requestKey}|${exportArtifact.filename}` : 'none';
  const effectiveTemplates = freshTemplatesSnapshot ?? templates;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    exportContextKeyRef.current = exportContextKey;
    copySeqRef.current += 1;
    setExportFeedback(null);
    setExportFullJsonExpanded(false);
  }, [exportContextKey]);

  const mapTransferError = useCallback(
    (status: string, message?: string): string => {
      switch (status) {
        case 'size-limit-exceeded':
          return t('templateTransfer.errorSizeLimit', { maxBytes: MAX_TEMPLATE_IMPORT_BYTES });
        case 'count-limit-exceeded':
          return t('templateTransfer.errorCountLimit', { max: MAX_TEMPLATE_IMPORT_COUNT });
        case 'field-limit-exceeded':
          return t('templateTransfer.errorFieldLimit', { max: MAX_TOTAL_IMPORT_FIELDS });
        case 'depth-limit-exceeded':
          return t('templateTransfer.errorDepthLimit', { max: MAX_TEMPLATE_IMPORT_DEPTH });
        case 'duplicate-json-key':
          return t('templateTransfer.errorDuplicateJsonKey');
        case 'unsafe-key':
          return t('templateTransfer.errorUnsafeKey');
        case 'unsupported-version':
          return t('templateTransfer.errorUnsupportedVersion');
        case 'duplicate-in-bundle':
          return t('templateTransfer.errorIntraBundleConflict');
        case 'not-found':
          return t('templateTransfer.errorTemplateNotFound');
        case 'fingerprint-mismatch':
          return t('templateTransfer.errorFingerprintMismatch');
        case 'conflict':
          return t('templateTransfer.errorConflictRequiresReview');
        case 'storage-error':
          return t('templateTransfer.errorUncertainOutcome');
        default:
          if (message === 'unexpected-number-locale') {
            return t('templateTransfer.errorUnexpectedNumberLocale');
          }
          if (message === 'unsafe-field-id' || message === 'invalid-field-id') {
            return t('templateTransfer.errorUnsafeFieldId');
          }
          if (message === 'suspicious-selector' || message === 'unsafe-relative-selector') {
            return t('templateTransfer.errorUnsafeSelector');
          }
          return t('templateTransfer.errorInvalidBundle');
      }
    },
    [t],
  );

  const runExport = useCallback(
    async (templateIds: string[], requestKey: string) => {
      if (templateIds.length === 0) {
        setExportArtifact(null);
        setExportPreviewExpanded(false);
        setExportFullJsonExpanded(false);
        setExportFeedback({
          contextKey: 'none',
          kind: 'error',
          message: t('templateTransfer.errorEmptySelection'),
        });
        return;
      }
      if (templateIds.length > MAX_TEMPLATE_IMPORT_COUNT) {
        setExportArtifact(null);
        setExportPreviewExpanded(false);
        setExportFullJsonExpanded(false);
        setExportFeedback({
          contextKey: 'none',
          kind: 'error',
          message: t('templateTransfer.errorCountLimit', { max: MAX_TEMPLATE_IMPORT_COUNT }),
        });
        return;
      }

      const seq = exportReqSeqRef.current + 1;
      exportReqSeqRef.current = seq;
      setExportLoading(true);
      setExportFeedback(null);
      setExportArtifact(null);
      setExportPreviewExpanded(false);
      setExportFullJsonExpanded(false);

      try {
        const raw = await chrome.runtime.sendMessage({
          type: 'EXPORT_TEMPLATES',
          payload: { templateIds },
        });
        if (!mountedRef.current || exportReqSeqRef.current !== seq) {
          return;
        }
        const parsed = ExportTemplatesResponseSchema.safeParse(raw);
        if (!parsed.success || !parsed.data.ok || !parsed.data.json || !parsed.data.bundle || !parsed.data.filename) {
          const status = parsed.success ? parsed.data.status : 'validation-error';
          const msg = parsed.success ? parsed.data.message : undefined;
          setExportFeedback({
            contextKey: 'none',
            kind: 'error',
            message: mapTransferError(status, msg),
          });
          return;
        }
        setExportArtifact({
          requestKey: `${requestKey}|${seq}`,
          bundle: parsed.data.bundle,
          json: parsed.data.json,
          byteLength: parsed.data.byteLength ?? new TextEncoder().encode(parsed.data.json).byteLength,
          templateCount: parsed.data.templateCount ?? parsed.data.bundle.templates.length,
          totalFields:
            parsed.data.totalFields ??
            parsed.data.bundle.templates.reduce((acc, tpl) => acc + tpl.fields.length, 0),
          filename: parsed.data.filename,
        });
      } catch {
        if (!mountedRef.current || exportReqSeqRef.current !== seq) {
          return;
        }
        setExportFeedback({
          contextKey: 'none',
          kind: 'error',
          message: t('templateTransfer.errorExportFailed'),
        });
      } finally {
        if (mountedRef.current && exportReqSeqRef.current === seq) {
          setExportLoading(false);
        }
      }
    },
    [mapTransferError, t],
  );

  useEffect(() => {
    if (
      singleExportRequest &&
      singleExportRequest.seq !== lastHandledSingleSeqRef.current
    ) {
      lastHandledSingleSeqRef.current = singleExportRequest.seq;
      void runExport([singleExportRequest.templateId], `single:${singleExportRequest.templateId}`);
    }
  }, [runExport, singleExportRequest]);

  const handleCopyExport = async () => {
    if (!exportArtifact) return;
    const writeId = tryAcquireClipboardWrite();
    if (writeId === null) return;
    const targetKey = exportContextKey;
    const seq = copySeqRef.current + 1;
    copySeqRef.current = seq;
    setExportFeedback(null);

    try {
      await navigator.clipboard.writeText(exportArtifact.json);
      if (
        mountedRef.current &&
        copySeqRef.current === seq &&
        exportContextKeyRef.current === targetKey
      ) {
        setExportFeedback({
          contextKey: targetKey,
          kind: 'success',
          message: t('datasets.copied'),
        });
      }
    } catch {
      if (
        mountedRef.current &&
        copySeqRef.current === seq &&
        exportContextKeyRef.current === targetKey
      ) {
        setExportFeedback({
          contextKey: targetKey,
          kind: 'error',
          message: t('datasets.copyFailed'),
        });
      }
    } finally {
      releaseClipboardWrite(writeId);
    }
  };

  const handleDownloadExport = () => {
    if (!exportArtifact) return;
    const targetKey = exportContextKey;
    setExportFeedback(null);
    try {
      triggerJsonDownload(exportArtifact.json, exportArtifact.filename);
      if (mountedRef.current && exportContextKeyRef.current === targetKey) {
        setExportFeedback({
          contextKey: targetKey,
          kind: 'success',
          message: t('datasets.downloaded'),
        });
      }
    } catch {
      if (mountedRef.current && exportContextKeyRef.current === targetKey) {
        setExportFeedback({
          contextKey: targetKey,
          kind: 'error',
          message: t('datasets.downloadFailed'),
        });
      }
    }
  };

  const existingKeyMap = useMemo(
    () => computeExistingKeyMap(effectiveTemplates),
    [effectiveTemplates],
  );

  const invalidateImportPreview = useCallback(() => {
    previewSeqRef.current += 1;
    setImportValidating(false);
    setImportPreview(null);
    setImportFeedback(null);
  }, []);

  // Invalidate any pre-recovery preview (including across unmount/remount) whenever
  // ANY panel instance completes uncertainty recovery.
  const seenRecoveryEpochRef = useRef(importCoordinator.recoveryEpoch);
  useEffect(() => {
    if (seenRecoveryEpochRef.current !== importCoordinator.recoveryEpoch) {
      seenRecoveryEpochRef.current = importCoordinator.recoveryEpoch;
      invalidateImportPreview();
    }
  }, [importCoordinator.recoveryEpoch, invalidateImportPreview]);

  const loadImportPreviewFromRawJson = async (rawJson: string, seq: number) => {
    const startRecoveryEpoch = getTemplateRecoveryEpoch();
    setImportValidating(true);
    setImportFeedback(null);
    setImportPreview(null);

    try {
      const result = await validateTemplateImportJson(rawJson);
      if (
        !mountedRef.current ||
        previewSeqRef.current !== seq ||
        getTemplateRecoveryEpoch() !== startRecoveryEpoch
      ) {
        return;
      }
      if (!result.ok) {
        setImportFeedback({
          kind: 'error',
          message: mapTransferError(result.status, result.message),
        });
        return;
      }

      const freshResp = await fetchFreshTemplatesStrict();
      if (
        !mountedRef.current ||
        previewSeqRef.current !== seq ||
        getTemplateRecoveryEpoch() !== startRecoveryEpoch
      ) {
        return;
      }
      if (!freshResp.ok) {
        setImportFeedback({
          kind: 'error',
          message: t('templateTransfer.errorUncertainOutcome'),
        });
        return;
      }
      const freshList = freshResp.templates;
      setFreshTemplatesSnapshot(freshList);
      const freshKeyMap = computeExistingKeyMap(freshList);

      const conflicts = new Map<number, ConflictRecord>();
      const decisions = new Map<number, DraftConflictDecision>();
      for (let i = 0; i < result.bundle.templates.length; i += 1) {
        const tpl = result.bundle.templates[i]!;
        const key = buildTemplateNormalizedKey(tpl.siteRule, tpl.name, tpl.mode);
        const existingId = freshKeyMap.get(key);
        if (existingId) {
          conflicts.set(i, { existingTemplateId: existingId, reason: 'existing-name' });
          // Default to non-destructive skip so conflicts are never silently overwritten or duplicated.
          decisions.set(i, {
            action: 'skip',
            newName: `${tpl.name} (imported)`,
            expectedExistingTemplateId: existingId,
          });
        }
      }

      setImportPreview({
        rawJson,
        bundle: result.bundle,
        byteLength: result.byteLength,
        totalFields: result.totalFields,
        bundleFingerprint: result.bundleFingerprint,
        conflicts,
        decisions,
        requiresFreshReview: false,
        createdAtRecoveryEpoch: startRecoveryEpoch,
      });
    } catch {
      if (!mountedRef.current || previewSeqRef.current !== seq) return;
      setImportFeedback({
        kind: 'error',
        message: t('templateTransfer.errorInvalidBundle'),
      });
    } finally {
      if (mountedRef.current && previewSeqRef.current === seq) {
        setImportValidating(false);
      }
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const seq = previewSeqRef.current + 1;
    previewSeqRef.current = seq;
    setImportPreview(null);
    setImportFeedback(null);

    const file = event.target.files?.[0];
    if (!file) {
      setImportValidating(false);
      return;
    }
    if (file.size > MAX_TEMPLATE_IMPORT_BYTES) {
      setImportValidating(false);
      setImportFeedback({
        kind: 'error',
        message: t('templateTransfer.errorSizeLimit', { maxBytes: MAX_TEMPLATE_IMPORT_BYTES }),
      });
      event.target.value = '';
      return;
    }

    setImportValidating(true);
    try {
      const text = await file.text();
      if (!mountedRef.current || previewSeqRef.current !== seq) {
        return;
      }
      await loadImportPreviewFromRawJson(text, seq);
    } catch {
      if (!mountedRef.current || previewSeqRef.current !== seq) {
        return;
      }
      setImportValidating(false);
      setImportPreview(null);
      setImportFeedback({
        kind: 'error',
        message: t('templateTransfer.errorReadFile'),
      });
    }
  };

  const handlePasteTextChange = (nextValue: string) => {
    setPasteText(nextValue);
    // Invalidate any obsolete preview immediately whenever the pasted input changes.
    if (importPreview || importValidating) {
      invalidateImportPreview();
    } else {
      setImportFeedback(null);
    }
  };

  const handleUpdateDecision = (index: number, patch: Partial<DraftConflictDecision>) => {
    setImportFeedback(null);
    setImportPreview((prev) => {
      if (!prev) return null;
      const nextDecisions = new Map(prev.decisions);
      const conflict = prev.conflicts.get(index);
      const current = nextDecisions.get(index) ?? {
        action: 'skip' as const,
        newName: '',
        expectedExistingTemplateId: conflict?.existingTemplateId,
      };
      nextDecisions.set(index, {
        ...current,
        ...patch,
        // Never bind expectedExistingTemplateId to targetExistingTemplateId.
        expectedExistingTemplateId: conflict?.existingTemplateId,
      });
      return { ...prev, decisions: nextDecisions, requiresFreshReview: false };
    });
  };

  const renameValidationIssues = useMemo(() => {
    const issues = new Map<number, string>();
    if (!importPreview) return issues;

    const plannedKeys = new Map<string, number>();
    for (let i = 0; i < importPreview.bundle.templates.length; i += 1) {
      const tpl = importPreview.bundle.templates[i]!;
      const conflict = importPreview.conflicts.get(i);
      const decision = importPreview.decisions.get(i);
      if (conflict && decision?.action === 'skip') continue;
      if (conflict && decision?.action === 'save-as-copy') continue;
      if (conflict && decision?.action === 'rename') {
        const norm = normalizeTemplateName(decision.newName);
        if (!norm || norm.length > MAX_TEMPLATE_NAME_CHARS) {
          issues.set(i, t('templateTransfer.errorRenameEmpty'));
          continue;
        }
        const key = buildTemplateNormalizedKey(tpl.siteRule, norm, tpl.mode);
        if (existingKeyMap.has(key)) {
          issues.set(i, t('templateTransfer.errorRenameConflict'));
          continue;
        }
        if (plannedKeys.has(key)) {
          issues.set(i, t('templateTransfer.errorIntraBundleConflict'));
          continue;
        }
        plannedKeys.set(key, i);
      } else if (!conflict) {
        const key = buildTemplateNormalizedKey(tpl.siteRule, tpl.name, tpl.mode);
        plannedKeys.set(key, i);
      }
    }
    return issues;
  }, [existingKeyMap, importPreview, t]);

  const willImportCount = useMemo(() => {
    if (!importPreview) return 0;
    let count = 0;
    for (let i = 0; i < importPreview.bundle.templates.length; i += 1) {
      const conflict = importPreview.conflicts.get(i);
      const decision = importPreview.decisions.get(i);
      if (!conflict || decision?.action !== 'skip') {
        count += 1;
      }
    }
    return count;
  }, [importPreview]);

  const isImportLockedUncertain =
    importCoordinator.uncertainFingerprint !== null;

  const handleRefreshAndClearUncertain = async () => {
    const refreshToken = tryAcquireTemplateRefresh();
    if (refreshToken === null) {
      return;
    }
    const epochAtStart = getUncertainImportEpoch();
    try {
      const freshResp = await fetchFreshTemplatesStrict();
      if (!freshResp.ok) {
        if (mountedRef.current) {
          setImportFeedback({
            kind: 'error',
            message: t('templateTransfer.errorUncertainOutcome'),
          });
        }
        return;
      }
      const cleared = clearTemplateImportUncertainIfEpoch(epochAtStart);
      if (!cleared) {
        // A newer uncertainty lock was raised while this refresh was in flight.
        return;
      }
      if (mountedRef.current) {
        setFreshTemplatesSnapshot(freshResp.templates);
        // Require a brand-new preview after clearing uncertainty so obsolete expectations cannot survive.
        invalidateImportPreview();
      }
      await onTemplatesImported();
    } finally {
      releaseTemplateRefresh(refreshToken);
    }
  };

  const handleConfirmImport = async () => {
    if (
      !importPreview ||
      busy ||
      importCoordinator.inFlight ||
      importCoordinator.refreshInFlight ||
      isImportLockedUncertain ||
      importPreview.createdAtRecoveryEpoch !== getTemplateRecoveryEpoch() ||
      importPreview.requiresFreshReview ||
      renameValidationIssues.size > 0 ||
      willImportCount === 0
    ) {
      return;
    }

    const importToken = tryAcquireTemplateImport();
    if (importToken === null) {
      return;
    }
    const submittedPreview = importPreview;
    const decisions: TemplateImportDecision[] = [];
    for (let i = 0; i < submittedPreview.bundle.templates.length; i += 1) {
      const conflict = submittedPreview.conflicts.get(i);
      if (!conflict) {
        decisions.push({ index: i, action: 'import' });
        continue;
      }
      const chosen = submittedPreview.decisions.get(i) ?? { action: 'skip' as const, newName: '' };
      const origId = conflict.existingTemplateId ?? null;
      if (chosen.action === 'skip') {
        decisions.push({
          index: i,
          action: 'skip',
          expectedExistingTemplateId: origId,
        });
      } else if (chosen.action === 'save-as-copy') {
        decisions.push({
          index: i,
          action: 'save-as-copy',
          expectedExistingTemplateId: origId,
        });
      } else {
        decisions.push({
          index: i,
          action: 'rename',
          newName: normalizeTemplateName(chosen.newName),
          expectedExistingTemplateId: origId,
        });
      }
    }

    setImportFeedback(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'IMPORT_TEMPLATES',
        payload: {
          rawJson: submittedPreview.rawJson,
          expectedBundleFingerprint: submittedPreview.bundleFingerprint,
          decisions,
        },
      });
      const parsed = ImportTemplatesResponseSchema.safeParse(raw);
      if (!parsed.success) {
        markTemplateImportUncertain(submittedPreview.bundleFingerprint);
        if (mountedRef.current) {
          setImportFeedback({
            kind: 'error',
            message: t('templateTransfer.errorUncertainOutcome'),
          });
        }
        return;
      }

      if (!parsed.data.ok) {
        if (parsed.data.status === 'conflict') {
          const freshResp = await fetchFreshTemplatesStrict();
          if (!freshResp.ok) {
            markTemplateImportUncertain(submittedPreview.bundleFingerprint);
            if (mountedRef.current) {
              setImportFeedback({
                kind: 'error',
                message: t('templateTransfer.errorUncertainOutcome'),
              });
            }
            return;
          }
          const freshList = freshResp.templates;
          if (mountedRef.current) {
            setFreshTemplatesSnapshot(freshList);
            const freshKeyMap = computeExistingKeyMap(freshList);
            const mergedConflicts = new Map<number, ConflictRecord>();
            const preservedDecisions = new Map(submittedPreview.decisions);

            // 1. Rebuild conflict state against fresh persisted templates so NO prior conflict is lost.
            for (let i = 0; i < submittedPreview.bundle.templates.length; i += 1) {
              const tpl = submittedPreview.bundle.templates[i]!;
              const origKey = buildTemplateNormalizedKey(tpl.siteRule, tpl.name, tpl.mode);
              const freshOriginalId = freshKeyMap.get(origKey);
              if (freshOriginalId) {
                mergedConflicts.set(i, {
                  existingTemplateId: freshOriginalId,
                  reason: 'existing-name',
                });
                const prior = preservedDecisions.get(i);
                if (prior) {
                  preservedDecisions.set(i, {
                    ...prior,
                    expectedExistingTemplateId: freshOriginalId,
                  });
                } else {
                  preservedDecisions.set(i, {
                    action: 'skip',
                    newName: `${tpl.name} (imported)`,
                    expectedExistingTemplateId: freshOriginalId,
                  });
                }
              }
            }

            // 2. Preserve prior conflicted/skipped entries whose original was deleted WITHOUT retaining the obsolete ID.
            for (const [idx, priorConflict] of submittedPreview.conflicts.entries()) {
              if (!mergedConflicts.has(idx)) {
                mergedConflicts.set(idx, { reason: 'stale-conflict' });
                const prior = preservedDecisions.get(idx);
                if (prior) {
                  preservedDecisions.set(idx, {
                    ...prior,
                    expectedExistingTemplateId: undefined,
                  });
                } else {
                  const origName = submittedPreview.bundle.templates[idx]?.name ?? '';
                  preservedDecisions.set(idx, {
                    action: 'skip',
                    newName: `${origName} (imported)`,
                  });
                }
              } else if (!preservedDecisions.has(idx)) {
                const origName = submittedPreview.bundle.templates[idx]?.name ?? '';
                preservedDecisions.set(idx, {
                  action: 'skip',
                  newName: `${origName} (imported)`,
                  ...(priorConflict.existingTemplateId
                    ? { expectedExistingTemplateId: priorConflict.existingTemplateId }
                    : {}),
                });
              }
            }

            // 3. Merge commit-time conflicts explicitly separating original vs rename-target IDs.
            const conflictItems: TemplateImportConflict[] = parsed.data.conflicts ?? [];
            for (const c of conflictItems) {
              const freshOrigId =
                c.existingTemplateId ??
                mergedConflicts.get(c.index)?.existingTemplateId;
              mergedConflicts.set(c.index, {
                ...(freshOrigId ? { existingTemplateId: freshOrigId } : {}),
                ...(c.targetExistingTemplateId
                  ? { targetExistingTemplateId: c.targetExistingTemplateId }
                  : {}),
                reason: c.reason,
              });
              const prior = preservedDecisions.get(c.index);
              if (prior) {
                preservedDecisions.set(c.index, {
                  ...prior,
                  expectedExistingTemplateId: freshOrigId,
                });
              } else {
                const origName = submittedPreview.bundle.templates[c.index]?.name ?? c.name;
                preservedDecisions.set(c.index, {
                  action: 'skip',
                  newName: `${origName} (imported)`,
                  expectedExistingTemplateId: freshOrigId,
                });
              }
            }

            setImportPreview((prev) =>
              prev && prev.bundleFingerprint === submittedPreview.bundleFingerprint
                ? {
                    ...prev,
                    conflicts: mergedConflicts,
                    decisions: preservedDecisions,
                    requiresFreshReview: true,
                  }
                : prev,
            );
            setImportFeedback({
              kind: 'error',
              message: t('templateTransfer.errorConflictRequiresReview'),
            });
            await onTemplatesImported();
          }
          return;
        }

        if (parsed.data.status === 'storage-error') {
          markTemplateImportUncertain(submittedPreview.bundleFingerprint);
        }
        if (mountedRef.current) {
          setImportFeedback({
            kind: 'error',
            message: mapTransferError(parsed.data.status, parsed.data.message),
          });
        }
        return;
      }

      const verifiedSuccess = validateImportTemplatesSuccessResponse(
        raw,
        submittedPreview.bundleFingerprint,
        decisions,
      );
      if (!verifiedSuccess) {
        markTemplateImportUncertain(submittedPreview.bundleFingerprint);
        if (mountedRef.current) {
          setImportFeedback({
            kind: 'error',
            message: t('templateTransfer.errorUncertainOutcome'),
          });
        }
        return;
      }

      const { importedCount, skippedCount } = verifiedSuccess;
      if (mountedRef.current) {
        previewSeqRef.current += 1;
        setImportPreview(null);
        setPasteText('');
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
        setImportFeedback({
          kind: 'success',
          message: t('templateTransfer.importSuccess', {
            imported: importedCount,
            skipped: skippedCount,
          }),
        });
        onClearSelection();
        await onTemplatesImported();
      }
    } catch {
      markTemplateImportUncertain(submittedPreview.bundleFingerprint);
      if (mountedRef.current) {
        setImportFeedback({
          kind: 'error',
          message: t('templateTransfer.errorUncertainOutcome'),
        });
      }
    } finally {
      releaseTemplateImport(importToken);
    }
  };

  const handleClearImport = () => {
    invalidateImportPreview();
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const activeExportFeedback =
    exportFeedback && exportFeedback.contextKey === exportContextKey ? exportFeedback : null;
  const isExportTruncated =
    exportArtifact !== null && exportArtifact.json.length > TEMPLATE_PREVIEW_MAX_CHARS;
  const exportPreviewText =
    exportArtifact === null
      ? ''
      : isExportTruncated && !exportFullJsonExpanded
        ? exportArtifact.json.slice(0, TEMPLATE_PREVIEW_MAX_CHARS)
        : exportArtifact.json;

  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const allIds = useMemo(() => templates.map((tpl) => tpl.id), [templates]);

  return (
    <section className="dh-card" aria-labelledby="dh-template-transfer-heading">
      <div className="dh-card-header">
        <h3 id="dh-template-transfer-heading" className="dh-card-title">
          {t('templateTransfer.heading')}
        </h3>
        <span className="dh-status dh-status-neutral">
          {t('templateTransfer.schemaBadge')}
        </span>
      </div>

      <p className="dh-text-muted">{t('templateTransfer.privacyNote')}</p>

      <div className="dh-actions">
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={busy || exportLoading || selectedArray.length === 0}
          onClick={() => void runExport(selectedArray, `selected:${selectedArray.join(',')}`)}
        >
          {t('templateTransfer.exportSelected', { count: selectedArray.length })}
        </button>
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={busy || exportLoading || allIds.length === 0}
          onClick={() => void runExport(allIds, `all:${allIds.length}`)}
        >
          {t('templateTransfer.exportAll', { count: allIds.length })}
        </button>
      </div>

      {templates.length === 0 && (
        <p className="dh-text-muted">{t('templateTransfer.emptyExportHint')}</p>
      )}

      {exportLoading && (
        <p className="dh-text-muted" role="status">
          {t('templateTransfer.exportLoading')}
        </p>
      )}

      {activeExportFeedback && (
        <p
          className={`dh-alert ${activeExportFeedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'}`}
          role={activeExportFeedback.kind === 'error' ? 'alert' : 'status'}
        >
          {activeExportFeedback.message}
        </p>
      )}

      {exportArtifact && (
        <div className="dh-export-panel" role="region" aria-label={t('templateTransfer.exportReadyHeading')}>
          <div className="dh-card-header">
            <h4 className="dh-export-heading">{t('templateTransfer.exportReadyHeading')}</h4>
            <button
              type="button"
              className="dh-btn dh-btn-small"
              onClick={() => {
                setExportArtifact(null);
                setExportPreviewExpanded(false);
                setExportFullJsonExpanded(false);
                setExportFeedback(null);
              }}
            >
              {t('templateTransfer.clearExportButton')}
            </button>
          </div>

          <p className="dh-alert dh-alert-warning" role="note">
            {t('templateTransfer.sensitiveWarning')}
          </p>

          <dl className="dh-meta">
            <dt>{t('export.metaSize')}</dt>
            <dd>
              {formatByteSize(exportArtifact.byteLength)} · {exportArtifact.filename}
            </dd>
            <dt>{t('templateTransfer.summaryLabel')}</dt>
            <dd>
              {t('templateTransfer.exportCounts', {
                templates: exportArtifact.templateCount,
                fields: exportArtifact.totalFields,
              })}
            </dd>
          </dl>

          <ul className="dh-list" aria-label={t('templateTransfer.rulesSummaryLabel')}>
            {exportArtifact.bundle.templates.map((tpl, idx) => {
              const parentGuards = tpl.mode === 'list' && tpl.listContainer.parentGuard ? 1 : 0;
              const positionalChecks =
                tpl.mode === 'list'
                  ? tpl.fields.reduce((acc, f) => acc + f.positionalChecks.length, 0)
                  : 0;
              return (
                <li key={`${tpl.mode}-${tpl.siteRule.origin}-${tpl.name}-${idx}`} className="dh-result-row">
                  <div className="dh-badge-group">
                    <span className="dh-list-item-title">{tpl.name}</span>
                    <span className="dh-status dh-status-ready">
                      {tpl.mode === 'list' ? t('datasets.kindList') : t('datasets.kindFields')}
                    </span>
                  </div>
                  <span className="dh-list-item-meta">
                    {tpl.siteRule.origin}
                    {tpl.siteRule.pathPrefix ?? ''}
                    {tpl.mode === 'list'
                      ? ` · ${tpl.listContainer.selector}${tpl.listContainer.warnings.includes('fragile-selector') ? ` [${t('fields.fragileBadge')}]` : ''}`
                      : ''}
                  </span>
                  {tpl.mode === 'list' && (parentGuards > 0 || positionalChecks > 0) && (
                    <span className="dh-list-item-meta">
                      {t('templateTransfer.guardsSummary', {
                        parent: parentGuards,
                        positional: positionalChecks,
                      })}
                    </span>
                  )}
                  <ul className="dh-list">
                    {tpl.fields.map((field) => (
                      <li key={field.id} className="dh-list-item-meta">
                        {field.name} ({field.extractionType}, {field.dataType}
                        {field.numberLocale ? `/${field.numberLocale}` : ''}): {field.selector}
                        {field.warnings.includes('fragile-selector')
                          ? ` [${t('fields.fragileBadge')}]`
                          : ''}
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>

          <div className="dh-actions">
            <button
              type="button"
              className="dh-btn dh-btn-primary dh-btn-small"
              disabled={isClipboardBusy}
              onClick={() => void handleCopyExport()}
            >
              {isClipboardBusy ? t('export.copying') : t('export.copyButton')}
            </button>
            <button
              type="button"
              className="dh-btn dh-btn-small"
              onClick={handleDownloadExport}
            >
              {t('export.downloadButton')}
            </button>
            <button
              type="button"
              className="dh-btn dh-btn-small"
              aria-expanded={exportPreviewExpanded}
              onClick={() => setExportPreviewExpanded((prev) => !prev)}
            >
              {exportPreviewExpanded ? t('export.hidePreview') : t('export.showPreview')}
            </button>
          </div>

          {exportPreviewExpanded && (
            <div role="region" aria-label={t('templateTransfer.exportPreviewAriaLabel')}>
              {isExportTruncated && (
                <div className="dh-alert dh-alert-warning">
                  {!exportFullJsonExpanded && (
                    <p className="dh-text-muted">
                      {t('export.previewTruncated', {
                        shown: TEMPLATE_PREVIEW_MAX_CHARS,
                        total: exportArtifact.json.length,
                        size: formatByteSize(exportArtifact.byteLength),
                      })}
                    </p>
                  )}
                  <button
                    type="button"
                    className="dh-btn dh-btn-small"
                    aria-expanded={exportFullJsonExpanded}
                    onClick={() => setExportFullJsonExpanded((prev) => !prev)}
                  >
                    {exportFullJsonExpanded
                      ? t('templateTransfer.collapseJson')
                      : t('templateTransfer.showFullJson')}
                  </button>
                </div>
              )}
              <pre className="dh-export-preview">{exportPreviewText}</pre>
            </div>
          )}
        </div>
      )}

      <hr className="dh-divider" />

      {isImportLockedUncertain && (
        <div className="dh-alert dh-alert-error" role="alert">
          <p>{t('templateTransfer.errorUncertainOutcome')}</p>
          <div className="dh-actions">
            <button
              type="button"
              className="dh-btn dh-btn-small"
              disabled={importCoordinator.inFlight || importCoordinator.refreshInFlight}
              onClick={() => void handleRefreshAndClearUncertain()}
            >
              {t('templateTransfer.refreshAndReviewButton')}
            </button>
          </div>
        </div>
      )}

      <div className="dh-field">
        <label className="dh-field">
          <span>{t('templateTransfer.importFileLabel')}</span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="dh-input"
            disabled={busy || importCoordinator.inFlight}
            onChange={(event) => void handleFileChange(event)}
          />
        </label>
        <p className="dh-text-muted">
          {t('templateTransfer.importLimitsHint', {
            maxKb: Math.floor(MAX_TEMPLATE_IMPORT_BYTES / 1024),
            maxTemplates: MAX_TEMPLATE_IMPORT_COUNT,
            maxFields: MAX_TOTAL_IMPORT_FIELDS,
          })}
        </p>

        <div className="dh-actions">
          <button
            type="button"
            className="dh-btn dh-btn-small"
            aria-expanded={pasteExpanded}
            disabled={busy || importCoordinator.inFlight}
            onClick={() => setPasteExpanded((prev) => !prev)}
          >
            {pasteExpanded
              ? t('templateTransfer.hidePasteButton')
              : t('templateTransfer.showPasteButton')}
          </button>
        </div>

        {pasteExpanded && (
          <div className="dh-field">
            <label className="dh-field">
              <span>{t('templateTransfer.pasteLabel')}</span>
              <textarea
                className="dh-textarea"
                rows={5}
                value={pasteText}
                disabled={busy || importCoordinator.inFlight}
                onChange={(event) => handlePasteTextChange(event.target.value)}
              />
            </label>
            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={busy || importCoordinator.inFlight || !pasteText.trim()}
                onClick={() => {
                  const seq = previewSeqRef.current + 1;
                  previewSeqRef.current = seq;
                  void loadImportPreviewFromRawJson(pasteText, seq);
                }}
              >
                {t('templateTransfer.validatePasteButton')}
              </button>
            </div>
          </div>
        )}
      </div>

      {importValidating && (
        <p className="dh-text-muted" role="status">
          {t('templateTransfer.validating')}
        </p>
      )}

      {importFeedback && (
        <p
          className={`dh-alert ${importFeedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'}`}
          role={importFeedback.kind === 'error' ? 'alert' : 'status'}
        >
          {importFeedback.message}
        </p>
      )}

      {importPreview && (
        <div role="region" aria-label={t('templateTransfer.importPreviewHeading')}>
          <div className="dh-card-header">
            <h4 className="dh-export-heading">{t('templateTransfer.importPreviewHeading')}</h4>
            <button
              type="button"
              className="dh-btn dh-btn-small"
              disabled={importCoordinator.inFlight}
              onClick={handleClearImport}
            >
              {t('templates.saveCancelButton')}
            </button>
          </div>

          <p className="dh-alert dh-alert-warning" role="note">
            {t('templateTransfer.importSafetyNote')}
          </p>

          <dl className="dh-meta">
            <dt>{t('templateTransfer.summaryLabel')}</dt>
            <dd>
              {t('templateTransfer.importCounts', {
                templates: importPreview.bundle.templates.length,
                fields: importPreview.totalFields,
                size: formatByteSize(importPreview.byteLength),
              })}
            </dd>
          </dl>

          <ul className="dh-list">
            {importPreview.bundle.templates.map((tpl, idx) => {
              const conflict = importPreview.conflicts.get(idx);
              const decision = importPreview.decisions.get(idx) ?? {
                action: 'skip' as const,
                newName: `${tpl.name} (imported)`,
              };
              const renameIssue = renameValidationIssues.get(idx);

              return (
                <li key={`${tpl.mode}-${idx}-${tpl.name}`} className="dh-result-row">
                  <div className="dh-card-header">
                    <div className="dh-badge-group">
                      <span className="dh-list-item-title">{tpl.name}</span>
                      <span className="dh-status dh-status-ready">
                        {tpl.mode === 'list' ? t('datasets.kindList') : t('datasets.kindFields')}
                      </span>
                    </div>
                    {conflict && (
                      <span className="dh-status dh-status-warning">
                        {t('templateTransfer.conflictBadge')}
                      </span>
                    )}
                  </div>

                  <span className="dh-list-item-meta">
                    {tpl.siteRule.origin}
                    {tpl.siteRule.pathPrefix ?? ''}
                    {tpl.mode === 'list'
                      ? ` · ${tpl.listContainer.selector}${tpl.listContainer.warnings.includes('fragile-selector') ? ` [${t('fields.fragileBadge')}]` : ''}`
                      : ''}
                  </span>

                  <ul className="dh-list">
                    {tpl.fields.map((field) => (
                      <li key={field.id} className="dh-list-item-meta">
                        {field.name} ({field.extractionType}, {field.dataType}
                        {field.numberLocale ? `/${field.numberLocale}` : ''}): {field.selector}
                        {field.warnings.includes('fragile-selector')
                          ? ` [${t('fields.fragileBadge')}]`
                          : ''}
                      </li>
                    ))}
                  </ul>

                  {conflict && (
                    <fieldset className="dh-fieldset">
                      <legend>{t('templateTransfer.conflictLegend')}</legend>
                      <label className="dh-checkbox-row">
                        <input
                          type="radio"
                          name={`dh-import-conflict-${idx}`}
                          checked={decision.action === 'skip'}
                          disabled={importCoordinator.inFlight}
                          onChange={() => handleUpdateDecision(idx, { action: 'skip' })}
                        />
                        <span>{t('templateTransfer.actionSkip')}</span>
                      </label>
                      <label className="dh-checkbox-row">
                        <input
                          type="radio"
                          name={`dh-import-conflict-${idx}`}
                          checked={decision.action === 'save-as-copy'}
                          disabled={importCoordinator.inFlight}
                          onChange={() => handleUpdateDecision(idx, { action: 'save-as-copy' })}
                        />
                        <span>{t('templateTransfer.actionSaveAsCopy')}</span>
                      </label>
                      <label className="dh-checkbox-row">
                        <input
                          type="radio"
                          name={`dh-import-conflict-${idx}`}
                          checked={decision.action === 'rename'}
                          disabled={importCoordinator.inFlight}
                          onChange={() => handleUpdateDecision(idx, { action: 'rename' })}
                        />
                        <span>{t('templateTransfer.actionRename')}</span>
                      </label>
                      {decision.action === 'rename' && (
                        <div className="dh-field">
                          <label className="dh-field">
                            <span>{t('templateTransfer.renameInputLabel')}</span>
                            <input
                              type="text"
                              className="dh-input"
                              maxLength={MAX_TEMPLATE_NAME_CHARS}
                              value={decision.newName}
                              disabled={importCoordinator.inFlight}
                              onChange={(event) =>
                                handleUpdateDecision(idx, { newName: event.target.value })
                              }
                            />
                          </label>
                          {(renameIssue || conflict.reason === 'rename-conflict') && (
                            <p className="dh-alert dh-alert-error" role="alert">
                              {renameIssue ?? t('templateTransfer.errorRenameConflict')}
                            </p>
                          )}
                        </div>
                      )}
                    </fieldset>
                  )}
                </li>
              );
            })}
          </ul>

          <div className="dh-actions">
            {importPreview.requiresFreshReview && (
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={importCoordinator.inFlight || isImportLockedUncertain}
                onClick={() =>
                  setImportPreview((prev) =>
                    prev ? { ...prev, requiresFreshReview: false } : null,
                  )
                }
              >
                {t('templateTransfer.acknowledgeConflictsButton')}
              </button>
            )}
            <button
              type="button"
              className="dh-btn dh-btn-primary"
              disabled={
                busy ||
                importCoordinator.inFlight ||
                importCoordinator.refreshInFlight ||
                isImportLockedUncertain ||
                importPreview.createdAtRecoveryEpoch !== importCoordinator.recoveryEpoch ||
                importPreview.requiresFreshReview ||
                renameValidationIssues.size > 0 ||
                willImportCount === 0
              }
              onClick={() => void handleConfirmImport()}
            >
              {importCoordinator.inFlight
                ? t('templateTransfer.importing')
                : t('templateTransfer.confirmImportButton', { count: willImportCount })}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
