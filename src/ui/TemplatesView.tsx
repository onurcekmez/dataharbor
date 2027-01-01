import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { TemplateTransferPanel } from './TemplateTransferPanel';
import { MAX_FIELDS, MAX_FIELD_NAME_CHARS } from '../core/contracts/fields';
import {
  MAX_PATH_PREFIX_CHARS,
  MAX_TEMPLATE_NAME_CHARS,
  hasListTemplateColumnsChanged,
  hasListTemplateContentChanged,
  hasTemplateContentChanged,
  matchesSiteRule,
  normalizePathPrefix,
  normalizeTemplateFieldName,
  normalizeTemplateName,
  type ListContainerRule,
  type ListTemplateFieldDefinition,
  type Template,
  type TemplateFieldDefinition,
} from '../core/contracts/templates';
import {
  SELF_RELATIVE_SELECTOR,
  isSafeRelativeSelector,
  selectorRequiresStructuralGuard,
} from '../core/extraction/listExtraction';
import type { ListFieldValidationItem, ListScopeSnapshot } from '../core/contracts/list';
import type { PageContextToken } from '../core/contracts/messages';
import {
  MAX_SELECTOR_LENGTH,
  isValidPersistedSelector,
} from '../core/extraction/selectorEngine';
import type { FieldDataType, FieldExtractionType, NumberLocale } from '../core/extraction/fieldExtraction';

export function buildTemplateSiteScopeKey(origin: string, pathPrefix: string | undefined): string {
  return `${origin}\n${pathPrefix ?? ''}`;
}

export interface TemplateSelectorValidationState {
  selector: string;
  siteScope: string;
  status: 'valid' | 'invalid';
  fragile?: boolean;
  message?: string;
}

export interface TemplateEditDraft {
  templateId: string;
  expectedRevision: number;
  origin: string;
  name: string;
  pathPrefix: string;
  fields: TemplateFieldDefinition[];
  selectorValidations: Record<string, TemplateSelectorValidationState>;
  pathScopeConfirmed: boolean;
  confirmDiscard: boolean;
}

export interface ListTemplateRepairScope {
  snapshot: ListScopeSnapshot;
  sourceContext: PageContextToken;
  isStale: boolean;
  isConfirmed: boolean;
  partialScopeConfirmed: boolean;
  staleCandidateIds: string[];
}

export interface ListTemplateEditDraft {
  templateId: string;
  expectedRevision: number;
  origin: string;
  name: string;
  pathPrefix: string;
  listContainer: ListContainerRule;
  fields: ListTemplateFieldDefinition[];
  pathScopeConfirmed: boolean;
  confirmDiscard: boolean;
  containerRepaired: boolean;
  fieldValidations: Record<string, ListFieldValidationItem>;
  validationsOutdated: boolean;
}

export interface TemplatesViewProps {
  templates: Template[];
  loading: boolean;
  busy: boolean;
  saveLocked: boolean;
  currentPageUrl: string | null;
  canInteract: boolean;
  editingDraft: TemplateEditDraft | null;
  editingListDraft: ListTemplateEditDraft | null;
  listRepairScope: ListTemplateRepairScope | null;
  listRepairBusy: boolean;
  listRepairPickingContainer: boolean;
  listRepairPickingFieldId: string | null;
  listRepairClearFailed: boolean;
  repairingFieldId: string | null;
  testingTemplateFieldId: string | null;
  deletingTemplateId: string | null;
  feedback: { kind: 'success' | 'error'; message: string; showRefresh?: boolean } | null;
  onRefresh: () => void;
  onStartEdit: (template: Template) => void;
  onDuplicate: (template: Template) => void;
  onRequestDelete: (templateId: string) => void;
  onCancelDelete: () => void;
  onConfirmDelete: (template: Template) => void;
  onUpdateDraftName: (name: string) => void;
  onUpdateDraftPathPrefix: (prefix: string) => void;
  onTogglePathScopeConfirm: (checked: boolean) => void;
  onAddDraftField: () => void;
  onRenameDraftField: (fieldId: string, name: string) => void;
  onUpdateDraftFieldType: (
    fieldId: string,
    patch: Partial<Pick<TemplateFieldDefinition, 'extractionType' | 'dataType' | 'numberLocale'>>,
  ) => void;
  onMoveDraftField: (fieldId: string, direction: 'up' | 'down') => void;
  onRemoveDraftField: (fieldId: string) => void;
  onStartRepairSelector: (fieldId: string) => void;
  onCancelRepairSelector: () => void;
  onUpdateDraftFieldSelector: (fieldId: string, selector: string) => void;
  onTestDraftFieldSelector: (fieldId: string) => void;
  onSaveDraft: () => void;
  onRequestCancelEdit: () => void;
  onConfirmDiscardEdit: () => void;
  onKeepEditing: () => void;
  onStartRepairListContainer: () => void;
  onCancelRepairListContainer: () => void;
  onDetectCurrentListContainer: () => void;
  onStepListRepairScope: (direction: 'up' | 'down') => void;
  onToggleListRepairPartialConfirm: (checked: boolean) => void;
  onConfirmListRepairContainer: () => void;
  onClearListRepairScope: () => void;
  onVerifyListDraftFields: () => void;
  onStartRepairListField: (fieldId: string) => void;
  onCancelRepairListField: () => void;
}

function getDraftFieldNameIssue(
  fields: ReadonlyArray<{ id: string; name: string }>,
  field: { id: string; name: string },
): 'empty' | 'duplicate' | null {
  const norm = normalizeTemplateFieldName(field.name);
  if (!norm) {
    return 'empty';
  }
  const key = norm.toLocaleLowerCase('en-US');
  if (
    fields.some(
      (other) =>
        other.id !== field.id &&
        normalizeTemplateFieldName(other.name).toLocaleLowerCase('en-US') === key,
    )
  ) {
    return 'duplicate';
  }
  return null;
}

