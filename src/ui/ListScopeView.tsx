import { useTranslation } from 'react-i18next';
import {
  MAX_FIELDS,
  MAX_FIELD_NAME_CHARS,
  hasDuplicateFieldName,
  normalizeFieldName,
  type FieldDataType,
  type FieldExtractionType,
  type NumberLocale,
} from '../core/contracts/fields';
import {
  SELF_RELATIVE_SELECTOR,
  type ExtractedListCell,
  type ListPositionalCheck,
  type ListRelativeSelectorStrategy,
  type ListRowsPreviewSnapshot,
  type ListScopeSnapshot,
} from '../core/contracts/list';
import type { PageContextToken } from '../core/contracts/messages';
import {
  MAX_DATASET_NAME_CHARS,
  areFieldSchemasCompatible,
  type FieldColumn,
  type ListDataset,
  type SaveListBatchInput,
  type SaveListBatchRowInput,
} from '../core/contracts/storage';
import type { DedupeAmbiguousAction, DedupePolicy } from '../core/contracts/dedupe';
import {
  DedupeReviewPanel,
  isDedupeReviewReadyToSave,
  type DedupeReviewState,
} from './DedupeReviewPanel';
import {
  MAX_PATH_PREFIX_CHARS,
  MAX_TEMPLATE_NAME_CHARS,
  normalizePathPrefix,
  type ListTemplate,
  type SiteRule,
} from '../core/contracts/templates';

export const NEW_LIST_DATASET_VALUE = '__new_list__';

export interface ListBatchDraftSummary {
  saveableRows: SaveListBatchRowInput[];
  skippedStatusCount: number;
  skippedEmptyCount: number;
  skippedCount: number;
  isPartial: boolean;
}

/**
 * Splits a reviewed list row preview into saveable rows (preserving original `rowIndex`)
 * and skipped counts without mutating or renumbering the snapshot.
 */
export function computeListBatchDraft(snapshot: ListRowsPreviewSnapshot): ListBatchDraftSummary {
  const saveableRows: SaveListBatchRowInput[] = [];
  let skippedStatusCount = 0;
  let skippedEmptyCount = 0;

  for (const row of snapshot.rows) {
    if (
      row.status === 'removed' ||
      row.status === 'hidden' ||
      row.status === 'moved' ||
      row.status === 'replaced' ||
      row.status === 'unconfirmed'
    ) {
      skippedStatusCount += 1;
      continue;
    }

    const hasValidOk = row.cells.some(
      (cell) =>
        cell.status === 'ok' &&
        cell.value !== null &&
        (typeof cell.value !== 'string' || cell.value.trim().length > 0),
    );
    const hasValidRawNumber = row.cells.some(
      (cell) =>
        cell.status === 'invalid-number' &&
        cell.rawValue !== null &&
        cell.rawValue.trim().length > 0,
    );

    if (!hasValidOk && !hasValidRawNumber) {
      skippedEmptyCount += 1;
      continue;
    }

    saveableRows.push({
      rowIndex: row.index,
      values: row.cells.map((cell) => ({
        fieldId: cell.fieldId,
        value: cell.value,
        status: cell.status,
        rawValue: cell.rawValue,
        warnings: [...cell.warnings],
      })),
      warnings: [],
    });
  }

  const skippedCount = skippedStatusCount + skippedEmptyCount;
  const isPartial =
    snapshot.truncated ||
    skippedCount > 0 ||
    snapshot.missingCellCount > 0 ||
    snapshot.errorCellCount > 0;

  return {
    saveableRows,
    skippedStatusCount,
    skippedEmptyCount,
    skippedCount,
    isPartial,
  };
}

export interface ListRowPreviewState {
  snapshot: ListRowsPreviewSnapshot;
  columns: FieldColumn[];
  pageChanged: boolean;
  fieldsChanged: boolean;
  partialConfirmed: boolean;
  staleConfirmed: boolean;
  pendingSave: SaveListBatchInput | null;
  savedDatasetIds: string[];
}

export interface ListScopeState {
  snapshot: ListScopeSnapshot;
  sourceContext: PageContextToken;
  isStale: boolean;
  isConfirmed: boolean;
  confirmedCount: number | null;
  confirmedCandidateIds: string[];
  partialScopeConfirmed: boolean;
  staleCandidateIds: string[];
}

export interface ListFieldSelection {
  selector: string;
  strategy: ListRelativeSelectorStrategy;
  tagName: string;
  textPreview: string;
  linkUrl: string | null;
  imageUrl: string | null;
  warnings: string[];
  positionalChecks: ListPositionalCheck[];
  boundScopeSessionId: string;
}

export interface ListFieldDraft {
  id: string;
  name: string;
  extractionType: FieldExtractionType;
  dataType: FieldDataType;
  numberLocale: NumberLocale;
  selection: ListFieldSelection | null;
  error: string | null;
}

