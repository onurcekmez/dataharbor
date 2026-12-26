import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActionInvokedEventSchema,
  ActiveContextPayloadSchema,
  CaptureTextResponseSchema,
  ElementSelectedEventSchema,
  SelectionCancelledEventSchema,
  checkContextMatch,
  type ActiveContextPayload,
  type CaptureMode,
  type CaptureSnapshot,
  type CaptureStrategy,
  type Locale,
  type PageContextToken,
} from '../../src/core/contracts/messages';
import {
  SelectionActionResponseSchema,
  SelectorValidationResponseSchema,
} from '../../src/core/contracts/selection';
import {
  ListDatasetsResponseSchema,
  MAX_DATASET_NAME_CHARS,
  MAX_STORED_TEXT_CHARS,
  SaveTextRecordResponseSchema,
  normalizeDatasetName,
  type Dataset,
  type SaveTextRecordInput,
} from '../../src/core/contracts/storage';
import { i18next, saveLocale } from '../../src/i18n';
import { applyTheme, saveTheme, type ThemeMode } from '../../src/ui/theme';
import { DatasetsView } from '../../src/ui/DatasetsView';
import { FieldPickerView, type SelectedElementState } from '../../src/ui/FieldPickerView';

interface AppProps {
  initialLocale: Locale;
  initialTheme?: ThemeMode;
}

type PanelTab = 'extract' | 'datasets';
type ExtractMode = 'text' | 'fields';

interface PreviewState {
  snapshot: CaptureSnapshot;
  editedText: string;
  isEdited: boolean;
  isStale: boolean;
  staleConfirmed: boolean;
  /** Immutable identity of a pending or failed logical save operation for safe retry. */
  pendingSave: SaveTextRecordInput | null;
  /** Signature of the last successfully saved content + target so edits unlock a new save. */
  lastSavedSignature: string | null;
}

const SIDEPANEL_PORT_NAME = 'dataharbor-sidepanel';
const NEW_DATASET_VALUE = '__new__';

