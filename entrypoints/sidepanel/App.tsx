import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActionInvokedEventSchema,
  ActiveContextPayloadSchema,
  CaptureTextResponseSchema,
  ElementSelectedEventSchema,
  ExtractFieldsResponseSchema,
  ListOverlayCancelledEventSchema,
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
  ExtractListRowsResponseSchema,
  ListScopeResponseSchema,
  ResolveListFieldResponseSchema,
  RevalidateListTemplateFieldsResponseSchema,
  hasDuplicateIds,
  validateListRowsPreviewSnapshot,
} from '../../src/core/contracts/list';
import {
  isSafeRelativeSelector,
  selectorRequiresStructuralGuard,
} from '../../src/core/extraction/listExtraction';
import {
  MAX_FIELDS,
  hasDuplicateFieldName,
  normalizeFieldName,
} from '../../src/core/contracts/fields';
import {
  SelectionActionResponseSchema,
  SelectorValidationResponseSchema,
  extractLeakedSelectionRefId,
  validateResolveAdvancedSelectorResponse,
} from '../../src/core/contracts/selection';
import {
  CheckSaveDuplicatesResponseSchema,
  ListDatasetsResponseSchema,
  MAX_DATASET_NAME_CHARS,
  MAX_STORED_TEXT_CHARS,
  SaveFieldsRecordResponseSchema,
  SaveListBatchResponseSchema,
  SaveTextRecordResponseSchema,
  areFieldSchemasCompatible,
  buildFieldsReviewPayload,
  buildListReviewPayload,
  buildTextReviewPayload,
  normalizeDatasetName,
  normalizeFieldColumns,
  validateCheckSaveDuplicatesResponse,
  validateSaveFieldsRecordSuccessResponse,
  validateSaveListBatchSuccessResponse,
  validateSaveTextRecordSuccessResponse,
  type CheckSaveDuplicatesResponse,
  type Dataset,
  type FieldColumn,
  type FieldsDataset,
  type ListDataset,
  type SaveDedupeOptions,
  type SaveFieldsRecordInput,
  type SaveListBatchInput,
  type SaveTextRecordInput,
  type TextDataset,
} from '../../src/core/contracts/storage';
import type { DedupePolicy } from '../../src/core/contracts/dedupe';
import {
  DedupeReviewPanel,
  createIdleDedupeReviewState,
  formatDedupeResultSummary,
  isDedupeReviewReadyToSave,
  type DedupeReviewState,
} from '../../src/ui/DedupeReviewPanel';
import {
  DeleteTemplateResponseSchema,
  DuplicateTemplateResponseSchema,
  ListTemplatesResponseSchema,
  SaveTemplateResponseSchema,
  UpdateTemplateResponseSchema,
  deriveDefaultSiteRule,
  hasListTemplateContentChanged,
  hasTemplateContentChanged,
  matchesSiteRule,
  normalizePathPrefix,
  normalizeTemplateFieldName,
  normalizeTemplateName,
  type FieldsTemplate,
  type ListContainerRule,
  type ListTemplate,
  type ListTemplateFieldDefinition,
  type Template,
  type TemplateFieldDefinition,
} from '../../src/core/contracts/templates';
import {
  MAX_SELECTOR_LENGTH,
  isSuspiciousSelector,
  isValidPersistedSelector,
} from '../../src/core/extraction/selectorEngine';
import { i18next, saveLocale } from '../../src/i18n';
import { applyTheme, saveTheme, type ThemeMode } from '../../src/ui/theme';
import { DatasetsView } from '../../src/ui/DatasetsView';
import {
  ListScopeView,
  NEW_LIST_DATASET_VALUE,
  computeListBatchDraft,
  type ListFieldDraft,
  type ListRowPreviewState,
  type ListScopeState,
} from '../../src/ui/ListScopeView';
import {
  TemplatesView,
  buildTemplateSiteScopeKey,
  type ListTemplateEditDraft,
  type ListTemplateRepairScope,
  type TemplateEditDraft,
  type TemplateSelectorValidationState,
} from '../../src/ui/TemplatesView';
import {
  FieldPickerView,
  NEW_FIELDS_DATASET_VALUE,
  type FieldDraft,
  type FieldsSaveFeedback,
  type StructuredPreviewState,
} from '../../src/ui/FieldPickerView';

interface AppProps {
  initialLocale: Locale;
  initialTheme?: ThemeMode;
}

type PanelTab = 'extract' | 'templates' | 'datasets';
type ExtractMode = 'text' | 'fields' | 'list';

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