interface ListScopeViewProps {
  canInteract: boolean;
  busy: boolean;
  isPickingSample: boolean;
  pickingListFieldId: string | null;
  extractingRows: boolean;
  scope: ListScopeState | null;
  listFields: ListFieldDraft[];
  rowPreviewState: ListRowPreviewState | null;
  listDatasets: ListDataset[];
  selectedListTarget: string;
  newListDatasetName: string;
  savingList: boolean;
  listSaveFeedback: { kind: 'success' | 'error'; message: string; existingDatasetId?: string } | null;
  matchingListTemplates: ListTemplate[];
  selectedListTemplate: ListTemplate | null;
  defaultSiteRule: SiteRule | null;
  listTemplateOutdatedReason: 'deleted' | 'revised' | null;
  listTplSaveOpen: boolean;
  listTplName: string;
  listTplPathPrefix: string;
  listTplScopeConfirmed: boolean;
  savingListTemplate: boolean;
  listTplFeedback: { kind: 'success' | 'error'; message: string } | null;
  errorMessage: string | null;
  fieldsError: string | null;
  statusMessage: string | null;
  onPickSample: () => void;
  onCancelPick: () => void;
  onStep: (direction: 'up' | 'down') => void;
  onToggleCandidate: (candidateId: string, included: boolean) => void;
  onTogglePartialConfirm: (checked: boolean) => void;
  onRevalidate: () => void;
  onConfirmScope: () => void;
  onClearScope: () => void;
  onAddListField: () => void;
  onRenameListField: (fieldId: string, name: string) => void;
  onUpdateListFieldType: (
    fieldId: string,
    patch: Partial<Pick<ListFieldDraft, 'extractionType' | 'dataType' | 'numberLocale'>>,
  ) => void;
  onMoveListField: (fieldId: string, direction: 'up' | 'down') => void;
  onRemoveListField: (fieldId: string) => void;
  onPickListField: (fieldId: string) => void;
  onCancelPickListField: () => void;
  onExtractRows: () => void;
  onSelectListTarget: (value: string) => void;
  onChangeNewListDatasetName: (value: string) => void;
  onToggleListPartialSaveConfirm: (checked: boolean) => void;
  onToggleListStaleSaveConfirm: (checked: boolean) => void;
  onSaveListBatch: () => void;
  onSelectListTemplate: (tpl: ListTemplate) => void;
  onClearSelectedListTemplate: () => void;
  onDetectListWithTemplate: () => void;
  onOpenSaveListTemplate: () => void;
  onCloseSaveListTemplate: () => void;
  onChangeListTplName: (name: string) => void;
  onChangeListTplPathPrefix: (prefix: string) => void;
  onToggleListTplScopeConfirm: (checked: boolean) => void;
  onSaveListTemplate: () => void;
  listDedupeReview: DedupeReviewState;
  listDedupeSnapshotKey: string | null;
  listDedupeKeyFieldIds: string[];
  onChangeListDedupeKeyFieldIds: (ids: string[]) => void;
  onCheckListDuplicates: () => void;
  onSelectListDedupePolicy: (policy: DedupePolicy) => void;
  onSelectListAmbiguousAction: (action: DedupeAmbiguousAction) => void;
}

function getListFieldNameIssue(
  fields: ListFieldDraft[],
  field: ListFieldDraft,
): 'empty' | 'duplicate' | null {
  const norm = normalizeFieldName(field.name);
  if (!norm) return 'empty';
  if (hasDuplicateFieldName(fields, norm, field.id)) return 'duplicate';
  return null;
}