function nextId(prefix: string): string {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}_${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function makeContentSignature(text: string, targetKey: string): string {
  return `${targetKey}::${text}`;
}

export function App({ initialLocale, initialTheme = 'light' }: AppProps) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<PanelTab>('extract');
  const [extractMode, setExtractMode] = useState<ExtractMode>('text');
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);

  const [selecting, setSelecting] = useState(false);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [validatingSelector, setValidatingSelector] = useState(false);
  const [selectedElement, setSelectedElement] = useState<SelectedElementState | null>(null);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [pickerStatus, setPickerStatus] = useState<string | null>(null);
  const [selectionCancelFailed, setSelectionCancelFailed] = useState(false);

  const [context, setContext] = useState<ActiveContextPayload | null>(null);
  const [isContextStale, setIsContextStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [datasetsLoading, setDatasetsLoading] = useState(false);
  const [datasetsError, setDatasetsError] = useState<string | null>(null);

  const [selectedTarget, setSelectedTarget] = useState<string>(NEW_DATASET_VALUE);
  const [newDatasetName, setNewDatasetName] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
    conflictDatasetId?: string;
  } | null>(null);

  const sessionGenRef = useRef(0);
  const activeOpIdRef = useRef<string | null>(null);
  const activeTabIdRef = useRef<number | null>(null);
  const previewEpochRef = useRef(0);
  const activeSelectionTokenRef = useRef<PageContextToken | null>(null);
  const selectionEpochRef = useRef(0);
  const validationOpIdRef = useRef<string | null>(null);
  const activeViewRef = useRef<{ tab: PanelTab; mode: ExtractMode }>({
    tab: 'extract',
    mode: 'text',
  });
  activeViewRef.current = { tab: activeTab, mode: extractMode };

  const refreshDatasets = useCallback(async () => {
    setDatasetsLoading(true);
    setDatasetsError(null);
    try {
      const raw = await chrome.runtime.sendMessage({ type: 'LIST_DATASETS' });
      const parsed = ListDatasetsResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok) {
        setDatasets(parsed.data.datasets);
      } else {
        setDatasetsError(t('datasets.loadError'));
      }
    } catch {
      setDatasetsError(t('datasets.loadError'));
    } finally {
      setDatasetsLoading(false);
    }
  }, [t]);

  const invalidateContext = useCallback(() => {
    const selectionToken = activeSelectionTokenRef.current;
    activeSelectionTokenRef.current = null;
    sessionGenRef.current += 1;
    activeOpIdRef.current = null;
    setBusy(false);
    setLoading(false);
    setSelecting(false);
    setPickerBusy(false);
    setValidatingSelector(false);
    setIsContextStale(true);
    setPreview((prev) => (prev ? { ...prev, isStale: true, staleConfirmed: false } : null));
    setSelectedElement((prev) => (prev ? { ...prev, isStale: true } : null));

    if (selectionToken && chrome.runtime?.sendMessage) {
      chrome.runtime
        .sendMessage({ type: 'CANCEL_SELECTION', context: selectionToken })
        .catch(() => undefined);
    }
  }, []);

  const refreshContext = useCallback(async () => {
    const previousSelection = activeSelectionTokenRef.current;
    if (previousSelection && chrome.runtime?.sendMessage) {
      try {
        const cancelRaw = await chrome.runtime.sendMessage({
          type: 'CANCEL_SELECTION',
          context: previousSelection,
        });
        const cancelParsed = SelectionActionResponseSchema.safeParse(cancelRaw);
        const cleared =
          cancelParsed.success && cancelParsed.data.ok && cancelParsed.data.status === 'cancelled';
        if (!cleared) {
          setSelectionCancelFailed(true);
          setPickerError(t('fields.cancelFailed'));
          return;
        }
        activeSelectionTokenRef.current = null;
        setSelectionCancelFailed(false);
      } catch {
        setSelectionCancelFailed(true);
        setPickerError(t('fields.cancelFailed'));
        return;
      }
    }
    setSelecting(false);
    setPickerBusy(false);
    setPickerError(null);
    setPickerStatus(null);

    const gen = sessionGenRef.current + 1;
    const requestId = nextId('ctx');
    sessionGenRef.current = gen;
    activeOpIdRef.current = requestId;
    setBusy(true);
    setLoading(false);
    setErrorMessage(null);
    setIsContextStale(false);

    try {
      const response = await chrome.runtime.sendMessage({
        type: 'GET_ACTIVE_CONTEXT',
        requestId,
        sessionGen: gen,
      });
      if (gen !== sessionGenRef.current || activeOpIdRef.current !== requestId) {
        return;
      }
      const parsed = ActiveContextPayloadSchema.safeParse(response);
      if (parsed.success && parsed.data.requestId === requestId && parsed.data.sessionGen === gen) {
        activeTabIdRef.current = parsed.data.tabId;
        setContext(parsed.data);
      } else {
        setErrorMessage(t('capture.errorGeneric'));
      }
    } catch (error) {
      if (gen !== sessionGenRef.current || activeOpIdRef.current !== requestId) {
        return;
      }
      setErrorMessage(
        `${t('capture.errorGeneric')}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      if (gen === sessionGenRef.current && activeOpIdRef.current === requestId) {
        activeOpIdRef.current = null;
        setBusy(false);
      }
    }
  }, [t]);

  useEffect(() => {
    let port: chrome.runtime.Port | null = null;
    try {
      if (chrome.runtime?.connect) {
        port = chrome.runtime.connect({ name: SIDEPANEL_PORT_NAME });
      }
    } catch {
      // Safe fallback in environments without connect support.
    }

    void refreshContext();
    void refreshDatasets();

    const handleTabActivated = () => {
      invalidateContext();
    };

    const handleTabUpdated = (tabId: number, changeInfo: { url?: string; status?: string }) => {
      if (activeTabIdRef.current === tabId && (changeInfo.url || changeInfo.status === 'loading')) {
        invalidateContext();
      }
    };

    const handleRuntimeMessage = (raw: unknown, sender?: chrome.runtime.MessageSender) => {
      const invoked = ActionInvokedEventSchema.safeParse(raw);
      if (invoked.success) {
        void refreshContext();
        return;
      }

      const activeToken = activeSelectionTokenRef.current;
      if (!activeToken) {
        return;
      }

      const selectedEvent = ElementSelectedEventSchema.safeParse(raw);
      if (selectedEvent.success) {
        const senderMatches =
          (!chrome.runtime?.id || sender?.id === chrome.runtime.id) &&
          sender?.tab?.id === activeToken.tabId;
        const contextMatch = checkContextMatch(activeToken, {
          tabId: sender?.tab?.id ?? -1,
          frameId: sender?.frameId ?? 0,
          documentId: (sender as { documentId?: string } | undefined)?.documentId,
          pageUrl: selectedEvent.data.context.pageUrl,
          requestId: selectedEvent.data.context.requestId,
          sessionGen: selectedEvent.data.context.sessionGen,
        });
        if (senderMatches && contextMatch.matches) {
          activeSelectionTokenRef.current = null;
          selectionEpochRef.current += 1;
          validationOpIdRef.current = null;
          setSelecting(false);
          setPickerBusy(false);
          setValidatingSelector(false);
          setPickerError(null);
          setPickerStatus(null);
          setSelectedElement({
            preview: selectedEvent.data.preview,
            sourceContext: selectedEvent.data.context,
            isStale: false,
          });
        }
        return;
      }

      const cancelledEvent = SelectionCancelledEventSchema.safeParse(raw);
      if (cancelledEvent.success) {
        const senderMatches =
          (!chrome.runtime?.id || sender?.id === chrome.runtime.id) &&
          sender?.tab?.id === activeToken.tabId;
        const contextMatch = checkContextMatch(activeToken, {
          tabId: sender?.tab?.id ?? -1,
          frameId: sender?.frameId ?? 0,
          documentId: (sender as { documentId?: string } | undefined)?.documentId,
          pageUrl: cancelledEvent.data.context.pageUrl,
          requestId: cancelledEvent.data.context.requestId,
          sessionGen: cancelledEvent.data.context.sessionGen,
        });
        if (senderMatches && contextMatch.matches) {
          activeSelectionTokenRef.current = null;
          setSelectionCancelFailed(false);
          setSelecting(false);
          setPickerBusy(false);
          setPickerStatus(
            cancelledEvent.data.reason === 'lease-expired'
              ? t('fields.leaseExpiredStatus')
              : t('fields.cancelledStatus'),
          );
        }
      }
    };

    chrome.tabs?.onActivated?.addListener(handleTabActivated);
    chrome.tabs?.onUpdated?.addListener(handleTabUpdated);
    chrome.runtime?.onMessage?.addListener(handleRuntimeMessage);

    return () => {
      chrome.tabs?.onActivated?.removeListener(handleTabActivated);
      chrome.tabs?.onUpdated?.removeListener(handleTabUpdated);
      chrome.runtime?.onMessage?.removeListener(handleRuntimeMessage);
      port?.disconnect();
    };
  }, [invalidateContext, refreshContext, refreshDatasets]);

  const handleLanguageChange = async (next: Locale) => {
    setLocale(next);
    await i18next.changeLanguage(next);
    await saveLocale(next);
  };

  const handleThemeToggle = async () => {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    applyTheme(next);
    await saveTheme(next);
  };

  const handleCapture = async (mode: CaptureMode) => {
    if (
      saving ||
      loading ||
      preview?.pendingSave ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }

    const gen = sessionGenRef.current;
    const requestId = nextId('cap');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };

    activeOpIdRef.current = requestId;
    setBusy(true);
    setLoading(true);
    setErrorMessage(null);
    setSaveFeedback(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'CAPTURE_TEXT',
        mode,
        context: token,
      });
      if (gen !== sessionGenRef.current || activeOpIdRef.current !== requestId) {
        return;
      }

      const parsed = CaptureTextResponseSchema.safeParse(raw);
      if (!parsed.success) {
        setErrorMessage(t('capture.errorGeneric'));
        return;
      }

      if (parsed.data.context.requestId !== requestId || parsed.data.context.sessionGen !== gen) {
        return;
      }

      if (parsed.data.ok && parsed.data.status === 'captured' && parsed.data.snapshot) {
        previewEpochRef.current += 1;
        const snapshot = parsed.data.snapshot;
        setPreview({
          snapshot,
          editedText: snapshot.text,
          isEdited: false,
          isStale: false,
          staleConfirmed: false,
          pendingSave: null,
          lastSavedSignature: null,
        });
        return;
      }

      if (parsed.data.status === 'empty-selection') {
        setErrorMessage(t('capture.errorEmptySelection'));
      } else if (parsed.data.status === 'empty-content') {
        setErrorMessage(t('capture.errorEmptyContent'));
      } else if (parsed.data.status === 'too-large') {
        const max = parsed.data.maxChars ?? MAX_STORED_TEXT_CHARS;
        if (typeof parsed.data.charCount === 'number') {
          setErrorMessage(t('capture.errorTooLarge', { count: parsed.data.charCount, max }));
        } else {
          setErrorMessage(t('capture.errorTooLargeNoCount', { max }));
        }
      } else if (parsed.data.status === 'stale-context') {
        setIsContextStale(true);
        setPreview((prev) => (prev ? { ...prev, isStale: true, staleConfirmed: false } : null));
        setErrorMessage(t('capture.errorStale'));
      } else if (parsed.data.status === 'permission-denied') {
        setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
        setErrorMessage(t('context.permissionDenied'));
      } else {
        setErrorMessage(
          parsed.data.message
            ? `${t('capture.errorGeneric')}: ${parsed.data.message}`
            : t('capture.errorGeneric'),
        );
      }
    } catch (error) {
      if (gen !== sessionGenRef.current || activeOpIdRef.current !== requestId) {
        return;
      }
      setErrorMessage(
        `${t('capture.errorGeneric')}: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      if (gen === sessionGenRef.current && activeOpIdRef.current === requestId) {
        activeOpIdRef.current = null;
        setBusy(false);
        setLoading(false);
      }
    }
  };

  const handleEditedTextChange = (value: string) => {
    // Keep immutable retry payload intact while a save is in flight or unresolved.
    if (saving || preview?.pendingSave) {
      return;
    }
    setSaveFeedback(null);
    setPreview((prev) => {
      if (!prev) {
        return null;
      }
      return {
        ...prev,
        editedText: value,
        isEdited: value !== prev.snapshot.text,
        staleConfirmed: false,
      };
    });
  };

  const handleResetText = () => {
    if (saving || preview?.pendingSave) {
      return;
    }
    setSaveFeedback(null);
    setPreview((prev) => {
      if (!prev) {
        return null;
      }
      return {
        ...prev,
        editedText: prev.snapshot.text,
        isEdited: false,
        staleConfirmed: false,
      };
    });
  };

  const currentTargetKey =
    selectedTarget === NEW_DATASET_VALUE
      ? `new:${normalizeDatasetName(newDatasetName).toLocaleLowerCase('en-US')}`
      : `existing:${selectedTarget}`;

  const isCurrentContentAlreadySaved =
    preview !== null &&
    preview.lastSavedSignature !== null &&
    preview.lastSavedSignature === makeContentSignature(preview.editedText, currentTargetKey);

  const handleSave = async () => {
    if (!preview || saving || busy || loading) {
      return;
    }

    // Allow retrying an already-approved immutable pendingSave even if the tab later became stale.
    if (preview.isStale && !preview.staleConfirmed && !preview.pendingSave) {
      return;
    }

    if (preview.editedText.trim().length === 0) {
      setSaveFeedback({ kind: 'error', message: t('save.errorEmptyText') });
      return;
    }

    if (preview.editedText.length > MAX_STORED_TEXT_CHARS) {
      setSaveFeedback({
        kind: 'error',
        message: t('save.errorTooLarge', { max: MAX_STORED_TEXT_CHARS }),
      });
      return;
    }

    // Reuse pending immutable payload on retry so failed/ambiguous saves never create silent duplicates.
    let payload: SaveTextRecordInput;
    if (preview.pendingSave) {
      payload = preview.pendingSave;
    } else {
      let target: SaveTextRecordInput['target'];
      if (selectedTarget === NEW_DATASET_VALUE) {
        const normalized = normalizeDatasetName(newDatasetName);
        if (normalized.length < 1 || normalized.length > MAX_DATASET_NAME_CHARS) {
          setSaveFeedback({ kind: 'error', message: t('save.errorInvalidName') });
          return;
        }
        target = { kind: 'new', name: normalized };
      } else {
        target = { kind: 'existing', datasetId: selectedTarget };
      }

      payload = {
        operationId: nextId('op'),
        target,
        mode: preview.snapshot.mode,
        strategy: preview.snapshot.strategy,
        title: preview.snapshot.title,
        text: preview.editedText,
        isEdited: preview.isEdited,
        warnings: [...preview.snapshot.warnings],
        sanitizedUrl: preview.snapshot.sanitizedUrl,
        capturedAt: preview.snapshot.capturedAt,
      };
    }

    const epochAtStart = previewEpochRef.current;
    setSaving(true);
    setSaveFeedback(null);
    setPreview((prev) => (prev ? { ...prev, pendingSave: payload } : null));

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'SAVE_TEXT_RECORD',
        payload,
      });

      // Ignore late save responses if the user has captured a different preview in the meantime.
      if (epochAtStart !== previewEpochRef.current) {
        return;
      }

      const parsed = SaveTextRecordResponseSchema.safeParse(raw);
      if (!parsed.success || parsed.data.operationId !== payload.operationId) {
        // Preserve pendingSave on malformed or mismatched responses so retry reuses operationId.
        setSaveFeedback({ kind: 'error', message: t('save.ambiguousHint') });
        return;
      }

      if (parsed.data.ok && parsed.data.status === 'saved' && parsed.data.dataset) {
        const savedDataset = parsed.data.dataset;
        const savedTargetKey = `existing:${savedDataset.id}`;
        setSelectedTarget(savedDataset.id);
        setNewDatasetName('');
        setPreview((prev) =>
          prev
            ? {
                ...prev,
                pendingSave: null,
                lastSavedSignature: makeContentSignature(payload.text, savedTargetKey),
              }
            : null,
        );
        setSaveFeedback({
          kind: 'success',
          message: parsed.data.alreadySaved
            ? t('save.alreadySavedStatus', { name: savedDataset.name })
            : savedDataset.recordCount === 1
              ? t('save.savedStatusOne', { name: savedDataset.name })
              : t('save.savedStatus', {
                  name: savedDataset.name,
                  count: savedDataset.recordCount,
                }),
        });
        void refreshDatasets();
        return;
      }

      if (parsed.data.status === 'name-conflict') {
        setPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setSaveFeedback({
          kind: 'error',
          message: t('save.errorNameConflict'),
          conflictDatasetId: parsed.data.existingDatasetId,
        });
        return;
      }

      if (parsed.data.status === 'conflict') {
        setPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setSaveFeedback({ kind: 'error', message: t('save.errorConflict') });
        return;
      }

      if (parsed.data.status === 'validation-error') {
        setPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setSaveFeedback({
          kind: 'error',
          message: parsed.data.message || t('save.errorGeneric'),
        });
        return;
      }

      // Preserve pendingSave on storage-error so retry reuses the exact same operationId.
      setSaveFeedback({ kind: 'error', message: t('save.ambiguousHint') });
    } catch {
      if (epochAtStart !== previewEpochRef.current) {
        return;
      }
      // Preserve pendingSave on unknown/disconnected responses to avoid duplicate inserts on retry.
      setSaveFeedback({ kind: 'error', message: t('save.ambiguousHint') });
    } finally {
      setSaving(false);
    }
  };

  const handleStartSelection = async () => {
    if (
      pickerBusy ||
      saving ||
      loading ||
      preview?.pendingSave ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }

    const gen = sessionGenRef.current;
    const requestId = nextId('sel');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };

    activeSelectionTokenRef.current = token;
    setSelectionCancelFailed(false);
    setPickerBusy(true);
    setPickerError(null);
    setPickerStatus(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'START_SELECTION',
        context: token,
        messages: {
          instruction: t('fields.pickerInstruction'),
          cancel: t('fields.pickerCancel'),
          selectSpecific: t('fields.pickerSelectSpecific'),
          unsupportedTarget: t('fields.pickerUnsupported'),
          shadowRootUnsupported: t('fields.pickerShadowUnsupported'),
          excludedTarget: t('fields.pickerExcluded'),
        },
      });
      const parsed = SelectionActionResponseSchema.safeParse(raw);
      const viewLeftFields =
        activeViewRef.current.tab !== 'extract' || activeViewRef.current.mode !== 'fields';
      if (
        viewLeftFields ||
        activeSelectionTokenRef.current?.requestId !== requestId ||
        gen !== sessionGenRef.current
      ) {
        // Clean up immediately if a late START_SELECTION succeeded after context or view changed.
        if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
          chrome.runtime.sendMessage({ type: 'CANCEL_SELECTION', context: token }).catch(() => undefined);
        }
        return;
      }
      if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
        setSelecting(true);
      } else {
        activeSelectionTokenRef.current = null;
        setSelecting(false);
        if (parsed.success && parsed.data.status === 'stale-context') {
          setIsContextStale(true);
          setPickerError(t('fields.errorStale'));
        } else if (parsed.success && parsed.data.status === 'permission-denied') {
          setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
          setPickerError(t('context.permissionDenied'));
        } else {
          setPickerError(t('fields.errorGeneric'));
        }
      }
    } catch {
      if (activeSelectionTokenRef.current?.requestId === requestId) {
        activeSelectionTokenRef.current = null;
        setSelecting(false);
        setPickerError(t('fields.errorGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current) {
        setPickerBusy(false);
      }
    }
  };

  const handleCancelSelection = async (): Promise<boolean> => {
    const token = activeSelectionTokenRef.current;
    if (!token) {
      setSelecting(false);
      return true;
    }
    setPickerBusy(true);
    setPickerError(null);
    try {
      const raw = await chrome.runtime.sendMessage({ type: 'CANCEL_SELECTION', context: token });
      const parsed = SelectionActionResponseSchema.safeParse(raw);
      const cleared = parsed.success && parsed.data.ok && parsed.data.status === 'cancelled';
      if (cleared) {
        if (activeSelectionTokenRef.current?.requestId === token.requestId) {
          activeSelectionTokenRef.current = null;
        }
        setSelectionCancelFailed(false);
        setSelecting(false);
        setPickerStatus(t('fields.cancelledStatus'));
        return true;
      }
      setSelectionCancelFailed(true);
      setPickerError(t('fields.cancelFailed'));
      return false;
    } catch {
      setSelectionCancelFailed(true);
      setPickerError(t('fields.cancelFailed'));
      return false;
    } finally {
      setPickerBusy(false);
    }
  };

  const handleValidateSelector = async () => {
    if (
      !selectedElement ||
      selectedElement.isStale ||
      !selectedElement.preview.selector ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }

    // Bind validation strictly to the original selected document/context, never a different page.
    const originalMatch = checkContextMatch(selectedElement.sourceContext, {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
    });
    if (!originalMatch.matches) {
      setSelectedElement((prev) => (prev ? { ...prev, isStale: true } : null));
      setPickerError(t('fields.errorStale'));
      return;
    }

    const gen = sessionGenRef.current;
    const epochAtStart = selectionEpochRef.current;
    const opId = nextId('val');
    validationOpIdRef.current = opId;

    setValidatingSelector(true);
    setPickerError(null);
    setPickerStatus(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'VALIDATE_SELECTOR',
        selector: selectedElement.preview.selector,
        selectionRefId: selectedElement.preview.selectionRefId,
        context: selectedElement.sourceContext,
      });
      // Ignore stale validation responses if context or selected element changed mid-flight.
      if (
        gen !== sessionGenRef.current ||
        epochAtStart !== selectionEpochRef.current ||
        validationOpIdRef.current !== opId
      ) {
        return;
      }
      const parsed = SelectorValidationResponseSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.ok) {
        if (parsed.success && parsed.data.status === 'stale-context') {
          setIsContextStale(true);
          setSelectedElement((prev) => (prev ? { ...prev, isStale: true } : null));
          setPickerError(t('fields.errorStale'));
        } else {
          setPickerError(t('fields.errorGeneric'));
        }
        return;
      }
      setSelectedElement((prev) => {
        if (!prev) return null;
        const nextStatus = parsed.data.selectorStatus ?? prev.preview.status;
        const incomingWarnings = parsed.data.warnings ?? [];
        const preservedWarnings = new Set<string>(incomingWarnings);
        // Preserve fragile-selector and preview-level URL warnings across re-validation.
        for (const w of prev.preview.warnings) {
          if (
            w === 'fragile-selector' ||
            w === 'unsafe-link-skipped' ||
            w === 'unsafe-image-skipped' ||
            w === 'multiple-links-skipped' ||
            w === 'multiple-images-skipped'
          ) {
            preservedWarnings.add(w);
          }
        }
        return {
          ...prev,
          isStale: false,
          preview: {
            ...prev.preview,
            status: nextStatus,
            matchCount: parsed.data.matchCount ?? prev.preview.matchCount,
            matchesTarget: parsed.data.matchesTarget ?? nextStatus === 'unique',
            warnings: Array.from(preservedWarnings),
          },
        };
      });
      setPickerStatus(t('fields.validatedStatus'));
    } catch {
      if (gen === sessionGenRef.current && validationOpIdRef.current === opId) {
        setPickerError(t('fields.errorGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current && validationOpIdRef.current === opId) {
        validationOpIdRef.current = null;
        setValidatingSelector(false);
      }
    }
  };

  const handleModeSwitch = (nextMode: ExtractMode) => {
    if (nextMode === extractMode || saveLocked) {
      return;
    }
    if (activeSelectionTokenRef.current) {
      void handleCancelSelection();
    }
    setExtractMode(nextMode);
  };

  const handleTabSwitch = (nextTab: PanelTab) => {
    if (nextTab === activeTab) {
      return;
    }
    if (activeSelectionTokenRef.current) {
      void handleCancelSelection();
    }
    setActiveTab(nextTab);
    if (nextTab === 'datasets') {
      void refreshDatasets();
    }
  };

  const strategyLabel = (strategy: CaptureStrategy): string => {
    if (strategy === 'readability') return t('capture.strategyReadability');
    if (strategy === 'main-fallback') return t('capture.strategyMain');
    if (strategy === 'selection') return t('capture.strategySelection');
    return t('capture.strategyBody');
  };

  const renderContextStatus = () => {
    if (isContextStale) {
      return (
        <>
          <span className="dh-status dh-status-warning">{t('context.stale')}</span>
          <p className="dh-text-muted">{t('context.staleHint')}</p>
        </>
      );
    }
    if (!context || context.status === 'no-active-tab') {
      return <span className="dh-status dh-status-neutral">{t('context.noActiveTab')}</span>;
    }
    if (context.status === 'unsupported-page') {
      return (
        <>
          <span className="dh-status dh-status-warning">{t('context.unsupportedPage')}</span>
          <p className="dh-text-muted">{t('context.unsupportedHint')}</p>
        </>
      );
    }
    if (context.status === 'permission-denied') {
      return (
        <>
          <span className="dh-status dh-status-error">{t('context.permissionDenied')}</span>
          <p className="dh-text-muted">{t('context.permissionHint')}</p>
        </>
      );
    }
    return <span className="dh-status dh-status-ready">{t('context.ready')}</span>;
  };

  const saveLocked = saving || Boolean(preview?.pendingSave);
  const canCapture = !busy && !loading && !saveLocked && !isContextStale && context?.status === 'ready';
  const canSave =
    preview !== null &&
    !busy &&
    !loading &&
    !saving &&
    !isCurrentContentAlreadySaved &&
    (!preview.isStale || preview.staleConfirmed || Boolean(preview.pendingSave));

  return (
    <main className="dh-shell">
      <header className="dh-header">
        <div className="dh-brand">
          <h1 className="dh-title">{t('app.name')}</h1>
          <p className="dh-subtitle">{t('app.subtitle')}</p>
        </div>
        <div className="dh-header-controls">
          <button
            type="button"
            className="dh-icon-btn"
            aria-label={theme === 'dark' ? t('settings.switchToLight') : t('settings.switchToDark')}
            title={theme === 'dark' ? t('settings.switchToLight') : t('settings.switchToDark')}
            onClick={() => void handleThemeToggle()}
          >
            {theme === 'dark' ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
          <select
            className="dh-select"
            aria-label={t('settings.language')}
            title={t('settings.language')}
            value={locale}
            onChange={(event) => void handleLanguageChange(event.target.value as Locale)}
          >
            <option value="en">{t('settings.english')}</option>
            <option value="tr">{t('settings.turkish')}</option>
          </select>
        </div>
      </header>

      <nav className="dh-tabs" aria-label={t('app.name')}>
        <button
          type="button"
          className={`dh-tab ${activeTab === 'extract' ? 'dh-tab-active' : ''}`}
          aria-pressed={activeTab === 'extract'}
          onClick={() => handleTabSwitch('extract')}
        >
          {t('nav.extract')}
        </button>
        <button
          type="button"
          className={`dh-tab ${activeTab === 'datasets' ? 'dh-tab-active' : ''}`}
          aria-pressed={activeTab === 'datasets'}
          onClick={() => handleTabSwitch('datasets')}
        >
          {t('nav.datasets')}
        </button>
      </nav>

      {selectionCancelFailed && (
        <div className="dh-card" role="alert">
          <p className="dh-alert dh-alert-error">{t('fields.cancelFailed')}</p>
          <div className="dh-actions">
            <button
              type="button"
              className="dh-btn dh-btn-small"
              disabled={pickerBusy}
              onClick={() => void handleCancelSelection()}
            >
              {t('fields.cancelButton')}
            </button>
          </div>
        </div>
      )}

      <div hidden={activeTab !== 'extract'} style={{ display: activeTab === 'extract' ? 'contents' : 'none' }}>
        <div className="dh-mode-switch" role="group" aria-label={t('nav.extract')}>
          <button
            type="button"
            className={`dh-mode-btn ${extractMode === 'text' ? 'dh-mode-btn-active' : ''}`}
            aria-pressed={extractMode === 'text'}
            disabled={saveLocked}
            onClick={() => handleModeSwitch('text')}
          >
            {t('nav.modeText')}
          </button>
          <button
            type="button"
            className={`dh-mode-btn ${extractMode === 'fields' ? 'dh-mode-btn-active' : ''}`}
            aria-pressed={extractMode === 'fields'}
            disabled={saveLocked}
            onClick={() => handleModeSwitch('fields')}
          >
            {t('nav.modeFields')}
          </button>
        </div>

        <section className="dh-card" aria-labelledby="dh-context-heading">
          <h2 id="dh-context-heading" className="dh-card-title">
            {t('context.heading')}
          </h2>
          {renderContextStatus()}
          {context?.sanitizedUrl && (
            <dl className="dh-meta">
              <dt>{t('context.originLabel')}</dt>
              <dd>{context.origin}</dd>
              <dt>{t('context.urlLabel')}</dt>
              <dd>{context.sanitizedUrl}</dd>
            </dl>
          )}
        </section>

        {extractMode === 'fields' && (
          <FieldPickerView
            canInteract={!isContextStale && context?.status === 'ready' && !saveLocked}
            selecting={selecting}
            busy={pickerBusy || busy}
            validating={validatingSelector}
            selected={selectedElement}
            errorMessage={pickerError}
            statusMessage={pickerStatus}
            onStartSelection={() => void handleStartSelection()}
            onCancelSelection={() => void handleCancelSelection()}
            onValidateSelector={() => void handleValidateSelector()}
          />
        )}

        <div hidden={extractMode !== 'text'} style={{ display: extractMode === 'text' ? 'contents' : 'none' }}>
        <section className="dh-card" aria-labelledby="dh-capture-heading">
          <h2 id="dh-capture-heading" className="dh-card-title">
            {t('capture.heading')}
          </h2>
          <p className="dh-text-muted">{t('capture.description')}</p>
          <div className="dh-actions">
            <button
              type="button"
              className="dh-btn dh-btn-primary"
              disabled={!canCapture}
              onClick={() => void handleCapture('page')}
            >
              {t('capture.pageButton')}
            </button>
            <button
              type="button"
              className="dh-btn"
              disabled={!canCapture}
              onClick={() => void handleCapture('selection')}
            >
              {t('capture.selectionButton')}
            </button>
            <button
              type="button"
              className="dh-btn"
              disabled={busy}
              onClick={() => void refreshContext()}
            >
              {t('capture.refreshButton')}
            </button>
          </div>
          {loading && (
            <p className="dh-text-muted" role="status">
              {t('capture.loading')}
            </p>
          )}
          {errorMessage && (
            <p className="dh-alert dh-alert-error" role="alert">
              {errorMessage}
            </p>
          )}
        </section>

        <section className="dh-card" aria-labelledby="dh-preview-heading">
          <div className="dh-card-header">
            <h2 id="dh-preview-heading" className="dh-card-title">
              {t('capture.previewHeading')}
            </h2>
            {preview?.isEdited && (
              <span className="dh-status dh-status-warning">{t('capture.editedBadge')}</span>
            )}
          </div>

          {!preview && <p className="dh-text-muted">{t('capture.emptyPreview')}</p>}

          {preview && (
            <>
              {preview.isStale && (
                <p className="dh-alert dh-alert-warning" role="status">
                  {t('context.stale')}
                </p>
              )}
              <dl className="dh-meta">
                <dt>{t('capture.titleLabel')}</dt>
                <dd className="dh-meta-plain">{preview.snapshot.title || '—'}</dd>
                {preview.snapshot.sanitizedUrl && (
                  <>
                    <dt>{t('capture.sourceLabel')}</dt>
                    <dd>{preview.snapshot.sanitizedUrl}</dd>
                  </>
                )}
                <dt>{t('capture.strategyLabel')}</dt>
                <dd className="dh-meta-plain">{strategyLabel(preview.snapshot.strategy)}</dd>
              </dl>
              <textarea
                className="dh-textarea"
                aria-label={t('capture.textAreaLabel')}
                value={preview.editedText}
                disabled={saveLocked}
                onChange={(event) => handleEditedTextChange(event.target.value)}
              />
              <div className="dh-preview-footer">
                <span className="dh-text-muted">
                  {t('capture.charsLabel', {
                    count: preview.editedText.length,
                    max: preview.snapshot.maxChars,
                  })}
                </span>
                {preview.isEdited && (
                  <button
                    type="button"
                    className="dh-btn dh-btn-small"
                    disabled={saveLocked}
                    onClick={handleResetText}
                  >
                    {t('capture.resetButton')}
                  </button>
                )}
              </div>
            </>
          )}
        </section>

        {preview && (
          <section className="dh-card" aria-labelledby="dh-save-heading">
            <h2 id="dh-save-heading" className="dh-card-title">
              {t('save.heading')}
            </h2>

            <label className="dh-field">
              <span>{t('save.targetLabel')}</span>
              <select
                className="dh-select"
                value={selectedTarget}
                disabled={saveLocked}
                onChange={(event) => {
                  setSelectedTarget(event.target.value);
                  setSaveFeedback(null);
                  setPreview((prev) => (prev ? { ...prev, staleConfirmed: false } : null));
                }}
              >
                <option value={NEW_DATASET_VALUE}>{t('save.newOption')}</option>
                {datasets.map((ds) => (
                  <option key={ds.id} value={ds.id}>
                    {ds.name} ({ds.recordCount})
                  </option>
                ))}
              </select>
            </label>

            {selectedTarget === NEW_DATASET_VALUE && (
              <label className="dh-field">
                <span>{t('save.newNameLabel')}</span>
                <input
                  type="text"
                  className="dh-input"
                  maxLength={MAX_DATASET_NAME_CHARS}
                  placeholder={t('save.newNamePlaceholder')}
                  value={newDatasetName}
                  disabled={saveLocked}
                  onChange={(event) => {
                    setNewDatasetName(event.target.value);
                    setSaveFeedback(null);
                    setPreview((prev) => (prev ? { ...prev, staleConfirmed: false } : null));
                  }}
                />
              </label>
            )}

            {preview.isStale && !preview.pendingSave && (
              <label className="dh-checkbox-row">
                <input
                  type="checkbox"
                  checked={preview.staleConfirmed}
                  disabled={saving}
                  onChange={(event) =>
                    setPreview((prev) =>
                      prev ? { ...prev, staleConfirmed: event.target.checked } : null,
                    )
                  }
                />
                <span>{t('save.staleConfirm')}</span>
              </label>
            )}

            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-primary"
                disabled={!canSave}
                onClick={() => void handleSave()}
              >
                {saving
                  ? t('save.saving')
                  : preview.pendingSave
                    ? t('save.retryButton')
                    : isCurrentContentAlreadySaved
                      ? t('save.savedButton')
                      : preview.lastSavedSignature
                        ? t('save.saveNewCopyButton')
                        : t('save.saveButton')}
              </button>
              {saveFeedback?.conflictDatasetId && (
                <button
                  type="button"
                  className="dh-btn"
                  onClick={() => {
                    setSelectedTarget(saveFeedback.conflictDatasetId!);
                    setSaveFeedback(null);
                    setPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
                  }}
                >
                  {t('save.useExistingButton')}
                </button>
              )}
            </div>

            {saveFeedback && (
              <p
                className={`dh-alert ${saveFeedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'}`}
                role={saveFeedback.kind === 'error' ? 'alert' : 'status'}
              >
                {saveFeedback.message}
              </p>
            )}
          </section>
        )}
        </div>
      </div>

      {activeTab === 'datasets' && (
        <DatasetsView
          datasets={datasets}
          loading={datasetsLoading}
          loadError={datasetsError}
          onRefresh={refreshDatasets}
        />
      )}
    </main>
  );
}