export function TemplatesView({
  templates,
  loading,
  busy,
  saveLocked,
  currentPageUrl,
  canInteract,
  editingDraft,
  editingListDraft,
  listRepairScope,
  listRepairBusy,
  listRepairPickingContainer,
  listRepairPickingFieldId,
  listRepairClearFailed,
  repairingFieldId,
  testingTemplateFieldId,
  deletingTemplateId,
  feedback,
  onRefresh,
  onStartEdit,
  onDuplicate,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onUpdateDraftName,
  onUpdateDraftPathPrefix,
  onTogglePathScopeConfirm,
  onAddDraftField,
  onRenameDraftField,
  onUpdateDraftFieldType,
  onMoveDraftField,
  onRemoveDraftField,
  onStartRepairSelector,
  onCancelRepairSelector,
  onUpdateDraftFieldSelector,
  onTestDraftFieldSelector,
  onSaveDraft,
  onRequestCancelEdit,
  onConfirmDiscardEdit,
  onKeepEditing,
  onStartRepairListContainer,
  onCancelRepairListContainer,
  onDetectCurrentListContainer,
  onStepListRepairScope,
  onToggleListRepairPartialConfirm,
  onConfirmListRepairContainer,
  onClearListRepairScope,
  onVerifyListDraftFields,
  onStartRepairListField,
  onCancelRepairListField,
}: TemplatesViewProps) {
  const { t } = useTranslation();
  const [selectedExportIds, setSelectedExportIds] = useState<Set<string>>(() => new Set());
  const [singleExportRequest, setSingleExportRequest] = useState<{
    seq: number;
    templateId: string;
  } | null>(null);

  if (editingListDraft) {
    const found = templates.find((tpl) => tpl.id === editingListDraft.templateId);
    const original = found && found.mode === 'list' ? found : null;
    const prefixCheck = normalizePathPrefix(editingListDraft.pathPrefix || undefined);
    const nextSiteRule = {
      origin: editingListDraft.origin,
      ...(prefixCheck.ok && prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
    };
    const pathChanged =
      original !== null &&
      prefixCheck.ok &&
      (original.siteRule.pathPrefix ?? '') !== (prefixCheck.value ?? '');
    const columnsChanged =
      original !== null &&
      hasListTemplateColumnsChanged(original.fields, editingListDraft.fields);
    const isDirty =
      original === null ||
      !prefixCheck.ok ||
      hasListTemplateContentChanged(original, {
        name: normalizeTemplateName(editingListDraft.name),
        siteRule: nextSiteRule,
        listContainer: editingListDraft.listContainer,
        fields: editingListDraft.fields,
      });

    const isPickingAny = listRepairPickingContainer || listRepairPickingFieldId !== null;
    const anyBusy = busy || listRepairBusy;
    const compatiblePage =
      canInteract &&
      prefixCheck.ok &&
      Boolean(currentPageUrl) &&
      matchesSiteRule(nextSiteRule, currentPageUrl);
    const repairScopeReady = Boolean(
      listRepairScope && listRepairScope.isConfirmed && !listRepairScope.isStale,
    );
    const repairSnap = listRepairScope?.snapshot ?? null;
    const repairSampleExcluded = Boolean(
      repairSnap &&
        repairSnap.sampleCandidateId &&
        !repairSnap.candidates.some(
          (c) => c.candidateId === repairSnap.sampleCandidateId && c.included,
        ),
    );
    const canConfirmContainer = Boolean(
      compatiblePage &&
        listRepairScope &&
        !listRepairScope.isConfirmed &&
        !listRepairScope.isStale &&
        repairSnap &&
        repairSnap.includedCount > 0 &&
        !repairSampleExcluded &&
        listRepairScope.staleCandidateIds.length === 0 &&
        (!repairSnap.truncated || listRepairScope.partialScopeConfirmed) &&
        !anyBusy &&
        !isPickingAny,
    );
    const hasNameIssues = editingListDraft.fields.some(
      (field) => getDraftFieldNameIssue(editingListDraft.fields, field) !== null,
    );
    const hasInvalidSelectors = editingListDraft.fields.some((field) => {
      if (!field.selector.trim() || !isSafeRelativeSelector(field.selector)) {
        return true;
      }
      if (
        selectorRequiresStructuralGuard(field.selector, field.strategy) &&
        field.positionalChecks.length === 0
      ) {
        return true;
      }
      return false;
    });
    const allFieldsSampleValid =
      editingListDraft.fields.length > 0 &&
      editingListDraft.fields.every(
        (field) =>
          Object.prototype.hasOwnProperty.call(editingListDraft.fieldValidations, field.id) &&
          editingListDraft.fieldValidations[field.id]?.status === 'ok',
      );
    const hasFailingValidatedField = editingListDraft.fields.some((field) => {
      const v = Object.prototype.hasOwnProperty.call(editingListDraft.fieldValidations, field.id)
        ? editingListDraft.fieldValidations[field.id]
        : undefined;
      return v !== undefined && v.status !== 'ok';
    });
    const blockedByContainerRepair =
      editingListDraft.containerRepaired &&
      (!repairScopeReady || editingListDraft.validationsOutdated || !allFieldsSampleValid);
    const canSave =
      !anyBusy &&
      !saveLocked &&
      !isPickingAny &&
      isDirty &&
      prefixCheck.ok &&
      normalizeTemplateName(editingListDraft.name).length >= 1 &&
      editingListDraft.fields.length >= 1 &&
      !hasNameIssues &&
      !hasInvalidSelectors &&
      !hasFailingValidatedField &&
      !blockedByContainerRepair &&
      (!pathChanged || editingListDraft.pathScopeConfirmed);

    const validationLabel = (item: ListFieldValidationItem): { text: string; tone: 'ready' | 'warning' | 'error' } => {
      if (item.status === 'ok') {
        return { text: t('listTemplates.fieldValidOnSample'), tone: 'ready' };
      }
      if (item.status === 'missing') {
        return { text: t('listTemplates.fieldMissingOnSample'), tone: 'error' };
      }
      if (item.status === 'ambiguous') {
        return {
          text: t('listTemplates.fieldAmbiguousOnSample', { count: item.matchCount }),
          tone: 'error',
        };
      }
      if (item.status === 'positional-mismatch') {
        return { text: t('listTemplates.fieldPositionalMismatch'), tone: 'error' };
      }
      if (item.status === 'excluded-target') {
        return { text: t('listTemplates.fieldExcludedOnSample'), tone: 'error' };
      }
      return { text: t('listTemplates.fieldInvalidOnSample'), tone: 'error' };
    };

    return (
      <section className="dh-card" aria-labelledby="dh-list-template-edit-heading">
        <div className="dh-card-header">
          <div className="dh-badge-group">
            <h2 id="dh-list-template-edit-heading" className="dh-card-title">
              {t('listTemplates.editHeading')}
            </h2>
            <span className="dh-status dh-status-ready">{t('datasets.kindList')}</span>
            <span className="dh-status dh-status-neutral">
              {t('templates.revisionLabel', { rev: editingListDraft.expectedRevision })}
            </span>
          </div>
          <button
            type="button"
            className="dh-btn dh-btn-small"
            disabled={anyBusy || isPickingAny}
            onClick={onRequestCancelEdit}
          >
            {t('templates.saveCancelButton')}
          </button>
        </div>

        {editingListDraft.confirmDiscard && (
          <div className="dh-alert dh-alert-warning" role="alert">
            <p className="dh-text-muted">{t('templates.unsavedWarning')}</p>
            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-small"
                onClick={onConfirmDiscardEdit}
              >
                {t('templates.discardButton')}
              </button>
              <button
                type="button"
                className="dh-btn dh-btn-primary dh-btn-small"
                onClick={onKeepEditing}
              >
                {t('templates.keepEditingButton')}
              </button>
            </div>
          </div>
        )}

        {listRepairClearFailed && (
          <div className="dh-alert dh-alert-error" role="alert">
            <p className="dh-text-muted">{t('listTemplates.repairClearFailed')}</p>
            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={anyBusy}
                onClick={onClearListRepairScope}
              >
                {t('listTemplates.clearRepairScopeButton')}
              </button>
            </div>
          </div>
        )}

        {feedback && (
          <p
            className={`dh-alert ${feedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'}`}
            role={feedback.kind === 'error' ? 'alert' : 'status'}
          >
            {feedback.message}
          </p>
        )}
        {feedback?.showRefresh && (
          <div className="dh-actions">
            <button type="button" className="dh-btn dh-btn-small" onClick={onRefresh}>
              {t('datasets.refresh')}
            </button>
          </div>
        )}

        <label className="dh-field">
          <span>{t('templates.nameLabel')}</span>
          <input
            type="text"
            className="dh-input"
            maxLength={MAX_TEMPLATE_NAME_CHARS}
            value={editingListDraft.name}
            disabled={anyBusy || isPickingAny}
            onChange={(event) => onUpdateDraftName(event.target.value)}
          />
        </label>

        <dl className="dh-meta">
          <dt>{t('templates.originLabel')}</dt>
          <dd>{editingListDraft.origin}</dd>
        </dl>

        <label className="dh-field">
          <span>{t('templates.pathPrefixLabel')}</span>
          <input
            type="text"
            className="dh-input"
            maxLength={MAX_PATH_PREFIX_CHARS}
            placeholder={t('templates.pathPrefixPlaceholder')}
            value={editingListDraft.pathPrefix}
            disabled={anyBusy || isPickingAny}
            onChange={(event) => onUpdateDraftPathPrefix(event.target.value)}
          />
        </label>
        <p className="dh-text-muted">{t('templates.pathPrefixHint')}</p>

        {!prefixCheck.ok && (
          <p className="dh-alert dh-alert-error" role="alert">
            {t('templates.errorInvalidScope')}
          </p>
        )}

        {pathChanged && (
          <label className="dh-checkbox-row">
            <input
              type="checkbox"
              checked={editingListDraft.pathScopeConfirmed}
              disabled={anyBusy || isPickingAny}
              onChange={(event) => onTogglePathScopeConfirm(event.target.checked)}
            />
            <span>
              {t('templates.scopeConfirm', {
                scope: `${nextSiteRule.origin}${nextSiteRule.pathPrefix ?? ''}`,
              })}
            </span>
          </label>
        )}

        <div className="dh-field-card">
          <div className="dh-card-header">
            <strong className="dh-list-item-title">{t('listTemplates.containerLabel')}</strong>
            {editingListDraft.containerRepaired && (
              <span className="dh-status dh-status-warning">
                {t('listTemplates.containerRepairedBadge')}
              </span>
            )}
          </div>
          <dl className="dh-meta">
            <dt>{t('fields.selectorLabel')}</dt>
            <dd className="dh-code-block">{editingListDraft.listContainer.selector}</dd>
            <dt>{t('list.itemTagLabel')}</dt>
            <dd className="dh-meta-plain">&lt;{editingListDraft.listContainer.itemTag}&gt;</dd>
          </dl>
          {editingListDraft.listContainer.warnings.includes('fragile-selector') && (
            <span className="dh-status dh-status-warning">{t('fields.fragileBadge')}</span>
          )}

          {!compatiblePage && (
            <p className="dh-text-muted">{t('templates.repairNeedsCompatiblePage')}</p>
          )}

          <div className="dh-actions">
            {listRepairPickingContainer ? (
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={anyBusy}
                onClick={onCancelRepairListContainer}
              >
                {t('fields.cancelButton')}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="dh-btn dh-btn-small"
                  disabled={!compatiblePage || anyBusy || isPickingAny || saveLocked}
                  onClick={onStartRepairListContainer}
                >
                  {t('listTemplates.repairContainerButton')}
                </button>
                <button
                  type="button"
                  className="dh-btn dh-btn-small"
                  disabled={!compatiblePage || anyBusy || isPickingAny || saveLocked}
                  onClick={onDetectCurrentListContainer}
                >
                  {t('listTemplates.detectCurrentContainerButton')}
                </button>
              </>
            )}
            {listRepairScope && (
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={anyBusy || isPickingAny}
                onClick={onClearListRepairScope}
              >
                {t('listTemplates.clearRepairScopeButton')}
              </button>
            )}
          </div>

          {listRepairPickingContainer && (
            <p className="dh-alert dh-alert-warning" role="status">
              {t('listTemplates.repairPickContainerHint')}
            </p>
          )}

          {listRepairScope?.isStale && (
            <p className="dh-alert dh-alert-warning" role="alert">
              {t('listTemplates.repairScopeStaleWarning')}
            </p>
          )}

          {listRepairScope && repairSnap && !listRepairScope.isConfirmed && !listRepairScope.isStale && (
            <>
              <div className="dh-list-counts" role="status">
                <div className="dh-list-count-item">
                  <span className="dh-list-count-value">
                    {repairSnap.truncated ? `${repairSnap.candidateCount}+` : repairSnap.candidateCount}
                  </span>
                  <span className="dh-list-count-label">{t('list.candidateCountLabel')}</span>
                </div>
                <div className="dh-list-count-item">
                  <span className="dh-list-count-value">{repairSnap.includedCount}</span>
                  <span className="dh-list-count-label">{t('list.includedCountLabel')}</span>
                </div>
                <div className="dh-list-count-item">
                  <span className="dh-list-count-value">{repairSnap.ambiguousCount}</span>
                  <span className="dh-list-count-label">{t('list.ambiguousCountLabel')}</span>
                </div>
              </div>
              {repairSnap.truncated && (
                <>
                  <p className="dh-alert dh-alert-warning" role="alert">
                    {repairSnap.scanLimitReason === 'siblings'
                      ? t('list.limitSiblingsWarning', {
                          maxSiblings: repairSnap.maxSiblingsScanned,
                          count: repairSnap.candidateCount,
                        })
                      : t('list.limitCandidatesWarning', {
                          maxCandidates: repairSnap.maxCandidates,
                        })}
                  </p>
                  <label className="dh-checkbox-row">
                    <input
                      type="checkbox"
                      checked={listRepairScope.partialScopeConfirmed}
                      disabled={anyBusy}
                      onChange={(event) => onToggleListRepairPartialConfirm(event.target.checked)}
                    />
                    <span>{t('list.partialScopeConfirm')}</span>
                  </label>
                </>
              )}
              {repairSampleExcluded && (
                <p className="dh-alert dh-alert-warning" role="alert">
                  {t('list.sampleExcludedWarning')}
                </p>
              )}
              <div className="dh-actions">
                <button
                  type="button"
                  className="dh-btn dh-btn-small"
                  disabled={!compatiblePage || anyBusy || !repairSnap.canStepUp}
                  onClick={() => onStepListRepairScope('up')}
                >
                  {t('list.stepUpButton')}
                </button>
                <button
                  type="button"
                  className="dh-btn dh-btn-small"
                  disabled={!compatiblePage || anyBusy || !repairSnap.canStepDown}
                  onClick={() => onStepListRepairScope('down')}
                >
                  {t('list.stepDownButton')}
                </button>
                <button
                  type="button"
                  className="dh-btn dh-btn-primary dh-btn-small"
                  disabled={!canConfirmContainer}
                  onClick={onConfirmListRepairContainer}
                >
                  {t('listTemplates.confirmContainerButton', { count: repairSnap.includedCount })}
                </button>
              </div>
            </>
          )}

          {repairScopeReady && (
            <div className="dh-alert dh-alert-success" role="status">
              <p>{t('listTemplates.repairScopeConfirmedHint')}</p>
              <div className="dh-actions">
                <button
                  type="button"
                  className="dh-btn dh-btn-small"
                  disabled={anyBusy || isPickingAny || editingListDraft.fields.length === 0}
                  onClick={onVerifyListDraftFields}
                >
                  {t('listTemplates.verifyFieldsButton')}
                </button>
              </div>
            </div>
          )}

          {!repairScopeReady && !listRepairScope && (
            <p className="dh-text-muted">{t('listTemplates.repairScopeNeedsConfirmHint')}</p>
          )}
        </div>

        {columnsChanged && (
          <p className="dh-alert dh-alert-warning" role="alert">
            {t('listTemplates.columnsChangedWarning')}
          </p>
        )}

        {editingListDraft.containerRepaired && blockedByContainerRepair && (
          <p className="dh-alert dh-alert-warning" role="alert">
            {t('listTemplates.containerRepairRequiredHint')}
          </p>
        )}

        {listRepairPickingFieldId && (
          <div className="dh-alert dh-alert-warning dh-picker-active-banner" role="status">
            <span>
              {t('listTemplates.repairPickFieldHint', {
                name:
                  editingListDraft.fields.find((f) => f.id === listRepairPickingFieldId)?.name ||
                  t('fields.untitledField'),
              })}
            </span>
            <button
              type="button"
              className="dh-btn dh-btn-small"
              disabled={anyBusy}
              onClick={onCancelRepairListField}
            >
              {t('fields.cancelButton')}
            </button>
          </div>
        )}

        <div className="dh-card-header">
          <span className="dh-card-title">{t('templates.rulesLabel')}</span>
          <button
            type="button"
            className="dh-btn dh-btn-small"
            disabled={anyBusy || isPickingAny || editingListDraft.fields.length >= MAX_FIELDS}
            onClick={onAddDraftField}
          >
            {t('fields.addButton')}
          </button>
        </div>

        {editingListDraft.fields.length === 0 && (
          <p className="dh-alert dh-alert-error" role="alert">
            {t('templates.errorNoFields')}
          </p>
        )}

        <ul className="dh-field-list">
          {editingListDraft.fields.map((field, index) => {
            const nameIssue = getDraftFieldNameIssue(editingListDraft.fields, field);
            const selectorMissing = !field.selector.trim();
            const selectorInvalid =
              !selectorMissing &&
              (!isSafeRelativeSelector(field.selector) ||
                (selectorRequiresStructuralGuard(field.selector, field.strategy) &&
                  field.positionalChecks.length === 0));
            const val = Object.prototype.hasOwnProperty.call(editingListDraft.fieldValidations, field.id)
              ? editingListDraft.fieldValidations[field.id]
              : undefined;
            const valMeta = val ? validationLabel(val) : null;
            const isThisPicking = listRepairPickingFieldId === field.id;
            return (
              <li key={field.id} className="dh-field-card" data-list-template-field-id={field.id}>
                <div className="dh-field-card-top">
                  <label className="dh-field dh-field-name-input">
                    <span className="dh-sr-only">{t('fields.nameLabel')}</span>
                    <input
                      type="text"
                      className="dh-input"
                      maxLength={MAX_FIELD_NAME_CHARS}
                      aria-label={t('fields.nameLabel')}
                      aria-invalid={nameIssue !== null}
                      value={field.name}
                      disabled={anyBusy || isPickingAny}
                      onChange={(event) => onRenameDraftField(field.id, event.target.value)}
                    />
                  </label>
                  <div className="dh-field-order-controls">
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      aria-label={t('fields.moveUpAria', { name: field.name || t('fields.untitledField') })}
                      title={t('fields.moveUp')}
                      disabled={index === 0 || anyBusy || isPickingAny}
                      onClick={() => onMoveDraftField(field.id, 'up')}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      aria-label={t('fields.moveDownAria', { name: field.name || t('fields.untitledField') })}
                      title={t('fields.moveDown')}
                      disabled={index === editingListDraft.fields.length - 1 || anyBusy || isPickingAny}
                      onClick={() => onMoveDraftField(field.id, 'down')}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      aria-label={t('fields.removeAria', { name: field.name || t('fields.untitledField') })}
                      title={t('fields.removeButton')}
                      disabled={anyBusy || isPickingAny}
                      onClick={() => onRemoveDraftField(field.id)}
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
                      disabled={anyBusy || isPickingAny}
                      onChange={(event) =>
                        onUpdateDraftFieldType(field.id, {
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
                      disabled={anyBusy || isPickingAny}
                      onChange={(event) =>
                        onUpdateDraftFieldType(field.id, {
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
                      value={field.numberLocale ?? 'en'}
                      disabled={anyBusy || isPickingAny}
                      onChange={(event) =>
                        onUpdateDraftFieldType(field.id, {
                          numberLocale: event.target.value as NumberLocale,
                        })
                      }
                    >
                      <option value="en">{t('fields.numberLocaleEn')}</option>
                      <option value="tr">{t('fields.numberLocaleTr')}</option>
                    </select>
                  </label>
                )}

                <dl className="dh-meta">
                  <dt>{t('fields.selectorLabel')}</dt>
                  <dd className="dh-code-block">
                    {field.selector === SELF_RELATIVE_SELECTOR
                      ? t('list.selfSelectorLabel')
                      : field.selector || '—'}
                  </dd>
                  {val && val.status === 'ok' && (
                    <>
                      <dt>{t('fields.shortPreviewLabel')}</dt>
                      <dd className="dh-meta-plain">
                        {field.extractionType === 'link-url'
                          ? val.linkUrl || '—'
                          : field.extractionType === 'image-url'
                            ? val.imageUrl || '—'
                            : val.textPreview || '—'}
                      </dd>
                    </>
                  )}
                </dl>

                {selectorMissing && (
                  <p className="dh-field-inline-error" role="alert">
                    {t('listTemplates.fieldUnselected')}
                  </p>
                )}
                {selectorInvalid && (
                  <p className="dh-field-inline-error" role="alert">
                    {t('listTemplates.fieldInvalidOnSample')}
                  </p>
                )}
                {valMeta && (
                  <p
                    className={`dh-alert ${valMeta.tone === 'ready' ? 'dh-alert-success' : 'dh-alert-error'}`}
                    role={valMeta.tone === 'ready' ? 'status' : 'alert'}
                  >
                    {valMeta.text}
                  </p>
                )}

                <div className="dh-field-match-row">
                  {field.strategy === 'self' && (
                    <span className="dh-status dh-status-neutral">{t('list.selfBadge')}</span>
                  )}
                  {field.warnings.includes('fragile-selector') && (
                    <span className="dh-status dh-status-warning">{t('fields.fragileBadge')}</span>
                  )}
                </div>

                <div className="dh-actions">
                  {isThisPicking ? (
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      disabled={anyBusy}
                      onClick={onCancelRepairListField}
                    >
                      {t('fields.cancelButton')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      disabled={!repairScopeReady || anyBusy || isPickingAny || saveLocked}
                      onClick={() => onStartRepairListField(field.id)}
                    >
                      {t('templates.repairButton')}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>

        {(blockedByContainerRepair || hasFailingValidatedField) && (
          <p className="dh-text-muted">{t('listTemplates.fieldValidationRequired')}</p>
        )}

        <div className="dh-actions">
          <button
            type="button"
            className="dh-btn dh-btn-primary"
            disabled={!canSave}
            onClick={onSaveDraft}
          >
            {busy ? t('templates.saving') : t('templates.saveChangesButton')}
          </button>
        </div>
      </section>
    );
  }

  if (editingDraft) {
    const found = templates.find((tpl) => tpl.id === editingDraft.templateId);
    const original = found && found.mode === 'fields' ? found : null;
    const prefixCheck = normalizePathPrefix(editingDraft.pathPrefix || undefined);
    const nextSiteRule = {
      origin: editingDraft.origin,
      ...(prefixCheck.ok && prefixCheck.value ? { pathPrefix: prefixCheck.value } : {}),
    };
    const pathChanged =
      original !== null &&
      prefixCheck.ok &&
      (original.siteRule.pathPrefix ?? '') !== (prefixCheck.value ?? '');
    const isDirty =
      original === null ||
      !prefixCheck.ok ||
      hasTemplateContentChanged(original, {
        name: normalizeTemplateName(editingDraft.name),
        siteRule: nextSiteRule,
        fields: editingDraft.fields,
      });

    const isRepairing = repairingFieldId !== null;
    const isTestingSelector = testingTemplateFieldId !== null;
    const compatiblePage =
      canInteract &&
      prefixCheck.ok &&
      Boolean(currentPageUrl) &&
      matchesSiteRule(nextSiteRule, currentPageUrl);
    const hasNameIssues = editingDraft.fields.some(
      (field) => getDraftFieldNameIssue(editingDraft.fields, field) !== null,
    );
    const hasInvalidSelectors = editingDraft.fields.some(
      (field) => !field.selector.trim() || !isValidPersistedSelector(field.selector),
    );
    const fieldRequiresValidation = (field: TemplateFieldDefinition): boolean => {
      if (!original) {
        return true;
      }
      const prevField = original.fields.find((item) => item.id === field.id);
      if (!prevField) {
        return true;
      }
      return prevField.selector.trim() !== field.selector.trim();
    };
    const currentScopeKey = prefixCheck.ok
      ? buildTemplateSiteScopeKey(editingDraft.origin, prefixCheck.value)
      : null;
    const isFieldValidated = (field: TemplateFieldDefinition): boolean => {
      if (!fieldRequiresValidation(field)) {
        return true;
      }
      if (currentScopeKey === null) {
        return false;
      }
      const validation = Object.prototype.hasOwnProperty.call(
        editingDraft.selectorValidations,
        field.id,
      )
        ? editingDraft.selectorValidations[field.id]
        : undefined;
      return Boolean(
        validation &&
          validation.status === 'valid' &&
          validation.selector === field.selector.trim() &&
          validation.siteScope === currentScopeKey,
      );
    };
    const hasUnvalidatedSelectors = editingDraft.fields.some(
      (field) =>
        Boolean(field.selector.trim()) &&
        isValidPersistedSelector(field.selector) &&
        !isFieldValidated(field),
    );
    const canSave =
      !busy &&
      !saveLocked &&
      !isRepairing &&
      !isTestingSelector &&
      isDirty &&
      prefixCheck.ok &&
      normalizeTemplateName(editingDraft.name).length >= 1 &&
      editingDraft.fields.length >= 1 &&
      !hasNameIssues &&
      !hasInvalidSelectors &&
      !hasUnvalidatedSelectors &&
      (!pathChanged || editingDraft.pathScopeConfirmed);

    return (
      <section className="dh-card" aria-labelledby="dh-template-edit-heading">
        <div className="dh-card-header">
          <div className="dh-badge-group">
            <h2 id="dh-template-edit-heading" className="dh-card-title">
              {t('templates.editHeading')}
            </h2>
            <span className="dh-status dh-status-neutral">
              {t('templates.revisionLabel', { rev: editingDraft.expectedRevision })}
            </span>
          </div>
          <button
            type="button"
            className="dh-btn dh-btn-small"
            disabled={busy || isRepairing}
            onClick={onRequestCancelEdit}
          >
            {t('templates.saveCancelButton')}
          </button>
        </div>

        {editingDraft.confirmDiscard && (
          <div className="dh-alert dh-alert-warning" role="alert">
            <p className="dh-text-muted">{t('templates.unsavedWarning')}</p>
            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-small"
                onClick={onConfirmDiscardEdit}
              >
                {t('templates.discardButton')}
              </button>
              <button
                type="button"
                className="dh-btn dh-btn-primary dh-btn-small"
                onClick={onKeepEditing}
              >
                {t('templates.keepEditingButton')}
              </button>
            </div>
          </div>
        )}

        {feedback && (
          <p
            className={`dh-alert ${feedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'}`}
            role={feedback.kind === 'error' ? 'alert' : 'status'}
          >
            {feedback.message}
          </p>
        )}
        {feedback?.showRefresh && (
          <div className="dh-actions">
            <button type="button" className="dh-btn dh-btn-small" onClick={onRefresh}>
              {t('datasets.refresh')}
            </button>
          </div>
        )}

        <label className="dh-field">
          <span>{t('templates.nameLabel')}</span>
          <input
            type="text"
            className="dh-input"
            maxLength={MAX_TEMPLATE_NAME_CHARS}
            value={editingDraft.name}
            disabled={busy || isRepairing}
            onChange={(event) => onUpdateDraftName(event.target.value)}
          />
        </label>

        <dl className="dh-meta">
          <dt>{t('templates.originLabel')}</dt>
          <dd>{editingDraft.origin}</dd>
        </dl>

        <label className="dh-field">
          <span>{t('templates.pathPrefixLabel')}</span>
          <input
            type="text"
            className="dh-input"
            maxLength={MAX_PATH_PREFIX_CHARS}
            placeholder={t('templates.pathPrefixPlaceholder')}
            value={editingDraft.pathPrefix}
            disabled={busy || isRepairing}
            onChange={(event) => onUpdateDraftPathPrefix(event.target.value)}
          />
        </label>
        <p className="dh-text-muted">{t('templates.pathPrefixHint')}</p>

        {!prefixCheck.ok && (
          <p className="dh-alert dh-alert-error" role="alert">
            {t('templates.errorInvalidScope')}
          </p>
        )}

        {pathChanged && (
          <label className="dh-checkbox-row">
            <input
              type="checkbox"
              checked={editingDraft.pathScopeConfirmed}
              disabled={busy || isRepairing}
              onChange={(event) => onTogglePathScopeConfirm(event.target.checked)}
            />
            <span>
              {t('templates.scopeConfirm', {
                scope: `${nextSiteRule.origin}${nextSiteRule.pathPrefix ?? ''}`,
              })}
            </span>
          </label>
        )}

        {!compatiblePage && (
          <p className="dh-text-muted">{t('templates.repairNeedsCompatiblePage')}</p>
        )}

        {isRepairing && (
          <div className="dh-alert dh-alert-warning dh-picker-active-banner" role="status">
            <span>{t('templates.repairingHint')}</span>
            <button
              type="button"
              className="dh-btn dh-btn-small"
              disabled={busy}
              onClick={onCancelRepairSelector}
            >
              {t('fields.cancelButton')}
            </button>
          </div>
        )}

        <div className="dh-card-header">
          <span className="dh-card-title">{t('templates.rulesLabel')}</span>
          <button
            type="button"
            className="dh-btn dh-btn-small"
            disabled={busy || isRepairing || editingDraft.fields.length >= MAX_FIELDS}
            onClick={onAddDraftField}
          >
            {t('fields.addButton')}
          </button>
        </div>

        {editingDraft.fields.length === 0 && (
          <p className="dh-alert dh-alert-error" role="alert">
            {t('templates.errorNoFields')}
          </p>
        )}

        {hasUnvalidatedSelectors && (
          <p className="dh-alert dh-alert-warning" role="status">
            {t('templates.editSelectorValidationRequired')}
          </p>
        )}

        <ul className="dh-field-list">
          {editingDraft.fields.map((field, index) => {
            const nameIssue = getDraftFieldNameIssue(editingDraft.fields, field);
            const trimmedSelector = field.selector.trim();
            const selectorValid =
              Boolean(trimmedSelector) && isValidPersistedSelector(trimmedSelector);
            const needsValidation = fieldRequiresValidation(field);
            const validationState = Object.prototype.hasOwnProperty.call(
              editingDraft.selectorValidations,
              field.id,
            )
              ? editingDraft.selectorValidations[field.id]
              : undefined;
            const currentValidation =
              validationState &&
              validationState.selector === trimmedSelector &&
              currentScopeKey !== null &&
              validationState.siteScope === currentScopeKey
                ? validationState
                : undefined;
            const isThisRepairing = repairingFieldId === field.id;
            const isThisTesting = testingTemplateFieldId === field.id;
            return (
              <li key={field.id} className="dh-field-card" data-template-field-id={field.id}>
                <div className="dh-field-card-top">
                  <label className="dh-field dh-field-name-input">
                    <span className="dh-sr-only">{t('fields.nameLabel')}</span>
                    <input
                      type="text"
                      className="dh-input"
                      maxLength={MAX_FIELD_NAME_CHARS}
                      aria-label={t('fields.nameLabel')}
                      aria-invalid={nameIssue !== null}
                      value={field.name}
                      disabled={busy || isRepairing}
                      onChange={(event) => onRenameDraftField(field.id, event.target.value)}
                    />
                  </label>
                  <div className="dh-field-order-controls">
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      aria-label={t('fields.moveUpAria', { name: field.name || t('fields.untitledField') })}
                      title={t('fields.moveUp')}
                      disabled={index === 0 || busy || isRepairing}
                      onClick={() => onMoveDraftField(field.id, 'up')}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      aria-label={t('fields.moveDownAria', { name: field.name || t('fields.untitledField') })}
                      title={t('fields.moveDown')}
                      disabled={index === editingDraft.fields.length - 1 || busy || isRepairing}
                      onClick={() => onMoveDraftField(field.id, 'down')}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      aria-label={t('fields.removeAria', { name: field.name || t('fields.untitledField') })}
                      title={t('fields.removeButton')}
                      disabled={busy || isRepairing}
                      onClick={() => onRemoveDraftField(field.id)}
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
                      disabled={busy || isRepairing}
                      onChange={(event) =>
                        onUpdateDraftFieldType(field.id, {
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
                      disabled={busy || isRepairing}
                      onChange={(event) =>
                        onUpdateDraftFieldType(field.id, {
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
                      value={field.numberLocale ?? 'en'}
                      disabled={busy || isRepairing}
                      onChange={(event) =>
                        onUpdateDraftFieldType(field.id, {
                          numberLocale: event.target.value as NumberLocale,
                        })
                      }
                    >
                      <option value="en">{t('fields.numberLocaleEn')}</option>
                      <option value="tr">{t('fields.numberLocaleTr')}</option>
                    </select>
                  </label>
                )}

                <label className="dh-field">
                  <span>{t('templates.editSelectorLabel')}</span>
                  <input
                    type="text"
                    className="dh-input dh-input-mono"
                    maxLength={MAX_SELECTOR_LENGTH}
                    placeholder={t('templates.editSelectorPlaceholder')}
                    aria-label={t('templates.editSelectorLabel')}
                    aria-invalid={!selectorValid}
                    value={field.selector}
                    disabled={busy || isRepairing || isTestingSelector}
                    onChange={(event) => onUpdateDraftFieldSelector(field.id, event.target.value)}
                  />
                </label>

                {!selectorValid && (
                  <p className="dh-field-inline-error" role="alert">
                    {trimmedSelector
                      ? t('templates.editSelectorInvalid')
                      : t('templates.repairRequired')}
                  </p>
                )}

                {selectorValid && currentValidation?.status === 'valid' && (
                  <p className="dh-alert dh-alert-success" role="status">
                    {currentValidation.fragile
                      ? t('templates.editSelectorValidatedFragile')
                      : t('templates.editSelectorValidated')}
                  </p>
                )}

                {selectorValid && currentValidation?.status === 'invalid' && currentValidation.message && (
                  <p className="dh-field-inline-error" role="alert">
                    {currentValidation.message}
                  </p>
                )}

                {selectorValid && needsValidation && !currentValidation && (
                  <p className="dh-text-muted">{t('templates.editSelectorValidationRequired')}</p>
                )}

                {field.warnings.includes('fragile-selector') && (
                  <span className="dh-status dh-status-warning">{t('fields.fragileBadge')}</span>
                )}

                <div className="dh-actions">
                  {isThisRepairing ? (
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      disabled={busy}
                      onClick={onCancelRepairSelector}
                    >
                      {t('fields.cancelButton')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="dh-btn dh-btn-small"
                      disabled={
                        !compatiblePage || busy || isRepairing || isTestingSelector || saveLocked
                      }
                      onClick={() => onStartRepairSelector(field.id)}
                    >
                      {t('templates.repairButton')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="dh-btn dh-btn-small"
                    disabled={
                      !compatiblePage ||
                      !selectorValid ||
                      busy ||
                      isRepairing ||
                      isTestingSelector ||
                      saveLocked
                    }
                    onClick={() => onTestDraftFieldSelector(field.id)}
                  >
                    {isThisTesting
                      ? t('templates.editSelectorTesting')
                      : t('templates.editSelectorTestButton')}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>

        <div className="dh-actions">
          <button
            type="button"
            className="dh-btn dh-btn-primary"
            disabled={!canSave}
            onClick={onSaveDraft}
          >
            {busy ? t('templates.saving') : t('templates.saveChangesButton')}
          </button>
        </div>
      </section>
    );
  }

  const visibleSelectedExportIds = new Set(
    templates.filter((tpl) => selectedExportIds.has(tpl.id)).map((tpl) => tpl.id),
  );

  const toggleExportSelection = (templateId: string) => {
    setSelectedExportIds((prev) => {
      const next = new Set(prev);
      if (next.has(templateId)) next.delete(templateId);
      else next.add(templateId);
      return next;
    });
  };

  const requestSingleExport = (templateId: string) => {
    setSingleExportRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, templateId }));
  };

  return (
    <>
    <section className="dh-card" aria-labelledby="dh-templates-heading">
      <div className="dh-card-header">
        <h2 id="dh-templates-heading" className="dh-card-title">
          {t('templates.manageHeading')}
        </h2>
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={loading || busy}
          onClick={onRefresh}
        >
          {t('datasets.refresh')}
        </button>
      </div>

      {feedback && (
        <p
          className={`dh-alert ${feedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'}`}
          role={feedback.kind === 'error' ? 'alert' : 'status'}
        >
          {feedback.message}
        </p>
      )}

      {loading && <p className="dh-text-muted">{t('templates.loading')}</p>}

      {!loading && templates.length === 0 && (
        <p className="dh-text-muted">{t('templates.empty')}</p>
      )}

      {templates.length > 0 && (
        <ul className="dh-list">
          {templates.map((tpl) => {
            const isDeleting = deletingTemplateId === tpl.id;
            return (
              <li key={tpl.id} className="dh-result-row">
                <div className="dh-card-header">
                  <div className="dh-badge-group">
                    <input
                      type="checkbox"
                      aria-label={t('templateTransfer.selectForExport', { name: tpl.name })}
                      checked={visibleSelectedExportIds.has(tpl.id)}
                      disabled={busy}
                      onChange={() => toggleExportSelection(tpl.id)}
                    />
                    <span className="dh-list-item-title">{tpl.name}</span>
                    <span className="dh-status dh-status-ready">
                      {tpl.mode === 'list' ? t('datasets.kindList') : t('datasets.kindFields')}
                    </span>
                  </div>
                  <span className="dh-status dh-status-neutral">
                    {t('templates.revisionLabel', { rev: tpl.revision })}
                  </span>
                </div>
                <span className="dh-list-item-meta">
                  {tpl.siteRule.origin}
                  {tpl.siteRule.pathPrefix ?? ''} ·{' '}
                  {tpl.fields.length === 1
                    ? t('templates.fieldCountOne')
                    : t('templates.fieldCount', { count: tpl.fields.length })}
                  {tpl.mode === 'list' ? ` · ${tpl.listContainer.selector}` : ''}
                </span>
                <div className="dh-actions">
                  <button
                    type="button"
                    className="dh-btn dh-btn-small"
                    disabled={busy || saveLocked}
                    onClick={() => onStartEdit(tpl)}
                  >
                    {t('templates.editButton')}
                  </button>
                  <button
                    type="button"
                    className="dh-btn dh-btn-small"
                    disabled={busy || saveLocked}
                    onClick={() => onDuplicate(tpl)}
                  >
                    {t('templates.duplicateButton')}
                  </button>
                  <button
                    type="button"
                    className="dh-btn dh-btn-small"
                    disabled={busy}
                    onClick={() => requestSingleExport(tpl.id)}
                  >
                    {t('templateTransfer.exportSingleButton')}
                  </button>
                  <button
                    type="button"
                    className="dh-btn dh-btn-small"
                    disabled={busy || saveLocked}
                    onClick={() => onRequestDelete(tpl.id)}
                  >
                    {t('templates.deleteButton')}
                  </button>
                </div>

                {isDeleting && (
                  <div className="dh-alert dh-alert-warning" role="alert">
                    <p className="dh-text-muted">{t('templates.deleteConfirmHint')}</p>
                    <div className="dh-actions">
                      <button
                        type="button"
                        className="dh-btn dh-btn-small"
                        disabled={busy}
                        onClick={() => onConfirmDelete(tpl)}
                      >
                        {t('templates.confirmDeleteButton')}
                      </button>
                      <button
                        type="button"
                        className="dh-btn dh-btn-small"
                        disabled={busy}
                        onClick={onCancelDelete}
                      >
                        {t('templates.saveCancelButton')}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>

    <TemplateTransferPanel
      templates={templates}
      selectedIds={visibleSelectedExportIds}
      busy={busy || saveLocked}
      singleExportRequest={singleExportRequest}
      onTemplatesImported={onRefresh}
      onClearSelection={() => setSelectedExportIds(new Set())}
    />
    </>
  );
}