export function ListScopeView({
  canInteract,
  busy,
  isPickingSample,
  pickingListFieldId,
  extractingRows,
  scope,
  listFields,
  rowPreviewState,
  listDatasets,
  selectedListTarget,
  newListDatasetName,
  savingList,
  listSaveFeedback,
  matchingListTemplates,
  selectedListTemplate,
  defaultSiteRule,
  listTemplateOutdatedReason,
  listTplSaveOpen,
  listTplName,
  listTplPathPrefix,
  listTplScopeConfirmed,
  savingListTemplate,
  listTplFeedback,
  errorMessage,
  fieldsError,
  statusMessage,
  onPickSample,
  onCancelPick,
  onStep,
  onToggleCandidate,
  onTogglePartialConfirm,
  onRevalidate,
  onConfirmScope,
  onClearScope,
  onAddListField,
  onRenameListField,
  onUpdateListFieldType,
  onMoveListField,
  onRemoveListField,
  onPickListField,
  onCancelPickListField,
  onExtractRows,
  onSelectListTarget,
  onChangeNewListDatasetName,
  onToggleListPartialSaveConfirm,
  onToggleListStaleSaveConfirm,
  onSaveListBatch,
  onSelectListTemplate,
  onClearSelectedListTemplate,
  onDetectListWithTemplate,
  onOpenSaveListTemplate,
  onCloseSaveListTemplate,
  onChangeListTplName,
  onChangeListTplPathPrefix,
  onToggleListTplScopeConfirm,
  onSaveListTemplate,
  listDedupeReview,
  listDedupeSnapshotKey,
  listDedupeKeyFieldIds,
  onChangeListDedupeKeyFieldIds,
  onCheckListDuplicates,
  onSelectListDedupePolicy,
  onSelectListAmbiguousAction,
}: ListScopeViewProps) {
  const { t } = useTranslation();

  const rowPreview = rowPreviewState?.snapshot ?? null;
  const hasPendingSave = Boolean(rowPreviewState?.pendingSave);
  const saveLocked = savingList || hasPendingSave;
  const batchSummary = rowPreview ? computeListBatchDraft(rowPreview) : null;
  const selectedExistingDataset =
    selectedListTarget !== NEW_LIST_DATASET_VALUE
      ? listDatasets.find((ds) => ds.id === selectedListTarget) ?? null
      : null;
  const targetSchemaCompatible =
    !selectedExistingDataset ||
    !rowPreviewState ||
    areFieldSchemasCompatible(selectedExistingDataset.columns, rowPreviewState.columns);
  const isAlreadySaved = Boolean(
    rowPreviewState &&
      !hasPendingSave &&
      selectedListTarget !== NEW_LIST_DATASET_VALUE &&
      rowPreviewState.savedDatasetIds.includes(selectedListTarget),
  );
  const canCheckListDuplicates =
    Boolean(rowPreviewState) &&
    Boolean(batchSummary) &&
    !savingList &&
    !hasPendingSave &&
    !extractingRows &&
    !rowPreviewState!.fieldsChanged &&
    listTemplateOutdatedReason === null &&
    batchSummary!.saveableRows.length > 0 &&
    (selectedListTarget === NEW_LIST_DATASET_VALUE
      ? newListDatasetName.trim().length > 0 &&
        newListDatasetName.trim().length <= MAX_DATASET_NAME_CHARS
      : Boolean(selectedExistingDataset) && targetSchemaCompatible) &&
    !isAlreadySaved;
  const listDedupeReady = isDedupeReviewReadyToSave(
    listDedupeReview,
    listDedupeSnapshotKey,
  );
  const canSaveBatch =
    Boolean(rowPreviewState) &&
    Boolean(batchSummary) &&
    !savingList &&
    (hasPendingSave ||
      (!extractingRows &&
        !rowPreviewState!.fieldsChanged &&
        listTemplateOutdatedReason === null &&
        batchSummary!.saveableRows.length > 0 &&
        listDedupeReady &&
        (!batchSummary!.isPartial || rowPreviewState!.partialConfirmed) &&
        (!rowPreviewState!.pageChanged || rowPreviewState!.staleConfirmed) &&
        (selectedListTarget === NEW_LIST_DATASET_VALUE
          ? newListDatasetName.trim().length > 0 &&
            newListDatasetName.trim().length <= MAX_DATASET_NAME_CHARS
          : Boolean(selectedExistingDataset) && targetSchemaCompatible) &&
        !isAlreadySaved));

  const snapshot = scope?.snapshot ?? null;
  const hasStaleCandidates = Boolean(scope && scope.staleCandidateIds.length > 0);
  const scopeIsManual = Boolean(snapshot && !snapshot.templateId);
  const scopeMatchesSelectedTemplate = Boolean(
    selectedListTemplate &&
      snapshot &&
      snapshot.templateId === selectedListTemplate.id &&
      snapshot.templateRevision === selectedListTemplate.revision,
  );
  const scopeReadyForFields = Boolean(
    scope && scope.isConfirmed && !scope.isStale && canInteract && scopeIsManual && !selectedListTemplate,
  );
  const isPickingField = pickingListFieldId !== null;
  const isPickingAny = isPickingSample || isPickingField;

  const sampleCandidateExcluded = Boolean(
    snapshot &&
      !snapshot.templateId &&
      snapshot.sampleCandidateId &&
      !snapshot.candidates.some(
        (c) => c.candidateId === snapshot.sampleCandidateId && c.included,
      ),
  );
  const canConfirm =
    Boolean(scope) &&
    Boolean(snapshot) &&
    !scope!.isConfirmed &&
    !scope!.isStale &&
    !hasStaleCandidates &&
    !busy &&
    !saveLocked &&
    !isPickingAny &&
    canInteract &&
    snapshot!.includedCount > 0 &&
    !sampleCandidateExcluded &&
    (!snapshot!.truncated || scope!.partialScopeConfirmed);

  const hasNameIssues = listFields.some((f) => getListFieldNameIssue(listFields, f) !== null);
  const hasUnselectedOrStaleFields = listFields.some(
    (f) => !f.selection || f.selection.boundScopeSessionId !== snapshot?.scopeSessionId,
  );
  const canExtractRows = selectedListTemplate
    ? Boolean(
        canInteract &&
          scope &&
          scope.isConfirmed &&
          !scope.isStale &&
          scopeMatchesSelectedTemplate &&
          !busy &&
          !extractingRows &&
          !saveLocked &&
          !isPickingAny,
      )
    : scopeReadyForFields &&
      !busy &&
      !extractingRows &&
      !saveLocked &&
      !isPickingAny &&
      listFields.length > 0 &&
      !hasNameIssues &&
      !hasUnselectedOrStaleFields;
  const canSaveAsListTemplate =
    scopeReadyForFields &&
    Boolean(defaultSiteRule) &&
    !busy &&
    !extractingRows &&
    !saveLocked &&
    !isPickingAny &&
    listFields.length > 0 &&
    !hasNameIssues &&
    !hasUnselectedOrStaleFields;
  const tplPrefixCheck = normalizePathPrefix(listTplPathPrefix || undefined);
  const tplScopeLabel = defaultSiteRule
    ? `${defaultSiteRule.origin}${tplPrefixCheck.ok && tplPrefixCheck.value ? tplPrefixCheck.value : ''}`
    : '';

  const warningText = (code: string): string => {
    if (code === 'fragile-selector') return t('fields.warningFragile');
    if (code === 'positional-structure-mismatch') return t('list.warningPositionalMismatch');
    if (code === 'missing-match') return t('fields.warningMissingMatch');
    if (code === 'missing-value') return t('fields.warningMissingValue');
    if (code === 'multiple-matches') return t('fields.warningMultipleMatches');
    if (code === 'invalid-number') return t('fields.warningInvalidNumber');
    if (code === 'number-precision-loss') return t('fields.warningNumberPrecision');
    if (code === 'invalid-url') return t('fields.warningInvalidUrl');
    if (code === 'unsafe-link-skipped') return t('fields.warningUnsafeLink');
    if (code === 'unsafe-image-skipped') return t('fields.warningUnsafeImage');
    if (code === 'multiple-links-skipped') return t('fields.warningMultipleLinks');
    if (code === 'multiple-images-skipped') return t('fields.warningMultipleImages');
    if (code === 'excluded-target') return t('fields.warningExcludedTarget');
    if (code === 'value-too-large') return t('fields.warningValueTooLarge');
    if (code === 'total-size-limit-exceeded') return t('fields.warningTotalLimit');
    if (code === 'unsafe-relative-selector') return t('list.errorUnsafeSelector');
    if (code === 'row-removed') return t('list.issueRemoved');
    if (code === 'row-hidden') return t('list.issueHidden');
    if (code === 'row-moved') return t('list.issueMoved');
    if (code === 'row-replaced') return t('list.issueReplaced');
    if (code === 'row-unconfirmed') return t('list.issueUnconfirmed');
    return code;
  };

  const renderCellContent = (cell: ExtractedListCell) => {
    if (cell.status === 'ok') {
      return <span>{String(cell.value)}</span>;
    }
    return (
      <div className="dh-list-cell-issue">
        <span className="dh-null-value">null</span>
        <span className="dh-status dh-status-warning">{t(`list.cellStatus.${cell.status}`)}</span>
        {cell.rawValue !== null && (
          <span className="dh-list-item-meta">
            {t('fields.rawValueLabel')}: {cell.rawValue}
          </span>
        )}
        {cell.warnings.map((w) => (
          <span key={w} className="dh-list-item-meta">
            {warningText(w)}
          </span>
        ))}
      </div>
    );
  };

  return (
    <>
      <section className="dh-card" aria-labelledby="dh-list-heading">
        <div className="dh-card-header">
          <h2 id="dh-list-heading" className="dh-card-title">
            {t('list.heading')}
          </h2>
          {scope?.isConfirmed && scope.confirmedCount !== null && (
            <span className="dh-status dh-status-ready">
              {t('list.confirmedBadge', { count: scope.confirmedCount })}
            </span>
          )}
        </div>
        <p className="dh-text-muted">{t('list.description')}</p>
        <p className="dh-text-muted">{t('fields.pickerKeyboardNote')}</p>

        <div className="dh-actions">
          {isPickingSample ? (
            <button type="button" className="dh-btn" disabled={busy} onClick={onCancelPick}>
              {t('fields.cancelButton')}
            </button>
          ) : (
            <button
              type="button"
              className="dh-btn dh-btn-primary"
              disabled={!canInteract || busy || saveLocked || isPickingField || extractingRows}
              onClick={onPickSample}
            >
              {scope ? t('list.reselectButton') : t('list.pickSampleButton')}
            </button>
          )}
          {scope && (
            <button
              type="button"
              className="dh-btn"
              disabled={busy || saveLocked || isPickingAny || extractingRows}
              onClick={onClearScope}
            >
              {t('list.clearButton')}
            </button>
          )}
        </div>

        {isPickingSample && (
          <p className="dh-alert dh-alert-warning" role="status">
            {t('list.pickingHint')}
          </p>
        )}

        {statusMessage && (
          <p className="dh-text-muted" role="status">
            {statusMessage}
          </p>
        )}

        {errorMessage && (
          <p className="dh-alert dh-alert-error" role="alert">
            {errorMessage}
          </p>
        )}
      </section>

      {!selectedListTemplate && matchingListTemplates.length > 0 && (
        <section className="dh-card" aria-labelledby="dh-list-tpl-match-heading">
          <h2 id="dh-list-tpl-match-heading" className="dh-card-title">
            {t('listTemplates.matchingHeading')}
          </h2>
          <p className="dh-text-muted">{t('listTemplates.matchingHint')}</p>
          <ul className="dh-list">
            {matchingListTemplates.map((tpl) => (
              <li key={tpl.id} className="dh-result-row">
                <div className="dh-card-header">
                  <div className="dh-badge-group">
                    <span className="dh-list-item-title">{tpl.name}</span>
                    <span className="dh-status dh-status-neutral">
                      {t('templates.revisionLabel', { rev: tpl.revision })}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="dh-btn dh-btn-small"
                    disabled={busy || saveLocked || extractingRows || isPickingAny}
                    onClick={() => onSelectListTemplate(tpl)}
                  >
                    {t('templates.selectButton')}
                  </button>
                </div>
                <span className="dh-list-item-meta">
                  {tpl.siteRule.origin}
                  {tpl.siteRule.pathPrefix ?? ''} ·{' '}
                  {tpl.fields.length === 1
                    ? t('templates.fieldCountOne')
                    : t('templates.fieldCount', { count: tpl.fields.length })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {selectedListTemplate && (
        <section className="dh-card" aria-labelledby="dh-list-tpl-selected-heading">
          <div className="dh-card-header">
            <div className="dh-badge-group">
              <h2 id="dh-list-tpl-selected-heading" className="dh-card-title">
                {t('listTemplates.selectedHeading')}
              </h2>
              <span className="dh-status dh-status-neutral">
                {t('templates.revisionLabel', { rev: selectedListTemplate.revision })}
              </span>
            </div>
            <button
              type="button"
              className="dh-btn dh-btn-small"
              disabled={busy || saveLocked || extractingRows}
              onClick={onClearSelectedListTemplate}
            >
              {t('listTemplates.backToManual')}
            </button>
          </div>
          <dl className="dh-meta">
            <dt>{t('templates.nameLabel')}</dt>
            <dd className="dh-meta-plain">{selectedListTemplate.name}</dd>
            <dt>{t('templates.scopeLabel')}</dt>
            <dd className="dh-meta-plain">
              {selectedListTemplate.siteRule.origin}
              {selectedListTemplate.siteRule.pathPrefix ?? ''}
            </dd>
            <dt>{t('listTemplates.containerLabel')}</dt>
            <dd className="dh-code-block">{selectedListTemplate.listContainer.selector}</dd>
          </dl>
          <ul className="dh-field-list">
            {selectedListTemplate.fields.map((f) => (
              <li key={f.id} className="dh-result-row">
                <div className="dh-card-header">
                  <strong className="dh-list-item-title">{f.name}</strong>
                  <span className="dh-status dh-status-neutral">{f.dataType}</span>
                </div>
                <span className="dh-code-block">{f.selector}</span>
              </li>
            ))}
          </ul>
          <div className="dh-actions">
            <button
              type="button"
              className="dh-btn dh-btn-primary"
              disabled={!canInteract || busy || saveLocked || extractingRows || isPickingAny}
              onClick={onDetectListWithTemplate}
            >
              {t('listTemplates.detectButton')}
            </button>
            <button
              type="button"
              className="dh-btn"
              disabled={!canExtractRows}
              onClick={onExtractRows}
            >
              {extractingRows ? t('fields.extracting') : t('list.extractRowsButton')}
            </button>
          </div>
          {fieldsError && (
            <p className="dh-alert dh-alert-error" role="alert">
              {fieldsError}
            </p>
          )}
        </section>
      )}

      {scope && snapshot && (
        <section className="dh-card" aria-labelledby="dh-list-scope-heading">
          <div className="dh-card-header">
            <h2 id="dh-list-scope-heading" className="dh-card-title">
              {t('list.scopeHeading')}
            </h2>
            {scope.isStale && (
              <span className="dh-status dh-status-warning">{t('fields.staleBadge')}</span>
            )}
          </div>

          {scope.isStale && (
            <p className="dh-alert dh-alert-warning" role="alert">
              {t('list.staleScopeWarning')}
            </p>
          )}

          {hasStaleCandidates && (
            <p className="dh-alert dh-alert-error" role="alert">
              {t('list.staleCandidatesWarning', { count: scope.staleCandidateIds.length })}
            </p>
          )}

          {snapshot.warnings.includes('identity-fingerprint-incomplete') && (
            <p className="dh-alert dh-alert-warning" role="alert">
              {t('list.warningFingerprintIncomplete')}
            </p>
          )}

          {!scope.isConfirmed && sampleCandidateExcluded && (
            <p className="dh-alert dh-alert-warning" role="alert">
              {t('list.sampleExcludedWarning')}
            </p>
          )}

          <dl className="dh-meta">
            <dt>{t('list.parentLabel')}</dt>
            <dd className="dh-code-block">{snapshot.parentSelector}</dd>
            <dt>{t('list.itemTagLabel')}</dt>
            <dd className="dh-meta-plain">&lt;{snapshot.itemTag}&gt;</dd>
          </dl>

          <div className="dh-list-counts" role="status">
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">
                {snapshot.truncated ? `${snapshot.candidateCount}+` : snapshot.candidateCount}
              </span>
              <span className="dh-list-count-label">{t('list.candidateCountLabel')}</span>
            </div>
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{snapshot.includedCount}</span>
              <span className="dh-list-count-label">{t('list.includedCountLabel')}</span>
            </div>
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{snapshot.ambiguousCount}</span>
              <span className="dh-list-count-label">{t('list.ambiguousCountLabel')}</span>
            </div>
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{snapshot.hiddenSkippedCount}</span>
              <span className="dh-list-count-label">{t('list.hiddenSkippedLabel')}</span>
            </div>
          </div>

          {scope.isConfirmed && scope.confirmedCount !== null && (
            <p className="dh-alert dh-alert-success" role="status">
              {scope.confirmedCount === 1
                ? t('list.confirmedSummaryOne')
                : t('list.confirmedSummary', { count: scope.confirmedCount })}
            </p>
          )}

          {snapshot.truncated && (
            <p className="dh-alert dh-alert-warning" role="alert">
              {snapshot.scanLimitReason === 'siblings'
                ? t('list.limitSiblingsWarning', {
                    maxSiblings: snapshot.maxSiblingsScanned,
                    count: snapshot.candidateCount,
                  })
                : t('list.limitCandidatesWarning', {
                    maxCandidates: snapshot.maxCandidates,
                  })}
            </p>
          )}

          {snapshot.ambiguousCount > 0 && !scope.isConfirmed && (
            <p className="dh-text-muted">{t('list.ambiguousDefaultHint')}</p>
          )}

          {!scope.isConfirmed && (
            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={!canInteract || busy || scope.isStale || !snapshot.canStepUp}
                onClick={() => onStep('up')}
              >
                {t('list.stepUpButton')}
              </button>
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={!canInteract || busy || scope.isStale || !snapshot.canStepDown}
                onClick={() => onStep('down')}
              >
                {t('list.stepDownButton')}
              </button>
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={!canInteract || busy || scope.isStale}
                onClick={onRevalidate}
              >
                {t('list.revalidateButton')}
              </button>
            </div>
          )}

          {!scope.isConfirmed && snapshot.truncated && !scope.isStale && (
            <label className="dh-checkbox-row">
              <input
                type="checkbox"
                checked={scope.partialScopeConfirmed}
                disabled={busy}
                onChange={(event) => onTogglePartialConfirm(event.target.checked)}
              />
              <span>{t('list.partialScopeConfirm')}</span>
            </label>
          )}

          {!scope.isConfirmed && (
            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-primary"
                disabled={!canConfirm}
                onClick={onConfirmScope}
              >
                {t('list.confirmButton', { count: snapshot.includedCount })}
              </button>
            </div>
          )}

          {!scope.isConfirmed && (
            <ul className="dh-list dh-list-candidates" aria-label={t('list.candidatesAria')}>
              {snapshot.candidates.map((candidate) => {
                const isSample = candidate.candidateId === snapshot.sampleCandidateId;
                const isIssue = Boolean(candidate.issue);
                return (
                  <li
                    key={candidate.candidateId}
                    className={`dh-result-row ${candidate.included ? '' : 'dh-list-candidate-excluded'}`}
                    data-candidate-id={candidate.candidateId}
                  >
                    <label className="dh-checkbox-row dh-list-candidate-row">
                      <input
                        type="checkbox"
                        checked={candidate.included}
                        disabled={busy || scope.isStale || isIssue}
                        onChange={(event) =>
                          onToggleCandidate(candidate.candidateId, event.target.checked)
                        }
                      />
                      <span className="dh-list-candidate-body">
                        <span className="dh-badge-group">
                          <strong>#{candidate.index + 1}</strong>
                          <span className="dh-meta-plain">&lt;{candidate.tagName}&gt;</span>
                          {isSample && (
                            <span className="dh-status dh-status-neutral">{t('list.sampleBadge')}</span>
                          )}
                          {candidate.matchStatus === 'ambiguous' && (
                            <span className="dh-status dh-status-warning">
                              {t('list.ambiguousBadge')}
                            </span>
                          )}
                          {candidate.issue && (
                            <span className="dh-status dh-status-error">
                              {candidate.issue === 'removed'
                                ? t('list.issueRemoved')
                                : candidate.issue === 'hidden'
                                  ? t('list.issueHidden')
                                  : candidate.issue === 'replaced'
                                    ? t('list.issueReplaced')
                                    : t('list.issueMoved')}
                            </span>
                          )}
                        </span>
                        <span className="dh-list-item-meta">
                          {candidate.textPreview || t('list.emptyPreview')}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {!selectedListTemplate && (scopeReadyForFields || listFields.length > 0) && (
        <section className="dh-card" aria-labelledby="dh-list-fields-heading">
          <div className="dh-card-header">
            <h2 id="dh-list-fields-heading" className="dh-card-title">
              {t('list.fieldsHeading')}
            </h2>
            <span className="dh-text-muted">
              {t('fields.countLabel', { count: listFields.length, max: MAX_FIELDS })}
            </span>
          </div>
          <p className="dh-text-muted">{t('list.fieldsDescription')}</p>

          {!scopeReadyForFields && (
            <p className="dh-alert dh-alert-warning" role="status">
              {t('list.fieldsKeptAfterScopeEnd')}
            </p>
          )}

          <div className="dh-actions">
            <button
              type="button"
              className="dh-btn"
              disabled={
                listFields.length >= MAX_FIELDS || busy || saveLocked || isPickingAny || extractingRows
              }
              onClick={onAddListField}
            >
              {t('fields.addButton')}
            </button>
            <button
              type="button"
              className="dh-btn dh-btn-primary"
              disabled={!canExtractRows}
              onClick={onExtractRows}
            >
              {extractingRows ? t('fields.extracting') : t('list.extractRowsButton')}
            </button>
          </div>

          {hasNameIssues && listFields.length > 0 && (
            <p className="dh-alert dh-alert-error" role="alert">
              {t('fields.fixNamesHint')}
            </p>
          )}

          {scopeReadyForFields && !hasNameIssues && hasUnselectedOrStaleFields && listFields.length > 0 && (
            <p className="dh-alert dh-alert-warning" role="status">
              {t('list.selectFieldsInSampleHint')}
            </p>
          )}

          {fieldsError && (
            <p className="dh-alert dh-alert-error" role="alert">
              {fieldsError}
            </p>
          )}

          {listFields.length === 0 && (
            <p className="dh-text-muted">{t('list.emptyFields')}</p>
          )}

          {listFields.length > 0 && (
            <ul className="dh-field-list">
              {listFields.map((field, index) => {
                const nameIssue = getListFieldNameIssue(listFields, field);
                const isThisPicking = pickingListFieldId === field.id;
                const sel = field.selection;
                const selStale = Boolean(
                  sel && sel.boundScopeSessionId !== snapshot?.scopeSessionId,
                );
                return (
                  <li key={field.id} className="dh-field-card" data-list-field-id={field.id}>
                    <div className="dh-field-card-top">
                      <label className="dh-field dh-field-name-input">
                        <span className="dh-sr-only">{t('fields.nameLabel')}</span>
                        <input
                          type="text"
                          className="dh-input"
                          maxLength={MAX_FIELD_NAME_CHARS}
                          placeholder={t('fields.namePlaceholder')}
                          aria-label={t('fields.nameLabel')}
                          aria-invalid={nameIssue !== null}
                          value={field.name}
                          disabled={busy || saveLocked || extractingRows}
                          onChange={(event) => onRenameListField(field.id, event.target.value)}
                        />
                      </label>
                      <div className="dh-field-order-controls">
                        <button
                          type="button"
                          className="dh-btn dh-btn-small"
                          title={t('fields.moveUp')}
                          disabled={index === 0 || busy || saveLocked || isPickingAny || extractingRows}
                          onClick={() => onMoveListField(field.id, 'up')}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="dh-btn dh-btn-small"
                          title={t('fields.moveDown')}
                          disabled={index === listFields.length - 1 || busy || saveLocked || isPickingAny || extractingRows}
                          onClick={() => onMoveListField(field.id, 'down')}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="dh-btn dh-btn-small"
                          title={t('fields.removeButton')}
                          disabled={busy || saveLocked || extractingRows}
                          onClick={() => onRemoveListField(field.id)}
                        >
                          {t('fields.removeButton')}
                        </button>
                      </div>
                    </div>

                    {nameIssue === 'empty' && (
                      <p className="dh-field-inline-error" role="alert">
                        {t('fields.errorEmptyName')}
                      </p>
                    )}
                    {nameIssue === 'duplicate' && (
                      <p className="dh-field-inline-error" role="alert">
                        {t('fields.errorDuplicateName')}
                      </p>
                    )}

                    <div className="dh-field-type-grid">
                      <label className="dh-field">
                        <span>{t('fields.extractionTypeLabel')}</span>
                        <select
                          className="dh-select"
                          value={field.extractionType}
                          disabled={busy || saveLocked || extractingRows}
                          onChange={(event) =>
                            onUpdateListFieldType(field.id, {
                              extractionType: event.target.value as FieldExtractionType,
                            })
                          }
                        >
                          <option value="visible-text">{t('fields.extVisibleText')}</option>
                          <option value="link-url">{t('fields.extLinkUrl')}</option>
                          <option value="image-url">{t('fields.extImageUrl')}</option>
                        </select>
                      </label>
                      <label className="dh-field">
                        <span>{t('fields.dataTypeLabel')}</span>
                        <select
                          className="dh-select"
                          value={field.dataType}
                          disabled={busy || saveLocked || extractingRows}
                          onChange={(event) =>
                            onUpdateListFieldType(field.id, {
                              dataType: event.target.value as FieldDataType,
                            })
                          }
                        >
                          <option value="text">{t('fields.typeText')}</option>
                          <option value="number">{t('fields.typeNumber')}</option>
                          <option value="url">{t('fields.typeUrl')}</option>
                        </select>
                      </label>
                    </div>

                    {field.dataType === 'number' && (
                      <label className="dh-field">
                        <span>{t('fields.numberLocaleLabel')}</span>
                        <select
                          className="dh-select"
                          value={field.numberLocale}
                          disabled={busy || saveLocked || extractingRows}
                          onChange={(event) =>
                            onUpdateListFieldType(field.id, {
                              numberLocale: event.target.value as NumberLocale,
                            })
                          }
                        >
                          <option value="en">{t('fields.numberLocaleEn')}</option>
                          <option value="tr">{t('fields.numberLocaleTr')}</option>
                        </select>
                      </label>
                    )}

                    <div className="dh-field-match-row">
                      {!sel ? (
                        <span className="dh-status dh-status-neutral">{t('fields.notSelected')}</span>
                      ) : selStale ? (
                        <span className="dh-status dh-status-warning">{t('fields.staleBadge')}</span>
                      ) : (
                        <span className="dh-status dh-status-ready">{t('fields.matchUnique')}</span>
                      )}
                      {sel?.strategy === 'self' && (
                        <span className="dh-status dh-status-neutral">{t('list.selfBadge')}</span>
                      )}
                      {sel?.warnings.includes('fragile-selector') && (
                        <span className="dh-status dh-status-warning">{t('fields.fragileBadge')}</span>
                      )}
                    </div>

                    {sel && (
                      <dl className="dh-meta">
                        <dt>{t('fields.selectorLabel')}</dt>
                        <dd className="dh-code-block">
                          {sel.selector === SELF_RELATIVE_SELECTOR
                            ? t('list.selfSelectorLabel')
                            : sel.selector}
                        </dd>
                        <dt>{t('fields.shortPreviewLabel')}</dt>
                        <dd className="dh-meta-plain">
                          {field.extractionType === 'link-url'
                            ? sel.linkUrl || '—'
                            : field.extractionType === 'image-url'
                              ? sel.imageUrl || '—'
                              : sel.textPreview || '—'}
                        </dd>
                      </dl>
                    )}

                    {field.error && (
                      <p className="dh-alert dh-alert-error" role="alert">
                        {field.error}
                      </p>
                    )}

                    <div className="dh-actions">
                      {isThisPicking ? (
                        <button
                          type="button"
                          className="dh-btn dh-btn-small"
                          disabled={busy}
                          onClick={onCancelPickListField}
                        >
                          {t('fields.cancelButton')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="dh-btn dh-btn-small"
                          disabled={!scopeReadyForFields || busy || saveLocked || isPickingAny || extractingRows}
                          onClick={() => onPickListField(field.id)}
                        >
                          {sel ? t('fields.reselectButton') : t('fields.pickButton')}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {!selectedListTemplate && (
            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={!canSaveAsListTemplate || savingListTemplate}
                onClick={onOpenSaveListTemplate}
              >
                {t('listTemplates.saveOpenButton')}
              </button>
            </div>
          )}

          {listTplFeedback && (
            <p
              className={`dh-alert ${
                listTplFeedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'
              }`}
              role={listTplFeedback.kind === 'error' ? 'alert' : 'status'}
            >
              {listTplFeedback.message}
            </p>
          )}

          {listTplSaveOpen && !selectedListTemplate && (
            <div className="dh-field-card">
              <div className="dh-card-header">
                <strong className="dh-list-item-title">{t('listTemplates.saveHeading')}</strong>
                <button
                  type="button"
                  className="dh-btn dh-btn-small"
                  disabled={savingListTemplate}
                  onClick={onCloseSaveListTemplate}
                >
                  {t('templates.saveCancelButton')}
                </button>
              </div>
              <label className="dh-field">
                <span>{t('templates.nameLabel')}</span>
                <input
                  type="text"
                  className="dh-input"
                  maxLength={MAX_TEMPLATE_NAME_CHARS}
                  placeholder={t('templates.namePlaceholder')}
                  value={listTplName}
                  disabled={savingListTemplate}
                  onChange={(event) => onChangeListTplName(event.target.value)}
                />
              </label>
              {defaultSiteRule && (
                <dl className="dh-meta">
                  <dt>{t('templates.originLabel')}</dt>
                  <dd>{defaultSiteRule.origin}</dd>
                </dl>
              )}
              <label className="dh-field">
                <span>{t('templates.pathPrefixLabel')}</span>
                <input
                  type="text"
                  className="dh-input"
                  maxLength={MAX_PATH_PREFIX_CHARS}
                  placeholder={t('templates.pathPrefixPlaceholder')}
                  value={listTplPathPrefix}
                  disabled={savingListTemplate}
                  onChange={(event) => onChangeListTplPathPrefix(event.target.value)}
                />
              </label>
              {!tplPrefixCheck.ok && (
                <p className="dh-alert dh-alert-error" role="alert">
                  {t('templates.errorInvalidScope')}
                </p>
              )}
              <label className="dh-checkbox-row">
                <input
                  type="checkbox"
                  checked={listTplScopeConfirmed}
                  disabled={savingListTemplate || !tplPrefixCheck.ok}
                  onChange={(event) => onToggleListTplScopeConfirm(event.target.checked)}
                />
                <span>{t('listTemplates.scopeConfirm', { scope: tplScopeLabel })}</span>
              </label>
              <button
                type="button"
                className="dh-btn dh-btn-primary dh-btn-small"
                disabled={
                  savingListTemplate ||
                  !canSaveAsListTemplate ||
                  !tplPrefixCheck.ok ||
                  listTplName.trim().length === 0 ||
                  !listTplScopeConfirmed
                }
                onClick={onSaveListTemplate}
              >
                {savingListTemplate
                  ? t('templates.saving')
                  : t('listTemplates.saveConfirmButton')}
              </button>
            </div>
          )}
        </section>
      )}

      {rowPreview && rowPreviewState && batchSummary && (
        <section className="dh-card" aria-labelledby="dh-list-preview-heading">
          <div className="dh-card-header">
            <h2 id="dh-list-preview-heading" className="dh-card-title">
              {t('list.rowPreviewHeading')}
            </h2>
            <span className="dh-text-muted">
              {t('capture.charsLabel', {
                count: rowPreview.totalChars,
                max: rowPreview.maxTotalChars,
              })}
            </span>
          </div>

          {rowPreviewState.fieldsChanged && (
            <p className="dh-alert dh-alert-warning" role="status">
              {t('listSave.fieldsChangedBlocked')}
            </p>
          )}

          {listTemplateOutdatedReason && !hasPendingSave && (
            <p className="dh-alert dh-alert-error" role="alert">
              {listTemplateOutdatedReason === 'deleted'
                ? t('listTemplates.errorOutdatedDeleted')
                : t('listTemplates.errorOutdatedRevised')}
            </p>
          )}

          {rowPreviewState.pageChanged && (
            <p className="dh-alert dh-alert-warning" role="status">
              {t('listSave.scopeExpiredPreserved')}
            </p>
          )}

          {rowPreview.truncated && (
            <p className="dh-alert dh-alert-error" role="alert">
              {t('list.rowPreviewLimitWarning')}
            </p>
          )}

          <div className="dh-list-counts" role="status">
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{snapshot?.candidateCount ?? rowPreview.confirmedCount}</span>
              <span className="dh-list-count-label">{t('list.candidateCountLabel')}</span>
            </div>
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{rowPreview.confirmedCount}</span>
              <span className="dh-list-count-label">{t('list.confirmedCountLabel')}</span>
            </div>
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{rowPreview.extractedRowCount}</span>
              <span className="dh-list-count-label">{t('list.extractedRowsLabel')}</span>
            </div>
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">
                {rowPreview.missingCellCount} / {rowPreview.errorCellCount}
              </span>
              <span className="dh-list-count-label">{t('list.missingErrorLabel')}</span>
            </div>
          </div>

          <div className="dh-table-scroll">
            <table className="dh-preview-table">
              <thead>
                <tr>
                  <th>#</th>
                  {rowPreview.fields.map((col) => (
                    <th key={col.id}>
                      <span>{col.name}</span>
                      <span className="dh-table-type">
                        {col.dataType === 'number'
                          ? t('fields.typeNumber')
                          : col.dataType === 'url'
                            ? t('fields.typeUrl')
                            : t('fields.typeText')}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rowPreview.rows.map((row) => (
                  <tr key={row.rowId} data-row-id={row.rowId}>
                    <td className="dh-table-index">
                      <span>{row.index + 1}</span>
                      {row.status !== 'ok' && row.status !== 'partial' && (
                        <span className="dh-status dh-status-error">
                          {t(`list.rowStatus.${row.status}`)}
                        </span>
                      )}
                    </td>
                    {row.cells.map((cell) => (
                      <td key={`${row.rowId}:${cell.fieldId}`}>{renderCellContent(cell)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {rowPreview && rowPreviewState && batchSummary && (
        <section className="dh-card" aria-labelledby="dh-list-save-heading">
          <h2 id="dh-list-save-heading" className="dh-card-title">
            {t('listSave.heading')}
          </h2>
          <p className="dh-text-muted">
            {t('listSave.summary', {
              save: batchSummary.saveableRows.length,
              skip: batchSummary.skippedCount,
              confirmed: rowPreview.confirmedCount,
            })}
          </p>
          {batchSummary.skippedCount > 0 && (
            <p className="dh-text-muted">
              {t('listSave.skipBreakdown', {
                status: batchSummary.skippedStatusCount,
                empty: batchSummary.skippedEmptyCount,
              })}
            </p>
          )}

          {batchSummary.saveableRows.length === 0 && !hasPendingSave && (
            <p className="dh-alert dh-alert-warning" role="alert">
              {t('listSave.noSaveableRows')}
            </p>
          )}

          {hasPendingSave && (
            <p className="dh-alert dh-alert-warning" role="alert">
              {t('listSave.pendingHint')}
            </p>
          )}

          <label className="dh-field">
            <span>{t('save.targetLabel')}</span>
            <select
              className="dh-select"
              value={selectedListTarget}
              disabled={saveLocked}
              onChange={(event) => onSelectListTarget(event.target.value)}
            >
              <option value={NEW_LIST_DATASET_VALUE}>{t('save.newOption')}</option>
              {listDatasets.map((ds) => {
                const compatible = areFieldSchemasCompatible(ds.columns, rowPreviewState.columns);
                return (
                  <option key={ds.id} value={ds.id}>
                    {compatible
                      ? `${ds.name} (${ds.recordCount})`
                      : t('fieldsSave.incompatibleOption', {
                          name: ds.name,
                          count: ds.recordCount,
                        })}
                  </option>
                );
              })}
            </select>
          </label>

          {selectedListTarget === NEW_LIST_DATASET_VALUE && (
            <label className="dh-field">
              <span>{t('save.newNameLabel')}</span>
              <input
                type="text"
                className="dh-input"
                maxLength={MAX_DATASET_NAME_CHARS}
                placeholder={t('save.newNamePlaceholder')}
                value={newListDatasetName}
                disabled={saveLocked}
                onChange={(event) => onChangeNewListDatasetName(event.target.value)}
              />
            </label>
          )}

          {selectedExistingDataset && !targetSchemaCompatible && !hasPendingSave && (
            <p className="dh-alert dh-alert-error" role="alert">
              {t('listSave.schemaIncompatible')}
            </p>
          )}

          {batchSummary.isPartial && batchSummary.saveableRows.length > 0 && !hasPendingSave && (
            <label className="dh-checkbox">
              <input
                type="checkbox"
                checked={rowPreviewState.partialConfirmed}
                disabled={saveLocked || rowPreviewState.fieldsChanged}
                onChange={(event) => onToggleListPartialSaveConfirm(event.target.checked)}
              />
              <span>
                {t('listSave.partialConfirm', {
                  save: batchSummary.saveableRows.length,
                  skip: batchSummary.skippedCount,
                })}
              </span>
            </label>
          )}

          {rowPreviewState.pageChanged && !hasPendingSave && (
            <label className="dh-checkbox">
              <input
                type="checkbox"
                checked={rowPreviewState.staleConfirmed}
                disabled={saveLocked || rowPreviewState.fieldsChanged}
                onChange={(event) => onToggleListStaleSaveConfirm(event.target.checked)}
              />
              <span>
                {rowPreview.sanitizedUrl
                  ? t('listSave.staleConfirmSource', { source: rowPreview.sanitizedUrl })
                  : t('listSave.staleConfirmUnknown')}
              </span>
            </label>
          )}

          {!hasPendingSave &&
            !rowPreviewState.fieldsChanged &&
            listTemplateOutdatedReason === null &&
            batchSummary.saveableRows.length > 0 &&
            targetSchemaCompatible && (
              <DedupeReviewPanel
                mode="list"
                listColumns={rowPreviewState.columns}
                existingListDedupeConfig={selectedExistingDataset?.dedupeConfig}
                selectedKeyFieldIds={listDedupeKeyFieldIds}
                onChangeKeyFieldIds={onChangeListDedupeKeyFieldIds}
                reviewState={listDedupeReview}
                currentSnapshotKey={listDedupeSnapshotKey}
                onCheckDuplicates={onCheckListDuplicates}
                onSelectPolicy={onSelectListDedupePolicy}
                onSelectAmbiguousAction={onSelectListAmbiguousAction}
                disabled={saveLocked}
                canCheck={canCheckListDuplicates}
                hasPendingSave={hasPendingSave}
              />
            )}

          <div className="dh-actions">
            <button
              type="button"
              className="dh-btn dh-btn-primary"
              disabled={!canSaveBatch}
              onClick={onSaveListBatch}
            >
              {savingList
                ? t('listSave.saving')
                : hasPendingSave
                  ? t('listSave.retryButton')
                  : isAlreadySaved
                    ? t('save.savedButton')
                    : t('listSave.saveButton', { count: batchSummary.saveableRows.length })}
            </button>
            {listSaveFeedback?.existingDatasetId && !hasPendingSave && (
              <button
                type="button"
                className="dh-btn"
                onClick={() => onSelectListTarget(listSaveFeedback.existingDatasetId!)}
              >
                {t('save.useExistingButton')}
              </button>
            )}
          </div>

          {listSaveFeedback && (
            <p
              className={`dh-alert ${
                listSaveFeedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'
              }`}
              role={listSaveFeedback.kind === 'error' ? 'alert' : 'status'}
            >
              {listSaveFeedback.message}
            </p>
          )}
        </section>
      )}
    </>
  );
}