function nextFieldUuid(): string {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return `field-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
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

  const [pickingFieldId, setPickingFieldId] = useState<string | null>(null);
  const [pickerBusy, setPickerBusy] = useState(false);
  const [fields, setFields] = useState<FieldDraft[]>(() => [
    {
      id: nextFieldUuid(),
      name: t('fields.defaultFieldName', { index: 1 }),
      extractionType: 'visible-text',
      dataType: 'text',
      numberLocale: initialLocale,
      selection: null,
      validating: false,
      error: null,
    },
  ]);
  const [extractingFields, setExtractingFields] = useState(false);
  const [extractFieldsError, setExtractFieldsError] = useState<string | null>(null);
  const [structuredPreview, setStructuredPreview] = useState<StructuredPreviewState | null>(null);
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
  const [textEnableSelectionDedupe, setTextEnableSelectionDedupe] = useState(false);
  const [textDedupeReview, setTextDedupeReview] = useState<DedupeReviewState>(
    createIdleDedupeReviewState,
  );

  const [selectedFieldsTarget, setSelectedFieldsTarget] = useState<string>(NEW_FIELDS_DATASET_VALUE);
  const [newFieldsDatasetName, setNewFieldsDatasetName] = useState<string>('');
  const [savingFields, setSavingFields] = useState(false);
  const [fieldsSaveFeedback, setFieldsSaveFeedback] = useState<FieldsSaveFeedback | null>(null);
  const [fieldsDedupeReview, setFieldsDedupeReview] = useState<DedupeReviewState>(
    createIdleDedupeReviewState,
  );

  const [templates, setTemplates] = useState<Template[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<FieldsTemplate | null>(null);
  const [templateSaveOpen, setTemplateSaveOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');
  const [templatePathPrefix, setTemplatePathPrefix] = useState('');
  const [templateScopeConfirmed, setTemplateScopeConfirmed] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [templateFeedback, setTemplateFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);
  const [editingTemplateDraft, setEditingTemplateDraft] = useState<TemplateEditDraft | null>(null);
  const [editingListTemplateDraft, setEditingListTemplateDraft] =
    useState<ListTemplateEditDraft | null>(null);
  const [listRepairScope, setListRepairScope] = useState<ListTemplateRepairScope | null>(null);
  const [listRepairBusy, setListRepairBusy] = useState(false);
  const [listRepairPickingContainer, setListRepairPickingContainer] = useState(false);
  const [listRepairPickingFieldId, setListRepairPickingFieldId] = useState<string | null>(null);
  const [listRepairClearFailed, setListRepairClearFailed] = useState(false);
  const [repairingFieldId, setRepairingFieldId] = useState<string | null>(null);
  const [testingTemplateFieldId, setTestingTemplateFieldId] = useState<string | null>(null);
  const [resolvingFieldId, setResolvingFieldId] = useState<string | null>(null);
  const [deletingTemplateId, setDeletingTemplateId] = useState<string | null>(null);
  const [templateManageBusy, setTemplateManageBusy] = useState(false);
  const [templateManageFeedback, setTemplateManageFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
    showRefresh?: boolean;
  } | null>(null);
  const [pendingNavTab, setPendingNavTab] = useState<PanelTab | null>(null);
  const [listScope, setListScope] = useState<ListScopeState | null>(null);
  const [listPickingSample, setListPickingSample] = useState(false);
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [listStatus, setListStatus] = useState<string | null>(null);
  const [listClearFailed, setListClearFailed] = useState(false);
  const [listFields, setListFields] = useState<ListFieldDraft[]>([]);
  const [pickingListFieldId, setPickingListFieldId] = useState<string | null>(null);
  const [listRowPreviewState, setListRowPreviewState] = useState<ListRowPreviewState | null>(null);
  const [selectedListTarget, setSelectedListTarget] = useState<string>(NEW_LIST_DATASET_VALUE);
  const [newListDatasetName, setNewListDatasetName] = useState('');
  const [savingList, setSavingList] = useState(false);
  const [listSaveFeedback, setListSaveFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
    existingDatasetId?: string;
  } | null>(null);
  const [listDedupeKeyFieldIdsByTarget, setListDedupeKeyFieldIdsByTarget] = useState<
    Record<string, string[]>
  >({});
  const [listDedupeReview, setListDedupeReview] = useState<DedupeReviewState>(
    createIdleDedupeReviewState,
  );
  const [listExtractingRows, setListExtractingRows] = useState(false);
  const [listFieldsError, setListFieldsError] = useState<string | null>(null);
  const [selectedListTemplate, setSelectedListTemplate] = useState<ListTemplate | null>(null);
  const [listTplSaveOpen, setListTplSaveOpen] = useState(false);
  const [listTplName, setListTplName] = useState('');
  const [listTplPathPrefix, setListTplPathPrefix] = useState('');
  const [listTplScopeConfirmed, setListTplScopeConfirmed] = useState(false);
  const [savingListTemplate, setSavingListTemplate] = useState(false);
  const [listTplFeedback, setListTplFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  const sessionGenRef = useRef(0);
  const listPreviewEpochRef = useRef(0);
  const textDedupeSeqRef = useRef(0);
  const fieldsDedupeSeqRef = useRef(0);
  const listDedupeSeqRef = useRef(0);
  const textDedupeSnapshotKeyRef = useRef<string | null>(null);
  const fieldsDedupeSnapshotKeyRef = useRef<string | null>(null);
  const listDedupeSnapshotKeyRef = useRef<string | null>(null);
  const textReviewedPayloadRef = useRef<{
    snapshotKey: string;
    payload: Omit<SaveTextRecordInput, 'operationId' | 'dedupe'>;
    enableSelectionDedupe: boolean;
  } | null>(null);
  const fieldsReviewedPayloadRef = useRef<{
    snapshotKey: string;
    payload: Omit<SaveFieldsRecordInput, 'operationId' | 'dedupe'>;
  } | null>(null);
  const listReviewedPayloadRef = useRef<{
    snapshotKey: string;
    payload: Omit<SaveListBatchInput, 'operationId' | 'dedupe'>;
    keyFieldIds: string[];
  } | null>(null);
  const listRowPreviewStateRef = useRef<ListRowPreviewState | null>(listRowPreviewState);
  listRowPreviewStateRef.current = listRowPreviewState;
  const activeOpIdRef = useRef<string | null>(null);
  const activeTabIdRef = useRef<number | null>(null);
  const previewEpochRef = useRef(0);
  const activeSelectionTokenRef = useRef<PageContextToken | null>(null);
  const activePickingFieldIdRef = useRef<string | null>(null);
  const activePickerOwnerRef = useRef<
    | 'manual'
    | 'template-repair'
    | 'list-sample'
    | 'list-field'
    | 'list-template-container'
    | 'list-template-field'
    | null
  >(null);
  const activeListFieldIdRef = useRef<string | null>(null);
  const activeListRepairFieldIdRef = useRef<string | null>(null);
  const activeListTokenRef = useRef<PageContextToken | null>(null);
  const listRepairTokenRef = useRef<PageContextToken | null>(null);
  const listRepairScopeRef = useRef<ListTemplateRepairScope | null>(listRepairScope);
  listRepairScopeRef.current = listRepairScope;
  const listRepairOpSeqRef = useRef(0);
  const detectListRepairFromSampleRef = useRef<
    ((selectionRefId: string, token: PageContextToken) => Promise<void>) | null
  >(null);
  const resolveListTemplateFieldFromPickRef = useRef<
    ((selectionRefId: string, fieldId: string, token: PageContextToken) => Promise<void>) | null
  >(null);
  const editingListTemplateDraftRef = useRef<ListTemplateEditDraft | null>(editingListTemplateDraft);
  editingListTemplateDraftRef.current = editingListTemplateDraft;
  const listScopeRef = useRef<ListScopeState | null>(listScope);
  listScopeRef.current = listScope;
  const listFieldsRef = useRef<ListFieldDraft[]>(listFields);
  listFieldsRef.current = listFields;
  const selectedListTemplateRef = useRef<ListTemplate | null>(selectedListTemplate);
  selectedListTemplateRef.current = selectedListTemplate;
  const listOpSeqRef = useRef(0);
  const listExtractOpSeqRef = useRef(0);
  const detectListFromSampleRef = useRef<
    ((selectionRefId: string, token: PageContextToken) => Promise<void>) | null
  >(null);
  const resolveListFieldFromPickRef = useRef<
    ((selectionRefId: string, fieldId: string, token: PageContextToken) => Promise<void>) | null
  >(null);
  const activeRepairTemplateIdRef = useRef<string | null>(null);
  const activeRepairFieldIdRef = useRef<string | null>(null);
  const editingTemplateDraftRef = useRef<TemplateEditDraft | null>(editingTemplateDraft);
  editingTemplateDraftRef.current = editingTemplateDraft;
  const templatesRef = useRef<Template[]>(templates);
  templatesRef.current = templates;
  const fieldsRef = useRef<FieldDraft[]>(fields);
  fieldsRef.current = fields;
  const fieldEpochsRef = useRef<Record<string, number>>({});
  const fieldValidationOpIdsRef = useRef<Record<string, string>>({});
  const resolvingFieldOpRef = useRef<{ fieldId: string; opId: string } | null>(null);
  const testingTemplateOpRef = useRef<{ fieldId: string; opId: string } | null>(null);
  const testingTemplateOpIdsRef = useRef<Record<string, string>>(Object.create(null));
  const extractFieldsOpIdRef = useRef<string | null>(null);
  const structuredPreviewEpochRef = useRef(0);
  const activeViewRef = useRef<{ tab: PanelTab; mode: ExtractMode }>({
    tab: 'extract',
    mode: 'text',
  });
  activeViewRef.current = { tab: activeTab, mode: extractMode };

  const releaseSelectionRef = useCallback(
    (selectionRefId: string | undefined, sourceContext: PageContextToken | undefined) => {
      if (!selectionRefId || !sourceContext || !chrome.runtime?.sendMessage) {
        return;
      }
      chrome.runtime
        .sendMessage({
          type: 'RELEASE_SELECTION_REF',
          selectionRefId,
          context: sourceContext,
        })
        .catch(() => undefined);
    },
    [],
  );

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

  const refreshTemplates = useCallback(async () => {
    setTemplatesLoading(true);
    try {
      const raw = await chrome.runtime.sendMessage({ type: 'LIST_TEMPLATES' });
      const parsed = ListTemplatesResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok) {
        setTemplates(parsed.data.templates);
        setSelectedTemplate((prev) => {
          if (!prev) return null;
          const found = parsed.data.templates.find((tpl) => tpl.id === prev.id);
          return found && found.mode === 'fields' ? found : null;
        });
        setSelectedListTemplate((prev) => {
          if (!prev) return null;
          const found = parsed.data.templates.find((tpl) => tpl.id === prev.id);
          return found && found.mode === 'list' ? found : null;
        });
      }
    } catch {
      // Non-fatal: manual extraction remains usable even if template list fails to load.
    } finally {
      setTemplatesLoading(false);
    }
  }, []);

  const invalidateContext = useCallback(() => {
    const selectionToken = activeSelectionTokenRef.current;
    const listToken = activeListTokenRef.current;
    const repairListToken = listRepairTokenRef.current;
    activeSelectionTokenRef.current = null;
    activeListTokenRef.current = null;
    listRepairTokenRef.current = null;
    activePickingFieldIdRef.current = null;
    activePickerOwnerRef.current = null;
    activeRepairTemplateIdRef.current = null;
    activeRepairFieldIdRef.current = null;
    activeListFieldIdRef.current = null;
    activeListRepairFieldIdRef.current = null;
    listOpSeqRef.current += 1;
    listExtractOpSeqRef.current += 1;
    listRepairOpSeqRef.current += 1;
    extractFieldsOpIdRef.current = null;
    fieldValidationOpIdsRef.current = {};
    resolvingFieldOpRef.current = null;
    testingTemplateOpRef.current = null;
    testingTemplateOpIdsRef.current = Object.create(null);
    sessionGenRef.current += 1;
    activeOpIdRef.current = null;
    setBusy(false);
    setLoading(false);
    setPickingFieldId(null);
    setRepairingFieldId(null);
    setTestingTemplateFieldId(null);
    setResolvingFieldId(null);
    setFields((prev) => prev.map((f) => (f.validating ? { ...f, validating: false } : f)));
    setPickingListFieldId(null);
    setListPickingSample(false);
    setListRepairPickingContainer(false);
    setListRepairPickingFieldId(null);
    setListRepairBusy(false);
    setListExtractingRows(false);
    setListBusy(false);
    setPickerBusy(false);
    setExtractingFields(false);
    setIsContextStale(true);
    setPreview((prev) => (prev ? { ...prev, isStale: true, staleConfirmed: false } : null));
    setListScope((prev) =>
      prev
        ? { ...prev, isStale: true, isConfirmed: false, confirmedCount: null, confirmedCandidateIds: [] }
        : null,
    );
    setListRepairScope((prev) =>
      prev ? { ...prev, isStale: true, isConfirmed: false } : null,
    );
    setEditingListTemplateDraft((prev) =>
      prev
        ? { ...prev, fieldValidations: {}, validationsOutdated: true }
        : null,
    );
    // Preserve any reviewed list preview and immutable pendingSave across navigation/refresh.
    setListRowPreviewState((prev) =>
      prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
    );
    setFields((prev) =>
      prev.map((field) => ({
        ...field,
        validating: false,
        selection: field.selection ? { ...field.selection, isStale: true } : null,
      })),
    );
    setStructuredPreview((prev) =>
      prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
    );

    if (selectionToken && chrome.runtime?.sendMessage) {
      chrome.runtime
        .sendMessage({ type: 'CANCEL_SELECTION', context: selectionToken })
        .catch(() => undefined);
    }
    if (listToken && chrome.runtime?.sendMessage) {
      chrome.runtime
        .sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: listToken })
        .catch(() => undefined);
    }
    if (repairListToken && chrome.runtime?.sendMessage) {
      chrome.runtime
        .sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: repairListToken })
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
        activePickingFieldIdRef.current = null;
        activePickerOwnerRef.current = null;
        activeRepairTemplateIdRef.current = null;
        activeRepairFieldIdRef.current = null;
        setSelectionCancelFailed(false);
      } catch {
        setSelectionCancelFailed(true);
        setPickerError(t('fields.cancelFailed'));
        return;
      }
    }
    const previousListToken = activeListTokenRef.current;
    if (previousListToken && chrome.runtime?.sendMessage) {
      try {
        const listClearRaw = await chrome.runtime.sendMessage({
          type: 'CLEAR_LIST_OVERLAY',
          context: previousListToken,
        });
        const listClearParsed = ListScopeResponseSchema.safeParse(listClearRaw);
        if (!listClearParsed.success || !listClearParsed.data.ok) {
          setListClearFailed(true);
          setListError(t('list.clearFailed'));
          return;
        }
        activeListTokenRef.current = null;
        setListClearFailed(false);
      } catch {
        setListClearFailed(true);
        setListError(t('list.clearFailed'));
        return;
      }
    }
    const previousRepairListToken = listRepairTokenRef.current;
    if (previousRepairListToken && chrome.runtime?.sendMessage) {
      try {
        const repairClearRaw = await chrome.runtime.sendMessage({
          type: 'CLEAR_LIST_OVERLAY',
          context: previousRepairListToken,
        });
        const repairClearParsed = ListScopeResponseSchema.safeParse(repairClearRaw);
        if (!repairClearParsed.success || !repairClearParsed.data.ok) {
          setListRepairClearFailed(true);
          setTemplateManageFeedback({ kind: 'error', message: t('listTemplates.repairClearFailed') });
          return;
        }
        listRepairTokenRef.current = null;
        setListRepairClearFailed(false);
      } catch {
        setListClearFailed(true);
        setListError(t('list.clearFailed'));
        return;
      }
    }
    setPickingFieldId(null);
    setRepairingFieldId(null);
    setListPickingSample(false);
    setListBusy(false);
    setPickerBusy(false);
    setPickerError(null);
    setPickerStatus(null);
    extractFieldsOpIdRef.current = null;
    fieldValidationOpIdsRef.current = {};
    setExtractingFields(false);
    setFields((prev) => prev.map((field) => (field.validating ? { ...field, validating: false } : field)));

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
        setListScope((prev) => {
          if (!prev) return null;
          const sameContext =
            parsed.data.status === 'ready' &&
            parsed.data.tabId !== null &&
            parsed.data.pageUrl !== null &&
            checkContextMatch(prev.sourceContext, {
              tabId: parsed.data.tabId,
              frameId: parsed.data.frameId,
              documentId: parsed.data.documentId,
              pageUrl: parsed.data.pageUrl,
            }).matches;
          return sameContext
            ? prev
            : { ...prev, isStale: true, isConfirmed: false, confirmedCount: null, confirmedCandidateIds: [] };
        });
        // Keep field definitions, but require reselection whenever the active document/URL changes.
        setFields((prev) =>
          prev.map((field) => {
            if (!field.selection) return field;
            const sameContext =
              parsed.data.status === 'ready' &&
              parsed.data.tabId !== null &&
              parsed.data.pageUrl !== null &&
              checkContextMatch(field.selection.sourceContext, {
                tabId: parsed.data.tabId,
                frameId: parsed.data.frameId,
                documentId: parsed.data.documentId,
                pageUrl: parsed.data.pageUrl,
              }).matches;
            return sameContext
              ? field
              : {
                  ...field,
                  validating: false,
                  selection: { ...field.selection, isStale: true },
                };
          }),
        );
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

  const tRef = useRef(t);
  const invalidateContextRef = useRef(invalidateContext);
  const refreshContextRef = useRef(refreshContext);
  const refreshDatasetsRef = useRef(refreshDatasets);
  const refreshTemplatesRef = useRef(refreshTemplates);
  const releaseSelectionRefFn = useRef(releaseSelectionRef);

  useEffect(() => {
    tRef.current = t;
    invalidateContextRef.current = invalidateContext;
    refreshContextRef.current = refreshContext;
    refreshDatasetsRef.current = refreshDatasets;
    refreshTemplatesRef.current = refreshTemplates;
    releaseSelectionRefFn.current = releaseSelectionRef;
  }, [
    t,
    invalidateContext,
    refreshContext,
    refreshDatasets,
    refreshTemplates,
    releaseSelectionRef,
  ]);

  useEffect(() => {
    let port: chrome.runtime.Port | null = null;
    try {
      if (chrome.runtime?.connect) {
        port = chrome.runtime.connect({ name: SIDEPANEL_PORT_NAME });
      }
    } catch {
      // Safe fallback in environments without connect support.
    }

    void refreshContextRef.current();
    void refreshDatasetsRef.current();
    void refreshTemplatesRef.current();

    const handleTabActivated = () => {
      invalidateContextRef.current();
    };

    const handleTabUpdated = (tabId: number, changeInfo: { url?: string; status?: string }) => {
      if (activeTabIdRef.current === tabId && (changeInfo.url || changeInfo.status === 'loading')) {
        invalidateContextRef.current();
      }
    };

    const handleRuntimeMessage = (raw: unknown, sender?: chrome.runtime.MessageSender) => {
      const invoked = ActionInvokedEventSchema.safeParse(raw);
      if (invoked.success) {
        void refreshContextRef.current();
        return;
      }

      const listCancelledEvent = ListOverlayCancelledEventSchema.safeParse(raw);
      if (listCancelledEvent.success) {
        const listToken = activeListTokenRef.current;
        if (listToken) {
          const senderMatches =
            (!chrome.runtime?.id || sender?.id === chrome.runtime.id) &&
            sender?.tab?.id === listToken.tabId;
          const contextMatch = checkContextMatch(listToken, {
            tabId: sender?.tab?.id ?? -1,
            frameId: sender?.frameId ?? 0,
            documentId: (sender as { documentId?: string } | undefined)?.documentId,
            pageUrl: listCancelledEvent.data.context.pageUrl,
            requestId: listCancelledEvent.data.context.requestId,
            sessionGen: listCancelledEvent.data.context.sessionGen,
          });
          if (senderMatches && contextMatch.matches) {
            const reason = listCancelledEvent.data.reason;
            const isScopeTermination =
              reason === 'lease-expired' || reason === 'panel-closed' || reason === 'navigation';
            if (listScopeRef.current?.isConfirmed && !isScopeTermination) {
              return;
            }
            activeListTokenRef.current = null;
            activeListFieldIdRef.current = null;
            listOpSeqRef.current += 1;
            listExtractOpSeqRef.current += 1;
            setListClearFailed(false);
            setListBusy(false);
            setListExtractingRows(false);
            setPickingListFieldId(null);
            setListScope(null);
            setListRowPreviewState((prev) =>
              prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
            );
            setListStatus(
              listRowPreviewStateRef.current
                ? tRef.current('listSave.scopeExpiredPreserved')
                : reason === 'lease-expired'
                  ? tRef.current('list.overlayLeaseExpiredStatus')
                  : tRef.current('list.overlayCancelledStatus'),
            );
          }
        }
        const repairListToken = listRepairTokenRef.current;
        if (repairListToken) {
          const senderMatches =
            (!chrome.runtime?.id || sender?.id === chrome.runtime.id) &&
            sender?.tab?.id === repairListToken.tabId;
          const contextMatch = checkContextMatch(repairListToken, {
            tabId: sender?.tab?.id ?? -1,
            frameId: sender?.frameId ?? 0,
            documentId: (sender as { documentId?: string } | undefined)?.documentId,
            pageUrl: listCancelledEvent.data.context.pageUrl,
            requestId: listCancelledEvent.data.context.requestId,
            sessionGen: listCancelledEvent.data.context.sessionGen,
          });
          if (senderMatches && contextMatch.matches) {
            const reason = listCancelledEvent.data.reason;
            const isScopeTermination =
              reason === 'lease-expired' || reason === 'panel-closed' || reason === 'navigation';
            if (listRepairScopeRef.current?.isConfirmed && !isScopeTermination) {
              return;
            }
            listRepairTokenRef.current = null;
            activeListRepairFieldIdRef.current = null;
            listRepairOpSeqRef.current += 1;
            setListRepairClearFailed(false);
            setListRepairBusy(false);
            setListRepairPickingFieldId(null);
            setListRepairScope(null);
            setEditingListTemplateDraft((prev) =>
              prev ? { ...prev, fieldValidations: {}, validationsOutdated: true } : null,
            );
            if (reason === 'lease-expired') {
              setTemplateManageFeedback({
                kind: 'error',
                message: tRef.current('list.overlayLeaseExpiredStatus'),
              });
            }
          }
        }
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
          const owner = activePickerOwnerRef.current;
          const targetFieldId = activePickingFieldIdRef.current;
          const repairTemplateId = activeRepairTemplateIdRef.current;
          const repairFieldId = activeRepairFieldIdRef.current;
          const targetListFieldId = activeListFieldIdRef.current;
          const targetListRepairFieldId = activeListRepairFieldIdRef.current;
          activeSelectionTokenRef.current = null;
          activePickingFieldIdRef.current = null;
          activePickerOwnerRef.current = null;
          activeRepairTemplateIdRef.current = null;
          activeRepairFieldIdRef.current = null;
          activeListFieldIdRef.current = null;
          activeListRepairFieldIdRef.current = null;
          setSelectionCancelFailed(false);
          setPickingFieldId(null);
          setRepairingFieldId(null);
          setPickingListFieldId(null);
          setListPickingSample(false);
          setListRepairPickingContainer(false);
          setListRepairPickingFieldId(null);
          setPickerBusy(false);
          setPickerError(null);
          setPickerStatus(null);

          if (owner === 'template-repair') {
            const nextPreview = selectedEvent.data.preview;
            const currentDraft = editingTemplateDraftRef.current;
            const selectorValid =
              nextPreview.status === 'unique' &&
              nextPreview.matchesTarget &&
              isValidPersistedSelector(nextPreview.selector);

            // Always release ephemeral picker refs for template repair; only the selector is kept.
            releaseSelectionRefFn.current(nextPreview.selectionRefId, selectedEvent.data.context);

            if (
              !currentDraft ||
              !repairTemplateId ||
              !repairFieldId ||
              currentDraft.templateId !== repairTemplateId ||
              !currentDraft.fields.some((f) => f.id === repairFieldId)
            ) {
              return;
            }
            if (!selectorValid) {
              setTemplateManageFeedback({
                kind: 'error',
                message: tRef.current('templates.repairRequired'),
              });
              return;
            }
            const fragileWarnings = nextPreview.warnings.filter(
              (w): w is 'fragile-selector' => w === 'fragile-selector',
            );
            setTemplateManageFeedback(null);
            setEditingTemplateDraft((prev) => {
              if (!prev || prev.templateId !== repairTemplateId) {
                return prev;
              }
              const nextValidations: Record<string, TemplateSelectorValidationState> =
                Object.create(null);
              for (const key of Object.keys(prev.selectorValidations)) {
                if (Object.prototype.hasOwnProperty.call(prev.selectorValidations, key)) {
                  nextValidations[key] = prev.selectorValidations[key]!;
                }
              }
              const prefixCheck = normalizePathPrefix(prev.pathPrefix || undefined);
              if (prefixCheck.ok) {
                nextValidations[repairFieldId] = {
                  selector: nextPreview.selector.trim(),
                  siteScope: buildTemplateSiteScopeKey(prev.origin, prefixCheck.value),
                  status: 'valid',
                  fragile: fragileWarnings.length > 0,
                };
              }
              return {
                ...prev,
                selectorValidations: nextValidations,
                fields: prev.fields.map((field) =>
                  field.id === repairFieldId
                    ? {
                        ...field,
                        selector: nextPreview.selector,
                        selectorStrategy: nextPreview.strategy,
                        warnings: fragileWarnings,
                      }
                    : field,
                ),
              };
            });
            return;
          }

          if (owner === 'list-template-container') {
            const sampleRefId = selectedEvent.data.preview.selectionRefId;
            if (!sampleRefId) {
              setTemplateManageFeedback({
                kind: 'error',
                message: tRef.current('list.errorTargetMissing'),
              });
              return;
            }
            if (
              activeViewRef.current.tab !== 'templates' ||
              !editingListTemplateDraftRef.current ||
              editingListTemplateDraftRef.current.templateId !== repairTemplateId
            ) {
              releaseSelectionRefFn.current(sampleRefId, selectedEvent.data.context);
              return;
            }
            void detectListRepairFromSampleRef.current?.(sampleRefId, selectedEvent.data.context);
            return;
          }

          if (owner === 'list-template-field') {
            const fieldRefId = selectedEvent.data.preview.selectionRefId;
            if (!fieldRefId || !targetListRepairFieldId) {
              if (fieldRefId) {
                releaseSelectionRefFn.current(fieldRefId, selectedEvent.data.context);
              }
              return;
            }
            if (
              activeViewRef.current.tab !== 'templates' ||
              !editingListTemplateDraftRef.current ||
              editingListTemplateDraftRef.current.templateId !== repairTemplateId
            ) {
              releaseSelectionRefFn.current(fieldRefId, selectedEvent.data.context);
              return;
            }
            void resolveListTemplateFieldFromPickRef.current?.(
              fieldRefId,
              targetListRepairFieldId,
              selectedEvent.data.context,
            );
            return;
          }

          if (owner === 'list-sample') {
            const sampleRefId = selectedEvent.data.preview.selectionRefId;
            if (!sampleRefId) {
              setListError(tRef.current('list.errorTargetMissing'));
              return;
            }
            if (activeViewRef.current.tab !== 'extract' || activeViewRef.current.mode !== 'list') {
              releaseSelectionRefFn.current(sampleRefId, selectedEvent.data.context);
              return;
            }
            void detectListFromSampleRef.current?.(sampleRefId, selectedEvent.data.context);
            return;
          }

          if (owner === 'list-field') {
            const fieldRefId = selectedEvent.data.preview.selectionRefId;
            if (!fieldRefId || !targetListFieldId) {
              if (fieldRefId) {
                releaseSelectionRefFn.current(fieldRefId, selectedEvent.data.context);
              }
              return;
            }
            if (activeViewRef.current.tab !== 'extract' || activeViewRef.current.mode !== 'list') {
              releaseSelectionRefFn.current(fieldRefId, selectedEvent.data.context);
              return;
            }
            void resolveListFieldFromPickRef.current?.(
              fieldRefId,
              targetListFieldId,
              selectedEvent.data.context,
            );
            return;
          }

          if (targetFieldId) {
            const existingField = fieldsRef.current.find((field) => field.id === targetFieldId);
            const previousRefId = existingField?.selection?.preview.selectionRefId;
            const previousSourceContext = existingField?.selection?.sourceContext;
            const nextRefId = selectedEvent.data.preview.selectionRefId;

            fieldEpochsRef.current[targetFieldId] = (fieldEpochsRef.current[targetFieldId] ?? 0) + 1;
            delete fieldValidationOpIdsRef.current[targetFieldId];
            setFields((prev) =>
              prev.map((field) =>
                field.id === targetFieldId
                  ? {
                      ...field,
                      validating: false,
                      error: null,
                      selection: {
                        preview: selectedEvent.data.preview,
                        sourceContext: selectedEvent.data.context,
                        isStale: false,
                      },
                    }
                  : field,
              ),
            );
            setStructuredPreview((prev) =>
              prev ? { ...prev, fieldsChanged: true, staleConfirmed: false } : null,
            );

            // Release superseded ephemeral ref strictly after the replacement selection succeeds.
            if (previousRefId && previousRefId !== nextRefId) {
              releaseSelectionRefFn.current(previousRefId, previousSourceContext);
            }
          }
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
          const owner = activePickerOwnerRef.current;
          activeSelectionTokenRef.current = null;
          activePickingFieldIdRef.current = null;
          activePickerOwnerRef.current = null;
          activeRepairTemplateIdRef.current = null;
          activeRepairFieldIdRef.current = null;
          activeListFieldIdRef.current = null;
          activeListRepairFieldIdRef.current = null;
          setSelectionCancelFailed(false);
          setPickingFieldId(null);
          setRepairingFieldId(null);
          setPickingListFieldId(null);
          setListPickingSample(false);
          setListRepairPickingContainer(false);
          setListRepairPickingFieldId(null);
          setPickerBusy(false);
          const statusMsg =
            cancelledEvent.data.reason === 'lease-expired'
              ? tRef.current('fields.leaseExpiredStatus')
              : tRef.current('fields.cancelledStatus');
          if (
            owner === 'template-repair' ||
            owner === 'list-template-container' ||
            owner === 'list-template-field'
          ) {
            if (cancelledEvent.data.reason === 'lease-expired') {
              setTemplateManageFeedback({ kind: 'error', message: statusMsg });
            }
          } else if (owner === 'list-sample' || owner === 'list-field') {
            setListStatus(statusMsg);
          } else {
            setPickerStatus(statusMsg);
          }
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
  }, []);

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

  // Build normalized target & payload snapshot key for Text duplicate review.
  const textReviewTarget: SaveTextRecordInput['target'] | null =
    selectedTarget === NEW_DATASET_VALUE
      ? (() => {
          const normalized = normalizeDatasetName(newDatasetName);
          return normalized.length >= 1 && normalized.length <= MAX_DATASET_NAME_CHARS
            ? { kind: 'new' as const, name: normalized }
            : null;
        })()
      : { kind: 'existing' as const, datasetId: selectedTarget };

  const textDedupeSnapshotKey: string | null =
    preview && textReviewTarget && preview.editedText.trim().length > 0 && preview.editedText.length <= MAX_STORED_TEXT_CHARS
      ? JSON.stringify(
          buildTextReviewPayload({
            target: textReviewTarget,
            mode: preview.snapshot.mode,
            strategy: preview.snapshot.strategy,
            title: preview.snapshot.title,
            text: preview.editedText,
            isEdited: preview.isEdited,
            warnings: preview.snapshot.warnings,
            sanitizedUrl: preview.snapshot.sanitizedUrl,
            capturedAt: preview.snapshot.capturedAt,
            enableSelectionDedupe:
              preview.snapshot.mode === 'selection' ? textEnableSelectionDedupe : false,
          }),
        )
      : null;
  textDedupeSnapshotKeyRef.current = textDedupeSnapshotKey;

  const buildSaveDedupeOptions = (
    review: DedupeReviewState,
    resp: CheckSaveDuplicatesResponse,
    extras?: { keyFieldIds?: string[]; enableSelectionDedupe?: boolean },
  ): SaveDedupeOptions => {
    const semantic = validateCheckSaveDuplicatesResponse(resp);
    if (!semantic.ok) {
      throw new Error('invalid-duplicate-check-response');
    }
    const actualRequiresResolution = semantic.matched > 0 || semantic.ambiguous > 0;
    if (actualRequiresResolution && !review.policy) {
      throw new Error('explicit-dedupe-policy-required');
    }
    const policy: DedupePolicy = actualRequiresResolution ? review.policy! : 'keep';
    if (semantic.ambiguous > 0 && policy !== 'keep' && !review.ambiguousAction) {
      throw new Error('explicit-ambiguous-action-required');
    }
    const expectedMatches = resp.items!.map((item) => ({
      index: item.index,
      identityStatus: item.identityStatus,
      matches: item.matches.map((m) => ({ id: m.id, revision: m.revision })),
    }));
    const opts: SaveDedupeOptions = {
      policy,
      expectedMatches,
      expectedMatchFingerprint: resp.matchFingerprint!,
    };
    if (semantic.ambiguous > 0 && policy !== 'keep' && review.ambiguousAction) {
      opts.ambiguousAction = review.ambiguousAction;
    }
    if (extras?.keyFieldIds && extras.keyFieldIds.length > 0) {
      opts.keyFieldIds = [...extras.keyFieldIds];
    }
    if (extras?.enableSelectionDedupe) {
      opts.enableSelectionDedupe = true;
    }
    return opts;
  };

  // Invalidate any pending or completed duplicate review whenever its snapshotKey changes
  // (covers A -> B -> A transitions across all three modes without touching pendingSave).
  const prevTextSnapshotKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevTextSnapshotKeyRef.current !== textDedupeSnapshotKey) {
      prevTextSnapshotKeyRef.current = textDedupeSnapshotKey;
      textDedupeSeqRef.current += 1;
      textReviewedPayloadRef.current = null;
      setTextDedupeReview((prev) =>
        prev.status === 'idle' && prev.snapshotKey === null ? prev : createIdleDedupeReviewState(),
      );
    }
  }, [textDedupeSnapshotKey]);

  const handleCheckTextDuplicates = async () => {
    if (!preview || !textReviewTarget || !textDedupeSnapshotKey || saving || busy || loading || preview.pendingSave) {
      return;
    }
    const seq = textDedupeSeqRef.current + 1;
    textDedupeSeqRef.current = seq;
    const epochAtStart = previewEpochRef.current;
    const snapshotKeyAtStart = textDedupeSnapshotKey;
    const enableSel = preview.snapshot.mode === 'selection' ? textEnableSelectionDedupe : false;
    const basePayload: Omit<SaveTextRecordInput, 'operationId' | 'dedupe'> = {
      target: textReviewTarget,
      mode: preview.snapshot.mode,
      strategy: preview.snapshot.strategy,
      title: preview.snapshot.title,
      text: preview.editedText,
      isEdited: preview.isEdited,
      warnings: [...preview.snapshot.warnings],
      sanitizedUrl: preview.snapshot.sanitizedUrl,
      capturedAt: preview.snapshot.capturedAt,
    };

    setSaveFeedback(null);
    setTextDedupeReview({
      status: 'checking',
      snapshotKey: snapshotKeyAtStart,
      response: null,
      error: null,
      policy: null,
      ambiguousAction: null,
    });

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'CHECK_SAVE_DUPLICATES',
        payload: {
          recordKind: 'text',
          target: basePayload.target,
          mode: basePayload.mode,
          strategy: basePayload.strategy,
          title: basePayload.title,
          text: basePayload.text,
          isEdited: basePayload.isEdited,
          warnings: basePayload.warnings,
          sanitizedUrl: basePayload.sanitizedUrl,
          capturedAt: basePayload.capturedAt,
          ...(enableSel ? { enableSelectionDedupe: true } : {}),
        },
      });
      if (
        seq !== textDedupeSeqRef.current ||
        epochAtStart !== previewEpochRef.current ||
        snapshotKeyAtStart !== textDedupeSnapshotKeyRef.current
      ) {
        return;
      }
      const parsed = CheckSaveDuplicatesResponseSchema.safeParse(raw);
      const semantic = parsed.success
        ? validateCheckSaveDuplicatesResponse(parsed.data, {
            recordKind: 'text',
            target: basePayload.target,
            expectedItemIndices: [0],
          })
        : { ok: false as const, reason: 'schema-invalid' };
      if (!parsed.success || !semantic.ok) {
        setTextDedupeReview({
          status: 'error',
          snapshotKey: snapshotKeyAtStart,
          response: null,
          error: t('dedupe.checkError'),
          policy: null,
          ambiguousAction: null,
        });
        return;
      }
      textReviewedPayloadRef.current = {
        snapshotKey: snapshotKeyAtStart,
        payload: basePayload,
        enableSelectionDedupe: enableSel,
      };
      setTextDedupeReview({
        status: 'ready',
        snapshotKey: snapshotKeyAtStart,
        response: parsed.data,
        error: null,
        policy: null,
        ambiguousAction: null,
      });
    } catch {
      if (
        seq !== textDedupeSeqRef.current ||
        epochAtStart !== previewEpochRef.current ||
        snapshotKeyAtStart !== textDedupeSnapshotKeyRef.current
      ) {
        return;
      }
      setTextDedupeReview({
        status: 'error',
        snapshotKey: snapshotKeyAtStart,
        response: null,
        error: t('dedupe.checkError'),
        policy: null,
        ambiguousAction: null,
      });
    }
  };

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
      if (!textReviewTarget) {
        setSaveFeedback({ kind: 'error', message: t('save.errorInvalidName') });
        return;
      }
      if (!isDedupeReviewReadyToSave(textDedupeReview, textDedupeSnapshotKey)) {
        setSaveFeedback({ kind: 'error', message: t('dedupe.reviewRequiredError') });
        return;
      }
      const reviewed = textReviewedPayloadRef.current;
      if (!reviewed || reviewed.snapshotKey !== textDedupeSnapshotKey) {
        setSaveFeedback({ kind: 'error', message: t('dedupe.reviewRequiredError') });
        return;
      }

      payload = {
        operationId: nextId('op'),
        ...reviewed.payload,
        dedupe: buildSaveDedupeOptions(textDedupeReview, textDedupeReview.response!, {
          enableSelectionDedupe: reviewed.enableSelectionDedupe,
        }),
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
        if (!validateSaveTextRecordSuccessResponse(parsed.data, payload)) {
          setSaveFeedback({ kind: 'error', message: t('save.ambiguousHint') });
          return;
        }
        const savedDataset = parsed.data.dataset;
        const savedTargetKey = `existing:${savedDataset.id}`;
        setSelectedTarget(savedDataset.id);
        setNewDatasetName('');
        setTextDedupeReview(createIdleDedupeReviewState());
        textReviewedPayloadRef.current = null;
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
          message: parsed.data.counts
            ? formatDedupeResultSummary(
                t,
                parsed.data.counts,
                savedDataset.name,
                savedDataset.recordCount,
                { alreadySaved: parsed.data.alreadySaved },
              )
            : parsed.data.alreadySaved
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

      if (
        parsed.data.status === 'match-changed' ||
        parsed.data.status === 'review-required' ||
        parsed.data.status === 'ambiguous-resolution-required'
      ) {
        setPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setTextDedupeReview(createIdleDedupeReviewState());
        textReviewedPayloadRef.current = null;
        setSaveFeedback({
          kind: 'error',
          message:
            parsed.data.status === 'match-changed'
              ? t('dedupe.matchChangedError')
              : parsed.data.status === 'ambiguous-resolution-required'
                ? t('dedupe.ambiguousActionError')
                : t('dedupe.reviewRequiredError'),
        });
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

      if (parsed.data.status === 'schema-mismatch') {
        setPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setSaveFeedback({
          kind: 'error',
          message: t('fieldsSave.kindMismatch'),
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

  const markFieldsPreviewChanged = () => {
    setFieldsSaveFeedback(null);
    setStructuredPreview((prev) =>
      prev ? { ...prev, fieldsChanged: true, staleConfirmed: false } : null,
    );
  };

  const handleAddField = () => {
    if (savingFields || structuredPreview?.pendingSave || fields.length >= MAX_FIELDS) {
      return;
    }
    setFields((prev) => {
      if (prev.length >= MAX_FIELDS) {
        return prev;
      }
      let idx = prev.length + 1;
      let name = t('fields.defaultFieldName', { index: idx });
      while (hasDuplicateFieldName(prev, name)) {
        idx += 1;
        name = t('fields.defaultFieldName', { index: idx });
      }
      return [
        ...prev,
        {
          id: nextFieldUuid(),
          name,
          extractionType: 'visible-text',
          dataType: 'text',
          numberLocale: locale,
          selection: null,
          validating: false,
          error: null,
        },
      ];
    });
    markFieldsPreviewChanged();
    setExtractFieldsError(null);
  };

  const handleRenameField = (fieldId: string, name: string) => {
    if (savingFields || structuredPreview?.pendingSave) {
      return;
    }
    setFields((prev) =>
      prev.map((field) => (field.id === fieldId ? { ...field, name, error: null } : field)),
    );
    markFieldsPreviewChanged();
  };

  const handleUpdateFieldType = (
    fieldId: string,
    patch: Partial<Pick<FieldDraft, 'extractionType' | 'dataType' | 'numberLocale'>>,
  ) => {
    if (savingFields || structuredPreview?.pendingSave) {
      return;
    }
    setFields((prev) =>
      prev.map((field) => {
        if (field.id !== fieldId) return field;
        const nextExtractionType = patch.extractionType ?? field.extractionType;
        let nextDataType = patch.dataType ?? field.dataType;
        // Auto-switch text -> url when choosing link/image extraction, without overriding number.
        if (
          patch.extractionType &&
          (patch.extractionType === 'link-url' || patch.extractionType === 'image-url') &&
          !patch.dataType &&
          field.dataType === 'text'
        ) {
          nextDataType = 'url';
        }
        return {
          ...field,
          extractionType: nextExtractionType,
          dataType: nextDataType,
          numberLocale: patch.numberLocale ?? field.numberLocale,
          error: null,
        };
      }),
    );
    markFieldsPreviewChanged();
  };

  const handleMoveField = (fieldId: string, direction: 'up' | 'down') => {
    if (savingFields || structuredPreview?.pendingSave) {
      return;
    }
    setFields((prev) => {
      const idx = prev.findIndex((f) => f.id === fieldId);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = [...prev];
      const temp = next[idx]!;
      next[idx] = next[targetIdx]!;
      next[targetIdx] = temp;
      return next;
    });
    markFieldsPreviewChanged();
  };

  const invalidatePendingAdvancedSelectorOps = useCallback(() => {
    const active = resolvingFieldOpRef.current;
    resolvingFieldOpRef.current = null;
    if (active) {
      if (fieldValidationOpIdsRef.current[active.fieldId] === active.opId) {
        delete fieldValidationOpIdsRef.current[active.fieldId];
      }
      setFields((prev) =>
        prev.map((f) => (f.id === active.fieldId && f.validating ? { ...f, validating: false } : f)),
      );
    }
    setResolvingFieldId(null);
  }, []);

  const invalidatePendingTemplateSelectorTests = useCallback(() => {
    testingTemplateOpRef.current = null;
    testingTemplateOpIdsRef.current = Object.create(null);
    setTestingTemplateFieldId(null);
  }, []);

  const handleRemoveField = (fieldId: string) => {
    if (savingFields || structuredPreview?.pendingSave || resolvingFieldOpRef.current !== null) {
      return;
    }
    const removedField = fieldsRef.current.find((f) => f.id === fieldId);
    const removedRefId = removedField?.selection?.preview.selectionRefId;
    const removedSourceContext = removedField?.selection?.sourceContext;

    if (activePickingFieldIdRef.current === fieldId) {
      void handleCancelSelection();
    }
    delete fieldEpochsRef.current[fieldId];
    delete fieldValidationOpIdsRef.current[fieldId];
    setFields((prev) => prev.filter((f) => f.id !== fieldId));
    markFieldsPreviewChanged();
    releaseSelectionRef(removedRefId, removedSourceContext);
  };

  const handleStartSelection = async (fieldId: string) => {
    if (
      pickerBusy ||
      resolvingFieldOpRef.current !== null ||
      saving ||
      loading ||
      extractingFields ||
      savingFields ||
      structuredPreview?.pendingSave ||
      preview?.pendingSave ||
      activeSelectionTokenRef.current ||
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
    activePickingFieldIdRef.current = fieldId;
    activePickerOwnerRef.current = 'manual';
    activeRepairTemplateIdRef.current = null;
    activeRepairFieldIdRef.current = null;
    setSelectionCancelFailed(false);
    setPickerBusy(true);
    setPickerError(null);
    setPickerStatus(null);
    setFields((prev) => prev.map((f) => (f.id === fieldId ? { ...f, error: null } : f)));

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
        setPickingFieldId(fieldId);
      } else {
        activeSelectionTokenRef.current = null;
        activePickingFieldIdRef.current = null;
        activePickerOwnerRef.current = null;
        setPickingFieldId(null);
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
        activePickingFieldIdRef.current = null;
        activePickerOwnerRef.current = null;
        setPickingFieldId(null);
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
    const owner = activePickerOwnerRef.current;
    if (!token) {
      activePickingFieldIdRef.current = null;
      activePickerOwnerRef.current = null;
      activeRepairTemplateIdRef.current = null;
      activeRepairFieldIdRef.current = null;
      setSelectionCancelFailed(false);
      setPickingFieldId(null);
      setRepairingFieldId(null);
      setPickingListFieldId(null);
      setListPickingSample(false);
      setListRepairPickingContainer(false);
      setListRepairPickingFieldId(null);
      activeListFieldIdRef.current = null;
      activeListRepairFieldIdRef.current = null;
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
          activePickingFieldIdRef.current = null;
          activePickerOwnerRef.current = null;
          activeRepairTemplateIdRef.current = null;
          activeRepairFieldIdRef.current = null;
          activeListFieldIdRef.current = null;
          activeListRepairFieldIdRef.current = null;
        }
        setSelectionCancelFailed(false);
        setPickingFieldId(null);
        setRepairingFieldId(null);
        setPickingListFieldId(null);
        setListPickingSample(false);
        setListRepairPickingContainer(false);
        setListRepairPickingFieldId(null);
        if (owner === 'list-sample' || owner === 'list-field') {
          setListStatus(t('fields.cancelledStatus'));
        } else if (
          owner !== 'template-repair' &&
          owner !== 'list-template-container' &&
          owner !== 'list-template-field'
        ) {
          setPickerStatus(t('fields.cancelledStatus'));
        }
        return true;
      }
      setSelectionCancelFailed(true);
      if (
        owner === 'template-repair' ||
        owner === 'list-template-container' ||
        owner === 'list-template-field'
      ) {
        setTemplateManageFeedback({ kind: 'error', message: t('fields.cancelFailed') });
      } else if (owner === 'list-sample' || owner === 'list-field') {
        setListError(t('fields.cancelFailed'));
      } else {
        setPickerError(t('fields.cancelFailed'));
      }
      return false;
    } catch {
      setSelectionCancelFailed(true);
      if (
        owner === 'template-repair' ||
        owner === 'list-template-container' ||
        owner === 'list-template-field'
      ) {
        setTemplateManageFeedback({ kind: 'error', message: t('fields.cancelFailed') });
      } else if (owner === 'list-sample' || owner === 'list-field') {
        setListError(t('fields.cancelFailed'));
      } else {
        setPickerError(t('fields.cancelFailed'));
      }
      return false;
    } finally {
      setPickerBusy(false);
    }
  };

  const handleCancelSelectionRef = useRef(handleCancelSelection);
  handleCancelSelectionRef.current = handleCancelSelection;
  const escapeCancelBusyRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) {
        return;
      }
      if (!activeSelectionTokenRef.current && !activePickerOwnerRef.current) {
        return;
      }
      event.preventDefault();
      if (escapeCancelBusyRef.current) {
        return;
      }
      escapeCancelBusyRef.current = true;
      void handleCancelSelectionRef.current().finally(() => {
        escapeCancelBusyRef.current = false;
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const handleValidateSelector = async (fieldId: string) => {
    const targetField = fields.find((f) => f.id === fieldId);
    const selectedElement = targetField?.selection;
    if (
      !targetField ||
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
      setFields((prev) =>
        prev.map((f) =>
          f.id === fieldId && f.selection
            ? { ...f, error: t('fields.errorStale'), selection: { ...f.selection, isStale: true } }
            : f,
        ),
      );
      return;
    }

    const gen = sessionGenRef.current;
    const epochAtStart = fieldEpochsRef.current[fieldId] ?? 0;
    const opId = nextId('val');
    fieldValidationOpIdsRef.current[fieldId] = opId;

    setFields((prev) =>
      prev.map((f) => (f.id === fieldId ? { ...f, validating: true, error: null } : f)),
    );
    setPickerStatus(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'VALIDATE_SELECTOR',
        selector: selectedElement.preview.selector,
        selectionRefId: selectedElement.preview.selectionRefId,
        context: selectedElement.sourceContext,
      });
      // Ignore stale validation responses if context, field selection, or op changed mid-flight.
      if (
        gen !== sessionGenRef.current ||
        epochAtStart !== (fieldEpochsRef.current[fieldId] ?? 0) ||
        fieldValidationOpIdsRef.current[fieldId] !== opId
      ) {
        return;
      }
      const parsed = SelectorValidationResponseSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.ok) {
        if (parsed.success && parsed.data.status === 'stale-context') {
          setIsContextStale(true);
          setFields((prev) =>
            prev.map((f) =>
              f.id === fieldId && f.selection
                ? {
                    ...f,
                    error: t('fields.errorStale'),
                    selection: { ...f.selection, isStale: true },
                  }
                : f,
            ),
          );
        } else {
          setFields((prev) =>
            prev.map((f) => (f.id === fieldId ? { ...f, error: t('fields.errorGeneric') } : f)),
          );
        }
        return;
      }
      setFields((prev) =>
        prev.map((f) => {
          if (f.id !== fieldId || !f.selection) return f;
          const nextStatus = parsed.data.selectorStatus ?? f.selection.preview.status;
          const incomingWarnings = parsed.data.warnings ?? [];
          const preservedWarnings = new Set<string>(incomingWarnings);
          // Preserve fragile-selector and preview-level URL warnings across re-validation.
          for (const w of f.selection.preview.warnings) {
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
            ...f,
            selection: {
              ...f.selection,
              isStale: false,
              preview: {
                ...f.selection.preview,
                status: nextStatus,
                matchCount: parsed.data.matchCount ?? f.selection.preview.matchCount,
                matchesTarget: parsed.data.matchesTarget ?? nextStatus === 'unique',
                warnings: Array.from(preservedWarnings),
              },
            },
          };
        }),
      );
      setPickerStatus(t('fields.validatedStatus'));
    } catch {
      if (
        gen === sessionGenRef.current &&
        fieldValidationOpIdsRef.current[fieldId] === opId
      ) {
        setFields((prev) =>
          prev.map((f) => (f.id === fieldId ? { ...f, error: t('fields.errorGeneric') } : f)),
        );
      }
    } finally {
      if (
        gen === sessionGenRef.current &&
        fieldValidationOpIdsRef.current[fieldId] === opId
      ) {
        delete fieldValidationOpIdsRef.current[fieldId];
        setFields((prev) =>
          prev.map((f) => (f.id === fieldId ? { ...f, validating: false } : f)),
        );
      }
    }
  };

  const handleApplyAdvancedSelector = async (fieldId: string, rawSelector: string) => {
    if (
      pickerBusy ||
      resolvingFieldOpRef.current !== null ||
      saving ||
      loading ||
      extractingFields ||
      savingFields ||
      structuredPreview?.pendingSave ||
      preview?.pendingSave ||
      activeSelectionTokenRef.current ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }
    const existingField = fieldsRef.current.find((f) => f.id === fieldId);
    if (!existingField) {
      return;
    }
    const trimmed = rawSelector.trim();
    if (!trimmed || !isValidPersistedSelector(trimmed)) {
      setFields((prev) =>
        prev.map((f) =>
          f.id === fieldId
            ? { ...f, error: t('fields.advancedSelectorInvalid', { max: MAX_SELECTOR_LENGTH }) }
            : f,
        ),
      );
      return;
    }

    const gen = sessionGenRef.current;
    const epochAtStart = fieldEpochsRef.current[fieldId] ?? 0;
    const opId = nextId('adv');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId: opId,
      sessionGen: gen,
    };

    fieldValidationOpIdsRef.current[fieldId] = opId;
    resolvingFieldOpRef.current = { fieldId, opId };
    setResolvingFieldId(fieldId);
    setPickerStatus(null);
    setPickerError(null);
    setFields((prev) =>
      prev.map((f) => (f.id === fieldId ? { ...f, validating: true, error: null } : f)),
    );

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'RESOLVE_ADVANCED_SELECTOR',
        selector: trimmed,
        bindRef: true,
        context: token,
      });
      const leakedRefId = extractLeakedSelectionRefId(raw);
      const viewLeftFields =
        activeViewRef.current.tab !== 'extract' || activeViewRef.current.mode !== 'fields';
      const fieldStillExists = fieldsRef.current.some((f) => f.id === fieldId);
      const isStaleOp =
        gen !== sessionGenRef.current ||
        epochAtStart !== (fieldEpochsRef.current[fieldId] ?? 0) ||
        resolvingFieldOpRef.current?.opId !== opId ||
        fieldValidationOpIdsRef.current[fieldId] !== opId ||
        activeSelectionTokenRef.current !== null ||
        viewLeftFields ||
        !fieldStillExists;

      if (isStaleOp) {
        if (leakedRefId) {
          releaseSelectionRef(leakedRefId, token);
        }
        return;
      }

      const validated = validateResolveAdvancedSelectorResponse(raw, {
        selector: trimmed,
        bindRef: true,
      });
      if (!validated.ok) {
        if (validated.leakedRefId) {
          releaseSelectionRef(validated.leakedRefId, token);
        }
        setFields((prev) =>
          prev.map((f) => (f.id === fieldId ? { ...f, error: t('fields.advancedSelectorError') } : f)),
        );
        return;
      }

      const res = validated.data;
      if (res.ok && res.status === 'unique' && res.preview) {
        const previewData = res.preview;
        const latestField = fieldsRef.current.find((f) => f.id === fieldId);
        const previousRefId = latestField?.selection?.preview.selectionRefId;
        const previousSourceContext = latestField?.selection?.sourceContext;
        const nextRefId = previewData.selectionRefId;

        fieldEpochsRef.current[fieldId] = (fieldEpochsRef.current[fieldId] ?? 0) + 1;
        delete fieldValidationOpIdsRef.current[fieldId];
        setFields((prev) =>
          prev.map((f) =>
            f.id === fieldId
              ? {
                  ...f,
                  validating: false,
                  error: null,
                  selection: {
                    preview: previewData,
                    sourceContext: token,
                    isStale: false,
                  },
                }
              : f,
          ),
        );
        markFieldsPreviewChanged();
        setPickerStatus(t('fields.advancedSelectorApplied'));

        // Release superseded ref strictly after replacement selection is applied.
        if (previousRefId && previousRefId !== nextRefId) {
          releaseSelectionRef(previousRefId, previousSourceContext);
        }
        return;
      }

      let message = t('fields.advancedSelectorError');
      if (res.status === 'invalid') {
        message = t('fields.advancedSelectorInvalid', { max: MAX_SELECTOR_LENGTH });
      } else if (res.status === 'missing') {
        message = t('fields.advancedSelectorMissing');
      } else if (res.status === 'ambiguous') {
        message = t('fields.advancedSelectorAmbiguous', { count: res.matchCount ?? 2 });
      } else if (res.status === 'excluded') {
        message = t('fields.advancedSelectorExcluded');
      } else if (res.status === 'stale-context') {
        setIsContextStale(true);
        message = t('fields.errorStale');
      } else if (res.status === 'permission-denied') {
        setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
        message = t('context.permissionDenied');
      }

      setFields((prev) => prev.map((f) => (f.id === fieldId ? { ...f, error: message } : f)));
    } catch {
      if (
        gen === sessionGenRef.current &&
        resolvingFieldOpRef.current?.opId === opId &&
        fieldValidationOpIdsRef.current[fieldId] === opId
      ) {
        setFields((prev) =>
          prev.map((f) => (f.id === fieldId ? { ...f, error: t('fields.advancedSelectorError') } : f)),
        );
      }
    } finally {
      if (resolvingFieldOpRef.current?.opId === opId) {
        resolvingFieldOpRef.current = null;
        setResolvingFieldId(null);
      }
      if (
        gen === sessionGenRef.current &&
        fieldValidationOpIdsRef.current[fieldId] === opId
      ) {
        delete fieldValidationOpIdsRef.current[fieldId];
        setFields((prev) =>
          prev.map((f) => (f.id === fieldId ? { ...f, validating: false } : f)),
        );
      }
    }
  };

  const handleExtractFields = async () => {
    if (
      extractingFields ||
      pickingFieldId !== null ||
      resolvingFieldOpRef.current !== null ||
      saving ||
      loading ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }

    const gen = sessionGenRef.current;
    const requestId = nextId('extf');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };

    if (selectedTemplate) {
      const tpl = selectedTemplate;
      if (!matchesSiteRule(tpl.siteRule, context.pageUrl)) {
        setExtractFieldsError(t('templates.errorSiteMismatch'));
        return;
      }

      extractFieldsOpIdRef.current = requestId;
      setExtractingFields(true);
      setExtractFieldsError(null);

      try {
        const raw = await chrome.runtime.sendMessage({
          type: 'EXTRACT_WITH_TEMPLATE',
          templateId: tpl.id,
          templateRevision: tpl.revision,
          context: token,
        });
        if (gen !== sessionGenRef.current || extractFieldsOpIdRef.current !== requestId) {
          return;
        }
        const parsed = ExtractFieldsResponseSchema.safeParse(raw);
        if (!parsed.success) {
          setExtractFieldsError(t('fields.errorExtractGeneric'));
          return;
        }
        if (!checkContextMatch(token, parsed.data.context).matches) {
          return;
        }
        if (parsed.data.ok && parsed.data.status === 'extracted' && parsed.data.snapshot) {
          const snapTpl = parsed.data.snapshot.template;
          const returnedFields = parsed.data.snapshot.fields;
          const matchesTemplate =
            Boolean(snapTpl) &&
            snapTpl!.templateId === tpl.id &&
            snapTpl!.templateRevision === tpl.revision &&
            snapTpl!.templateName === tpl.name &&
            returnedFields.length === tpl.fields.length &&
            returnedFields.every((res, idx) => res.fieldId === tpl.fields[idx]!.id);
          if (!matchesTemplate) {
            setExtractFieldsError(t('fields.errorExtractMismatch'));
            return;
          }
          const columns: FieldColumn[] = normalizeFieldColumns(
            tpl.fields.map((f) => ({
              id: f.id,
              name: f.name,
              extractionType: f.extractionType,
              dataType: f.dataType,
              ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
            })),
          );
          structuredPreviewEpochRef.current += 1;
          setFieldsSaveFeedback(null);
          setStructuredPreview({
            snapshot: parsed.data.snapshot,
            columns,
            pageChanged: false,
            fieldsChanged: false,
            partialConfirmed: false,
            staleConfirmed: false,
            pendingSave: null,
            lastSavedSignature: null,
          });
          return;
        }
        if (parsed.data.status === 'site-mismatch') {
          setExtractFieldsError(t('templates.errorSiteMismatch'));
        } else if (parsed.data.status === 'revision-mismatch') {
          setExtractFieldsError(t('templates.errorRevisionMismatch'));
        } else if (parsed.data.status === 'template-not-found') {
          setExtractFieldsError(t('templates.errorNotFound'));
        } else if (parsed.data.status === 'stale-context') {
          setIsContextStale(true);
          setStructuredPreview((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setExtractFieldsError(t('fields.errorStale'));
        } else if (parsed.data.status === 'permission-denied') {
          setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
          setExtractFieldsError(t('context.permissionDenied'));
        } else if (parsed.data.status === 'limit-exceeded') {
          setExtractFieldsError(t('fields.errorLimitExceeded'));
        } else {
          setExtractFieldsError(t('fields.errorExtractGeneric'));
        }
      } catch {
        if (gen === sessionGenRef.current && extractFieldsOpIdRef.current === requestId) {
          setExtractFieldsError(t('fields.errorExtractGeneric'));
        }
      } finally {
        if (gen === sessionGenRef.current && extractFieldsOpIdRef.current === requestId) {
          extractFieldsOpIdRef.current = null;
          setExtractingFields(false);
        }
      }
      return;
    }

    if (fields.length === 0) {
      return;
    }

    const hasNameIssue = fields.some((field) => {
      const normalized = normalizeFieldName(field.name);
      return !normalized || hasDuplicateFieldName(fields, normalized, field.id);
    });
    if (hasNameIssue) {
      setExtractFieldsError(t('fields.fixNamesHint'));
      return;
    }

    const hasUnselected = fields.some((field) => !field.selection?.preview.selector);
    if (hasUnselected) {
      setExtractFieldsError(t('fields.selectAllHint'));
      return;
    }

    const currentTarget = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
    };
    const hasStaleField = fields.some(
      (field) =>
        !field.selection ||
        field.selection.isStale ||
        !field.selection.preview.selectionRefId ||
        !checkContextMatch(field.selection.sourceContext, currentTarget).matches,
    );
    if (hasStaleField) {
      setFields((prev) =>
        prev.map((field) => {
          if (!field.selection) return field;
          const matches =
            !field.selection.isStale &&
            Boolean(field.selection.preview.selectionRefId) &&
            checkContextMatch(field.selection.sourceContext, currentTarget).matches;
          return matches
            ? field
            : { ...field, selection: { ...field.selection, isStale: true } };
        }),
      );
      setExtractFieldsError(t('fields.reselectStaleHint'));
      return;
    }

    const requestedFields = fields.map((field) => ({
      id: field.id,
      name: normalizeFieldName(field.name),
      selector: field.selection!.preview.selector,
      selectionRefId: field.selection!.preview.selectionRefId,
      extractionType: field.extractionType,
      dataType: field.dataType,
      numberLocale: field.dataType === 'number' ? field.numberLocale : undefined,
      warnings: field.selection!.preview.warnings.filter((w) => w === 'fragile-selector'),
    }));

    extractFieldsOpIdRef.current = requestId;
    setExtractingFields(true);
    setExtractFieldsError(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'EXTRACT_FIELDS',
        fields: requestedFields,
        context: token,
      });

      if (gen !== sessionGenRef.current || extractFieldsOpIdRef.current !== requestId) {
        return;
      }

      const parsed = ExtractFieldsResponseSchema.safeParse(raw);
      if (!parsed.success) {
        setExtractFieldsError(t('fields.errorExtractGeneric'));
        return;
      }
      if (!checkContextMatch(token, parsed.data.context).matches) {
        return;
      }

      if (parsed.data.ok && parsed.data.status === 'extracted' && parsed.data.snapshot) {
        const returnedFields = parsed.data.snapshot.fields;
        const matchesRequestedSnapshot =
          returnedFields.length === requestedFields.length &&
          returnedFields.every((res, idx) => res.fieldId === requestedFields[idx]!.id);
        if (!matchesRequestedSnapshot) {
          setExtractFieldsError(t('fields.errorExtractMismatch'));
          return;
        }
        const columns: FieldColumn[] = normalizeFieldColumns(
          requestedFields.map((f) => ({
            id: f.id,
            name: f.name,
            extractionType: f.extractionType,
            dataType: f.dataType,
            ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
          })),
        );
        structuredPreviewEpochRef.current += 1;
        setFieldsSaveFeedback(null);
        setStructuredPreview({
          snapshot: parsed.data.snapshot,
          columns,
          pageChanged: false,
          fieldsChanged: false,
          partialConfirmed: false,
          staleConfirmed: false,
          pendingSave: null,
          lastSavedSignature: null,
        });
        return;
      }

      if (parsed.data.status === 'stale-context') {
        setIsContextStale(true);
        setStructuredPreview((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
        setExtractFieldsError(t('fields.errorStale'));
      } else if (parsed.data.status === 'permission-denied') {
        setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
        setExtractFieldsError(t('context.permissionDenied'));
      } else if (parsed.data.status === 'limit-exceeded') {
        setExtractFieldsError(t('fields.errorLimitExceeded'));
      } else {
        setExtractFieldsError(
          parsed.data.message
            ? `${t('fields.errorExtractGeneric')} (${parsed.data.message})`
            : t('fields.errorExtractGeneric'),
        );
      }
    } catch {
      if (gen === sessionGenRef.current && extractFieldsOpIdRef.current === requestId) {
        setExtractFieldsError(t('fields.errorExtractGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current && extractFieldsOpIdRef.current === requestId) {
        extractFieldsOpIdRef.current = null;
        setExtractingFields(false);
      }
    }
  };

  const templateOutdatedReason: 'deleted' | 'revised' | null = (() => {
    const snapTpl = structuredPreview?.snapshot.template;
    if (!snapTpl) {
      return null;
    }
    const latest = templates.find((tpl) => tpl.id === snapTpl.templateId);
    if (!latest) {
      return 'deleted';
    }
    if (latest.revision !== snapTpl.templateRevision) {
      return 'revised';
    }
    return null;
  })();

  const fieldsReviewTarget: SaveFieldsRecordInput['target'] | null =
    selectedFieldsTarget === NEW_FIELDS_DATASET_VALUE
      ? (() => {
          const normalized = normalizeDatasetName(newFieldsDatasetName);
          return normalized.length >= 1 && normalized.length <= MAX_DATASET_NAME_CHARS
            ? { kind: 'new' as const, name: normalized }
            : null;
        })()
      : { kind: 'existing' as const, datasetId: selectedFieldsTarget };

  const fieldsDedupeSnapshotKey: string | null =
    structuredPreview && fieldsReviewTarget && !structuredPreview.fieldsChanged
      ? JSON.stringify(
          buildFieldsReviewPayload({
            target: fieldsReviewTarget,
            title: structuredPreview.snapshot.pageTitle,
            columns: structuredPreview.columns,
            values: structuredPreview.snapshot.fields.map((f) => ({
              fieldId: f.fieldId,
              value: f.value,
              status: f.status,
              rawValue: f.rawValue,
              warnings: [...f.warnings],
            })),
            warnings: structuredPreview.snapshot.warnings,
            sanitizedUrl: structuredPreview.snapshot.sanitizedUrl,
            capturedAt: structuredPreview.snapshot.extractedAt,
            template: structuredPreview.snapshot.template,
          }),
        )
      : null;
  fieldsDedupeSnapshotKeyRef.current = fieldsDedupeSnapshotKey;

  const prevFieldsSnapshotKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevFieldsSnapshotKeyRef.current !== fieldsDedupeSnapshotKey) {
      prevFieldsSnapshotKeyRef.current = fieldsDedupeSnapshotKey;
      fieldsDedupeSeqRef.current += 1;
      fieldsReviewedPayloadRef.current = null;
      setFieldsDedupeReview((prev) =>
        prev.status === 'idle' && prev.snapshotKey === null ? prev : createIdleDedupeReviewState(),
      );
    }
  }, [fieldsDedupeSnapshotKey]);

  const handleCheckFieldsDuplicates = async () => {
    if (
      !structuredPreview ||
      !fieldsReviewTarget ||
      !fieldsDedupeSnapshotKey ||
      savingFields ||
      busy ||
      loading ||
      extractingFields ||
      pickingFieldId !== null ||
      structuredPreview.pendingSave ||
      structuredPreview.fieldsChanged
    ) {
      return;
    }
    const snap = structuredPreview.snapshot;
    const basePayload: Omit<SaveFieldsRecordInput, 'operationId' | 'dedupe'> = {
      target: fieldsReviewTarget,
      title: snap.pageTitle,
      columns: structuredPreview.columns,
      values: snap.fields.map((f) => ({
        fieldId: f.fieldId,
        value: f.value,
        status: f.status,
        rawValue: f.rawValue,
        warnings: [...f.warnings],
      })),
      warnings: [...snap.warnings],
      sanitizedUrl: snap.sanitizedUrl,
      capturedAt: snap.extractedAt,
      ...(snap.template ? { template: { ...snap.template } } : {}),
    };
    const seq = fieldsDedupeSeqRef.current + 1;
    fieldsDedupeSeqRef.current = seq;
    const epochAtStart = structuredPreviewEpochRef.current;
    const snapshotKeyAtStart = fieldsDedupeSnapshotKey;

    setFieldsSaveFeedback(null);
    setFieldsDedupeReview({
      status: 'checking',
      snapshotKey: snapshotKeyAtStart,
      response: null,
      error: null,
      policy: null,
      ambiguousAction: null,
    });

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'CHECK_SAVE_DUPLICATES',
        payload: {
          recordKind: 'fields',
          target: basePayload.target,
          title: basePayload.title,
          columns: basePayload.columns,
          values: basePayload.values,
          warnings: basePayload.warnings,
          sanitizedUrl: basePayload.sanitizedUrl,
          capturedAt: basePayload.capturedAt,
          ...(basePayload.template ? { template: basePayload.template } : {}),
        },
      });
      if (
        seq !== fieldsDedupeSeqRef.current ||
        epochAtStart !== structuredPreviewEpochRef.current ||
        snapshotKeyAtStart !== fieldsDedupeSnapshotKeyRef.current
      ) {
        return;
      }
      const parsed = CheckSaveDuplicatesResponseSchema.safeParse(raw);
      const semantic = parsed.success
        ? validateCheckSaveDuplicatesResponse(parsed.data, {
            recordKind: 'fields',
            target: basePayload.target,
            expectedItemIndices: [0],
          })
        : { ok: false as const, reason: 'schema-invalid' };
      if (!parsed.success || !semantic.ok) {
        setFieldsDedupeReview({
          status: 'error',
          snapshotKey: snapshotKeyAtStart,
          response: null,
          error:
            parsed.success && parsed.data.status === 'schema-mismatch'
              ? t('fieldsSave.schemaIncompatible')
              : t('dedupe.checkError'),
          policy: null,
          ambiguousAction: null,
        });
        return;
      }
      fieldsReviewedPayloadRef.current = {
        snapshotKey: snapshotKeyAtStart,
        payload: basePayload,
      };
      setFieldsDedupeReview({
        status: 'ready',
        snapshotKey: snapshotKeyAtStart,
        response: parsed.data,
        error: null,
        policy: null,
        ambiguousAction: null,
      });
    } catch {
      if (
        seq !== fieldsDedupeSeqRef.current ||
        epochAtStart !== structuredPreviewEpochRef.current ||
        snapshotKeyAtStart !== fieldsDedupeSnapshotKeyRef.current
      ) {
        return;
      }
      setFieldsDedupeReview({
        status: 'error',
        snapshotKey: snapshotKeyAtStart,
        response: null,
        error: t('dedupe.checkError'),
        policy: null,
        ambiguousAction: null,
      });
    }
  };

  const handleSaveFields = async () => {
    if (!structuredPreview || savingFields || busy || loading || extractingFields || pickingFieldId !== null) {
      return;
    }

    const snap = structuredPreview.snapshot;
    const isPartial = snap.fields.some((f) => f.status !== 'ok');
    const meaningfulCount = snap.fields.filter(
      (f) => f.status === 'ok' && f.value !== null && (typeof f.value !== 'string' || f.value.trim().length > 0),
    ).length;

    // Allow retrying an already-started immutable pendingSave safely even if page later changed.
    let payload: SaveFieldsRecordInput;
    if (structuredPreview.pendingSave) {
      payload = structuredPreview.pendingSave;
    } else {
      // Never save a fields-changed preview without re-extraction, even if pageChanged is also true.
      if (structuredPreview.fieldsChanged) {
        setFieldsSaveFeedback({ kind: 'error', message: t('fieldsSave.fieldsChangedBlocked') });
        return;
      }
      if (templateOutdatedReason === 'deleted') {
        setFieldsSaveFeedback({ kind: 'error', message: t('templates.outdatedDeletedBlocked') });
        return;
      }
      if (templateOutdatedReason === 'revised') {
        setFieldsSaveFeedback({ kind: 'error', message: t('templates.outdatedRevisedBlocked') });
        return;
      }
      if (meaningfulCount === 0) {
        setFieldsSaveFeedback({ kind: 'error', message: t('fieldsSave.noMeaningfulData') });
        return;
      }
      if (isPartial && !structuredPreview.partialConfirmed) {
        return;
      }
      if (structuredPreview.pageChanged && !structuredPreview.staleConfirmed) {
        return;
      }
      if (!fieldsReviewTarget) {
        setFieldsSaveFeedback({ kind: 'error', message: t('save.errorInvalidName') });
        return;
      }
      if (selectedFieldsTarget !== NEW_FIELDS_DATASET_VALUE) {
        const targetDs = datasets.find((ds) => ds.id === selectedFieldsTarget);
        if (!targetDs || targetDs.kind !== 'fields') {
          setFieldsSaveFeedback({ kind: 'error', message: t('fieldsSave.kindMismatch') });
          return;
        }
        if (!areFieldSchemasCompatible(targetDs.columns, structuredPreview.columns)) {
          setFieldsSaveFeedback({ kind: 'error', message: t('fieldsSave.schemaIncompatible') });
          return;
        }
      }
      if (!isDedupeReviewReadyToSave(fieldsDedupeReview, fieldsDedupeSnapshotKey)) {
        setFieldsSaveFeedback({ kind: 'error', message: t('dedupe.reviewRequiredError') });
        return;
      }
      const reviewed = fieldsReviewedPayloadRef.current;
      if (!reviewed || reviewed.snapshotKey !== fieldsDedupeSnapshotKey) {
        setFieldsSaveFeedback({ kind: 'error', message: t('dedupe.reviewRequiredError') });
        return;
      }

      payload = {
        operationId: nextId('fop'),
        ...reviewed.payload,
        dedupe: buildSaveDedupeOptions(fieldsDedupeReview, fieldsDedupeReview.response!),
      };
    }

    const epochAtStart = structuredPreviewEpochRef.current;
    setSavingFields(true);
    setFieldsSaveFeedback(null);
    setStructuredPreview((prev) => (prev ? { ...prev, pendingSave: payload } : null));

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'SAVE_FIELDS_RECORD',
        payload,
      });

      if (epochAtStart !== structuredPreviewEpochRef.current) {
        return;
      }

      const parsed = SaveFieldsRecordResponseSchema.safeParse(raw);
      if (!parsed.success || parsed.data.operationId !== payload.operationId) {
        setFieldsSaveFeedback({ kind: 'error', message: t('save.ambiguousHint') });
        return;
      }

      if (parsed.data.ok && parsed.data.status === 'saved' && parsed.data.dataset) {
        if (!validateSaveFieldsRecordSuccessResponse(parsed.data, payload)) {
          setFieldsSaveFeedback({ kind: 'error', message: t('save.ambiguousHint') });
          return;
        }
        const savedDataset = parsed.data.dataset;
        const savedSig = `existing:${savedDataset.id}::${snap.extractedAt}::${snap.totalChars}`;
        setSelectedFieldsTarget(savedDataset.id);
        setNewFieldsDatasetName('');
        setFieldsDedupeReview(createIdleDedupeReviewState());
        fieldsReviewedPayloadRef.current = null;
        setStructuredPreview((prev) =>
          prev
            ? {
                ...prev,
                pendingSave: null,
                lastSavedSignature: savedSig,
              }
            : null,
        );
        setFieldsSaveFeedback({
          kind: 'success',
          message: parsed.data.counts
            ? formatDedupeResultSummary(
                t,
                parsed.data.counts,
                savedDataset.name,
                savedDataset.recordCount,
                { alreadySaved: parsed.data.alreadySaved },
              )
            : parsed.data.alreadySaved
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

      if (
        parsed.data.status === 'match-changed' ||
        parsed.data.status === 'review-required' ||
        parsed.data.status === 'ambiguous-resolution-required'
      ) {
        setStructuredPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setFieldsDedupeReview(createIdleDedupeReviewState());
        fieldsReviewedPayloadRef.current = null;
        setFieldsSaveFeedback({
          kind: 'error',
          message:
            parsed.data.status === 'match-changed'
              ? t('dedupe.matchChangedError')
              : parsed.data.status === 'ambiguous-resolution-required'
                ? t('dedupe.ambiguousActionError')
                : t('dedupe.reviewRequiredError'),
        });
        return;
      }

      if (parsed.data.status === 'name-conflict') {
        setStructuredPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setFieldsSaveFeedback({
          kind: 'error',
          message: t('save.errorNameConflict'),
          conflictDatasetId: parsed.data.existingDatasetId,
        });
        return;
      }

      if (parsed.data.status === 'schema-mismatch') {
        setStructuredPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setFieldsSaveFeedback({
          kind: 'error',
          message:
            parsed.data.message === 'dataset-kind-mismatch'
              ? t('fieldsSave.kindMismatch')
              : t('fieldsSave.schemaIncompatible'),
        });
        return;
      }

      if (parsed.data.status === 'conflict') {
        setStructuredPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setFieldsSaveFeedback({ kind: 'error', message: t('save.errorConflict') });
        return;
      }

      if (parsed.data.status === 'validation-error') {
        setStructuredPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setFieldsSaveFeedback({
          kind: 'error',
          message: parsed.data.message || t('save.errorGeneric'),
        });
        return;
      }

      setFieldsSaveFeedback({ kind: 'error', message: t('save.ambiguousHint') });
    } catch {
      if (epochAtStart !== structuredPreviewEpochRef.current) {
        return;
      }
      setFieldsSaveFeedback({ kind: 'error', message: t('save.ambiguousHint') });
    } finally {
      setSavingFields(false);
    }
  };

  const handleSaveTemplate = async () => {
    if (
      savingTemplate ||
      !context ||
      context.status !== 'ready' ||
      !context.origin ||
      !context.pageUrl ||
      isContextStale ||
      !templateScopeConfirmed
    ) {
      return;
    }
    const normName = normalizeTemplateName(templateName);
    if (normName.length < 1 || normName.length > 120) {
      setTemplateFeedback({ kind: 'error', message: t('templates.errorInvalidName') });
      return;
    }
    const prefixCheck = normalizePathPrefix(templatePathPrefix || undefined);
    if (!prefixCheck.ok) {
      setTemplateFeedback({ kind: 'error', message: t('templates.errorInvalidScope') });
      return;
    }

    const currentTarget = {
      tabId: context.tabId ?? -1,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
    };
    const allReady =
      fields.length > 0 &&
      fields.every((f) => {
        const name = normalizeTemplateName(f.name);
        return (
          name.length > 0 &&
          !hasDuplicateFieldName(fields, name, f.id) &&
          f.selection !== null &&
          !f.selection.isStale &&
          f.selection.preview.status === 'unique' &&
          f.selection.preview.matchesTarget &&
          !isSuspiciousSelector(f.selection.preview.selector) &&
          checkContextMatch(f.selection.sourceContext, currentTarget).matches
        );
      });
    if (!allReady) {
      setTemplateFeedback({ kind: 'error', message: t('templates.errorNotReady') });
      return;
    }

    setSavingTemplate(true);
    setTemplateFeedback(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'SAVE_TEMPLATE',
        payload: {
          name: normName,
          siteRule: {
            origin: context.origin,
            ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
          },
          fields: fields.map((f) => ({
            id: f.id,
            name: normalizeFieldName(f.name),
            selector: f.selection!.preview.selector,
            selectorStrategy: f.selection!.preview.strategy,
            extractionType: f.extractionType,
            dataType: f.dataType,
            ...(f.dataType === 'number' ? { numberLocale: f.numberLocale } : {}),
            warnings: f.selection!.preview.warnings.filter(
              (w): w is 'fragile-selector' => w === 'fragile-selector',
            ),
          })),
        },
      });
      const parsed = SaveTemplateResponseSchema.safeParse(raw);
      if (!parsed.success) {
        setTemplateFeedback({ kind: 'error', message: t('templates.errorGeneric') });
        return;
      }
      if (parsed.data.ok && parsed.data.status === 'saved' && parsed.data.template) {
        setTemplateFeedback({
          kind: 'success',
          message: t('templates.savedStatus', { name: parsed.data.template.name }),
        });
        setTemplateSaveOpen(false);
        setTemplateName('');
        setTemplateScopeConfirmed(false);
        void refreshTemplates();
        return;
      }
      if (parsed.data.status === 'name-conflict') {
        setTemplateFeedback({ kind: 'error', message: t('templates.errorNameConflict') });
        return;
      }
      if (parsed.data.status === 'validation-error' && parsed.data.message === 'suspicious-selector') {
        setTemplateFeedback({ kind: 'error', message: t('templates.errorSuspiciousSelector') });
        return;
      }
      setTemplateFeedback({ kind: 'error', message: t('templates.errorGeneric') });
    } catch {
      setTemplateFeedback({ kind: 'error', message: t('templates.errorGeneric') });
    } finally {
      setSavingTemplate(false);
    }
  };

  const isTemplateDraftDirty = useCallback((draft: TemplateEditDraft): boolean => {
    const original = templatesRef.current.find((tpl) => tpl.id === draft.templateId);
    if (!original || original.mode !== 'fields') {
      return true;
    }
    const prefixCheck = normalizePathPrefix(draft.pathPrefix || undefined);
    if (!prefixCheck.ok) {
      return true;
    }
    return hasTemplateContentChanged(original, {
      name: normalizeTemplateName(draft.name),
      siteRule: {
        origin: draft.origin,
        ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
      },
      fields: draft.fields,
    });
  }, []);

  const isListTemplateDraftDirty = useCallback((draft: ListTemplateEditDraft): boolean => {
    const original = templatesRef.current.find((tpl) => tpl.id === draft.templateId);
    if (!original || original.mode !== 'list') {
      return true;
    }
    const prefixCheck = normalizePathPrefix(draft.pathPrefix || undefined);
    if (!prefixCheck.ok) {
      return true;
    }
    return hasListTemplateContentChanged(original, {
      name: normalizeTemplateName(draft.name),
      siteRule: {
        origin: draft.origin,
        ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
      },
      listContainer: draft.listContainer,
      fields: draft.fields,
    });
  }, []);

  const handleStartEditTemplate = (tpl: Template) => {
    if (templateManageBusy || saveLocked || fieldsSaveLocked || listSaveLocked) {
      return;
    }
    setDeletingTemplateId(null);
    setTemplateManageFeedback(null);
    setPendingNavTab(null);
    if (tpl.mode === 'list') {
      editingTemplateDraftRef.current = null;
      setEditingTemplateDraft(null);
      setListRepairClearFailed(false);
      setListRepairScope(null);
      const draft: ListTemplateEditDraft = {
        templateId: tpl.id,
        expectedRevision: tpl.revision,
        origin: tpl.siteRule.origin,
        name: tpl.name,
        pathPrefix: tpl.siteRule.pathPrefix ?? '',
        listContainer: {
          ...tpl.listContainer,
          itemStableClasses: [...tpl.listContainer.itemStableClasses],
          sampleProfile: {
            ...tpl.listContainer.sampleProfile,
            childTagCounts: tpl.listContainer.sampleProfile.childTagCounts.map(([k, v]) => [k, v] as [string, number]),
            tableRow: tpl.listContainer.sampleProfile.tableRow
              ? { ...tpl.listContainer.sampleProfile.tableRow }
              : null,
          },
          ...(tpl.listContainer.parentGuard
            ? { parentGuard: { ...tpl.listContainer.parentGuard } }
            : {}),
          warnings: [...tpl.listContainer.warnings],
        },
        fields: tpl.fields.map((f) => ({
          ...f,
          warnings: [...f.warnings],
          positionalChecks: f.positionalChecks.map((c) => ({
            ...c,
            ...(c.parentChildIndices ? { parentChildIndices: [...c.parentChildIndices] } : {}),
          })),
        })),
        pathScopeConfirmed: false,
        confirmDiscard: false,
        containerRepaired: false,
        fieldValidations: {},
        validationsOutdated: false,
      };
      editingListTemplateDraftRef.current = draft;
      setEditingListTemplateDraft(draft);
      return;
    }
    editingListTemplateDraftRef.current = null;
    setEditingListTemplateDraft(null);
    setEditingTemplateDraft({
      templateId: tpl.id,
      expectedRevision: tpl.revision,
      origin: tpl.siteRule.origin,
      name: tpl.name,
      pathPrefix: tpl.siteRule.pathPrefix ?? '',
      fields: tpl.fields.map((f) => ({ ...f, warnings: [...f.warnings] })),
      selectorValidations: Object.create(null),
      pathScopeConfirmed: false,
      confirmDiscard: false,
    });
  };

  const handleDuplicateTemplate = async (tpl: Template) => {
    if (templateManageBusy || saveLocked || fieldsSaveLocked || listSaveLocked) {
      return;
    }
    setTemplateManageBusy(true);
    setTemplateManageFeedback(null);
    setDeletingTemplateId(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'DUPLICATE_TEMPLATE',
        payload: { id: tpl.id },
      });
      const parsed = DuplicateTemplateResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok && parsed.data.status === 'saved' && parsed.data.template) {
        const created = parsed.data.template;
        setTemplates((prev) => [created, ...prev]);
        setTemplateManageFeedback({
          kind: 'success',
          message: t('templates.duplicatedStatus', { name: created.name }),
        });
        void refreshTemplates();
      } else if (parsed.success && parsed.data.status === 'name-conflict') {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorNameConflict') });
      } else if (parsed.success && parsed.data.status === 'not-found') {
        setTemplateManageFeedback({
          kind: 'error',
          message: t('templates.errorNotFound'),
          showRefresh: true,
        });
      } else {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorDuplicateFailed') });
      }
    } catch {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorDuplicateFailed') });
    } finally {
      setTemplateManageBusy(false);
    }
  };

  const handleConfirmDeleteTemplate = async (tpl: Template) => {
    if (templateManageBusy || saveLocked || fieldsSaveLocked || listSaveLocked) {
      return;
    }
    setTemplateManageBusy(true);
    setTemplateManageFeedback(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'DELETE_TEMPLATE',
        payload: { id: tpl.id, expectedRevision: tpl.revision },
      });
      const parsed = DeleteTemplateResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok && parsed.data.status === 'deleted') {
        setTemplates((prev) => prev.filter((item) => item.id !== tpl.id));
        setSelectedTemplate((prev) => (prev?.id === tpl.id ? null : prev));
        setSelectedListTemplate((prev) => (prev?.id === tpl.id ? null : prev));
        setDeletingTemplateId(null);
        setTemplateManageFeedback({
          kind: 'success',
          message: t('templates.deletedStatus', { name: tpl.name }),
        });
        void refreshTemplates();
      } else if (parsed.success && parsed.data.status === 'revision-conflict') {
        setDeletingTemplateId(null);
        setTemplateManageFeedback({
          kind: 'error',
          message: t('templates.errorRevisionConflict'),
          showRefresh: true,
        });
      } else if (parsed.success && parsed.data.status === 'not-found') {
        setDeletingTemplateId(null);
        setTemplateManageFeedback({
          kind: 'error',
          message: t('templates.errorNotFound'),
          showRefresh: true,
        });
      } else {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorDeleteFailed') });
      }
    } catch {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorDeleteFailed') });
    } finally {
      setTemplateManageBusy(false);
    }
  };

  const handleAddDraftField = () => {
    if (
      templateManageBusy ||
      repairingFieldId !== null ||
      listRepairPickingContainer ||
      listRepairPickingFieldId !== null
    ) {
      return;
    }
    setTemplateManageFeedback(null);
    if (editingListTemplateDraftRef.current) {
      setEditingListTemplateDraft((prev) => {
        if (!prev || prev.fields.length >= MAX_FIELDS) {
          return prev;
        }
        let idx = prev.fields.length + 1;
        let name = t('fields.defaultFieldName', { index: idx });
        const lowerNames = new Set(
          prev.fields.map((f) => normalizeTemplateFieldName(f.name).toLocaleLowerCase('en-US')),
        );
        while (lowerNames.has(name.toLocaleLowerCase('en-US'))) {
          idx += 1;
          name = t('fields.defaultFieldName', { index: idx });
        }
        const nextField: ListTemplateFieldDefinition = {
          id: nextFieldUuid(),
          name,
          selector: '',
          strategy: 'class',
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: [],
          positionalChecks: [],
        };
        return { ...prev, fields: [...prev.fields, nextField], confirmDiscard: false };
      });
      return;
    }
    setEditingTemplateDraft((prev) => {
      if (!prev || prev.fields.length >= MAX_FIELDS) {
        return prev;
      }
      let idx = prev.fields.length + 1;
      let name = t('fields.defaultFieldName', { index: idx });
      const lowerNames = new Set(
        prev.fields.map((f) => normalizeTemplateFieldName(f.name).toLocaleLowerCase('en-US')),
      );
      while (lowerNames.has(name.toLocaleLowerCase('en-US'))) {
        idx += 1;
        name = t('fields.defaultFieldName', { index: idx });
      }
      const nextField: TemplateFieldDefinition = {
        id: nextFieldUuid(),
        name,
        selector: '',
        selectorStrategy: 'nth-of-type',
        extractionType: 'visible-text',
        dataType: 'text',
        warnings: [],
      };
      return { ...prev, fields: [...prev.fields, nextField], confirmDiscard: false };
    });
  };

  const handleRenameDraftField = (fieldId: string, name: string) => {
    if (
      templateManageBusy ||
      repairingFieldId !== null ||
      listRepairPickingContainer ||
      listRepairPickingFieldId !== null
    ) {
      return;
    }
    setTemplateManageFeedback(null);
    if (editingListTemplateDraftRef.current) {
      setEditingListTemplateDraft((prev) =>
        prev
          ? {
              ...prev,
              confirmDiscard: false,
              fields: prev.fields.map((f) => (f.id === fieldId ? { ...f, name } : f)),
            }
          : null,
      );
      return;
    }
    setEditingTemplateDraft((prev) =>
      prev
        ? {
            ...prev,
            confirmDiscard: false,
            fields: prev.fields.map((f) => (f.id === fieldId ? { ...f, name } : f)),
          }
        : null,
    );
  };

  const handleUpdateDraftFieldType = (
    fieldId: string,
    patch: Partial<Pick<TemplateFieldDefinition, 'extractionType' | 'dataType' | 'numberLocale'>>,
  ) => {
    if (
      templateManageBusy ||
      repairingFieldId !== null ||
      listRepairPickingContainer ||
      listRepairPickingFieldId !== null
    ) {
      return;
    }
    setTemplateManageFeedback(null);
    if (editingListTemplateDraftRef.current) {
      setEditingListTemplateDraft((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          confirmDiscard: false,
          fields: prev.fields.map((field) => {
            if (field.id !== fieldId) return field;
            const nextExtractionType = patch.extractionType ?? field.extractionType;
            let nextDataType = patch.dataType ?? field.dataType;
            if (
              patch.extractionType &&
              (patch.extractionType === 'link-url' || patch.extractionType === 'image-url') &&
              !patch.dataType &&
              field.dataType === 'text'
            ) {
              nextDataType = 'url';
            }
            const nextLocale =
              nextDataType === 'number'
                ? patch.numberLocale ?? field.numberLocale ?? locale
                : undefined;
            return {
              ...field,
              extractionType: nextExtractionType,
              dataType: nextDataType,
              ...(nextLocale ? { numberLocale: nextLocale } : { numberLocale: undefined }),
            };
          }),
          fieldValidations: (() => {
            const next = { ...prev.fieldValidations };
            delete next[fieldId];
            return next;
          })(),
          validationsOutdated: prev.containerRepaired ? true : prev.validationsOutdated,
        };
      });
      return;
    }
    setEditingTemplateDraft((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        confirmDiscard: false,
        fields: prev.fields.map((field) => {
          if (field.id !== fieldId) return field;
          const nextExtractionType = patch.extractionType ?? field.extractionType;
          let nextDataType = patch.dataType ?? field.dataType;
          if (
            patch.extractionType &&
            (patch.extractionType === 'link-url' || patch.extractionType === 'image-url') &&
            !patch.dataType &&
            field.dataType === 'text'
          ) {
            nextDataType = 'url';
          }
          const nextLocale =
            nextDataType === 'number'
              ? patch.numberLocale ?? field.numberLocale ?? locale
              : undefined;
          return {
            ...field,
            extractionType: nextExtractionType,
            dataType: nextDataType,
            ...(nextLocale ? { numberLocale: nextLocale } : { numberLocale: undefined }),
          };
        }),
      };
    });
  };

  const handleMoveDraftField = (fieldId: string, direction: 'up' | 'down') => {
    if (
      templateManageBusy ||
      repairingFieldId !== null ||
      listRepairPickingContainer ||
      listRepairPickingFieldId !== null
    ) {
      return;
    }
    setTemplateManageFeedback(null);
    if (editingListTemplateDraftRef.current) {
      setEditingListTemplateDraft((prev) => {
        if (!prev) return null;
        const idx = prev.fields.findIndex((f) => f.id === fieldId);
        if (idx === -1) return prev;
        const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= prev.fields.length) return prev;
        const next = [...prev.fields];
        const temp = next[idx]!;
        next[idx] = next[targetIdx]!;
        next[targetIdx] = temp;
        return { ...prev, confirmDiscard: false, fields: next };
      });
      return;
    }
    setEditingTemplateDraft((prev) => {
      if (!prev) return null;
      const idx = prev.fields.findIndex((f) => f.id === fieldId);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.fields.length) return prev;
      const next = [...prev.fields];
      const temp = next[idx]!;
      next[idx] = next[targetIdx]!;
      next[targetIdx] = temp;
      return { ...prev, confirmDiscard: false, fields: next };
    });
  };

  const handleRemoveDraftField = (fieldId: string) => {
    if (
      templateManageBusy ||
      repairingFieldId !== null ||
      testingTemplateOpRef.current !== null ||
      listRepairPickingContainer ||
      listRepairPickingFieldId !== null
    ) {
      return;
    }
    setTemplateManageFeedback(null);
    if (editingListTemplateDraftRef.current) {
      setEditingListTemplateDraft((prev) => {
        if (!prev) return null;
        const nextValidations = { ...prev.fieldValidations };
        delete nextValidations[fieldId];
        return {
          ...prev,
          confirmDiscard: false,
          fields: prev.fields.filter((f) => f.id !== fieldId),
          fieldValidations: nextValidations,
        };
      });
      return;
    }
    delete testingTemplateOpIdsRef.current[fieldId];
    setEditingTemplateDraft((prev) => {
      if (!prev) return null;
      const nextValidations: Record<string, TemplateSelectorValidationState> = Object.create(null);
      for (const key of Object.keys(prev.selectorValidations)) {
        if (key !== fieldId && Object.prototype.hasOwnProperty.call(prev.selectorValidations, key)) {
          nextValidations[key] = prev.selectorValidations[key]!;
        }
      }
      return {
        ...prev,
        confirmDiscard: false,
        selectorValidations: nextValidations,
        fields: prev.fields.filter((f) => f.id !== fieldId),
      };
    });
  };

  const handleUpdateDraftFieldSelector = (fieldId: string, selector: string) => {
    if (
      templateManageBusy ||
      repairingFieldId !== null ||
      testingTemplateOpRef.current !== null ||
      listRepairPickingContainer ||
      listRepairPickingFieldId !== null
    ) {
      return;
    }
    setTemplateManageFeedback(null);
    delete testingTemplateOpIdsRef.current[fieldId];
    setEditingTemplateDraft((prev) => {
      if (!prev) return null;
      const nextValidations: Record<string, TemplateSelectorValidationState> = Object.create(null);
      for (const key of Object.keys(prev.selectorValidations)) {
        if (key !== fieldId && Object.prototype.hasOwnProperty.call(prev.selectorValidations, key)) {
          nextValidations[key] = prev.selectorValidations[key]!;
        }
      }
      return {
        ...prev,
        confirmDiscard: false,
        selectorValidations: nextValidations,
        fields: prev.fields.map((f) => (f.id === fieldId ? { ...f, selector } : f)),
      };
    });
  };

  const handleTestDraftFieldSelector = async (fieldId: string) => {
    const draft = editingTemplateDraftRef.current;
    if (
      !draft ||
      templateManageBusy ||
      repairingFieldId !== null ||
      testingTemplateOpRef.current !== null ||
      activeSelectionTokenRef.current !== null ||
      saveLocked ||
      fieldsSaveLocked ||
      listSaveLocked ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }
    const targetField = draft.fields.find((f) => f.id === fieldId);
    if (!targetField) {
      return;
    }
    const prefixCheck = normalizePathPrefix(draft.pathPrefix || undefined);
    if (!prefixCheck.ok) {
      return;
    }
    const testedScopeKey = buildTemplateSiteScopeKey(draft.origin, prefixCheck.value);
    const siteRule = {
      origin: draft.origin,
      ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
    };
    if (!matchesSiteRule(siteRule, context.pageUrl)) {
      return;
    }
    const trimmed = targetField.selector.trim();
    if (!trimmed || !isValidPersistedSelector(trimmed)) {
      return;
    }

    const gen = sessionGenRef.current;
    const opId = nextId('tpltest');
    const draftId = draft.templateId;
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId: opId,
      sessionGen: gen,
    };

    testingTemplateOpIdsRef.current[fieldId] = opId;
    testingTemplateOpRef.current = { fieldId, opId };
    setTestingTemplateFieldId(fieldId);
    setTemplateManageFeedback(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'RESOLVE_ADVANCED_SELECTOR',
        selector: trimmed,
        bindRef: false,
        context: token,
      });
      const leakedRefId = extractLeakedSelectionRefId(raw);
      const currentDraft = editingTemplateDraftRef.current;
      const currentField = currentDraft?.fields.find((f) => f.id === fieldId);
      const currentPrefixCheck = currentDraft
        ? normalizePathPrefix(currentDraft.pathPrefix || undefined)
        : null;
      const currentScopeKey =
        currentDraft && currentPrefixCheck?.ok
          ? buildTemplateSiteScopeKey(currentDraft.origin, currentPrefixCheck.value)
          : null;
      if (
        gen !== sessionGenRef.current ||
        activeViewRef.current.tab !== 'templates' ||
        testingTemplateOpRef.current?.opId !== opId ||
        testingTemplateOpIdsRef.current[fieldId] !== opId ||
        !currentDraft ||
        currentDraft.templateId !== draftId ||
        currentScopeKey !== testedScopeKey ||
        !currentField ||
        currentField.selector.trim() !== trimmed
      ) {
        if (leakedRefId) {
          releaseSelectionRef(leakedRefId, token);
        }
        return;
      }

      const validated = validateResolveAdvancedSelectorResponse(raw, {
        selector: trimmed,
        bindRef: false,
      });
      if (!validated.ok) {
        if (validated.leakedRefId) {
          releaseSelectionRef(validated.leakedRefId, token);
        }
        setEditingTemplateDraft((prev) => {
          if (!prev || prev.templateId !== draftId) return prev;
          const nextValidations: Record<string, TemplateSelectorValidationState> = Object.create(null);
          for (const key of Object.keys(prev.selectorValidations)) {
            if (Object.prototype.hasOwnProperty.call(prev.selectorValidations, key)) {
              nextValidations[key] = prev.selectorValidations[key]!;
            }
          }
          nextValidations[fieldId] = {
            selector: trimmed,
            siteScope: testedScopeKey,
            status: 'invalid',
            message: t('templates.editSelectorError'),
          };
          return { ...prev, selectorValidations: nextValidations };
        });
        return;
      }

      const res = validated.data;
      if (res.ok && res.status === 'unique' && res.preview) {
        const fragileWarnings = res.preview.warnings.filter(
          (w): w is 'fragile-selector' => w === 'fragile-selector',
        );
        setEditingTemplateDraft((prev) => {
          if (!prev || prev.templateId !== draftId) return prev;
          const nextValidations: Record<string, TemplateSelectorValidationState> = Object.create(null);
          for (const key of Object.keys(prev.selectorValidations)) {
            if (Object.prototype.hasOwnProperty.call(prev.selectorValidations, key)) {
              nextValidations[key] = prev.selectorValidations[key]!;
            }
          }
          nextValidations[fieldId] = {
            selector: trimmed,
            siteScope: testedScopeKey,
            status: 'valid',
            fragile: fragileWarnings.length > 0,
          };
          return {
            ...prev,
            selectorValidations: nextValidations,
            fields: prev.fields.map((f) =>
              f.id === fieldId
                ? {
                    ...f,
                    selector: trimmed,
                    selectorStrategy: res.preview!.strategy,
                    warnings: fragileWarnings,
                  }
                : f,
            ),
          };
        });
        return;
      }

      let message = t('templates.editSelectorError');
      if (res.status === 'invalid') {
        message = t('templates.editSelectorInvalid');
      } else if (res.status === 'missing') {
        message = t('templates.editSelectorMissing');
      } else if (res.status === 'ambiguous') {
        message = t('templates.editSelectorAmbiguous', { count: res.matchCount ?? 2 });
      } else if (res.status === 'excluded') {
        message = t('templates.editSelectorExcluded');
      } else if (res.status === 'stale-context') {
        setIsContextStale(true);
        message = t('fields.errorStale');
      } else if (res.status === 'permission-denied') {
        setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
        message = t('context.permissionDenied');
      }

      setEditingTemplateDraft((prev) => {
        if (!prev || prev.templateId !== draftId) return prev;
        const nextValidations: Record<string, TemplateSelectorValidationState> = Object.create(null);
        for (const key of Object.keys(prev.selectorValidations)) {
          if (Object.prototype.hasOwnProperty.call(prev.selectorValidations, key)) {
            nextValidations[key] = prev.selectorValidations[key]!;
          }
        }
        nextValidations[fieldId] = {
          selector: trimmed,
          siteScope: testedScopeKey,
          status: 'invalid',
          message,
        };
        return { ...prev, selectorValidations: nextValidations };
      });
    } catch {
      if (
        gen === sessionGenRef.current &&
        activeViewRef.current.tab === 'templates' &&
        testingTemplateOpRef.current?.opId === opId &&
        testingTemplateOpIdsRef.current[fieldId] === opId &&
        editingTemplateDraftRef.current?.templateId === draftId
      ) {
        setEditingTemplateDraft((prev) => {
          if (!prev || prev.templateId !== draftId) return prev;
          const nextValidations: Record<string, TemplateSelectorValidationState> = Object.create(null);
          for (const key of Object.keys(prev.selectorValidations)) {
            if (Object.prototype.hasOwnProperty.call(prev.selectorValidations, key)) {
              nextValidations[key] = prev.selectorValidations[key]!;
            }
          }
          nextValidations[fieldId] = {
            selector: trimmed,
            siteScope: testedScopeKey,
            status: 'invalid',
            message: t('templates.editSelectorError'),
          };
          return { ...prev, selectorValidations: nextValidations };
        });
      }
    } finally {
      if (testingTemplateOpRef.current?.opId === opId) {
        testingTemplateOpRef.current = null;
        setTestingTemplateFieldId(null);
      }
      if (testingTemplateOpIdsRef.current[fieldId] === opId) {
        delete testingTemplateOpIdsRef.current[fieldId];
      }
    }
  };

  const handleClearListRepairScope = async (): Promise<boolean> => {
    const token = listRepairTokenRef.current;
    listRepairOpSeqRef.current += 1;
    if (!token) {
      setListRepairClearFailed(false);
      setListRepairScope(null);
      return true;
    }
    setListRepairBusy(true);
    try {
      const raw = await chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token });
      const parsed = ListScopeResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok && parsed.data.status === 'cleared') {
        if (listRepairTokenRef.current?.requestId === token.requestId) {
          listRepairTokenRef.current = null;
        }
        setListRepairClearFailed(false);
        setListRepairScope(null);
        setEditingListTemplateDraft((prev) =>
          prev ? { ...prev, fieldValidations: {}, validationsOutdated: true } : null,
        );
        return true;
      }
      setListRepairClearFailed(true);
      setTemplateManageFeedback({ kind: 'error', message: t('listTemplates.repairClearFailed') });
      return false;
    } catch {
      setListRepairClearFailed(true);
      setTemplateManageFeedback({ kind: 'error', message: t('listTemplates.repairClearFailed') });
      return false;
    } finally {
      setListRepairBusy(false);
    }
  };

  const revalidateListDraftFields = async (scopeOverride?: ListTemplateRepairScope) => {
    const scope = scopeOverride ?? listRepairScopeRef.current;
    const draft = editingListTemplateDraftRef.current;
    if (!scope || !draft || !scope.isConfirmed || scope.isStale || draft.fields.length === 0) {
      return;
    }
    const gen = sessionGenRef.current;
    const opSeq = listRepairOpSeqRef.current + 1;
    listRepairOpSeqRef.current = opSeq;
    const scopeId = scope.snapshot.scopeSessionId;
    const templateId = draft.templateId;
    const fieldsSnapshot = draft.fields.map((f) => ({
      id: f.id,
      name: normalizeTemplateFieldName(f.name) || 'Field',
      selector: f.selector.trim() || ':invalid',
      strategy: f.strategy,
      extractionType: f.extractionType,
      dataType: f.dataType,
      ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
      warnings: [...f.warnings],
      positionalChecks: f.positionalChecks.map((c) => ({ ...c })),
    }));
    // Immediately invalidate prior results so failed, malformed, rejected, or stale responses
    // can never leave previous successful validations eligible for save.
    setEditingListTemplateDraft((prev) =>
      prev && prev.templateId === templateId
        ? { ...prev, fieldValidations: {}, validationsOutdated: true }
        : prev,
    );
    setListRepairBusy(true);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'REVALIDATE_LIST_TEMPLATE_FIELDS',
        scopeSessionId: scopeId,
        fields: fieldsSnapshot,
        context: scope.sourceContext,
      });
      if (
        gen !== sessionGenRef.current ||
        opSeq !== listRepairOpSeqRef.current ||
        editingListTemplateDraftRef.current?.templateId !== templateId ||
        listRepairScopeRef.current?.snapshot.scopeSessionId !== scopeId
      ) {
        return;
      }
      const parsed = RevalidateListTemplateFieldsResponseSchema.safeParse(raw);
      if (
        !parsed.success ||
        !parsed.data.ok ||
        parsed.data.status !== 'validated' ||
        !parsed.data.results
      ) {
        if (parsed.success && parsed.data.status === 'stale-context') {
          setListRepairScope((prev) => (prev ? { ...prev, isStale: true, isConfirmed: false } : null));
          setTemplateManageFeedback({ kind: 'error', message: t('fields.errorStale') });
        } else {
          setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
        }
        return;
      }
      // Strictly verify scopeSessionId, no duplicate field IDs, and exact expected field ID set.
      if (parsed.data.scopeSessionId !== scopeId) {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorExtractMismatch') });
        return;
      }
      const expectedIds = new Set(fieldsSnapshot.map((f) => f.id));
      const seenIds = new Set<string>();
      if (parsed.data.results.length !== expectedIds.size) {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorExtractMismatch') });
        return;
      }
      const nextMap: Record<string, typeof parsed.data.results[number]> = Object.create(null);
      for (const item of parsed.data.results) {
        if (seenIds.has(item.fieldId) || !expectedIds.has(item.fieldId)) {
          setTemplateManageFeedback({ kind: 'error', message: t('list.errorExtractMismatch') });
          return;
        }
        seenIds.add(item.fieldId);
        nextMap[item.fieldId] = item;
      }
      if (seenIds.size !== expectedIds.size) {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorExtractMismatch') });
        return;
      }
      setEditingListTemplateDraft((prev) =>
        prev && prev.templateId === templateId
          ? {
              ...prev,
              fieldValidations: nextMap,
              validationsOutdated: false,
            }
          : prev,
      );
    } catch {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setListRepairBusy(false);
      }
    }
  };

  const detectListRepairFromSample = async (selectionRefId: string, token: PageContextToken) => {
    const draft = editingListTemplateDraftRef.current;
    if (!draft) {
      releaseSelectionRef(selectionRefId, token);
      return;
    }
    const gen = sessionGenRef.current;
    const opSeq = listRepairOpSeqRef.current + 1;
    listRepairOpSeqRef.current = opSeq;
    const templateId = draft.templateId;
    setListRepairBusy(true);
    setTemplateManageFeedback(null);
    setListRepairClearFailed(false);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'DETECT_LIST_SCOPE',
        selectionRefId,
        context: token,
        purpose: 'repair',
        messages: {
          bannerHint: t('list.overlayBannerHint'),
          cancel: t('fields.pickerCancel'),
          sampleBadge: t('list.sampleBadge'),
          ambiguousBadge: t('list.ambiguousBadge'),
        },
      });
      const parsed = ListScopeResponseSchema.safeParse(raw);
      const leftDraft =
        activeViewRef.current.tab !== 'templates' ||
        editingListTemplateDraftRef.current?.templateId !== templateId;
      if (leftDraft || gen !== sessionGenRef.current || opSeq !== listRepairOpSeqRef.current) {
        if (!parsed.success || (parsed.data.ok && parsed.data.status === 'detected')) {
          chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        }
        return;
      }
      if (!parsed.success) {
        chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
        return;
      }
      if (parsed.data.ok && parsed.data.snapshot) {
        listRepairTokenRef.current = token;
        setListRepairScope({
          snapshot: parsed.data.snapshot,
          sourceContext: token,
          isStale: false,
          isConfirmed: false,
          partialScopeConfirmed: false,
          staleCandidateIds: [],
        });
      } else if (parsed.data.status === 'no-parent') {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorNoParent') });
      } else if (parsed.data.status === 'target-removed' || parsed.data.status === 'target-hidden') {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorTargetMissing') });
      } else if (parsed.data.status === 'stale-context') {
        setIsContextStale(true);
        setTemplateManageFeedback({ kind: 'error', message: t('fields.errorStale') });
      } else if (parsed.data.status === 'permission-denied') {
        setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
        setTemplateManageFeedback({ kind: 'error', message: t('context.permissionDenied') });
      } else {
        chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
      }
    } catch {
      chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setListRepairBusy(false);
      }
    }
  };
  detectListRepairFromSampleRef.current = detectListRepairFromSample;

  const handleStartRepairListContainer = async () => {
    const draft = editingListTemplateDraftRef.current;
    if (
      !draft ||
      templateManageBusy ||
      listRepairBusy ||
      pickerBusy ||
      saveLocked ||
      fieldsSaveLocked ||
      listSaveLocked ||
      activeSelectionTokenRef.current ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }
    const prefixCheck = normalizePathPrefix(draft.pathPrefix || undefined);
    if (!prefixCheck.ok) {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorInvalidScope') });
      return;
    }
    const nextSiteRule = {
      origin: draft.origin,
      ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
    };
    if (!matchesSiteRule(nextSiteRule, context.pageUrl)) {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorSiteMismatch') });
      return;
    }
    if (listRepairTokenRef.current) {
      const cleared = await handleClearListRepairScope();
      if (!cleared) {
        return;
      }
    } else if (listRepairScopeRef.current) {
      setListRepairScope(null);
    }

    const gen = sessionGenRef.current;
    const requestId = nextId('lcsel');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };

    activeSelectionTokenRef.current = token;
    activePickingFieldIdRef.current = null;
    activePickerOwnerRef.current = 'list-template-container';
    activeRepairTemplateIdRef.current = draft.templateId;
    activeRepairFieldIdRef.current = null;
    activeListRepairFieldIdRef.current = null;
    setSelectionCancelFailed(false);
    setPickerBusy(true);
    setTemplateManageFeedback(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'START_SELECTION',
        context: token,
        messages: {
          instruction: t('listTemplates.repairPickContainerHint'),
          cancel: t('fields.pickerCancel'),
          selectSpecific: t('fields.pickerSelectSpecific'),
          unsupportedTarget: t('fields.pickerUnsupported'),
          shadowRootUnsupported: t('fields.pickerShadowUnsupported'),
          excludedTarget: t('fields.pickerExcluded'),
        },
      });
      const parsed = SelectionActionResponseSchema.safeParse(raw);
      const viewLeftRepair =
        activeViewRef.current.tab !== 'templates' ||
        editingListTemplateDraftRef.current?.templateId !== draft.templateId;
      if (
        viewLeftRepair ||
        activeSelectionTokenRef.current?.requestId !== requestId ||
        gen !== sessionGenRef.current
      ) {
        if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
          chrome.runtime.sendMessage({ type: 'CANCEL_SELECTION', context: token }).catch(() => undefined);
        }
        return;
      }
      if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
        setListRepairPickingContainer(true);
      } else {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        activeRepairTemplateIdRef.current = null;
        setListRepairPickingContainer(false);
        if (parsed.success && parsed.data.status === 'stale-context') {
          setIsContextStale(true);
          setTemplateManageFeedback({ kind: 'error', message: t('fields.errorStale') });
        } else if (parsed.success && parsed.data.status === 'permission-denied') {
          setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
          setTemplateManageFeedback({ kind: 'error', message: t('context.permissionDenied') });
        } else {
          setTemplateManageFeedback({ kind: 'error', message: t('fields.errorGeneric') });
        }
      }
    } catch {
      if (activeSelectionTokenRef.current?.requestId === requestId) {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        activeRepairTemplateIdRef.current = null;
        setListRepairPickingContainer(false);
        setTemplateManageFeedback({ kind: 'error', message: t('fields.errorGeneric') });
      }
    } finally {
      if (gen === sessionGenRef.current) {
        setPickerBusy(false);
      }
    }
  };

  const handleDetectCurrentListContainer = async () => {
    const draft = editingListTemplateDraftRef.current;
    if (
      !draft ||
      templateManageBusy ||
      listRepairBusy ||
      pickerBusy ||
      saveLocked ||
      fieldsSaveLocked ||
      listSaveLocked ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }
    const prefixCheck = normalizePathPrefix(draft.pathPrefix || undefined);
    if (!prefixCheck.ok) {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorInvalidScope') });
      return;
    }
    const nextSiteRule = {
      origin: draft.origin,
      ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
    };
    if (!matchesSiteRule(nextSiteRule, context.pageUrl)) {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorSiteMismatch') });
      return;
    }
    if (listRepairTokenRef.current) {
      const cleared = await handleClearListRepairScope();
      if (!cleared) {
        return;
      }
    } else if (listRepairScopeRef.current) {
      setListRepairScope(null);
    }

    const gen = sessionGenRef.current;
    const requestId = nextId('lrdet');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };
    const opSeq = listRepairOpSeqRef.current + 1;
    listRepairOpSeqRef.current = opSeq;
    const templateId = draft.templateId;
    setListRepairBusy(true);
    setTemplateManageFeedback(null);
    setListRepairClearFailed(false);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'DETECT_LIST_FOR_REPAIR',
        rule: draft.listContainer,
        context: token,
        messages: {
          bannerHint: t('list.overlayBannerHint'),
          cancel: t('fields.pickerCancel'),
          sampleBadge: t('list.sampleBadge'),
          ambiguousBadge: t('list.ambiguousBadge'),
        },
      });
      const parsed = ListScopeResponseSchema.safeParse(raw);
      const leftDraft =
        activeViewRef.current.tab !== 'templates' ||
        editingListTemplateDraftRef.current?.templateId !== templateId;
      if (leftDraft || gen !== sessionGenRef.current || opSeq !== listRepairOpSeqRef.current) {
        if (!parsed.success || (parsed.data.ok && parsed.data.status === 'detected')) {
          chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        }
        return;
      }
      if (!parsed.success) {
        chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
        return;
      }
      if (parsed.data.ok && parsed.data.snapshot) {
        listRepairTokenRef.current = token;
        setListRepairScope({
          snapshot: parsed.data.snapshot,
          sourceContext: token,
          isStale: false,
          isConfirmed: false,
          partialScopeConfirmed: false,
          staleCandidateIds: [],
        });
      } else if (parsed.data.status === 'container-missing') {
        setTemplateManageFeedback({ kind: 'error', message: t('listTemplates.errorContainerMissing') });
      } else if (parsed.data.status === 'container-ambiguous') {
        setTemplateManageFeedback({ kind: 'error', message: t('listTemplates.errorContainerAmbiguous') });
      } else if (parsed.data.status === 'container-structure-mismatch') {
        setTemplateManageFeedback({ kind: 'error', message: t('listTemplates.errorContainerMismatch') });
      } else if (parsed.data.status === 'no-matching-items') {
        setTemplateManageFeedback({ kind: 'error', message: t('listTemplates.errorNoMatchingItems') });
      } else if (parsed.data.status === 'stale-context') {
        setIsContextStale(true);
        setTemplateManageFeedback({ kind: 'error', message: t('fields.errorStale') });
      } else if (parsed.data.status === 'permission-denied') {
        setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
        setTemplateManageFeedback({ kind: 'error', message: t('context.permissionDenied') });
      } else {
        chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
      }
    } catch {
      chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setListRepairBusy(false);
      }
    }
  };

  const handleStepListRepairScope = async (direction: 'up' | 'down') => {
    const current = listRepairScopeRef.current;
    if (!current || current.isStale || current.isConfirmed || listRepairBusy) {
      return;
    }
    const gen = sessionGenRef.current;
    const opSeq = listRepairOpSeqRef.current + 1;
    listRepairOpSeqRef.current = opSeq;
    setListRepairBusy(true);
    setTemplateManageFeedback(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'STEP_LIST_SCOPE',
        direction,
        scopeSessionId: current.snapshot.scopeSessionId,
        context: current.sourceContext,
        messages: {
          bannerHint: t('list.overlayBannerHint'),
          cancel: t('fields.pickerCancel'),
          sampleBadge: t('list.sampleBadge'),
          ambiguousBadge: t('list.ambiguousBadge'),
        },
      });
      if (gen !== sessionGenRef.current || opSeq !== listRepairOpSeqRef.current) {
        return;
      }
      const parsed = ListScopeResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok && parsed.data.snapshot) {
        setListRepairScope({
          snapshot: parsed.data.snapshot,
          sourceContext: current.sourceContext,
          isStale: false,
          isConfirmed: false,
          partialScopeConfirmed: false,
          staleCandidateIds: [],
        });
        setEditingListTemplateDraft((prev) =>
          prev ? { ...prev, fieldValidations: {}, validationsOutdated: true } : null,
        );
      } else if (parsed.success && parsed.data.status === 'no-parent') {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorNoParent') });
      } else if (parsed.success && parsed.data.status === 'no-child-history') {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorNoChildHistory') });
      } else if (parsed.success && parsed.data.status === 'stale-context') {
        setListRepairScope((prev) => (prev ? { ...prev, isStale: true } : null));
        setTemplateManageFeedback({ kind: 'error', message: t('fields.errorStale') });
      } else {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
      }
    } catch {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setListRepairBusy(false);
      }
    }
  };

  const handleConfirmListRepairContainer = async () => {
    const current = listRepairScopeRef.current;
    const draft = editingListTemplateDraftRef.current;
    if (!current || !draft || current.isStale || current.isConfirmed || listRepairBusy) {
      return;
    }
    if (current.snapshot.truncated && !current.partialScopeConfirmed) {
      return;
    }
    const includedIds = current.snapshot.candidates
      .filter((c) => c.included)
      .map((c) => c.candidateId);
    const gen = sessionGenRef.current;
    const opSeq = listRepairOpSeqRef.current + 1;
    listRepairOpSeqRef.current = opSeq;
    const templateId = draft.templateId;
    setListRepairBusy(true);
    setTemplateManageFeedback(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'REVALIDATE_LIST_SCOPE',
        scopeSessionId: current.snapshot.scopeSessionId,
        includedIds,
        confirmAndClearOverlay: true,
        context: current.sourceContext,
      });
      if (
        gen !== sessionGenRef.current ||
        opSeq !== listRepairOpSeqRef.current ||
        editingListTemplateDraftRef.current?.templateId !== templateId
      ) {
        return;
      }
      const parsed = ListScopeResponseSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.ok || parsed.data.status !== 'validated' || !parsed.data.snapshot) {
        if (parsed.success && parsed.data.status === 'sample-excluded' && parsed.data.snapshot) {
          setListRepairScope((prev) =>
            prev
              ? {
                  ...prev,
                  snapshot: parsed.data.snapshot!,
                  staleCandidateIds: [],
                }
              : null,
          );
          setTemplateManageFeedback({ kind: 'error', message: t('list.sampleExcludedWarning') });
        } else if (parsed.success && parsed.data.status === 'stale-candidates' && parsed.data.snapshot) {
          setListRepairScope((prev) =>
            prev
              ? {
                  ...prev,
                  snapshot: parsed.data.snapshot!,
                  staleCandidateIds: parsed.data.invalidCandidateIds ?? [],
                }
              : null,
          );
        } else if (parsed.success && parsed.data.status === 'stale-context') {
          setListRepairScope((prev) => (prev ? { ...prev, isStale: true } : null));
          setTemplateManageFeedback({ kind: 'error', message: t('fields.errorStale') });
        } else {
          setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
        }
        return;
      }

      const confirmedScope: ListTemplateRepairScope = {
        snapshot: parsed.data.snapshot,
        sourceContext: current.sourceContext,
        isStale: false,
        isConfirmed: true,
        partialScopeConfirmed: current.partialScopeConfirmed,
        staleCandidateIds: [],
      };
      setListRepairScope(confirmedScope);

      const ruleRes = (await chrome.runtime.sendMessage({
        type: 'BUILD_LIST_CONTAINER_RULE',
        scopeSessionId: confirmedScope.snapshot.scopeSessionId,
        context: confirmedScope.sourceContext,
      })) as { ok?: boolean; status?: string; rule?: ListContainerRule };
      if (
        gen !== sessionGenRef.current ||
        opSeq !== listRepairOpSeqRef.current ||
        editingListTemplateDraftRef.current?.templateId !== templateId
      ) {
        return;
      }
      if (!ruleRes?.ok || !ruleRes.rule) {
        const msg =
          ruleRes?.status === 'fragile-container-unverifiable'
            ? t('listTemplates.errorFragileUnverifiable')
            : ruleRes?.status === 'sample-profile-truncated'
              ? t('listTemplates.errorProfileTruncated')
              : t('listTemplates.errorContainerFailed');
        setTemplateManageFeedback({ kind: 'error', message: msg });
        return;
      }

      // Explicit container repair confirmation always requires fresh field validation,
      // even when the resulting container rule equals the previous rule.
      setEditingListTemplateDraft((prev) =>
        prev && prev.templateId === templateId
          ? {
              ...prev,
              listContainer: ruleRes.rule!,
              containerRepaired: true,
              fieldValidations: {},
              validationsOutdated: true,
              confirmDiscard: false,
            }
          : prev,
      );
      setListRepairBusy(false);
      await revalidateListDraftFields(confirmedScope);
      return;
    } catch {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setTemplateManageFeedback({ kind: 'error', message: t('list.errorDetectGeneric') });
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setListRepairBusy(false);
      }
    }
  };

  const resolveListTemplateFieldFromPick = async (
    selectionRefId: string,
    fieldId: string,
    token: PageContextToken,
  ) => {
    const scope = listRepairScopeRef.current;
    const draft = editingListTemplateDraftRef.current;
    if (!scope || !draft || !scope.isConfirmed || scope.isStale) {
      releaseSelectionRef(selectionRefId, token);
      setTemplateManageFeedback({ kind: 'error', message: t('list.errorNotConfirmed') });
      return;
    }
    const boundScopeId = scope.snapshot.scopeSessionId;
    const templateId = draft.templateId;
    const gen = sessionGenRef.current;
    const opSeq = listRepairOpSeqRef.current + 1;
    listRepairOpSeqRef.current = opSeq;
    setListRepairBusy(true);
    setTemplateManageFeedback(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'RESOLVE_LIST_FIELD',
        selectionRefId,
        scopeSessionId: boundScopeId,
        context: token,
      });
      if (
        gen !== sessionGenRef.current ||
        opSeq !== listRepairOpSeqRef.current ||
        editingListTemplateDraftRef.current?.templateId !== templateId ||
        listRepairScopeRef.current?.snapshot.scopeSessionId !== boundScopeId
      ) {
        return;
      }
      const parsed = ResolveListFieldResponseSchema.safeParse(raw);
      if (!parsed.success) {
        setEditingListTemplateDraft((prev) => {
          if (!prev || prev.templateId !== templateId) return prev;
          const next = { ...prev.fieldValidations };
          delete next[fieldId];
          return { ...prev, fieldValidations: next };
        });
        setTemplateManageFeedback({ kind: 'error', message: t('fields.errorGeneric') });
        return;
      }
      if (
        parsed.data.ok &&
        parsed.data.status === 'selected' &&
        parsed.data.selector &&
        parsed.data.strategy
      ) {
        const nextPositionalChecks = (parsed.data.positionalChecks ?? []).map((c) => ({
          parentSelector: c.parentSelector,
          childTagPattern: c.childTagPattern,
          ...(c.parentChildIndices ? { parentChildIndices: [...c.parentChildIndices] } : {}),
        }));
        const unsafeSelector = !isSafeRelativeSelector(parsed.data.selector);
        const missingGuard =
          selectorRequiresStructuralGuard(parsed.data.selector, parsed.data.strategy) &&
          nextPositionalChecks.length === 0;
        if (unsafeSelector || missingGuard) {
          setEditingListTemplateDraft((prev) => {
            if (!prev || prev.templateId !== templateId) return prev;
            const next = { ...prev.fieldValidations };
            delete next[fieldId];
            return { ...prev, fieldValidations: next };
          });
          setTemplateManageFeedback({ kind: 'error', message: t('list.errorUnsafeSelector') });
          return;
        }
        const fragileWarnings = (parsed.data.warnings ?? []).filter(
          (w): w is 'fragile-selector' => w === 'fragile-selector',
        );
        // Preserve the existing stable field ID while writing the repaired rule into draft ONLY.
        setEditingListTemplateDraft((prev) => {
          if (!prev || prev.templateId !== templateId || !prev.fields.some((f) => f.id === fieldId)) {
            return prev;
          }
          return {
            ...prev,
            confirmDiscard: false,
            fields: prev.fields.map((f) =>
              f.id === fieldId
                ? {
                    ...f,
                    selector: parsed.data.selector!,
                    strategy: parsed.data.strategy!,
                    warnings: fragileWarnings,
                    positionalChecks: nextPositionalChecks,
                  }
                : f,
            ),
            fieldValidations: {
              ...prev.fieldValidations,
              [fieldId]: {
                fieldId,
                status: 'ok',
                matchCount: 1,
                textPreview: parsed.data.textPreview ?? '',
                linkUrl: parsed.data.linkUrl ?? null,
                imageUrl: parsed.data.imageUrl ?? null,
                warnings: fragileWarnings,
              },
            },
          };
        });
      } else {
        setEditingListTemplateDraft((prev) => {
          if (!prev || prev.templateId !== templateId) return prev;
          const next = { ...prev.fieldValidations };
          delete next[fieldId];
          return { ...prev, fieldValidations: next };
        });
        if (parsed.data.status === 'outside-sample-card') {
          setTemplateManageFeedback({ kind: 'error', message: t('list.errorOutsideSampleCard') });
        } else if (parsed.data.status === 'not-confirmed') {
          setTemplateManageFeedback({ kind: 'error', message: t('list.errorNotConfirmed') });
        } else if (parsed.data.status === 'stale-context') {
          setListRepairScope((prev) => (prev ? { ...prev, isStale: true, isConfirmed: false } : null));
          setTemplateManageFeedback({ kind: 'error', message: t('fields.errorStale') });
        } else if (parsed.data.status === 'excluded-target') {
          setTemplateManageFeedback({ kind: 'error', message: t('fields.warningExcludedTarget') });
        } else {
          setTemplateManageFeedback({ kind: 'error', message: t('list.errorUnsafeSelector') });
        }
      }
    } catch {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setEditingListTemplateDraft((prev) => {
          if (!prev || prev.templateId !== templateId) return prev;
          const next = { ...prev.fieldValidations };
          delete next[fieldId];
          return { ...prev, fieldValidations: next };
        });
        setTemplateManageFeedback({ kind: 'error', message: t('fields.errorGeneric') });
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listRepairOpSeqRef.current) {
        setListRepairBusy(false);
      }
    }
  };
  resolveListTemplateFieldFromPickRef.current = resolveListTemplateFieldFromPick;

  const handleStartRepairListField = async (fieldId: string) => {
    const scope = listRepairScopeRef.current;
    const draft = editingListTemplateDraftRef.current;
    if (
      !scope ||
      !draft ||
      !scope.isConfirmed ||
      scope.isStale ||
      templateManageBusy ||
      listRepairBusy ||
      pickerBusy ||
      saveLocked ||
      fieldsSaveLocked ||
      listSaveLocked ||
      activeSelectionTokenRef.current ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }

    const field = draft.fields.find((f) => f.id === fieldId);
    const gen = sessionGenRef.current;
    const requestId = nextId('lrfsel');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };

    activeSelectionTokenRef.current = token;
    activePickingFieldIdRef.current = null;
    activePickerOwnerRef.current = 'list-template-field';
    activeRepairTemplateIdRef.current = draft.templateId;
    activeRepairFieldIdRef.current = null;
    activeListRepairFieldIdRef.current = fieldId;
    setSelectionCancelFailed(false);
    setPickerBusy(true);
    setTemplateManageFeedback(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'START_SELECTION',
        context: token,
        messages: {
          instruction: t('listTemplates.repairPickFieldHint', {
            name: field?.name || t('fields.untitledField'),
          }),
          cancel: t('fields.pickerCancel'),
          selectSpecific: t('fields.pickerSelectSpecific'),
          unsupportedTarget: t('fields.pickerUnsupported'),
          shadowRootUnsupported: t('fields.pickerShadowUnsupported'),
          excludedTarget: t('fields.pickerExcluded'),
        },
      });
      const parsed = SelectionActionResponseSchema.safeParse(raw);
      const viewLeftRepair =
        activeViewRef.current.tab !== 'templates' ||
        editingListTemplateDraftRef.current?.templateId !== draft.templateId ||
        activeListRepairFieldIdRef.current !== fieldId;
      if (
        viewLeftRepair ||
        activeSelectionTokenRef.current?.requestId !== requestId ||
        gen !== sessionGenRef.current
      ) {
        if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
          chrome.runtime.sendMessage({ type: 'CANCEL_SELECTION', context: token }).catch(() => undefined);
        }
        return;
      }
      if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
        setListRepairPickingFieldId(fieldId);
      } else {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        activeRepairTemplateIdRef.current = null;
        activeListRepairFieldIdRef.current = null;
        setListRepairPickingFieldId(null);
        setTemplateManageFeedback({ kind: 'error', message: t('fields.errorGeneric') });
      }
    } catch {
      if (activeSelectionTokenRef.current?.requestId === requestId) {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        activeRepairTemplateIdRef.current = null;
        activeListRepairFieldIdRef.current = null;
        setListRepairPickingFieldId(null);
        setTemplateManageFeedback({ kind: 'error', message: t('fields.errorGeneric') });
      }
    } finally {
      if (gen === sessionGenRef.current) {
        setPickerBusy(false);
      }
    }
  };

  const handleStartRepairSelector = async (fieldId: string) => {
    const draft = editingTemplateDraftRef.current;
    if (
      !draft ||
      templateManageBusy ||
      pickerBusy ||
      testingTemplateOpRef.current !== null ||
      saving ||
      savingFields ||
      loading ||
      extractingFields ||
      activeSelectionTokenRef.current ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }

    const prefixCheck = normalizePathPrefix(draft.pathPrefix || undefined);
    if (!prefixCheck.ok) {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorInvalidScope') });
      return;
    }
    const nextSiteRule = {
      origin: draft.origin,
      ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
    };
    if (!matchesSiteRule(nextSiteRule, context.pageUrl)) {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorSiteMismatch') });
      return;
    }

    const gen = sessionGenRef.current;
    const requestId = nextId('rsel');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };

    activeSelectionTokenRef.current = token;
    activePickingFieldIdRef.current = null;
    activePickerOwnerRef.current = 'template-repair';
    activeRepairTemplateIdRef.current = draft.templateId;
    activeRepairFieldIdRef.current = fieldId;
    setSelectionCancelFailed(false);
    setPickerBusy(true);
    setTemplateManageFeedback(null);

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
      const viewLeftRepair =
        activeViewRef.current.tab !== 'templates' ||
        editingTemplateDraftRef.current?.templateId !== draft.templateId ||
        activeRepairFieldIdRef.current !== fieldId;
      if (
        viewLeftRepair ||
        activeSelectionTokenRef.current?.requestId !== requestId ||
        gen !== sessionGenRef.current
      ) {
        if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
          chrome.runtime.sendMessage({ type: 'CANCEL_SELECTION', context: token }).catch(() => undefined);
        }
        return;
      }
      if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
        setRepairingFieldId(fieldId);
      } else {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        activeRepairTemplateIdRef.current = null;
        activeRepairFieldIdRef.current = null;
        setRepairingFieldId(null);
        if (parsed.success && parsed.data.status === 'stale-context') {
          setIsContextStale(true);
          setTemplateManageFeedback({ kind: 'error', message: t('fields.errorStale') });
        } else if (parsed.success && parsed.data.status === 'permission-denied') {
          setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
          setTemplateManageFeedback({ kind: 'error', message: t('context.permissionDenied') });
        } else {
          setTemplateManageFeedback({ kind: 'error', message: t('fields.errorGeneric') });
        }
      }
    } catch {
      if (activeSelectionTokenRef.current?.requestId === requestId) {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        activeRepairTemplateIdRef.current = null;
        activeRepairFieldIdRef.current = null;
        setRepairingFieldId(null);
        setTemplateManageFeedback({ kind: 'error', message: t('fields.errorGeneric') });
      }
    } finally {
      if (gen === sessionGenRef.current) {
        setPickerBusy(false);
      }
    }
  };

  const handleSaveTemplateDraft = async () => {
    const listDraft = editingListTemplateDraft;
    if (listDraft) {
      if (
        templateManageBusy ||
        listRepairBusy ||
        listRepairPickingContainer ||
        listRepairPickingFieldId !== null ||
        saveLocked ||
        fieldsSaveLocked ||
        listSaveLocked
      ) {
        return;
      }
      const normName = normalizeTemplateName(listDraft.name);
      if (normName.length < 1 || normName.length > 120) {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorInvalidName') });
        return;
      }
      const prefixCheck = normalizePathPrefix(listDraft.pathPrefix || undefined);
      if (!prefixCheck.ok) {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorInvalidScope') });
        return;
      }
      if (listDraft.fields.length === 0) {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorNoFields') });
        return;
      }
      const original = templatesRef.current.find((tpl) => tpl.id === listDraft.templateId);
      const pathChanged =
        original !== undefined &&
        (original.siteRule.pathPrefix ?? '') !== (prefixCheck.value ?? '');
      if (pathChanged && !listDraft.pathScopeConfirmed) {
        return;
      }
      if (listDraft.containerRepaired) {
        const repairScope = listRepairScopeRef.current;
        const allOk =
          Boolean(repairScope && repairScope.isConfirmed && !repairScope.isStale) &&
          !listDraft.validationsOutdated &&
          listDraft.fields.every(
            (f) =>
              Object.prototype.hasOwnProperty.call(listDraft.fieldValidations, f.id) &&
              listDraft.fieldValidations[f.id]?.status === 'ok',
          );
        if (!allOk) {
          setTemplateManageFeedback({
            kind: 'error',
            message: t('listTemplates.fieldValidationRequired'),
          });
          return;
        }
      }
      if (
        listDraft.fields.some((f) => {
          const v = Object.prototype.hasOwnProperty.call(listDraft.fieldValidations, f.id)
            ? listDraft.fieldValidations[f.id]
            : undefined;
          return v !== undefined && v.status !== 'ok';
        })
      ) {
        setTemplateManageFeedback({
          kind: 'error',
          message: t('listTemplates.fieldValidationRequired'),
        });
        return;
      }

      setTemplateManageBusy(true);
      setTemplateManageFeedback(null);
      try {
        const raw = await chrome.runtime.sendMessage({
          type: 'UPDATE_LIST_TEMPLATE',
          payload: {
            id: listDraft.templateId,
            expectedRevision: listDraft.expectedRevision,
            name: normName,
            ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
            listContainer: listDraft.listContainer,
            fields: listDraft.fields.map((f) => ({
              id: f.id,
              name: normalizeTemplateFieldName(f.name),
              selector: f.selector.trim(),
              strategy: f.strategy,
              extractionType: f.extractionType,
              dataType: f.dataType,
              ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
              warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
              positionalChecks: f.positionalChecks.map((c) => ({
                parentSelector: c.parentSelector,
                childTagPattern: c.childTagPattern,
                ...(c.parentChildIndices ? { parentChildIndices: [...c.parentChildIndices] } : {}),
              })),
            })),
          },
        });
        const parsed = UpdateTemplateResponseSchema.safeParse(raw);
        if (!parsed.success) {
          setTemplateManageFeedback({ kind: 'error', message: t('templates.errorUpdateFailed') });
          return;
        }
        if (parsed.data.ok && parsed.data.status === 'saved' && parsed.data.template) {
          const updated = parsed.data.template;
          setTemplates((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
          setSelectedListTemplate((prev) =>
            prev?.id === updated.id && updated.mode === 'list' ? updated : prev,
          );
          editingListTemplateDraftRef.current = null;
          setEditingListTemplateDraft(null);
          setPendingNavTab(null);
          if (listRepairTokenRef.current) {
            void handleClearListRepairScope();
          } else {
            setListRepairScope(null);
          }
          setTemplateManageFeedback({
            kind: 'success',
            message: t('templates.updatedStatus', { name: updated.name, rev: updated.revision }),
          });
          void refreshTemplates();
        } else if (parsed.data.ok && parsed.data.status === 'no-changes') {
          editingListTemplateDraftRef.current = null;
          setEditingListTemplateDraft(null);
          setPendingNavTab(null);
          if (listRepairTokenRef.current) {
            void handleClearListRepairScope();
          } else {
            setListRepairScope(null);
          }
          setTemplateManageFeedback({ kind: 'success', message: t('templates.noChangesStatus') });
        } else if (parsed.data.status === 'revision-conflict') {
          setTemplateManageFeedback({
            kind: 'error',
            message: t('templates.errorRevisionConflict'),
            showRefresh: true,
          });
        } else if (parsed.data.status === 'name-conflict') {
          setTemplateManageFeedback({ kind: 'error', message: t('templates.errorNameConflict') });
        } else if (parsed.data.status === 'not-found') {
          setTemplateManageFeedback({
            kind: 'error',
            message: t('templates.errorNotFound'),
            showRefresh: true,
          });
        } else {
          setTemplateManageFeedback({ kind: 'error', message: t('templates.errorUpdateFailed') });
        }
      } catch {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorUpdateFailed') });
      } finally {
        setTemplateManageBusy(false);
      }
      return;
    }

    const draft = editingTemplateDraft;
    if (
      !draft ||
      templateManageBusy ||
      repairingFieldId !== null ||
      testingTemplateOpRef.current !== null ||
      saveLocked ||
      fieldsSaveLocked
    ) {
      return;
    }
    const normName = normalizeTemplateName(draft.name);
    if (normName.length < 1 || normName.length > 120) {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorInvalidName') });
      return;
    }
    const prefixCheck = normalizePathPrefix(draft.pathPrefix || undefined);
    if (!prefixCheck.ok) {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorInvalidScope') });
      return;
    }
    if (draft.fields.length === 0) {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorNoFields') });
      return;
    }

    const original = templatesRef.current.find((tpl) => tpl.id === draft.templateId);
    const currentScopeKey = buildTemplateSiteScopeKey(draft.origin, prefixCheck.value);
    const hasUnvalidatedSelector = draft.fields.some((f) => {
      const trimmedSel = f.selector.trim();
      if (!trimmedSel || !isValidPersistedSelector(trimmedSel)) {
        return true;
      }
      if (!original || original.mode !== 'fields') {
        return true;
      }
      const prevField = original.fields.find((item) => item.id === f.id);
      const changedOrAdded = !prevField || prevField.selector.trim() !== trimmedSel;
      if (!changedOrAdded) {
        return false;
      }
      const validation = Object.prototype.hasOwnProperty.call(draft.selectorValidations, f.id)
        ? draft.selectorValidations[f.id]
        : undefined;
      return (
        !validation ||
        validation.status !== 'valid' ||
        validation.selector !== trimmedSel ||
        validation.siteScope !== currentScopeKey
      );
    });
    if (hasUnvalidatedSelector) {
      setTemplateManageFeedback({
        kind: 'error',
        message: t('templates.editSelectorValidationRequired'),
      });
      return;
    }
    const pathChanged =
      original !== undefined &&
      (original.siteRule.pathPrefix ?? '') !== (prefixCheck.value ?? '');
    if (pathChanged && !draft.pathScopeConfirmed) {
      return;
    }

    setTemplateManageBusy(true);
    setTemplateManageFeedback(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'UPDATE_TEMPLATE',
        payload: {
          id: draft.templateId,
          expectedRevision: draft.expectedRevision,
          name: normName,
          ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
          fields: draft.fields.map((f) => ({
            id: f.id,
            name: normalizeTemplateFieldName(f.name),
            selector: f.selector.trim(),
            selectorStrategy: f.selectorStrategy,
            extractionType: f.extractionType,
            dataType: f.dataType,
            ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
            warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
          })),
        },
      });
      const parsed = UpdateTemplateResponseSchema.safeParse(raw);
      if (!parsed.success) {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorUpdateFailed') });
        return;
      }
      if (parsed.data.ok && parsed.data.status === 'saved' && parsed.data.template) {
        const updated = parsed.data.template;
        setTemplates((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        setSelectedTemplate((prev) =>
          prev?.id === updated.id && updated.mode === 'fields' ? updated : prev,
        );
        setEditingTemplateDraft(null);
        setPendingNavTab(null);
        setTemplateManageFeedback({
          kind: 'success',
          message: t('templates.updatedStatus', { name: updated.name, rev: updated.revision }),
        });
        void refreshTemplates();
      } else if (parsed.data.ok && parsed.data.status === 'no-changes') {
        setEditingTemplateDraft(null);
        setPendingNavTab(null);
        setTemplateManageFeedback({ kind: 'success', message: t('templates.noChangesStatus') });
      } else if (parsed.data.status === 'revision-conflict') {
        setTemplateManageFeedback({
          kind: 'error',
          message: t('templates.errorRevisionConflict'),
          showRefresh: true,
        });
      } else if (parsed.data.status === 'name-conflict') {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorNameConflict') });
      } else if (parsed.data.status === 'not-found') {
        setTemplateManageFeedback({
          kind: 'error',
          message: t('templates.errorNotFound'),
          showRefresh: true,
        });
      } else if (parsed.data.status === 'validation-error' && parsed.data.message === 'suspicious-selector') {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorSuspiciousSelector') });
      } else {
        setTemplateManageFeedback({ kind: 'error', message: t('templates.errorUpdateFailed') });
      }
    } catch {
      setTemplateManageFeedback({ kind: 'error', message: t('templates.errorUpdateFailed') });
    } finally {
      setTemplateManageBusy(false);
    }
  };

  const handleRequestCancelEditTemplate = () => {
    const listDraft = editingListTemplateDraft;
    if (listDraft) {
      if (isListTemplateDraftDirty(listDraft)) {
        setPendingNavTab(null);
        setEditingListTemplateDraft((prev) => (prev ? { ...prev, confirmDiscard: true } : null));
        return;
      }
      if (
        activeSelectionTokenRef.current &&
        (activePickerOwnerRef.current === 'list-template-container' ||
          activePickerOwnerRef.current === 'list-template-field')
      ) {
        void handleCancelSelection();
      }
      if (listRepairTokenRef.current) {
        void handleClearListRepairScope();
      } else {
        setListRepairScope(null);
      }
      editingListTemplateDraftRef.current = null;
      setEditingListTemplateDraft(null);
      setTemplateManageFeedback(null);
      setPendingNavTab(null);
      return;
    }

    const draft = editingTemplateDraft;
    if (!draft) {
      return;
    }
    if (isTemplateDraftDirty(draft)) {
      setPendingNavTab(null);
      setEditingTemplateDraft((prev) => (prev ? { ...prev, confirmDiscard: true } : null));
      return;
    }
    if (activeSelectionTokenRef.current && activePickerOwnerRef.current === 'template-repair') {
      void handleCancelSelection();
    }
    invalidatePendingTemplateSelectorTests();
    editingTemplateDraftRef.current = null;
    setEditingTemplateDraft(null);
    setTemplateManageFeedback(null);
    setPendingNavTab(null);
  };

  const handleConfirmDiscardTemplateEdit = () => {
    const targetTab = pendingNavTab;
    // Clear refs synchronously so in-flight START_SELECTION / late responses see the draft is gone.
    invalidatePendingTemplateSelectorTests();
    editingTemplateDraftRef.current = null;
    editingListTemplateDraftRef.current = null;
    setEditingTemplateDraft(null);
    setEditingListTemplateDraft(null);
    setTemplateManageFeedback(null);
    setPendingNavTab(null);
    if (
      activeSelectionTokenRef.current &&
      (activePickerOwnerRef.current === 'template-repair' ||
        activePickerOwnerRef.current === 'list-template-container' ||
        activePickerOwnerRef.current === 'list-template-field')
    ) {
      void handleCancelSelection();
    }
    if (listRepairTokenRef.current) {
      void handleClearListRepairScope();
    } else {
      setListRepairScope(null);
    }
    if (targetTab) {
      setActiveTab(targetTab);
      if (targetTab === 'datasets') {
        void refreshDatasets();
      }
    }
  };

  const handleKeepEditingTemplate = () => {
    setPendingNavTab(null);
    setEditingTemplateDraft((prev) => (prev ? { ...prev, confirmDiscard: false } : null));
    setEditingListTemplateDraft((prev) => (prev ? { ...prev, confirmDiscard: false } : null));
  };

  const handleRefreshTemplatesView = () => {
    const clearDraft = Boolean(templateManageFeedback?.showRefresh);
    const listDraft = editingListTemplateDraft;
    if (clearDraft && listDraft && isListTemplateDraftDirty(listDraft)) {
      setDeletingTemplateId(null);
      setPendingNavTab(null);
      setTemplateManageFeedback((prev) => (prev ? { ...prev, showRefresh: false } : null));
      setEditingListTemplateDraft((prev) => (prev ? { ...prev, confirmDiscard: true } : null));
      void refreshTemplates();
      return;
    }
    const draft = editingTemplateDraft;
    if (clearDraft && draft && isTemplateDraftDirty(draft)) {
      // Never silently discard unsaved edits or rebase them onto a newer revision.
      setDeletingTemplateId(null);
      setPendingNavTab(null);
      setTemplateManageFeedback((prev) => (prev ? { ...prev, showRefresh: false } : null));
      setEditingTemplateDraft((prev) => (prev ? { ...prev, confirmDiscard: true } : null));
      void refreshTemplates();
      return;
    }
    setTemplateManageFeedback(null);
    if (clearDraft) {
      if (
        activeSelectionTokenRef.current &&
        (activePickerOwnerRef.current === 'template-repair' ||
          activePickerOwnerRef.current === 'list-template-container' ||
          activePickerOwnerRef.current === 'list-template-field')
      ) {
        void handleCancelSelection();
      }
      if (listRepairTokenRef.current) {
        void handleClearListRepairScope();
      } else {
        setListRepairScope(null);
      }
      invalidatePendingTemplateSelectorTests();
      editingTemplateDraftRef.current = null;
      editingListTemplateDraftRef.current = null;
      setEditingTemplateDraft(null);
      setEditingListTemplateDraft(null);
      setDeletingTemplateId(null);
      setPendingNavTab(null);
    }
    void refreshTemplates();
  };

  const handleClearListOverlay = async (preservePreview = false): Promise<boolean> => {
    const hasPendingSave = Boolean(listRowPreviewStateRef.current?.pendingSave);
    if (savingList || (hasPendingSave && !preservePreview)) {
      return false;
    }
    const token = activeListTokenRef.current;
    listOpSeqRef.current += 1;
    listExtractOpSeqRef.current += 1;
    setListExtractingRows(false);
    if (!token) {
      setListClearFailed(false);
      setListScope(null);
      if (preservePreview || hasPendingSave) {
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
      } else {
        listPreviewEpochRef.current += 1;
        setListRowPreviewState(null);
        setListSaveFeedback(null);
      }
      setListError(null);
      setListStatus(null);
      return true;
    }
    setListBusy(true);
    setListError(null);
    try {
      const raw = await chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token });
      const parsed = ListScopeResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok && parsed.data.status === 'cleared') {
        if (activeListTokenRef.current?.requestId === token.requestId) {
          activeListTokenRef.current = null;
        }
        setListClearFailed(false);
        setListScope(null);
        if (preservePreview || Boolean(listRowPreviewStateRef.current?.pendingSave)) {
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
        } else {
          listPreviewEpochRef.current += 1;
          setListRowPreviewState(null);
          setListSaveFeedback(null);
        }
        setListStatus(t('list.overlayCancelledStatus'));
        return true;
      }
      setListClearFailed(true);
      setListError(t('list.clearFailed'));
      return false;
    } catch {
      setListClearFailed(true);
      setListError(t('list.clearFailed'));
      return false;
    } finally {
      setListBusy(false);
    }
  };

  const detectListFromSample = async (selectionRefId: string, token: PageContextToken) => {
    const gen = sessionGenRef.current;
    const opSeq = listOpSeqRef.current + 1;
    listOpSeqRef.current = opSeq;
    setListBusy(true);
    setListError(null);
    setListStatus(null);
    setListClearFailed(false);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'DETECT_LIST_SCOPE',
        selectionRefId,
        context: token,
        purpose: 'manual',
        messages: {
          bannerHint: t('list.overlayBannerHint'),
          cancel: t('fields.pickerCancel'),
          sampleBadge: t('list.sampleBadge'),
          ambiguousBadge: t('list.ambiguousBadge'),
        },
      });
      const parsed = ListScopeResponseSchema.safeParse(raw);
      const viewLeftList =
        activeViewRef.current.tab !== 'extract' || activeViewRef.current.mode !== 'list';
      if (viewLeftList || gen !== sessionGenRef.current || opSeq !== listOpSeqRef.current) {
        if (!parsed.success || (parsed.data.ok && parsed.data.status === 'detected')) {
          chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        }
        return;
      }
      if (!parsed.success) {
        chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        setListError(t('list.errorDetectGeneric'));
        return;
      }
      if (parsed.data.ok && parsed.data.snapshot) {
        activeListTokenRef.current = token;
        setListScope({
          snapshot: parsed.data.snapshot,
          sourceContext: token,
          isStale: false,
          isConfirmed: false,
          confirmedCount: null,
          confirmedCandidateIds: [],
          partialScopeConfirmed: false,
          staleCandidateIds: [],
        });
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
      } else if (parsed.data.status === 'no-parent') {
        setListError(t('list.errorNoParent'));
      } else if (
        parsed.data.status === 'target-removed' || parsed.data.status === 'target-hidden'
      ) {
        setListError(t('list.errorTargetMissing'));
      } else if (parsed.data.status === 'stale-context') {
        setIsContextStale(true);
        setListError(t('fields.errorStale'));
      } else if (parsed.data.status === 'permission-denied') {
        setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
        setListError(t('context.permissionDenied'));
      } else {
        chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        setListError(t('list.errorDetectGeneric'));
      }
    } catch {
      chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListError(t('list.errorDetectGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListBusy(false);
      }
    }
  };
  detectListFromSampleRef.current = detectListFromSample;

  const handleStartListSamplePick = async () => {
    if (
      pickerBusy ||
      listBusy ||
      saving ||
      savingFields ||
      savingList ||
      Boolean(listRowPreviewStateRef.current?.pendingSave) ||
      loading ||
      extractingFields ||
      preview?.pendingSave ||
      activeSelectionTokenRef.current ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }

    if (activeListTokenRef.current) {
      const cleared = await handleClearListOverlay(true);
      if (!cleared) {
        return;
      }
    } else if (listScopeRef.current) {
      setListScope(null);
    }

    const gen = sessionGenRef.current;
    const requestId = nextId('lsel');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };

    activeSelectionTokenRef.current = token;
    activePickingFieldIdRef.current = null;
    activePickerOwnerRef.current = 'list-sample';
    activeRepairTemplateIdRef.current = null;
    activeRepairFieldIdRef.current = null;
    setSelectionCancelFailed(false);
    setPickerBusy(true);
    setListError(null);
    setListStatus(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'START_SELECTION',
        context: token,
        messages: {
          instruction: t('list.pickingHint'),
          cancel: t('fields.pickerCancel'),
          selectSpecific: t('fields.pickerSelectSpecific'),
          unsupportedTarget: t('fields.pickerUnsupported'),
          shadowRootUnsupported: t('fields.pickerShadowUnsupported'),
          excludedTarget: t('fields.pickerExcluded'),
        },
      });
      const parsed = SelectionActionResponseSchema.safeParse(raw);
      const viewLeftList =
        activeViewRef.current.tab !== 'extract' || activeViewRef.current.mode !== 'list';
      if (
        viewLeftList ||
        activeSelectionTokenRef.current?.requestId !== requestId ||
        gen !== sessionGenRef.current
      ) {
        if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
          chrome.runtime.sendMessage({ type: 'CANCEL_SELECTION', context: token }).catch(() => undefined);
        }
        return;
      }
      if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
        setListPickingSample(true);
      } else {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        setListPickingSample(false);
        if (parsed.success && parsed.data.status === 'stale-context') {
          setIsContextStale(true);
          setListError(t('fields.errorStale'));
        } else if (parsed.success && parsed.data.status === 'permission-denied') {
          setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
          setListError(t('context.permissionDenied'));
        } else {
          setListError(t('fields.errorGeneric'));
        }
      }
    } catch {
      if (activeSelectionTokenRef.current?.requestId === requestId) {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        setListPickingSample(false);
        setListError(t('fields.errorGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current) {
        setPickerBusy(false);
      }
    }
  };

  const handleStepListScope = async (direction: 'up' | 'down') => {
    const current = listScopeRef.current;
    if (!current || current.isStale || current.isConfirmed || listBusy) {
      return;
    }
    const gen = sessionGenRef.current;
    const opSeq = listOpSeqRef.current + 1;
    listOpSeqRef.current = opSeq;
    setListBusy(true);
    setListError(null);
    setListStatus(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'STEP_LIST_SCOPE',
        direction,
        scopeSessionId: current.snapshot.scopeSessionId,
        context: current.sourceContext,
        messages: {
          bannerHint: t('list.overlayBannerHint'),
          cancel: t('fields.pickerCancel'),
          sampleBadge: t('list.sampleBadge'),
          ambiguousBadge: t('list.ambiguousBadge'),
        },
      });
      if (gen !== sessionGenRef.current || opSeq !== listOpSeqRef.current) {
        return;
      }
      const parsed = ListScopeResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok && parsed.data.snapshot) {
        setListScope({
          snapshot: parsed.data.snapshot,
          sourceContext: current.sourceContext,
          isStale: false,
          isConfirmed: false,
          confirmedCount: null,
          confirmedCandidateIds: [],
          partialScopeConfirmed: false,
          staleCandidateIds: [],
        });
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
      } else if (parsed.success && parsed.data.status === 'no-parent') {
        setListError(t('list.errorNoParent'));
      } else if (parsed.success && parsed.data.status === 'no-child-history') {
        setListError(t('list.errorNoChildHistory'));
      } else if (
        parsed.success &&
        (parsed.data.status === 'target-removed' || parsed.data.status === 'target-hidden')
      ) {
        setListError(t('list.errorTargetMissing'));
      } else if (parsed.success && parsed.data.status === 'stale-context') {
        setListScope((prev) =>
          prev
            ? { ...prev, isConfirmed: false, isStale: true, confirmedCount: null, confirmedCandidateIds: [] }
            : null,
        );
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
        setListError(t('fields.errorStale'));
      } else {
        setListError(t('list.errorDetectGeneric'));
      }
    } catch {
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListError(t('list.errorDetectGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListBusy(false);
      }
    }
  };

  const handleToggleListCandidate = async (candidateId: string, included: boolean) => {
    const current = listScopeRef.current;
    if (!current || current.isStale || current.isConfirmed || listBusy) {
      return;
    }
    const excludedIds: string[] = [];
    const includedAmbiguousIds: string[] = [];
    for (const c of current.snapshot.candidates) {
      const nextIncluded = c.candidateId === candidateId ? included : c.included;
      if (c.matchStatus === 'ambiguous') {
        if (nextIncluded) {
          includedAmbiguousIds.push(c.candidateId);
        }
      } else if (!nextIncluded) {
        excludedIds.push(c.candidateId);
      }
    }
    const gen = sessionGenRef.current;
    const opSeq = listOpSeqRef.current + 1;
    listOpSeqRef.current = opSeq;
    setListBusy(true);
    setListError(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'UPDATE_LIST_OVERLAY',
        scopeSessionId: current.snapshot.scopeSessionId,
        excludedIds,
        includedAmbiguousIds,
        context: current.sourceContext,
      });
      if (gen !== sessionGenRef.current || opSeq !== listOpSeqRef.current) {
        return;
      }
      const parsed = ListScopeResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok && parsed.data.snapshot) {
        setListScope((prev) =>
          prev
            ? {
                ...prev,
                snapshot: parsed.data.snapshot!,
                staleCandidateIds: [],
              }
            : null,
        );
      } else if (parsed.success && parsed.data.status === 'stale-context') {
        setListScope((prev) =>
          prev
            ? { ...prev, isConfirmed: false, isStale: true, confirmedCount: null, confirmedCandidateIds: [] }
            : null,
        );
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
        setListError(t('fields.errorStale'));
      }
    } catch {
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListError(t('list.errorDetectGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListBusy(false);
      }
    }
  };

  const runListRevalidation = async (confirmAndClearOverlay: boolean) => {
    const current = listScopeRef.current;
    if (!current || current.isStale || current.isConfirmed || listBusy) {
      return;
    }
    if (confirmAndClearOverlay && current.snapshot.truncated && !current.partialScopeConfirmed) {
      return;
    }
    const includedIds = current.snapshot.candidates
      .filter((c) => c.included)
      .map((c) => c.candidateId);
    const gen = sessionGenRef.current;
    const opSeq = listOpSeqRef.current + 1;
    listOpSeqRef.current = opSeq;
    setListBusy(true);
    setListError(null);
    setListStatus(null);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'REVALIDATE_LIST_SCOPE',
        scopeSessionId: current.snapshot.scopeSessionId,
        includedIds,
        confirmAndClearOverlay,
        context: current.sourceContext,
      });
      if (gen !== sessionGenRef.current || opSeq !== listOpSeqRef.current) {
        return;
      }
      const parsed = ListScopeResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.ok && parsed.data.status === 'validated' && parsed.data.snapshot) {
        // Keep activeListTokenRef alive after Confirm scope so the confirmed content-script
        // registry is still cleaned up on Clear scope, Reselect, mode/tab switch, or navigation.
        const confirmedIds = parsed.data.snapshot.candidates
          .filter((c) => c.included && !c.issue)
          .map((c) => c.candidateId);
        setListScope((prev) =>
          prev
            ? {
                ...prev,
                snapshot: parsed.data.snapshot!,
                isConfirmed: confirmAndClearOverlay,
                confirmedCount: confirmAndClearOverlay ? parsed.data.snapshot!.includedCount : null,
                confirmedCandidateIds: confirmAndClearOverlay ? confirmedIds : [],
                staleCandidateIds: [],
              }
            : null,
        );
        if (confirmAndClearOverlay) {
          setListFieldsError(null);
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
        }
      } else if (parsed.success && parsed.data.status === 'sample-excluded' && parsed.data.snapshot) {
        setListScope((prev) =>
          prev
            ? {
                ...prev,
                snapshot: parsed.data.snapshot!,
                staleCandidateIds: [],
              }
            : null,
        );
        setListError(t('list.sampleExcludedWarning'));
      } else if (parsed.success && parsed.data.status === 'stale-candidates' && parsed.data.snapshot) {
        setListScope((prev) =>
          prev
            ? {
                ...prev,
                snapshot: parsed.data.snapshot!,
                staleCandidateIds: parsed.data.invalidCandidateIds ?? [],
              }
            : null,
        );
      } else if (parsed.success && parsed.data.status === 'stale-context') {
        setListScope((prev) =>
          prev
            ? { ...prev, isConfirmed: false, isStale: true, confirmedCount: null, confirmedCandidateIds: [] }
            : null,
        );
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
        setListError(t('fields.errorStale'));
      } else {
        setListError(t('list.errorDetectGeneric'));
      }
    } catch {
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListError(t('list.errorDetectGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListBusy(false);
      }
    }
  };

  const markListPreviewOutdated = () => {
    setListFieldsError(null);
    setListRowPreviewState((prev) =>
      prev ? { ...prev, fieldsChanged: true, partialConfirmed: false } : null,
    );
  };

  const handleAddListField = () => {
    if (
      listFields.length >= MAX_FIELDS ||
      listExtractingRows ||
      savingList ||
      Boolean(listRowPreviewStateRef.current?.pendingSave)
    ) {
      return;
    }
    setListFields((prev) => {
      if (prev.length >= MAX_FIELDS) return prev;
      let idx = prev.length + 1;
      let name = t('fields.defaultFieldName', { index: idx });
      while (hasDuplicateFieldName(prev, name)) {
        idx += 1;
        name = t('fields.defaultFieldName', { index: idx });
      }
      return [
        ...prev,
        {
          id: nextFieldUuid(),
          name,
          extractionType: 'visible-text',
          dataType: 'text',
          numberLocale: locale,
          selection: null,
          error: null,
        },
      ];
    });
    markListPreviewOutdated();
  };

  const handleRenameListField = (fieldId: string, name: string) => {
    if (listExtractingRows || savingList || Boolean(listRowPreviewStateRef.current?.pendingSave)) {
      return;
    }
    setListFields((prev) => prev.map((f) => (f.id === fieldId ? { ...f, name, error: null } : f)));
    markListPreviewOutdated();
  };

  const handleUpdateListFieldType = (
    fieldId: string,
    patch: Partial<Pick<ListFieldDraft, 'extractionType' | 'dataType' | 'numberLocale'>>,
  ) => {
    if (listExtractingRows || savingList || Boolean(listRowPreviewStateRef.current?.pendingSave)) {
      return;
    }
    setListFields((prev) =>
      prev.map((field) => {
        if (field.id !== fieldId) return field;
        const nextExtractionType = patch.extractionType ?? field.extractionType;
        let nextDataType = patch.dataType ?? field.dataType;
        if (
          patch.extractionType &&
          (patch.extractionType === 'link-url' || patch.extractionType === 'image-url') &&
          !patch.dataType &&
          field.dataType === 'text'
        ) {
          nextDataType = 'url';
        }
        return {
          ...field,
          extractionType: nextExtractionType,
          dataType: nextDataType,
          numberLocale: patch.numberLocale ?? field.numberLocale,
          error: null,
        };
      }),
    );
    markListPreviewOutdated();
  };

  const handleMoveListField = (fieldId: string, direction: 'up' | 'down') => {
    if (listExtractingRows || savingList || Boolean(listRowPreviewStateRef.current?.pendingSave)) {
      return;
    }
    setListFields((prev) => {
      const idx = prev.findIndex((f) => f.id === fieldId);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = [...prev];
      const temp = next[idx]!;
      next[idx] = next[targetIdx]!;
      next[targetIdx] = temp;
      return next;
    });
    markListPreviewOutdated();
  };

  const handleRemoveListField = (fieldId: string) => {
    if (listExtractingRows || savingList || Boolean(listRowPreviewStateRef.current?.pendingSave)) {
      return;
    }
    if (activeListFieldIdRef.current === fieldId) {
      void handleCancelSelection();
    }
    setListFields((prev) => prev.filter((f) => f.id !== fieldId));
    markListPreviewOutdated();
  };

  const resolveListFieldFromPick = async (
    selectionRefId: string,
    fieldId: string,
    token: PageContextToken,
  ) => {
    const scope = listScopeRef.current;
    if (!scope || !scope.isConfirmed || scope.isStale) {
      releaseSelectionRef(selectionRefId, token);
      setListFieldsError(t('list.errorNotConfirmed'));
      return;
    }
    const boundScopeId = scope.snapshot.scopeSessionId;
    const gen = sessionGenRef.current;
    setListBusy(true);
    setListFieldsError(null);
    setListFields((prev) => prev.map((f) => (f.id === fieldId ? { ...f, error: null } : f)));
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'RESOLVE_LIST_FIELD',
        selectionRefId,
        scopeSessionId: boundScopeId,
        context: token,
      });
      if (
        gen !== sessionGenRef.current ||
        listScopeRef.current?.snapshot.scopeSessionId !== boundScopeId ||
        !listScopeRef.current?.isConfirmed
      ) {
        return;
      }
      const parsed = ResolveListFieldResponseSchema.safeParse(raw);
      if (!parsed.success) {
        setListFields((prev) =>
          prev.map((f) => (f.id === fieldId ? { ...f, error: t('fields.errorGeneric') } : f)),
        );
        return;
      }
      if (parsed.data.ok && parsed.data.status === 'selected' && parsed.data.selector && parsed.data.strategy) {
        setListFields((prev) =>
          prev.map((f) =>
            f.id === fieldId
              ? {
                  ...f,
                  error: null,
                  selection: {
                    selector: parsed.data.selector!,
                    strategy: parsed.data.strategy!,
                    tagName: parsed.data.tagName ?? '',
                    textPreview: parsed.data.textPreview ?? '',
                    linkUrl: parsed.data.linkUrl ?? null,
                    imageUrl: parsed.data.imageUrl ?? null,
                    warnings: parsed.data.warnings ?? [],
                    positionalChecks: parsed.data.positionalChecks ?? [],
                    boundScopeSessionId: boundScopeId,
                  },
                }
              : f,
          ),
        );
        setListRowPreviewState((prev) =>
          prev ? { ...prev, fieldsChanged: true, partialConfirmed: false } : null,
        );
      } else if (parsed.data.status === 'outside-sample-card') {
        setListFields((prev) =>
          prev.map((f) =>
            f.id === fieldId ? { ...f, error: t('list.errorOutsideSampleCard') } : f,
          ),
        );
      } else if (parsed.data.status === 'not-confirmed') {
        setListFieldsError(t('list.errorNotConfirmed'));
      } else if (parsed.data.status === 'stale-context') {
        setListScope((prev) => (prev ? { ...prev, isStale: true, isConfirmed: false } : null));
        setListFieldsError(t('fields.errorStale'));
      } else if (parsed.data.status === 'excluded-target') {
        setListFields((prev) =>
          prev.map((f) =>
            f.id === fieldId ? { ...f, error: t('fields.warningExcludedTarget') } : f,
          ),
        );
      } else {
        setListFields((prev) =>
          prev.map((f) =>
            f.id === fieldId ? { ...f, error: t('list.errorUnsafeSelector') } : f,
          ),
        );
      }
    } catch {
      if (gen === sessionGenRef.current) {
        setListFields((prev) =>
          prev.map((f) => (f.id === fieldId ? { ...f, error: t('fields.errorGeneric') } : f)),
        );
      }
    } finally {
      if (gen === sessionGenRef.current) {
        setListBusy(false);
      }
    }
  };
  resolveListFieldFromPickRef.current = resolveListFieldFromPick;

  const handlePickListField = async (fieldId: string) => {
    const scope = listScopeRef.current;
    if (
      pickerBusy ||
      listBusy ||
      listExtractingRows ||
      saving ||
      savingFields ||
      savingList ||
      Boolean(listRowPreviewStateRef.current?.pendingSave) ||
      loading ||
      extractingFields ||
      preview?.pendingSave ||
      activeSelectionTokenRef.current ||
      !scope ||
      !scope.isConfirmed ||
      scope.isStale ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }

    const field = listFieldsRef.current.find((f) => f.id === fieldId);
    const gen = sessionGenRef.current;
    const requestId = nextId('lfsel');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };

    activeSelectionTokenRef.current = token;
    activePickingFieldIdRef.current = null;
    activePickerOwnerRef.current = 'list-field';
    activeListFieldIdRef.current = fieldId;
    setSelectionCancelFailed(false);
    setPickerBusy(true);
    setListFieldsError(null);
    setListFields((prev) => prev.map((f) => (f.id === fieldId ? { ...f, error: null } : f)));

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'START_SELECTION',
        context: token,
        messages: {
          instruction: t('list.pickingFieldHint', {
            name: field?.name || t('fields.untitledField'),
          }),
          cancel: t('fields.pickerCancel'),
          selectSpecific: t('fields.pickerSelectSpecific'),
          unsupportedTarget: t('fields.pickerUnsupported'),
          shadowRootUnsupported: t('fields.pickerShadowUnsupported'),
          excludedTarget: t('fields.pickerExcluded'),
        },
      });
      const parsed = SelectionActionResponseSchema.safeParse(raw);
      const viewLeftList =
        activeViewRef.current.tab !== 'extract' || activeViewRef.current.mode !== 'list';
      if (
        viewLeftList ||
        activeSelectionTokenRef.current?.requestId !== requestId ||
        gen !== sessionGenRef.current
      ) {
        if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
          chrome.runtime.sendMessage({ type: 'CANCEL_SELECTION', context: token }).catch(() => undefined);
        }
        return;
      }
      if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
        setPickingListFieldId(fieldId);
      } else {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        activeListFieldIdRef.current = null;
        setPickingListFieldId(null);
        setListFieldsError(t('fields.errorGeneric'));
      }
    } catch {
      if (activeSelectionTokenRef.current?.requestId === requestId) {
        activeSelectionTokenRef.current = null;
        activePickerOwnerRef.current = null;
        activeListFieldIdRef.current = null;
        setPickingListFieldId(null);
        setListFieldsError(t('fields.errorGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current) {
        setPickerBusy(false);
      }
    }
  };

  const handleExtractListRows = async () => {
    const scope = listScopeRef.current;
    const fieldsNow = listFieldsRef.current;
    if (
      listExtractingRows ||
      listBusy ||
      pickerBusy ||
      savingList ||
      Boolean(listRowPreviewStateRef.current?.pendingSave) ||
      !scope ||
      !scope.isConfirmed ||
      scope.isStale ||
      scope.confirmedCandidateIds.length === 0 ||
      (!selectedListTemplate ? fieldsNow.length === 0 : selectedListTemplate.fields.length === 0)
    ) {
      return;
    }

    const scopeId = scope.snapshot.scopeSessionId;
    const expectedCandidateIds = [...scope.confirmedCandidateIds];

    if (selectedListTemplate) {
      const tpl = selectedListTemplate;
      if (
        scope.snapshot.templateId !== tpl.id ||
        scope.snapshot.templateRevision !== tpl.revision
      ) {
        setListFieldsError(t('listTemplates.errorTemplateScopeMismatch'));
        return;
      }
      if (hasDuplicateIds(expectedCandidateIds)) {
        setListFieldsError(t('list.errorExtractMismatch'));
        return;
      }
      const expectedTplFields = tpl.fields.map((f) => ({
        id: f.id,
        name: f.name,
        extractionType: f.extractionType,
        dataType: f.dataType,
        ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
      }));
      const gen = sessionGenRef.current;
      const opSeq = listExtractOpSeqRef.current + 1;
      listExtractOpSeqRef.current = opSeq;
      setListExtractingRows(true);
      setListFieldsError(null);
      try {
        const raw = await chrome.runtime.sendMessage({
          type: 'EXTRACT_LIST_WITH_TEMPLATE',
          templateId: tpl.id,
          templateRevision: tpl.revision,
          scopeSessionId: scopeId,
          confirmedCandidateIds: expectedCandidateIds,
          context: scope.sourceContext,
        });
        if (
          gen !== sessionGenRef.current ||
          opSeq !== listExtractOpSeqRef.current ||
          listScopeRef.current?.snapshot.scopeSessionId !== scopeId
        ) {
          return;
        }
        const parsed = ExtractListRowsResponseSchema.safeParse(raw);
        if (!parsed.success) {
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('list.errorExtractRows'));
          return;
        }
        if (parsed.data.ok && parsed.data.snapshot) {
          const integrity = validateListRowsPreviewSnapshot(
            parsed.data.status,
            parsed.data.snapshot,
            {
              scopeSessionId: scopeId,
              candidateIds: expectedCandidateIds,
              fields: expectedTplFields,
            },
          );
          const snapTpl = parsed.data.snapshot.template;
          if (
            !integrity.ok ||
            !snapTpl ||
            snapTpl.templateId !== tpl.id ||
            snapTpl.templateRevision !== tpl.revision ||
            snapTpl.templateName !== tpl.name
          ) {
            setListRowPreviewState((prev) =>
              prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
            );
            setListFieldsError(t('list.errorExtractMismatch'));
            return;
          }
          const columns: FieldColumn[] = normalizeFieldColumns(expectedTplFields);
          listPreviewEpochRef.current += 1;
          setListSaveFeedback(null);
          setListRowPreviewState({
            snapshot: parsed.data.snapshot,
            columns,
            pageChanged: false,
            fieldsChanged: false,
            partialConfirmed: false,
            staleConfirmed: false,
            pendingSave: null,
            savedDatasetIds: [],
          });
        } else if (parsed.data.status === 'container-mismatch') {
          setListScope((prev) =>
            prev
              ? { ...prev, isConfirmed: false, isStale: true, confirmedCount: null, confirmedCandidateIds: [] }
              : null,
          );
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('list.errorContainerMismatch'));
        } else if (parsed.data.status === 'template-scope-mismatch') {
          setListScope((prev) =>
            prev
              ? { ...prev, isConfirmed: false, isStale: true, confirmedCount: null, confirmedCandidateIds: [] }
              : null,
          );
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('listTemplates.errorTemplateScopeMismatch'));
        } else if (parsed.data.status === 'not-confirmed') {
          setListScope((prev) =>
            prev
              ? { ...prev, isConfirmed: false, isStale: true, confirmedCount: null, confirmedCandidateIds: [] }
              : null,
          );
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('list.errorNotConfirmed'));
        } else if (parsed.data.status === 'revision-mismatch') {
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('templates.errorRevisionMismatch'));
        } else if (parsed.data.status === 'template-not-found') {
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('templates.errorNotFound'));
        } else if (parsed.data.status === 'site-mismatch') {
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('templates.errorSiteMismatch'));
        } else if (parsed.data.status === 'stale-context') {
          setListScope((prev) =>
            prev
              ? { ...prev, isConfirmed: false, isStale: true, confirmedCount: null, confirmedCandidateIds: [] }
              : null,
          );
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('fields.errorStale'));
        } else {
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('list.errorExtractRows'));
        }
      } catch {
        if (gen === sessionGenRef.current && opSeq === listExtractOpSeqRef.current) {
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('list.errorExtractRows'));
        }
      } finally {
        if (gen === sessionGenRef.current && opSeq === listExtractOpSeqRef.current) {
          setListExtractingRows(false);
        }
      }
      return;
    }

    if (scope.snapshot.templateId) {
      setListFieldsError(t('listTemplates.errorTemplateScopeMismatch'));
      return;
    }

    const hasNameIssue = fieldsNow.some((f) => {
      const norm = normalizeFieldName(f.name);
      return !norm || hasDuplicateFieldName(fieldsNow, norm, f.id);
    });
    if (hasNameIssue) {
      setListFieldsError(t('fields.fixNamesHint'));
      return;
    }
    const allBound = fieldsNow.every(
      (f) => f.selection && f.selection.boundScopeSessionId === scopeId,
    );
    if (!allBound) {
      setListFieldsError(t('list.selectFieldsInSampleHint'));
      return;
    }

    const expectedFields = fieldsNow.map((f) => ({
      id: f.id,
      name: normalizeFieldName(f.name),
      selector: f.selection!.selector,
      strategy: f.selection!.strategy,
      extractionType: f.extractionType,
      dataType: f.dataType,
      ...(f.dataType === 'number' ? { numberLocale: f.numberLocale } : {}),
      warnings: f.selection!.warnings,
      positionalChecks: f.selection!.positionalChecks,
    }));
    if (hasDuplicateIds(expectedCandidateIds) || hasDuplicateIds(expectedFields.map((f) => f.id))) {
      setListFieldsError(t('list.errorExtractMismatch'));
      return;
    }

    const gen = sessionGenRef.current;
    const opSeq = listExtractOpSeqRef.current + 1;
    listExtractOpSeqRef.current = opSeq;
    setListExtractingRows(true);
    setListFieldsError(null);

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'EXTRACT_LIST_ROWS',
        scopeSessionId: scopeId,
        confirmedCandidateIds: expectedCandidateIds,
        fields: expectedFields,
        context: scope.sourceContext,
      });
      if (
        gen !== sessionGenRef.current ||
        opSeq !== listExtractOpSeqRef.current ||
        listScopeRef.current?.snapshot.scopeSessionId !== scopeId
      ) {
        return;
      }
      const parsed = ExtractListRowsResponseSchema.safeParse(raw);
      if (!parsed.success) {
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
        setListFieldsError(t('list.errorExtractRows'));
        return;
      }
      if (parsed.data.ok && parsed.data.snapshot) {
        const integrity = validateListRowsPreviewSnapshot(
          parsed.data.status,
          parsed.data.snapshot,
          {
            scopeSessionId: scopeId,
            candidateIds: expectedCandidateIds,
            fields: expectedFields,
          },
        );
        if (!integrity.ok) {
          setListRowPreviewState((prev) =>
            prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
          );
          setListFieldsError(t('list.errorExtractMismatch'));
          return;
        }
        const columns: FieldColumn[] = normalizeFieldColumns(
          expectedFields.map((f) => ({
            id: f.id,
            name: f.name,
            extractionType: f.extractionType,
            dataType: f.dataType,
            ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
          })),
        );
        listPreviewEpochRef.current += 1;
        setListSaveFeedback(null);
        setListRowPreviewState({
          snapshot: parsed.data.snapshot,
          columns,
          pageChanged: false,
          fieldsChanged: false,
          partialConfirmed: false,
          staleConfirmed: false,
          pendingSave: null,
          savedDatasetIds: [],
        });
      } else if (parsed.data.status === 'not-confirmed') {
        setListScope((prev) =>
          prev
            ? { ...prev, isConfirmed: false, isStale: true, confirmedCount: null, confirmedCandidateIds: [] }
            : null,
        );
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
        setListFieldsError(t('list.errorNotConfirmed'));
      } else if (parsed.data.status === 'stale-context') {
        setListScope((prev) =>
          prev
            ? { ...prev, isConfirmed: false, isStale: true, confirmedCount: null, confirmedCandidateIds: [] }
            : null,
        );
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
        setListFieldsError(t('fields.errorStale'));
      } else {
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
        setListFieldsError(t('list.errorExtractRows'));
      }
    } catch {
      if (gen === sessionGenRef.current && opSeq === listExtractOpSeqRef.current) {
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
        setListFieldsError(t('list.errorExtractRows'));
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listExtractOpSeqRef.current) {
        setListExtractingRows(false);
      }
    }
  };

  const selectedExistingListDataset =
    selectedListTarget !== NEW_LIST_DATASET_VALUE
      ? datasets.find(
          (ds): ds is ListDataset => ds.kind === 'list' && ds.id === selectedListTarget,
        ) ?? null
      : null;

  const selectedTargetListKeys = listDedupeKeyFieldIdsByTarget[selectedListTarget] ?? [];

  const effectiveListKeyFieldIds: string[] = (() => {
    if (!listRowPreviewState) return [];
    const colIds = new Set(listRowPreviewState.columns.map((c) => c.id));
    if (selectedExistingListDataset?.dedupeConfig?.mode === 'fields') {
      return selectedExistingListDataset.dedupeConfig.keyFieldIds.filter((id) => colIds.has(id));
    }
    if (selectedExistingListDataset?.dedupeConfig?.mode === 'none') {
      return [];
    }
    return selectedTargetListKeys.filter((id) => colIds.has(id));
  })();

  const listReviewTarget: SaveListBatchInput['target'] | null =
    selectedListTarget === NEW_LIST_DATASET_VALUE
      ? (() => {
          const normalized = normalizeDatasetName(newListDatasetName);
          return normalized.length >= 1 && normalized.length <= MAX_DATASET_NAME_CHARS
            ? { kind: 'new' as const, name: normalized }
            : null;
        })()
      : { kind: 'existing' as const, datasetId: selectedListTarget };

  const listDedupeSnapshotKey: string | null = (() => {
    if (!listRowPreviewState || !listReviewTarget || listRowPreviewState.fieldsChanged) {
      return null;
    }
    const snap = listRowPreviewState.snapshot;
    const summary = computeListBatchDraft(snap);
    if (summary.saveableRows.length === 0) {
      return null;
    }
    return JSON.stringify(
      buildListReviewPayload({
        target: listReviewTarget,
        title: snap.pageTitle,
        columns: listRowPreviewState.columns,
        rows: summary.saveableRows,
        confirmedCount: snap.rows.length,
        skippedCount: summary.skippedCount,
        warnings: snap.warnings,
        sanitizedUrl: snap.sanitizedUrl,
        capturedAt: snap.extractedAt,
        template: snap.template,
        keyFieldIds: effectiveListKeyFieldIds.length > 0 ? effectiveListKeyFieldIds : undefined,
      }),
    );
  })();
  listDedupeSnapshotKeyRef.current = listDedupeSnapshotKey;

  const prevListSnapshotKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevListSnapshotKeyRef.current !== listDedupeSnapshotKey) {
      prevListSnapshotKeyRef.current = listDedupeSnapshotKey;
      listDedupeSeqRef.current += 1;
      listReviewedPayloadRef.current = null;
      setListDedupeReview((prev) =>
        prev.status === 'idle' && prev.snapshotKey === null ? prev : createIdleDedupeReviewState(),
      );
    }
  }, [listDedupeSnapshotKey]);

  const handleCheckListDuplicates = async () => {
    const currentPreview = listRowPreviewStateRef.current;
    if (
      !currentPreview ||
      !listReviewTarget ||
      !listDedupeSnapshotKey ||
      savingList ||
      listExtractingRows ||
      currentPreview.pendingSave ||
      currentPreview.fieldsChanged
    ) {
      return;
    }
    const snap = currentPreview.snapshot;
    const summary = computeListBatchDraft(snap);
    if (summary.saveableRows.length === 0) {
      return;
    }
    const keyFieldIdsToSend =
      selectedExistingListDataset?.dedupeConfig?.mode === 'fields'
        ? undefined
        : effectiveListKeyFieldIds.length > 0
          ? [...effectiveListKeyFieldIds]
          : undefined;
    const basePayload: Omit<SaveListBatchInput, 'operationId' | 'dedupe'> = {
      target: listReviewTarget,
      title: snap.pageTitle,
      columns: currentPreview.columns,
      rows: summary.saveableRows,
      confirmedCount: snap.rows.length,
      skippedCount: summary.skippedCount,
      warnings: [...snap.warnings],
      sanitizedUrl: snap.sanitizedUrl,
      capturedAt: snap.extractedAt,
      ...(snap.template ? { template: { ...snap.template } } : {}),
    };
    const seq = listDedupeSeqRef.current + 1;
    listDedupeSeqRef.current = seq;
    const epochAtStart = listPreviewEpochRef.current;
    const snapshotKeyAtStart = listDedupeSnapshotKey;

    setListSaveFeedback(null);
    setListDedupeReview({
      status: 'checking',
      snapshotKey: snapshotKeyAtStart,
      response: null,
      error: null,
      policy: null,
      ambiguousAction: null,
    });

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'CHECK_SAVE_DUPLICATES',
        payload: {
          recordKind: 'list',
          target: basePayload.target,
          title: basePayload.title,
          columns: basePayload.columns,
          rows: basePayload.rows,
          confirmedCount: basePayload.confirmedCount,
          skippedCount: basePayload.skippedCount,
          warnings: basePayload.warnings,
          sanitizedUrl: basePayload.sanitizedUrl,
          capturedAt: basePayload.capturedAt,
          ...(basePayload.template ? { template: basePayload.template } : {}),
          ...(keyFieldIdsToSend ? { keyFieldIds: keyFieldIdsToSend } : {}),
        },
      });
      if (
        seq !== listDedupeSeqRef.current ||
        epochAtStart !== listPreviewEpochRef.current ||
        snapshotKeyAtStart !== listDedupeSnapshotKeyRef.current
      ) {
        return;
      }
      const parsed = CheckSaveDuplicatesResponseSchema.safeParse(raw);
      if (parsed.success && parsed.data.status === 'dedupe-config-mismatch') {
        setListDedupeKeyFieldIdsByTarget((prev) => {
          const next = { ...prev };
          delete next[selectedListTarget];
          return next;
        });
        void refreshDatasets();
        setListDedupeReview({
          status: 'error',
          snapshotKey: snapshotKeyAtStart,
          response: null,
          error: t('dedupe.configMismatchError'),
          policy: null,
          ambiguousAction: null,
        });
        return;
      }
      const semantic = parsed.success
        ? validateCheckSaveDuplicatesResponse(parsed.data, {
            recordKind: 'list',
            target: basePayload.target,
            expectedItemIndices: basePayload.rows.map((r) => r.rowIndex),
            expectedListDedupeConfig: selectedExistingListDataset?.dedupeConfig,
            requestedListKeyFieldIds: keyFieldIdsToSend,
          })
        : { ok: false as const, reason: 'schema-invalid' };
      if (!parsed.success || !semantic.ok) {
        if (!semantic.ok && (semantic.reason === 'dedupe-config-mismatch' || semantic.reason === 'unexpected-dedupe-config')) {
          setListDedupeKeyFieldIdsByTarget((prev) => {
            const next = { ...prev };
            delete next[selectedListTarget];
            return next;
          });
          void refreshDatasets();
        }
        setListDedupeReview({
          status: 'error',
          snapshotKey: snapshotKeyAtStart,
          response: null,
          error:
            !semantic.ok &&
            (semantic.reason === 'dedupe-config-mismatch' || semantic.reason === 'unexpected-dedupe-config')
              ? t('dedupe.configMismatchError')
              : parsed.success && parsed.data.status === 'schema-mismatch'
                ? t('listSave.schemaIncompatible')
                : t('dedupe.checkError'),
          policy: null,
          ambiguousAction: null,
        });
        return;
      }
      listReviewedPayloadRef.current = {
        snapshotKey: snapshotKeyAtStart,
        payload: basePayload,
        keyFieldIds: keyFieldIdsToSend ?? [],
      };
      setListDedupeReview({
        status: 'ready',
        snapshotKey: snapshotKeyAtStart,
        response: parsed.data,
        error: null,
        policy: null,
        ambiguousAction: null,
      });
    } catch {
      if (
        seq !== listDedupeSeqRef.current ||
        epochAtStart !== listPreviewEpochRef.current ||
        snapshotKeyAtStart !== listDedupeSnapshotKeyRef.current
      ) {
        return;
      }
      setListDedupeReview({
        status: 'error',
        snapshotKey: snapshotKeyAtStart,
        response: null,
        error: t('dedupe.checkError'),
        policy: null,
        ambiguousAction: null,
      });
    }
  };

  const handleSaveListBatch = async () => {
    const currentPreview = listRowPreviewStateRef.current;
    if (!currentPreview || savingList) {
      return;
    }

    const snap = currentPreview.snapshot;
    const summary = computeListBatchDraft(snap);
    let payload: SaveListBatchInput;

    // Allow retrying an already-started immutable pendingSave safely across lease expiry/navigation.
    if (currentPreview.pendingSave) {
      payload = currentPreview.pendingSave;
    } else {
      if (listExtractingRows) {
        return;
      }
      if (currentPreview.fieldsChanged) {
        setListSaveFeedback({ kind: 'error', message: t('listSave.fieldsChangedBlocked') });
        return;
      }
      if (listTemplateOutdatedReason === 'deleted') {
        setListSaveFeedback({ kind: 'error', message: t('listTemplates.errorOutdatedDeleted') });
        return;
      }
      if (listTemplateOutdatedReason === 'revised') {
        setListSaveFeedback({ kind: 'error', message: t('listTemplates.errorOutdatedRevised') });
        return;
      }
      if (summary.saveableRows.length === 0) {
        setListSaveFeedback({ kind: 'error', message: t('listSave.noSaveableRows') });
        return;
      }
      if (summary.isPartial && !currentPreview.partialConfirmed) {
        return;
      }
      if (currentPreview.pageChanged && !currentPreview.staleConfirmed) {
        return;
      }
      if (!listReviewTarget) {
        setListSaveFeedback({ kind: 'error', message: t('save.errorInvalidName') });
        return;
      }
      if (selectedListTarget !== NEW_LIST_DATASET_VALUE) {
        if (currentPreview.savedDatasetIds.includes(selectedListTarget)) {
          return;
        }
        const targetDs = datasets.find((ds) => ds.id === selectedListTarget);
        if (!targetDs || targetDs.kind !== 'list') {
          setListSaveFeedback({ kind: 'error', message: t('listSave.kindMismatch') });
          return;
        }
        if (!areFieldSchemasCompatible(targetDs.columns, currentPreview.columns)) {
          setListSaveFeedback({ kind: 'error', message: t('listSave.schemaIncompatible') });
          return;
        }
      }
      if (!isDedupeReviewReadyToSave(listDedupeReview, listDedupeSnapshotKey)) {
        setListSaveFeedback({ kind: 'error', message: t('dedupe.reviewRequiredError') });
        return;
      }
      const reviewed = listReviewedPayloadRef.current;
      if (!reviewed || reviewed.snapshotKey !== listDedupeSnapshotKey) {
        setListSaveFeedback({ kind: 'error', message: t('dedupe.reviewRequiredError') });
        return;
      }

      payload = {
        operationId: nextId('lop'),
        ...reviewed.payload,
        dedupe: buildSaveDedupeOptions(listDedupeReview, listDedupeReview.response!, {
          keyFieldIds: reviewed.keyFieldIds.length > 0 ? reviewed.keyFieldIds : undefined,
        }),
      };
    }

    const epochAtStart = listPreviewEpochRef.current;

    setSavingList(true);
    setListSaveFeedback(null);
    setListRowPreviewState((prev) => (prev ? { ...prev, pendingSave: payload } : null));

    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'SAVE_LIST_BATCH',
        payload,
      });

      if (epochAtStart !== listPreviewEpochRef.current) {
        return;
      }

      const parsed = SaveListBatchResponseSchema.safeParse(raw);
      if (!parsed.success || parsed.data.operationId !== payload.operationId) {
        setListSaveFeedback({ kind: 'error', message: t('listSave.pendingHint') });
        return;
      }

      if (parsed.data.ok && parsed.data.status === 'saved' && parsed.data.dataset) {
        if (!validateSaveListBatchSuccessResponse(parsed.data, payload)) {
          setListSaveFeedback({ kind: 'error', message: t('listSave.pendingHint') });
          return;
        }
        const savedDataset = parsed.data.dataset;
        setListDedupeReview(createIdleDedupeReviewState());
        listReviewedPayloadRef.current = null;
        setListRowPreviewState((prev) =>
          prev
            ? {
                ...prev,
                pendingSave: null,
                savedDatasetIds: prev.savedDatasetIds.includes(savedDataset.id)
                  ? prev.savedDatasetIds
                  : [...prev.savedDatasetIds, savedDataset.id],
              }
            : null,
        );
        setDatasets((prev) =>
          prev.some((d) => d.id === savedDataset.id)
            ? prev.map((d) => (d.id === savedDataset.id ? savedDataset : d))
            : [savedDataset, ...prev],
        );
        setListSaveFeedback({
          kind: 'success',
          message: parsed.data.counts
            ? formatDedupeResultSummary(
                t,
                parsed.data.counts,
                savedDataset.name,
                savedDataset.recordCount,
                {
                  skippedEmptyCount: payload.skippedCount,
                  alreadySaved: parsed.data.alreadySaved,
                },
              )
            : parsed.data.alreadySaved
              ? t('listSave.alreadySavedStatus', {
                  name: savedDataset.name,
                  count: payload.rows.length,
                })
              : t('listSave.savedStatus', {
                  name: savedDataset.name,
                  count: payload.rows.length,
                }),
        });
        if (payload.target.kind === 'new') {
          setSelectedListTarget(savedDataset.id);
          setNewListDatasetName('');
        }
        void refreshDatasets();
        return;
      }

      if (
        parsed.data.status === 'match-changed' ||
        parsed.data.status === 'review-required' ||
        parsed.data.status === 'ambiguous-resolution-required' ||
        parsed.data.status === 'dedupe-config-mismatch'
      ) {
        setListRowPreviewState((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setListDedupeReview(createIdleDedupeReviewState());
        listReviewedPayloadRef.current = null;
        if (parsed.data.status === 'dedupe-config-mismatch') {
          setListDedupeKeyFieldIdsByTarget((prev) => {
            const next = { ...prev };
            delete next[selectedListTarget];
            return next;
          });
          void refreshDatasets();
        }
        setListSaveFeedback({
          kind: 'error',
          message:
            parsed.data.status === 'match-changed'
              ? t('dedupe.matchChangedError')
              : parsed.data.status === 'ambiguous-resolution-required'
                ? t('dedupe.ambiguousActionError')
                : parsed.data.status === 'dedupe-config-mismatch'
                  ? t('dedupe.configMismatchError')
                  : t('dedupe.reviewRequiredError'),
        });
        return;
      }

      if (parsed.data.status === 'name-conflict') {
        setListRowPreviewState((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setListSaveFeedback({
          kind: 'error',
          message: t('save.errorNameConflict'),
          existingDatasetId: parsed.data.existingDatasetId,
        });
        return;
      }

      if (parsed.data.status === 'schema-mismatch') {
        setListRowPreviewState((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setListSaveFeedback({
          kind: 'error',
          message:
            parsed.data.message === 'dataset-kind-mismatch'
              ? t('listSave.kindMismatch')
              : t('listSave.schemaIncompatible'),
        });
        return;
      }

      if (parsed.data.status === 'conflict') {
        setListRowPreviewState((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setListSaveFeedback({ kind: 'error', message: t('save.errorConflict') });
        return;
      }

      if (parsed.data.status === 'validation-error' || parsed.data.status === 'not-found') {
        setListRowPreviewState((prev) => (prev ? { ...prev, pendingSave: null } : null));
        setListSaveFeedback({
          kind: 'error',
          message: parsed.data.message || t('save.errorGeneric'),
        });
        return;
      }

      setListSaveFeedback({ kind: 'error', message: t('listSave.pendingHint') });
    } catch {
      if (epochAtStart !== listPreviewEpochRef.current) {
        return;
      }
      setListSaveFeedback({ kind: 'error', message: t('listSave.pendingHint') });
    } finally {
      setSavingList(false);
    }
  };

  const handleDetectListWithTemplate = async () => {
    const tpl = selectedListTemplate;
    if (
      !tpl ||
      listBusy ||
      pickerBusy ||
      listExtractingRows ||
      savingList ||
      Boolean(listRowPreviewStateRef.current?.pendingSave) ||
      isContextStale ||
      !context ||
      context.status !== 'ready' ||
      context.tabId === null ||
      !context.pageUrl
    ) {
      return;
    }
    if (!matchesSiteRule(tpl.siteRule, context.pageUrl)) {
      setListError(t('templates.errorSiteMismatch'));
      return;
    }
    if (activeListTokenRef.current) {
      const cleared = await handleClearListOverlay(true);
      if (!cleared) {
        return;
      }
    } else if (listScopeRef.current) {
      setListScope(null);
    }
    if (
      selectedListTemplateRef.current?.id !== tpl.id ||
      selectedListTemplateRef.current?.revision !== tpl.revision ||
      activeViewRef.current.tab !== 'extract' ||
      activeViewRef.current.mode !== 'list'
    ) {
      return;
    }
    const gen = sessionGenRef.current;
    const requestId = nextId('ltpldet');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };
    const opSeq = listOpSeqRef.current + 1;
    listOpSeqRef.current = opSeq;
    setListBusy(true);
    setListError(null);
    setListFieldsError(null);
    setListStatus(null);
    setListClearFailed(false);
    try {
      const raw = await chrome.runtime.sendMessage({
        type: 'DETECT_LIST_WITH_TEMPLATE',
        templateId: tpl.id,
        templateRevision: tpl.revision,
        context: token,
        messages: {
          bannerHint: t('list.overlayBannerHint'),
          cancel: t('fields.pickerCancel'),
          sampleBadge: t('list.sampleBadge'),
          ambiguousBadge: t('list.ambiguousBadge'),
        },
      });
      const parsed = ListScopeResponseSchema.safeParse(raw);
      const viewLeftList =
        activeViewRef.current.tab !== 'extract' || activeViewRef.current.mode !== 'list';
      const templateChanged =
        selectedListTemplateRef.current?.id !== tpl.id ||
        selectedListTemplateRef.current?.revision !== tpl.revision;
      if (
        viewLeftList ||
        templateChanged ||
        gen !== sessionGenRef.current ||
        opSeq !== listOpSeqRef.current
      ) {
        if (!parsed.success || (parsed.data.ok && parsed.data.status === 'detected')) {
          chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        }
        return;
      }
      if (!parsed.success) {
        chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        setListError(t('list.errorDetectGeneric'));
        return;
      }
      if (parsed.data.ok && parsed.data.snapshot) {
        if (
          parsed.data.snapshot.templateId !== tpl.id ||
          parsed.data.snapshot.templateRevision !== tpl.revision
        ) {
          chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
          setListError(t('listTemplates.errorTemplateScopeMismatch'));
          return;
        }
        activeListTokenRef.current = token;
        setListScope({
          snapshot: parsed.data.snapshot,
          sourceContext: token,
          isStale: false,
          isConfirmed: false,
          confirmedCount: null,
          confirmedCandidateIds: [],
          partialScopeConfirmed: false,
          staleCandidateIds: [],
        });
        setListRowPreviewState((prev) =>
          prev ? { ...prev, pageChanged: true, staleConfirmed: false } : null,
        );
      } else if (parsed.data.status === 'container-missing') {
        setListError(t('listTemplates.errorContainerMissing'));
      } else if (parsed.data.status === 'container-ambiguous') {
        setListError(t('listTemplates.errorContainerAmbiguous'));
      } else if (parsed.data.status === 'container-structure-mismatch') {
        setListError(t('listTemplates.errorContainerMismatch'));
      } else if (parsed.data.status === 'no-matching-items') {
        setListError(t('listTemplates.errorNoMatchingItems'));
      } else if (parsed.data.status === 'site-mismatch') {
        setListError(t('templates.errorSiteMismatch'));
      } else if (parsed.data.status === 'revision-mismatch') {
        setListError(t('templates.errorRevisionMismatch'));
      } else if (parsed.data.status === 'template-not-found') {
        setListError(t('templates.errorNotFound'));
      } else if (parsed.data.status === 'stale-context') {
        setIsContextStale(true);
        setListError(t('fields.errorStale'));
      } else if (parsed.data.status === 'permission-denied') {
        setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
        setListError(t('context.permissionDenied'));
      } else {
        chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
        setListError(t('list.errorDetectGeneric'));
      }
    } catch {
      chrome.runtime.sendMessage({ type: 'CLEAR_LIST_OVERLAY', context: token }).catch(() => undefined);
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListError(t('list.errorDetectGeneric'));
      }
    } finally {
      if (gen === sessionGenRef.current && opSeq === listOpSeqRef.current) {
        setListBusy(false);
      }
    }
  };

  const handleSaveListTemplate = async () => {
    const scope = listScopeRef.current;
    const fieldsNow = listFieldsRef.current;
    if (
      savingListTemplate ||
      !scope ||
      !scope.isConfirmed ||
      scope.isStale ||
      scope.snapshot.templateId ||
      !context ||
      context.status !== 'ready' ||
      !context.origin ||
      !context.pageUrl ||
      isContextStale ||
      !listTplScopeConfirmed
    ) {
      return;
    }
    const normName = normalizeTemplateName(listTplName);
    if (normName.length < 1 || normName.length > 120) {
      setListTplFeedback({ kind: 'error', message: t('templates.errorInvalidName') });
      return;
    }
    const prefixCheck = normalizePathPrefix(listTplPathPrefix || undefined);
    if (!prefixCheck.ok) {
      setListTplFeedback({ kind: 'error', message: t('templates.errorInvalidScope') });
      return;
    }
    const scopeId = scope.snapshot.scopeSessionId;
    const allReady =
      fieldsNow.length > 0 &&
      fieldsNow.every((f) => {
        const name = normalizeTemplateName(f.name);
        return (
          name.length > 0 &&
          !hasDuplicateFieldName(fieldsNow, name, f.id) &&
          f.selection !== null &&
          f.selection.boundScopeSessionId === scopeId
        );
      });
    if (!allReady) {
      setListTplFeedback({ kind: 'error', message: t('listTemplates.errorNotReady') });
      return;
    }

    setSavingListTemplate(true);
    setListTplFeedback(null);
    try {
      const ruleRes = (await chrome.runtime.sendMessage({
        type: 'BUILD_LIST_CONTAINER_RULE',
        scopeSessionId: scopeId,
        context: scope.sourceContext,
      })) as { ok?: boolean; status?: string; rule?: unknown };
      if (!ruleRes?.ok || !ruleRes.rule) {
        const msg =
          ruleRes?.status === 'fragile-container-unverifiable'
            ? t('listTemplates.errorFragileUnverifiable')
            : ruleRes?.status === 'sample-profile-truncated'
              ? t('listTemplates.errorProfileTruncated')
              : t('listTemplates.errorContainerFailed');
        setListTplFeedback({ kind: 'error', message: msg });
        return;
      }

      const raw = await chrome.runtime.sendMessage({
        type: 'SAVE_LIST_TEMPLATE',
        payload: {
          name: normName,
          siteRule: {
            origin: context.origin,
            ...(prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
          },
          listContainer: ruleRes.rule,
          fields: fieldsNow.map((f) => ({
            id: f.id,
            name: normalizeFieldName(f.name),
            selector: f.selection!.selector,
            strategy: f.selection!.strategy,
            extractionType: f.extractionType,
            dataType: f.dataType,
            ...(f.dataType === 'number' ? { numberLocale: f.numberLocale } : {}),
            warnings: f.selection!.warnings.filter(
              (w): w is 'fragile-selector' => w === 'fragile-selector',
            ),
            positionalChecks: f.selection!.positionalChecks,
          })),
        },
      });
      const parsed = SaveTemplateResponseSchema.safeParse(raw);
      if (!parsed.success) {
        setListTplFeedback({ kind: 'error', message: t('templates.errorGeneric') });
        return;
      }
      if (parsed.data.ok && parsed.data.status === 'saved' && parsed.data.template) {
        setListTplFeedback({
          kind: 'success',
          message: t('listTemplates.savedStatus', { name: parsed.data.template.name }),
        });
        setListTplSaveOpen(false);
        setListTplName('');
        setListTplScopeConfirmed(false);
        void refreshTemplates();
        return;
      }
      if (parsed.data.status === 'name-conflict') {
        setListTplFeedback({ kind: 'error', message: t('templates.errorNameConflict') });
        return;
      }
      setListTplFeedback({ kind: 'error', message: t('templates.errorGeneric') });
    } catch {
      setListTplFeedback({ kind: 'error', message: t('templates.errorGeneric') });
    } finally {
      setSavingListTemplate(false);
    }
  };

  const handleModeSwitch = (nextMode: ExtractMode) => {
    if (nextMode === extractMode || saveLocked || fieldsSaveLocked || listSaveLocked) {
      return;
    }
    if (activeSelectionTokenRef.current) {
      void handleCancelSelection();
    }
    if (extractMode === 'fields') {
      invalidatePendingAdvancedSelectorOps();
    }
    if (extractMode === 'list' && activeListTokenRef.current) {
      void handleClearListOverlay(true);
    }
    setExtractMode(nextMode);
  };

  const handleTabSwitch = (nextTab: PanelTab) => {
    if (nextTab === activeTab) {
      return;
    }
    if (activeTab === 'templates' && editingTemplateDraft && isTemplateDraftDirty(editingTemplateDraft)) {
      setPendingNavTab(nextTab);
      setEditingTemplateDraft((prev) => (prev ? { ...prev, confirmDiscard: true } : null));
      return;
    }
    if (
      activeTab === 'templates' &&
      editingListTemplateDraft &&
      isListTemplateDraftDirty(editingListTemplateDraft)
    ) {
      setPendingNavTab(nextTab);
      setEditingListTemplateDraft((prev) => (prev ? { ...prev, confirmDiscard: true } : null));
      return;
    }
    if (activeSelectionTokenRef.current) {
      void handleCancelSelection();
    }
    if (activeTab === 'extract') {
      invalidatePendingAdvancedSelectorOps();
    }
    if (activeTab === 'extract' && activeListTokenRef.current) {
      void handleClearListOverlay(true);
    }
    if (activeTab === 'templates') {
      invalidatePendingTemplateSelectorTests();
    }
    if (activeTab === 'templates' && listRepairTokenRef.current) {
      void handleClearListRepairScope();
    }
    setActiveTab(nextTab);
    if (nextTab === 'datasets') {
      void refreshDatasets();
    } else if (nextTab === 'templates' && !editingTemplateDraft && !editingListTemplateDraft) {
      void refreshTemplates();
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

  const matchingTemplates: FieldsTemplate[] =
    context?.status === 'ready' && context.pageUrl && !isContextStale
      ? templates.filter(
          (tpl): tpl is FieldsTemplate =>
            tpl.mode === 'fields' && matchesSiteRule(tpl.siteRule, context.pageUrl),
        )
      : [];
  const matchingListTemplates: ListTemplate[] =
    context?.status === 'ready' && context.pageUrl && !isContextStale
      ? templates.filter(
          (tpl): tpl is ListTemplate =>
            tpl.mode === 'list' && matchesSiteRule(tpl.siteRule, context.pageUrl),
        )
      : [];
  const listTemplateOutdatedReason: 'deleted' | 'revised' | null = (() => {
    const prov = listRowPreviewState?.snapshot.template;
    if (!prov) return null;
    const found = templates.find((tpl) => tpl.id === prov.templateId);
    if (!found || found.mode !== 'list') return 'deleted';
    if (found.revision !== prov.templateRevision) return 'revised';
    return null;
  })();
  const defaultSiteRule =
    context?.status === 'ready' && context.pageUrl ? deriveDefaultSiteRule(context.pageUrl) : null;
  const saveLocked = saving || Boolean(preview?.pendingSave);
  const fieldsSaveLocked = savingFields || Boolean(structuredPreview?.pendingSave);
  const listSaveLocked = savingList || Boolean(listRowPreviewState?.pendingSave);
  const textDatasets = datasets.filter((ds): ds is TextDataset => ds.kind === 'text');
  const fieldsDatasets = datasets.filter((ds): ds is FieldsDataset => ds.kind === 'fields');
  const listDatasets = datasets.filter((ds): ds is ListDataset => ds.kind === 'list');
  const canCapture =
    !busy &&
    !loading &&
    !saveLocked &&
    !fieldsSaveLocked &&
    !listSaveLocked &&
    !extractingFields &&
    !isContextStale &&
    context?.status === 'ready';
  const canSave =
    preview !== null &&
    !busy &&
    !loading &&
    !saving &&
    !isCurrentContentAlreadySaved &&
    (Boolean(preview.pendingSave) ||
      (isDedupeReviewReadyToSave(textDedupeReview, textDedupeSnapshotKey) &&
        (!preview.isStale || preview.staleConfirmed)));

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
          className={`dh-tab ${activeTab === 'templates' ? 'dh-tab-active' : ''}`}
          aria-pressed={activeTab === 'templates'}
          onClick={() => handleTabSwitch('templates')}
        >
          {t('nav.templates')}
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

      {listClearFailed && (
        <div className="dh-card" role="alert">
          <p className="dh-alert dh-alert-error">{t('list.clearFailed')}</p>
          <div className="dh-actions">
            <button
              type="button"
              className="dh-btn dh-btn-small"
              disabled={listBusy}
              onClick={() => void handleClearListOverlay()}
            >
              {t('list.clearButton')}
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
            disabled={saveLocked || fieldsSaveLocked}
            onClick={() => handleModeSwitch('text')}
          >
            {t('nav.modeText')}
          </button>
          <button
            type="button"
            className={`dh-mode-btn ${extractMode === 'fields' ? 'dh-mode-btn-active' : ''}`}
            aria-pressed={extractMode === 'fields'}
            disabled={saveLocked || fieldsSaveLocked}
            onClick={() => handleModeSwitch('fields')}
          >
            {t('nav.modeFields')}
          </button>
          <button
            type="button"
            className={`dh-mode-btn ${extractMode === 'list' ? 'dh-mode-btn-active' : ''}`}
            aria-pressed={extractMode === 'list'}
            disabled={saveLocked || fieldsSaveLocked}
            onClick={() => handleModeSwitch('list')}
          >
            {t('nav.modeList')}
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
          <p className="dh-text-muted">{t('context.accessSummary')}</p>
        </section>

        {extractMode === 'fields' && (
          <FieldPickerView
            canInteract={!isContextStale && context?.status === 'ready' && !saveLocked && !fieldsSaveLocked}
            saveLocked={saveLocked}
            currentOrigin={context?.origin ?? null}
            defaultPathPrefix={defaultSiteRule?.pathPrefix ?? ''}
            matchingTemplates={matchingTemplates}
            selectedTemplate={selectedTemplate}
            templateOutdatedReason={templateOutdatedReason}
            templateSaveOpen={templateSaveOpen}
            templateName={templateName}
            templatePathPrefix={templatePathPrefix}
            templateScopeConfirmed={templateScopeConfirmed}
            savingTemplate={savingTemplate}
            templateFeedback={templateFeedback}
            fields={fields}
            fieldsDatasets={fieldsDatasets}
            selectedTarget={selectedFieldsTarget}
            newDatasetName={newFieldsDatasetName}
            savingFields={savingFields}
            saveFeedback={fieldsSaveFeedback}
            pickingFieldId={pickingFieldId}
            resolvingFieldId={resolvingFieldId}
            busy={pickerBusy || busy}
            extracting={extractingFields}
            structuredPreview={structuredPreview}
            errorMessage={pickerError}
            extractError={extractFieldsError}
            statusMessage={pickerStatus}
            onAddField={handleAddField}
            onRenameField={handleRenameField}
            onUpdateFieldType={handleUpdateFieldType}
            onMoveField={handleMoveField}
            onRemoveField={handleRemoveField}
            onStartSelection={(fieldId) => void handleStartSelection(fieldId)}
            onCancelSelection={() => void handleCancelSelection()}
            onValidateSelector={(fieldId) => void handleValidateSelector(fieldId)}
            onApplyAdvancedSelector={(fieldId, selector) =>
              void handleApplyAdvancedSelector(fieldId, selector)
            }
            onExtractFields={() => void handleExtractFields()}
            onSelectTarget={(next) => {
              fieldsDedupeSeqRef.current += 1;
              fieldsReviewedPayloadRef.current = null;
              setFieldsDedupeReview(createIdleDedupeReviewState());
              setSelectedFieldsTarget(next);
              setFieldsSaveFeedback(null);
              setStructuredPreview((prev) => (prev ? { ...prev, staleConfirmed: false } : null));
            }}
            onChangeNewDatasetName={(next) => {
              fieldsDedupeSeqRef.current += 1;
              fieldsReviewedPayloadRef.current = null;
              setFieldsDedupeReview(createIdleDedupeReviewState());
              setNewFieldsDatasetName(next);
              setFieldsSaveFeedback(null);
              setStructuredPreview((prev) => (prev ? { ...prev, staleConfirmed: false } : null));
            }}
            onTogglePartialConfirm={(checked) =>
              setStructuredPreview((prev) => (prev ? { ...prev, partialConfirmed: checked } : null))
            }
            onToggleStaleConfirm={(checked) =>
              setStructuredPreview((prev) => (prev ? { ...prev, staleConfirmed: checked } : null))
            }
            onSaveFields={() => void handleSaveFields()}
            onUseConflictDataset={(datasetId) => {
              setSelectedFieldsTarget(datasetId);
              setFieldsSaveFeedback(null);
              setStructuredPreview((prev) => (prev ? { ...prev, pendingSave: null } : null));
            }}
            onSelectTemplate={(tpl) => {
              if (tpl.mode !== 'fields') return;
              // Keep manual field draft and existing snapshot provenance intact when switching templates.
              setSelectedTemplate(tpl);
              setExtractFieldsError(null);
              setTemplateSaveOpen(false);
            }}
            onClearTemplate={() => {
              setSelectedTemplate(null);
              setExtractFieldsError(null);
            }}
            onToggleTemplateSaveOpen={(open) => {
              setTemplateSaveOpen(open);
              setTemplateFeedback(null);
              if (open) {
                setTemplatePathPrefix(defaultSiteRule?.pathPrefix ?? '');
                setTemplateScopeConfirmed(false);
              }
            }}
            onChangeTemplateName={(name) => {
              setTemplateName(name);
              setTemplateFeedback(null);
            }}
            onChangeTemplatePathPrefix={(prefix) => {
              setTemplatePathPrefix(prefix);
              setTemplateScopeConfirmed(false);
              setTemplateFeedback(null);
            }}
            onToggleTemplateScopeConfirm={(checked) => setTemplateScopeConfirmed(checked)}
            onSaveTemplate={() => void handleSaveTemplate()}
            fieldsDedupeReview={fieldsDedupeReview}
            fieldsDedupeSnapshotKey={fieldsDedupeSnapshotKey}
            onCheckFieldsDuplicates={() => void handleCheckFieldsDuplicates()}
            onSelectFieldsDedupePolicy={(policy) =>
              setFieldsDedupeReview((prev) => ({
                ...prev,
                policy,
                ambiguousAction: null,
              }))
            }
            onSelectFieldsAmbiguousAction={(action) =>
              setFieldsDedupeReview((prev) => ({ ...prev, ambiguousAction: action }))
            }
          />
        )}

        {extractMode === 'list' && (
          <ListScopeView
            canInteract={!isContextStale && context?.status === 'ready' && !saveLocked && !fieldsSaveLocked}
            busy={listBusy || pickerBusy || busy}
            isPickingSample={listPickingSample}
            pickingListFieldId={pickingListFieldId}
            extractingRows={listExtractingRows}
            scope={listScope}
            listFields={listFields}
            rowPreviewState={listRowPreviewState}
            listDatasets={listDatasets}
            selectedListTarget={selectedListTarget}
            newListDatasetName={newListDatasetName}
            savingList={savingList}
            listSaveFeedback={listSaveFeedback}
            matchingListTemplates={matchingListTemplates}
            selectedListTemplate={selectedListTemplate}
            defaultSiteRule={defaultSiteRule}
            listTemplateOutdatedReason={listTemplateOutdatedReason}
            listTplSaveOpen={listTplSaveOpen}
            listTplName={listTplName}
            listTplPathPrefix={listTplPathPrefix}
            listTplScopeConfirmed={listTplScopeConfirmed}
            savingListTemplate={savingListTemplate}
            listTplFeedback={listTplFeedback}
            errorMessage={listError}
            fieldsError={listFieldsError}
            statusMessage={listStatus}
            onPickSample={() => void handleStartListSamplePick()}
            onCancelPick={() => void handleCancelSelection()}
            onStep={(direction) => void handleStepListScope(direction)}
            onToggleCandidate={(candidateId, included) =>
              void handleToggleListCandidate(candidateId, included)
            }
            onTogglePartialConfirm={(checked) =>
              setListScope((prev) =>
                prev ? { ...prev, partialScopeConfirmed: checked } : null,
              )
            }
            onRevalidate={() => void runListRevalidation(false)}
            onConfirmScope={() => void runListRevalidation(true)}
            onClearScope={() => void handleClearListOverlay(false)}
            onAddListField={handleAddListField}
            onRenameListField={handleRenameListField}
            onUpdateListFieldType={handleUpdateListFieldType}
            onMoveListField={handleMoveListField}
            onRemoveListField={handleRemoveListField}
            onPickListField={(fieldId) => void handlePickListField(fieldId)}
            onCancelPickListField={() => void handleCancelSelection()}
            onExtractRows={() => void handleExtractListRows()}
            onSelectListTarget={(val) => {
              listDedupeSeqRef.current += 1;
              listReviewedPayloadRef.current = null;
              setListDedupeReview(createIdleDedupeReviewState());
              setSelectedListTarget(val);
              setListSaveFeedback(null);
            }}
            onChangeNewListDatasetName={(val) => {
              listDedupeSeqRef.current += 1;
              listReviewedPayloadRef.current = null;
              setListDedupeReview(createIdleDedupeReviewState());
              setNewListDatasetName(val);
              setListSaveFeedback(null);
            }}
            onToggleListPartialSaveConfirm={(checked) =>
              setListRowPreviewState((prev) =>
                prev ? { ...prev, partialConfirmed: checked } : null,
              )
            }
            onToggleListStaleSaveConfirm={(checked) =>
              setListRowPreviewState((prev) =>
                prev ? { ...prev, staleConfirmed: checked } : null,
              )
            }
            onSaveListBatch={() => void handleSaveListBatch()}
            onSelectListTemplate={(tpl) => {
              if (activeListTokenRef.current) {
                void handleClearListOverlay(true);
              }
              setSelectedListTemplate(tpl);
              setListError(null);
              setListFieldsError(null);
              setListTplFeedback(null);
            }}
            onClearSelectedListTemplate={() => {
              if (activeListTokenRef.current && listScopeRef.current?.snapshot.templateId) {
                void handleClearListOverlay(true);
              }
              setSelectedListTemplate(null);
              setListError(null);
              setListFieldsError(null);
            }}
            onDetectListWithTemplate={() => void handleDetectListWithTemplate()}
            onOpenSaveListTemplate={() => {
              setListTplSaveOpen(true);
              setListTplFeedback(null);
              setListTplPathPrefix(defaultSiteRule?.pathPrefix ?? '');
              setListTplScopeConfirmed(false);
            }}
            onCloseSaveListTemplate={() => {
              setListTplSaveOpen(false);
              setListTplScopeConfirmed(false);
            }}
            onChangeListTplName={setListTplName}
            onChangeListTplPathPrefix={(val) => {
              setListTplPathPrefix(val);
              setListTplScopeConfirmed(false);
            }}
            onToggleListTplScopeConfirm={setListTplScopeConfirmed}
            onSaveListTemplate={() => void handleSaveListTemplate()}
            listDedupeReview={listDedupeReview}
            listDedupeSnapshotKey={listDedupeSnapshotKey}
            listDedupeKeyFieldIds={effectiveListKeyFieldIds}
            onChangeListDedupeKeyFieldIds={(ids) => {
              listDedupeSeqRef.current += 1;
              listReviewedPayloadRef.current = null;
              setListDedupeReview(createIdleDedupeReviewState());
              setListDedupeKeyFieldIdsByTarget((prev) => ({
                ...prev,
                [selectedListTarget]: ids,
              }));
              setListSaveFeedback(null);
            }}
            onCheckListDuplicates={() => void handleCheckListDuplicates()}
            onSelectListDedupePolicy={(policy) =>
              setListDedupeReview((prev) => ({
                ...prev,
                policy,
                ambiguousAction: null,
              }))
            }
            onSelectListAmbiguousAction={(action) =>
              setListDedupeReview((prev) => ({ ...prev, ambiguousAction: action }))
            }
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
                  textDedupeSeqRef.current += 1;
                  textReviewedPayloadRef.current = null;
                  setTextDedupeReview(createIdleDedupeReviewState());
                  setSelectedTarget(event.target.value);
                  setSaveFeedback(null);
                  setPreview((prev) => (prev ? { ...prev, staleConfirmed: false } : null));
                }}
              >
                <option value={NEW_DATASET_VALUE}>{t('save.newOption')}</option>
                {textDatasets.map((ds) => (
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
                    textDedupeSeqRef.current += 1;
                    textReviewedPayloadRef.current = null;
                    setTextDedupeReview(createIdleDedupeReviewState());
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

            {!preview.pendingSave && !isCurrentContentAlreadySaved && (
              <DedupeReviewPanel
                mode="text"
                textMode={preview.snapshot.mode}
                enableSelectionDedupe={textEnableSelectionDedupe}
                onToggleSelectionDedupe={(enabled) => {
                  textDedupeSeqRef.current += 1;
                  textReviewedPayloadRef.current = null;
                  setTextDedupeReview(createIdleDedupeReviewState());
                  setTextEnableSelectionDedupe(enabled);
                  setSaveFeedback(null);
                }}
                reviewState={textDedupeReview}
                currentSnapshotKey={textDedupeSnapshotKey}
                onCheckDuplicates={() => void handleCheckTextDuplicates()}
                onSelectPolicy={(policy) =>
                  setTextDedupeReview((prev) => ({
                    ...prev,
                    policy,
                    ambiguousAction: null,
                  }))
                }
                onSelectAmbiguousAction={(action) =>
                  setTextDedupeReview((prev) => ({ ...prev, ambiguousAction: action }))
                }
                disabled={saveLocked}
                canCheck={
                  !busy &&
                  !loading &&
                  !saving &&
                  textDedupeSnapshotKey !== null &&
                  (!preview.isStale || preview.staleConfirmed)
                }
                hasPendingSave={Boolean(preview.pendingSave)}
              />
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

      {activeTab === 'templates' && (
        <TemplatesView
          templates={templates}
          loading={templatesLoading}
          busy={templateManageBusy || pickerBusy || busy}
          saveLocked={saveLocked || fieldsSaveLocked || listSaveLocked}
          currentPageUrl={context?.status === 'ready' ? context.pageUrl : null}
          canInteract={
            !isContextStale &&
            context?.status === 'ready' &&
            !saveLocked &&
            !fieldsSaveLocked &&
            !listSaveLocked
          }
          editingDraft={editingTemplateDraft}
          editingListDraft={editingListTemplateDraft}
          listRepairScope={listRepairScope}
          listRepairBusy={listRepairBusy}
          listRepairPickingContainer={listRepairPickingContainer}
          listRepairPickingFieldId={listRepairPickingFieldId}
          listRepairClearFailed={listRepairClearFailed}
          repairingFieldId={repairingFieldId}
          testingTemplateFieldId={testingTemplateFieldId}
          deletingTemplateId={deletingTemplateId}
          feedback={templateManageFeedback}
          onRefresh={handleRefreshTemplatesView}
          onStartEdit={handleStartEditTemplate}
          onDuplicate={(tpl) => void handleDuplicateTemplate(tpl)}
          onRequestDelete={(id) => {
            setTemplateManageFeedback(null);
            setDeletingTemplateId(id);
          }}
          onCancelDelete={() => setDeletingTemplateId(null)}
          onConfirmDelete={(tpl) => void handleConfirmDeleteTemplate(tpl)}
          onUpdateDraftName={(name) => {
            setTemplateManageFeedback(null);
            if (editingListTemplateDraftRef.current) {
              setEditingListTemplateDraft((prev) => (prev ? { ...prev, name, confirmDiscard: false } : null));
              return;
            }
            setEditingTemplateDraft((prev) => (prev ? { ...prev, name, confirmDiscard: false } : null));
          }}
          onUpdateDraftPathPrefix={(pathPrefix) => {
            setTemplateManageFeedback(null);
            if (editingListTemplateDraftRef.current) {
              setEditingListTemplateDraft((prev) =>
                prev ? { ...prev, pathPrefix, pathScopeConfirmed: false, confirmDiscard: false } : null,
              );
              return;
            }
            invalidatePendingTemplateSelectorTests();
            setEditingTemplateDraft((prev) =>
              prev
                ? {
                    ...prev,
                    pathPrefix,
                    selectorValidations: Object.create(null),
                    pathScopeConfirmed: false,
                    confirmDiscard: false,
                  }
                : null,
            );
          }}
          onTogglePathScopeConfirm={(checked) => {
            if (editingListTemplateDraftRef.current) {
              setEditingListTemplateDraft((prev) =>
                prev ? { ...prev, pathScopeConfirmed: checked } : null,
              );
              return;
            }
            setEditingTemplateDraft((prev) => (prev ? { ...prev, pathScopeConfirmed: checked } : null));
          }}
          onAddDraftField={handleAddDraftField}
          onRenameDraftField={handleRenameDraftField}
          onUpdateDraftFieldType={handleUpdateDraftFieldType}
          onMoveDraftField={handleMoveDraftField}
          onRemoveDraftField={handleRemoveDraftField}
          onStartRepairSelector={(fieldId) => void handleStartRepairSelector(fieldId)}
          onCancelRepairSelector={() => void handleCancelSelection()}
          onUpdateDraftFieldSelector={handleUpdateDraftFieldSelector}
          onTestDraftFieldSelector={(fieldId) => void handleTestDraftFieldSelector(fieldId)}
          onSaveDraft={() => void handleSaveTemplateDraft()}
          onRequestCancelEdit={handleRequestCancelEditTemplate}
          onConfirmDiscardEdit={handleConfirmDiscardTemplateEdit}
          onKeepEditing={handleKeepEditingTemplate}
          onStartRepairListContainer={() => void handleStartRepairListContainer()}
          onCancelRepairListContainer={() => void handleCancelSelection()}
          onDetectCurrentListContainer={() => void handleDetectCurrentListContainer()}
          onStepListRepairScope={(direction) => void handleStepListRepairScope(direction)}
          onToggleListRepairPartialConfirm={(checked) =>
            setListRepairScope((prev) =>
              prev ? { ...prev, partialScopeConfirmed: checked } : null,
            )
          }
          onConfirmListRepairContainer={() => void handleConfirmListRepairContainer()}
          onClearListRepairScope={() => void handleClearListRepairScope()}
          onVerifyListDraftFields={() => void revalidateListDraftFields()}
          onStartRepairListField={(fieldId) => void handleStartRepairListField(fieldId)}
          onCancelRepairListField={() => void handleCancelSelection()}
        />
      )}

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
