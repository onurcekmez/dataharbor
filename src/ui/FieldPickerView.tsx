import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MAX_FIELDS,
  MAX_FIELD_NAME_CHARS,
  hasDuplicateFieldName,
  normalizeFieldName,
  type ExtractedFieldResult,
  type FieldDataType,
  type FieldExtractionType,
  type NumberLocale,
  type StructuredPreviewSnapshot,
} from '../core/contracts/fields';
import {
  MAX_DATASET_NAME_CHARS,
  areFieldSchemasCompatible,
  normalizeDatasetName,
  type FieldColumn,
  type FieldsDataset,
  type SaveFieldsRecordInput,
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
  type Template,
} from '../core/contracts/templates';
import {
  MAX_SELECTOR_LENGTH,
  isSuspiciousSelector,
  isValidPersistedSelector,
} from '../core/extraction/selectorEngine';
import type { PageContextToken } from '../core/contracts/messages';
import type { SelectionPreview } from '../core/contracts/selection';

export const NEW_FIELDS_DATASET_VALUE = '__new_fields__';

export interface SelectedElementState {
  preview: SelectionPreview;
  sourceContext: PageContextToken;
  isStale: boolean;
}

export interface FieldDraft {
  id: string;
  name: string;
  extractionType: FieldExtractionType;
  dataType: FieldDataType;
  numberLocale: NumberLocale;
  selection: SelectedElementState | null;
  validating: boolean;
  error: string | null;
}

export interface StructuredPreviewState {
  snapshot: StructuredPreviewSnapshot;
  columns: FieldColumn[];
  pageChanged: boolean;
  fieldsChanged: boolean;
  partialConfirmed: boolean;
  staleConfirmed: boolean;
  pendingSave: SaveFieldsRecordInput | null;
  lastSavedSignature: string | null;
}

export interface FieldsSaveFeedback {
  kind: 'success' | 'error';
  message: string;
  conflictDatasetId?: string;
}

interface FieldPickerViewProps {
  canInteract: boolean;
  saveLocked: boolean;
  currentOrigin: string | null;
  defaultPathPrefix: string;
  matchingTemplates: Template[];
  selectedTemplate: Template | null;
  templateOutdatedReason: 'deleted' | 'revised' | null;
  templateSaveOpen: boolean;
  templateName: string;
  templatePathPrefix: string;
  templateScopeConfirmed: boolean;
  savingTemplate: boolean;
  templateFeedback: { kind: 'success' | 'error'; message: string } | null;
  fields: FieldDraft[];
  fieldsDatasets: FieldsDataset[];
  selectedTarget: string;
  newDatasetName: string;
  savingFields: boolean;
  saveFeedback: FieldsSaveFeedback | null;
  pickingFieldId: string | null;
  resolvingFieldId: string | null;
  busy: boolean;
  extracting: boolean;
  structuredPreview: StructuredPreviewState | null;
  errorMessage: string | null;
  extractError: string | null;
  statusMessage: string | null;
  onAddField: () => void;
  onRenameField: (fieldId: string, name: string) => void;
  onUpdateFieldType: (
    fieldId: string,
    patch: Partial<Pick<FieldDraft, 'extractionType' | 'dataType' | 'numberLocale'>>,
  ) => void;
  onMoveField: (fieldId: string, direction: 'up' | 'down') => void;
  onRemoveField: (fieldId: string) => void;
  onStartSelection: (fieldId: string) => void;
  onCancelSelection: () => void;
  onValidateSelector: (fieldId: string) => void;
  onApplyAdvancedSelector: (fieldId: string, selector: string) => void;
  onExtractFields: () => void;
  onSelectTarget: (target: string) => void;
  onChangeNewDatasetName: (name: string) => void;
  onTogglePartialConfirm: (checked: boolean) => void;
  onToggleStaleConfirm: (checked: boolean) => void;
  onSaveFields: () => void;
  onUseConflictDataset: (datasetId: string) => void;
  onSelectTemplate: (template: Template) => void;
  onClearTemplate: () => void;
  onToggleTemplateSaveOpen: (open: boolean) => void;
  onChangeTemplateName: (name: string) => void;
  onChangeTemplatePathPrefix: (prefix: string) => void;
  onToggleTemplateScopeConfirm: (checked: boolean) => void;
  onSaveTemplate: () => void;
  fieldsDedupeReview: DedupeReviewState;
  fieldsDedupeSnapshotKey: string | null;
  onCheckFieldsDuplicates: () => void;
  onSelectFieldsDedupePolicy: (policy: DedupePolicy) => void;
  onSelectFieldsAmbiguousAction: (action: DedupeAmbiguousAction) => void;
}

function getFieldNameIssue(fields: FieldDraft[], field: FieldDraft): 'empty' | 'duplicate' | null {
  const normalized = normalizeFieldName(field.name);
  if (!normalized) {
    return 'empty';
  }
  if (hasDuplicateFieldName(fields, normalized, field.id)) {
    return 'duplicate';
  }
  return null;
}

export function FieldPickerView({
  canInteract,
  saveLocked,
  currentOrigin,
  matchingTemplates,
  selectedTemplate,
  templateOutdatedReason,
  templateSaveOpen,
  templateName,
  templatePathPrefix,
  templateScopeConfirmed,
  savingTemplate,
  templateFeedback,
  fields,
  fieldsDatasets,
  selectedTarget,
  newDatasetName,
  savingFields,
  saveFeedback,
  pickingFieldId,
  resolvingFieldId,
  busy,
  extracting,
  structuredPreview,
  errorMessage,
  extractError,
  statusMessage,
  onAddField,
  onRenameField,
  onUpdateFieldType,
  onMoveField,
  onRemoveField,
  onStartSelection,
  onCancelSelection,
  onValidateSelector,
  onApplyAdvancedSelector,
  onExtractFields,
  onSelectTarget,
  onChangeNewDatasetName,
  onTogglePartialConfirm,
  onToggleStaleConfirm,
  onSaveFields,
  onUseConflictDataset,
  onSelectTemplate,
  onClearTemplate,
  onToggleTemplateSaveOpen,
  onChangeTemplateName,
  onChangeTemplatePathPrefix,
  onToggleTemplateScopeConfirm,
  onSaveTemplate,
  fieldsDedupeReview,
  fieldsDedupeSnapshotKey,
  onCheckFieldsDuplicates,
  onSelectFieldsDedupePolicy,
  onSelectFieldsAmbiguousAction,
}: FieldPickerViewProps) {
  const { t } = useTranslation();
  const [expandedAdvancedIds, setExpandedAdvancedIds] = useState<Set<string>>(() => new Set());
  const [advancedDrafts, setAdvancedDrafts] = useState<Map<string, string>>(() => new Map());
  const isPicking = pickingFieldId !== null;
  const isResolvingAdvanced = resolvingFieldId !== null;
  const fieldsSaveLocked = savingFields || Boolean(structuredPreview?.pendingSave);
  const editLocked =
    extracting || saveLocked || fieldsSaveLocked || savingTemplate || isResolvingAdvanced;
  const hasNameIssues = fields.some((field) => getFieldNameIssue(fields, field) !== null);
  const hasUnselectedFields = fields.some((field) => !field.selection?.preview.selector);
  const hasStaleSelections = fields.some((field) => Boolean(field.selection?.isStale));
  const hasNonUniqueOrInvalid = fields.some(
    (field) =>
      !field.selection ||
      field.selection.preview.status !== 'unique' ||
      !field.selection.preview.matchesTarget,
  );
  const hasSuspiciousSelectors = fields.some(
    (field) =>
      Boolean(field.selection?.preview.selector) &&
      isSuspiciousSelector(field.selection!.preview.selector),
  );
  const canOpenSaveTemplate =
    canInteract &&
    !isPicking &&
    !editLocked &&
    fields.length > 0 &&
    !hasNameIssues &&
    !hasUnselectedFields &&
    !hasStaleSelections &&
    !hasNonUniqueOrInvalid &&
    !hasSuspiciousSelectors &&
    Boolean(currentOrigin);
  const normalizedPrefixCheck = normalizePathPrefix(templatePathPrefix || undefined);
  const templateScopeText =
    currentOrigin && normalizedPrefixCheck.ok
      ? `${currentOrigin}${normalizedPrefixCheck.value ?? ''}`
      : currentOrigin ?? '';
  const atMaxFields = fields.length >= MAX_FIELDS;

  const strategyLabel = (strategy: SelectionPreview['strategy']): string => {
    if (strategy === 'id') return t('fields.strategyId');
    if (strategy === 'attribute') return t('fields.strategyAttribute');
    if (strategy === 'class') return t('fields.strategyClass');
    if (strategy === 'parent-relative') return t('fields.strategyParent');
    return t('fields.strategyStructural');
  };

  const warningLabel = (warning: string): string | null => {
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
    if (warning === 'invalid-selector-syntax' || warning === 'empty-selector' || warning === 'selector-too-long') {
      return t('fields.matchInvalid');
    }
    return null;
  };

  const renderMatchBadge = (preview: SelectionPreview) => {
    if (preview.status === 'unique') {
      return <span className="dh-status dh-status-ready">{t('fields.matchUnique')}</span>;
    }
    if (preview.status === 'ambiguous') {
      return (
        <span className="dh-status dh-status-warning">
          {t('fields.matchAmbiguous', { count: preview.matchCount })}
        </span>
      );
    }
    if (preview.status === 'missing') {
      return <span className="dh-status dh-status-error">{t('fields.matchMissing')}</span>;
    }
    return <span className="dh-status dh-status-error">{t('fields.matchInvalid')}</span>;
  };

  const renderResultBadge = (result: ExtractedFieldResult) => {
    if (result.status === 'ok') {
      return <span className="dh-status dh-status-ready">{t('fields.resultOk')}</span>;
    }
    if (result.status === 'missing') {
      return <span className="dh-status dh-status-warning">{t('fields.resultMissing')}</span>;
    }
    if (result.status === 'ambiguous') {
      return (
        <span className="dh-status dh-status-error">
          {result.matchCount > 1
            ? t('fields.matchAmbiguous', { count: result.matchCount })
            : t('fields.resultAmbiguous')}
        </span>
      );
    }
    if (result.status === 'invalid-number') {
      return <span className="dh-status dh-status-warning">{t('fields.resultInvalidNumber')}</span>;
    }
    if (result.status === 'invalid-url') {
      return <span className="dh-status dh-status-warning">{t('fields.resultInvalidUrl')}</span>;
    }
    if (result.status === 'excluded-target') {
      return <span className="dh-status dh-status-error">{t('fields.resultExcluded')}</span>;
    }
    if (result.status === 'limit-exceeded') {
      return <span className="dh-status dh-status-error">{t('fields.resultLimitExceeded')}</span>;
    }
    return <span className="dh-status dh-status-error">{t('fields.matchInvalid')}</span>;
  };

  const pickingField = fields.find((f) => f.id === pickingFieldId) ?? null;

  return (
    <>
      {matchingTemplates.length > 0 && (
        <section className="dh-card" aria-labelledby="dh-matching-templates-heading">
          <div className="dh-card-header">
            <h2 id="dh-matching-templates-heading" className="dh-card-title">
              {t('templates.matchingHeading')}
            </h2>
          </div>
          <p className="dh-text-muted">{t('templates.matchingHint')}</p>
          <ul className="dh-list">
            {matchingTemplates.map((tpl) => {
              const isSelected = selectedTemplate?.id === tpl.id;
              return (
                <li key={tpl.id} className="dh-result-row">
                  <div className="dh-card-header">
                    <span className="dh-list-item-title">{tpl.name}</span>
                    <span className="dh-status dh-status-neutral">
                      {t('templates.revisionLabel', { rev: tpl.revision })}
                    </span>
                  </div>
                  <span className="dh-list-item-meta">
                    {tpl.siteRule.origin}
                    {tpl.siteRule.pathPrefix ?? ''} · {tpl.fields.length}{' '}
                    {t('fields.heading').toLocaleLowerCase()}
                  </span>
                  <div className="dh-actions">
                    <button
                      type="button"
                      className={`dh-btn dh-btn-small ${isSelected ? 'dh-btn-primary' : ''}`}
                      disabled={isPicking || editLocked || isSelected}
                      onClick={() => onSelectTemplate(tpl)}
                    >
                      {isSelected ? t('templates.selectedHeading') : t('templates.selectButton')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {selectedTemplate ? (
        <section className="dh-card" aria-labelledby="dh-selected-template-heading">
          <div className="dh-card-header">
            <div className="dh-badge-group">
              <h2 id="dh-selected-template-heading" className="dh-card-title">
                {selectedTemplate.name}
              </h2>
              <span className="dh-status dh-status-neutral">
                {t('templates.revisionLabel', { rev: selectedTemplate.revision })}
              </span>
            </div>
            <button
              type="button"
              className="dh-btn dh-btn-small"
              disabled={editLocked}
              onClick={onClearTemplate}
            >
              {t('templates.clearButton')}
            </button>
          </div>
          <dl className="dh-meta">
            <dt>{t('templates.scopeLabel')}</dt>
            <dd>
              {selectedTemplate.siteRule.origin}
              {selectedTemplate.siteRule.pathPrefix ?? ''}
            </dd>
          </dl>
          <ul className="dh-field-list">
            {selectedTemplate.fields.map((f) => (
              <li key={f.id} className="dh-result-row">
                <div className="dh-card-header">
                  <strong className="dh-list-item-title">{f.name}</strong>
                  <div className="dh-badge-group">
                    <span className="dh-status dh-status-neutral">
                      {f.dataType === 'number'
                        ? t('fields.typeNumber')
                        : f.dataType === 'url'
                          ? t('fields.typeUrl')
                          : t('fields.typeText')}
                    </span>
                    {f.warnings.includes('fragile-selector') && (
                      <span className="dh-status dh-status-warning">{t('fields.fragileBadge')}</span>
                    )}
                  </div>
                </div>
                <code className="dh-code-block">{f.selector}</code>
              </li>
            ))}
          </ul>
          <div className="dh-actions">
            <button
              type="button"
              className="dh-btn dh-btn-primary"
              disabled={!canInteract || busy || editLocked}
              onClick={onExtractFields}
            >
              {extracting ? t('fields.extracting') : t('fields.extractButton')}
            </button>
          </div>
          {extractError && (
            <p className="dh-alert dh-alert-error" role="alert">
              {extractError}
            </p>
          )}
        </section>
      ) : (
      <section className="dh-card" aria-labelledby="dh-fields-heading">
        <div className="dh-card-header">
          <h2 id="dh-fields-heading" className="dh-card-title">
            {t('fields.heading')}
          </h2>
          <span className="dh-text-muted">
            {t('fields.countLabel', { count: fields.length, max: MAX_FIELDS })}
          </span>
        </div>
        <p className="dh-text-muted">{t('fields.description')}</p>
        <p className="dh-text-muted">{t('fields.pickerKeyboardNote')}</p>

        <div className="dh-actions">
          <button
            type="button"
            className="dh-btn"
            disabled={atMaxFields || isPicking || editLocked}
            onClick={onAddField}
          >
            {t('fields.addButton')}
          </button>
          <button
            type="button"
            className="dh-btn dh-btn-primary"
            disabled={
              !canInteract ||
              isPicking ||
              busy ||
              editLocked ||
              fields.length === 0 ||
              hasNameIssues ||
              hasUnselectedFields ||
              hasStaleSelections
            }
            onClick={onExtractFields}
          >
            {extracting ? t('fields.extracting') : t('fields.extractButton')}
          </button>
          <button
            type="button"
            className="dh-btn"
            disabled={!canOpenSaveTemplate}
            onClick={() => onToggleTemplateSaveOpen(!templateSaveOpen)}
          >
            {templateSaveOpen ? t('templates.saveCancelButton') : t('templates.saveOpenButton')}
          </button>
        </div>

        {hasSuspiciousSelectors && (
          <p className="dh-alert dh-alert-warning" role="status">
            {t('templates.errorSuspiciousSelector')}
          </p>
        )}

        {templateFeedback && (
          <p
            className={`dh-alert ${templateFeedback.kind === 'error' ? 'dh-alert-error' : 'dh-alert-success'}`}
            role={templateFeedback.kind === 'error' ? 'alert' : 'status'}
          >
            {templateFeedback.message}
          </p>
        )}

        {templateSaveOpen && (
          <div className="dh-field-card" aria-labelledby="dh-save-template-heading">
            <h3 id="dh-save-template-heading" className="dh-card-title">
              {t('templates.saveHeading')}
            </h3>
            <label className="dh-field">
              <span>{t('templates.nameLabel')}</span>
              <input
                type="text"
                className="dh-input"
                maxLength={MAX_TEMPLATE_NAME_CHARS}
                placeholder={t('templates.namePlaceholder')}
                value={templateName}
                disabled={savingTemplate}
                onChange={(event) => onChangeTemplateName(event.target.value)}
              />
            </label>
            <dl className="dh-meta">
              <dt>{t('templates.originLabel')}</dt>
              <dd>{currentOrigin ?? '—'}</dd>
            </dl>
            <label className="dh-field">
              <span>{t('templates.pathPrefixLabel')}</span>
              <input
                type="text"
                className="dh-input"
                maxLength={MAX_PATH_PREFIX_CHARS}
                placeholder={t('templates.pathPrefixPlaceholder')}
                value={templatePathPrefix}
                disabled={savingTemplate}
                onChange={(event) => onChangeTemplatePathPrefix(event.target.value)}
              />
            </label>
            <p className="dh-text-muted">{t('templates.pathPrefixHint')}</p>
            {!normalizedPrefixCheck.ok && (
              <p className="dh-alert dh-alert-error" role="alert">
                {t('templates.errorInvalidScope')}
              </p>
            )}
            <p className="dh-text-muted">{t('templates.rulesLabel')}:</p>
            <ul className="dh-list">
              {fields.map((f) => (
                <li key={f.id} className="dh-list-item-meta">
                  <strong>{f.name}</strong> ({f.extractionType} → {f.dataType}):{' '}
                  <code>{f.selection?.preview.selector ?? '—'}</code>
                </li>
              ))}
            </ul>
            <label className="dh-checkbox-row">
              <input
                type="checkbox"
                checked={templateScopeConfirmed}
                disabled={savingTemplate}
                onChange={(event) => onToggleTemplateScopeConfirm(event.target.checked)}
              />
              <span>{t('templates.scopeConfirm', { scope: templateScopeText })}</span>
            </label>
            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-primary dh-btn-small"
                disabled={
                  !canOpenSaveTemplate ||
                  savingTemplate ||
                  !templateScopeConfirmed ||
                  !normalizedPrefixCheck.ok ||
                  templateName.trim().length === 0
                }
                onClick={onSaveTemplate}
              >
                {savingTemplate ? t('templates.saving') : t('templates.saveConfirmButton')}
              </button>
            </div>
          </div>
        )}

        {atMaxFields && (
          <p className="dh-alert dh-alert-warning" role="status">
            {t('fields.maxFieldsReached', { max: MAX_FIELDS })}
          </p>
        )}

        {isPicking && (
          <div className="dh-alert dh-alert-warning dh-picker-active-banner" role="status">
            <span>
              {t('fields.selectingForField', { name: pickingField?.name || t('fields.untitledField') })}
            </span>
            <button
              type="button"
              className="dh-btn dh-btn-small"
              disabled={busy}
              onClick={onCancelSelection}
            >
              {t('fields.cancelButton')}
            </button>
          </div>
        )}

        {hasNameIssues && fields.length > 0 && (
          <p className="dh-alert dh-alert-error" role="alert">
            {t('fields.fixNamesHint')}
          </p>
        )}

        {!hasNameIssues && hasUnselectedFields && fields.length > 0 && (
          <p className="dh-alert dh-alert-warning" role="status">
            {t('fields.selectAllHint')}
          </p>
        )}

        {!hasNameIssues && !hasUnselectedFields && hasStaleSelections && canInteract && (
          <p className="dh-alert dh-alert-warning" role="status">
            {t('fields.reselectStaleHint')}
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
        {extractError && (
          <p className="dh-alert dh-alert-error" role="alert">
            {extractError}
          </p>
        )}

        {fields.length === 0 && <p className="dh-text-muted">{t('fields.emptyFields')}</p>}

        {fields.length > 0 && (
          <ul className="dh-field-list">
            {fields.map((field, index) => {
              const nameIssue = getFieldNameIssue(fields, field);
              const isThisPicking = pickingFieldId === field.id;
              const sel = field.selection;
              const selWarnings = sel?.preview.warnings ?? [];
              const displayWarnings = selWarnings.filter((w) => warningLabel(w) !== null);

              return (
                <li key={field.id} className="dh-field-card" data-field-id={field.id}>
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
                        disabled={editLocked}
                        onChange={(event) => onRenameField(field.id, event.target.value)}
                      />
                    </label>
                    <div className="dh-field-order-controls">
                      <button
                        type="button"
                        className="dh-btn dh-btn-small"
                        aria-label={t('fields.moveUpAria', { name: field.name || t('fields.untitledField') })}
                        title={t('fields.moveUp')}
                        disabled={index === 0 || editLocked || isPicking}
                        onClick={() => onMoveField(field.id, 'up')}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="dh-btn dh-btn-small"
                        aria-label={t('fields.moveDownAria', { name: field.name || t('fields.untitledField') })}
                        title={t('fields.moveDown')}
                        disabled={index === fields.length - 1 || editLocked || isPicking}
                        onClick={() => onMoveField(field.id, 'down')}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="dh-btn dh-btn-small"
                        aria-label={t('fields.removeAria', { name: field.name || t('fields.untitledField') })}
                        title={t('fields.removeButton')}
                        disabled={editLocked}
                        onClick={() => onRemoveField(field.id)}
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
                        disabled={editLocked}
                        onChange={(event) =>
                          onUpdateFieldType(field.id, {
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
                        disabled={editLocked}
                        onChange={(event) =>
                          onUpdateFieldType(field.id, {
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
                        disabled={editLocked}
                        onChange={(event) =>
                          onUpdateFieldType(field.id, {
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
                    {sel ? (
                      renderMatchBadge(sel.preview)
                    ) : (
                      <span className="dh-status dh-status-neutral">{t('fields.notSelected')}</span>
                    )}
                    {sel?.isStale && (
                      <span className="dh-status dh-status-warning">{t('fields.staleBadge')}</span>
                    )}
                    {sel?.preview.warnings.includes('fragile-selector') && (
                      <span className="dh-status dh-status-warning">{t('fields.fragileBadge')}</span>
                    )}
                  </div>

                  {sel && (
                    <dl className="dh-meta">
                      <dt>{t('fields.selectorLabel')}</dt>
                      <dd className="dh-code-block">{sel.preview.selector || '—'}</dd>
                      <dt>{t('fields.strategyLabel')}</dt>
                      <dd className="dh-meta-plain">{strategyLabel(sel.preview.strategy)}</dd>
                      <dt>{t('fields.shortPreviewLabel')}</dt>
                      <dd className="dh-meta-plain">
                        {field.extractionType === 'link-url'
                          ? sel.preview.linkUrl || '—'
                          : field.extractionType === 'image-url'
                            ? sel.preview.imageUrl || '—'
                            : sel.preview.textPreview || '—'}
                      </dd>
                    </dl>
                  )}

                  {displayWarnings.map((warning) => {
                    const text = warningLabel(warning);
                    const isError =
                      warning === 'target-removed' ||
                      warning === 'target-hidden' ||
                      warning === 'target-replaced';
                    return (
                      <p
                        key={warning}
                        className={`dh-alert ${isError ? 'dh-alert-error' : 'dh-alert-warning'}`}
                        role={isError ? 'alert' : 'status'}
                      >
                        {text}
                      </p>
                    );
                  })}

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
                        onClick={onCancelSelection}
                      >
                        {t('fields.cancelButton')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="dh-btn dh-btn-small"
                        disabled={!canInteract || busy || isPicking || editLocked}
                        onClick={() => onStartSelection(field.id)}
                      >
                        {sel ? t('fields.reselectButton') : t('fields.pickButton')}
                      </button>
                    )}
                    {sel && (
                      <button
                        type="button"
                        className="dh-btn dh-btn-small"
                        disabled={
                          !canInteract ||
                          sel.isStale ||
                          busy ||
                          isPicking ||
                          editLocked ||
                          field.validating ||
                          !sel.preview.selector
                        }
                        onClick={() => onValidateSelector(field.id)}
                      >
                        {field.validating ? t('fields.validating') : t('fields.validateButton')}
                      </button>
                    )}
                  </div>

                  {(() => {
                    const isAdvancedOpen = expandedAdvancedIds.has(field.id);
                    const draftSelector = advancedDrafts.has(field.id)
                      ? advancedDrafts.get(field.id)!
                      : sel?.preview.selector ?? '';
                    const trimmedDraft = draftSelector.trim();
                    const isDraftValid =
                      trimmedDraft.length > 0 && isValidPersistedSelector(trimmedDraft);
                    const isThisResolving = resolvingFieldId === field.id;
                    const panelId = `dh-advanced-${field.id}`;
                    return (
                      <div className="dh-advanced-selector">
                        <button
                          type="button"
                          className="dh-advanced-toggle"
                          aria-expanded={isAdvancedOpen}
                          aria-controls={panelId}
                          disabled={isPicking || fieldsSaveLocked || saveLocked || savingTemplate}
                          onClick={() => {
                            setExpandedAdvancedIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(field.id)) {
                                next.delete(field.id);
                              } else {
                                next.add(field.id);
                                if (!advancedDrafts.has(field.id) && sel?.preview.selector) {
                                  setAdvancedDrafts((prevDrafts) => {
                                    const nextDrafts = new Map(prevDrafts);
                                    nextDrafts.set(field.id, sel.preview.selector);
                                    return nextDrafts;
                                  });
                                }
                              }
                              return next;
                            });
                          }}
                        >
                          {isAdvancedOpen ? '▾ ' : '▸ '}
                          {t('fields.advancedSelectorToggle')}
                        </button>
                        {isAdvancedOpen && (
                          <div id={panelId} className="dh-field">
                            <label className="dh-field">
                              <span>{t('fields.advancedSelectorInputLabel')}</span>
                              <input
                                type="text"
                                className="dh-input dh-input-mono"
                                maxLength={MAX_SELECTOR_LENGTH}
                                placeholder={t('fields.advancedSelectorPlaceholder')}
                                value={draftSelector}
                                aria-invalid={trimmedDraft.length > 0 && !isDraftValid}
                                disabled={editLocked || isPicking}
                                onChange={(event) => {
                                  const nextValue = event.target.value;
                                  setAdvancedDrafts((prevDrafts) => {
                                    const nextDrafts = new Map(prevDrafts);
                                    nextDrafts.set(field.id, nextValue);
                                    return nextDrafts;
                                  });
                                }}
                              />
                            </label>
                            <p className="dh-text-muted">{t('fields.advancedSelectorHint')}</p>
                            {trimmedDraft.length > 0 && !isDraftValid && (
                              <p className="dh-field-inline-error" role="alert">
                                {t('fields.advancedSelectorInvalid', { max: MAX_SELECTOR_LENGTH })}
                              </p>
                            )}
                            <div className="dh-actions">
                              <button
                                type="button"
                                className="dh-btn dh-btn-small"
                                disabled={
                                  !canInteract ||
                                  busy ||
                                  isPicking ||
                                  editLocked ||
                                  field.validating ||
                                  !isDraftValid
                                }
                                onClick={() => onApplyAdvancedSelector(field.id, trimmedDraft)}
                              >
                                {isThisResolving
                                  ? t('fields.advancedSelectorApplying')
                                  : t('fields.advancedSelectorApply')}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      )}

      <section className="dh-card" aria-labelledby="dh-structured-preview-heading">
        <div className="dh-card-header">
          <h2 id="dh-structured-preview-heading" className="dh-card-title">
            {t('fields.structuredPreviewHeading')}
          </h2>
          {structuredPreview && (
            <span className="dh-text-muted">
              {t('capture.charsLabel', {
                count: structuredPreview.snapshot.totalChars,
                max: structuredPreview.snapshot.maxTotalChars,
              })}
            </span>
          )}
        </div>

        {!structuredPreview && (
          <p className="dh-text-muted">{t('fields.emptyStructuredPreview')}</p>
        )}

        {structuredPreview && (
          <>
            {structuredPreview.pageChanged && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('context.stale')}
              </p>
            )}
            {structuredPreview.fieldsChanged && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('fields.previewOutdatedFields')}
              </p>
            )}
            <dl className="dh-meta">
              <dt>{t('capture.titleLabel')}</dt>
              <dd className="dh-meta-plain">{structuredPreview.snapshot.pageTitle || '—'}</dd>
              {structuredPreview.snapshot.template && (
                <>
                  <dt>{t('templates.provenanceLabel')}</dt>
                  <dd className="dh-meta-plain">
                    {structuredPreview.snapshot.template.templateName} (
                    {t('templates.revisionLabel', {
                      rev: structuredPreview.snapshot.template.templateRevision,
                    })}
                    )
                  </dd>
                </>
              )}
              {structuredPreview.snapshot.sanitizedUrl && (
                <>
                  <dt>{t('capture.sourceLabel')}</dt>
                  <dd>{structuredPreview.snapshot.sanitizedUrl}</dd>
                </>
              )}
            </dl>
            {structuredPreview.snapshot.warnings.includes('total-size-limit-exceeded') && (
              <p className="dh-alert dh-alert-error" role="alert">
                {t('fields.warningTotalLimit')}
              </p>
            )}
            <ul className="dh-field-list">
              {structuredPreview.snapshot.fields.map((result) => (
                <li key={result.fieldId} className="dh-result-row">
                  <div className="dh-card-header">
                    <strong className="dh-list-item-title">{result.name}</strong>
                    <div className="dh-badge-group">
                      {renderResultBadge(result)}
                      {result.warnings.includes('fragile-selector') && (
                        <span className="dh-status dh-status-warning">{t('fields.fragileBadge')}</span>
                      )}
                    </div>
                  </div>
                  <div className="dh-result-value">
                    {result.status === 'ok' ? (
                      result.extractionType === 'visible-text' && result.dataType === 'text' ? (
                        <pre className="dh-pre dh-pre-compact">{String(result.value)}</pre>
                      ) : (
                        <code className="dh-code-block">{String(result.value)}</code>
                      )
                    ) : (
                      <span className="dh-null-value">null</span>
                    )}
                  </div>
                  {result.rawValue !== null && (
                    <dl className="dh-meta">
                      <dt>{t('fields.rawValueLabel')}</dt>
                      <dd className="dh-meta-plain">{result.rawValue}</dd>
                    </dl>
                  )}
                  {result.warnings.map((w) => {
                    const label = warningLabel(w);
                    if (!label) return null;
                    const isErr =
                      w === 'multiple-matches' ||
                      w === 'excluded-target' ||
                      w === 'value-too-large' ||
                      w === 'total-size-limit-exceeded';
                    return (
                      <p
                        key={w}
                        className={`dh-alert ${isErr ? 'dh-alert-error' : 'dh-alert-warning'}`}
                        role={isErr ? 'alert' : 'status'}
                      >
                        {label}
                      </p>
                    );
                  })}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {structuredPreview && (() => {
        const snapFields = structuredPreview.snapshot.fields;
        const okCount = snapFields.filter((f) => f.status === 'ok').length;
        const meaningfulCount = snapFields.filter(
          (f) => f.status === 'ok' && f.value !== null && (typeof f.value !== 'string' || f.value.trim().length > 0),
        ).length;
        const issueCount = snapFields.length - okCount;
        const isPartial = issueCount > 0;
        const selectedDataset =
          selectedTarget !== NEW_FIELDS_DATASET_VALUE
            ? fieldsDatasets.find((ds) => ds.id === selectedTarget) ?? null
            : null;
        const isTargetIncompatible =
          selectedDataset !== null &&
          !areFieldSchemasCompatible(selectedDataset.columns, structuredPreview.columns);
        const currentTargetKey =
          selectedTarget === NEW_FIELDS_DATASET_VALUE
            ? `new:fields:${normalizeDatasetName(newDatasetName).toLocaleLowerCase('en-US')}`
            : `existing:${selectedTarget}`;
        const sig = `${currentTargetKey}::${structuredPreview.snapshot.extractedAt}::${structuredPreview.snapshot.totalChars}`;
        const alreadySaved =
          structuredPreview.lastSavedSignature !== null &&
          structuredPreview.lastSavedSignature === sig;
        const hasPending = Boolean(structuredPreview.pendingSave);
        const canCheckDuplicates =
          !savingFields &&
          !busy &&
          !extracting &&
          !isPicking &&
          !saveLocked &&
          !hasPending &&
          !structuredPreview.fieldsChanged &&
          templateOutdatedReason === null &&
          meaningfulCount > 0 &&
          !isTargetIncompatible &&
          (selectedTarget === NEW_FIELDS_DATASET_VALUE
            ? newDatasetName.trim().length > 0 &&
              newDatasetName.trim().length <= MAX_DATASET_NAME_CHARS
            : selectedDataset !== null);
        const dedupeReady = isDedupeReviewReadyToSave(
          fieldsDedupeReview,
          fieldsDedupeSnapshotKey,
        );
        const canSaveFields =
          !savingFields &&
          !busy &&
          !extracting &&
          !isPicking &&
          !saveLocked &&
          (hasPending ||
            (!alreadySaved &&
              !structuredPreview.fieldsChanged &&
              templateOutdatedReason === null &&
              meaningfulCount > 0 &&
              !isTargetIncompatible &&
              dedupeReady &&
              (!isPartial || structuredPreview.partialConfirmed) &&
              (!structuredPreview.pageChanged || structuredPreview.staleConfirmed)));

        return (
          <section className="dh-card" aria-labelledby="dh-fields-save-heading">
            <h2 id="dh-fields-save-heading" className="dh-card-title">
              {t('fieldsSave.heading')}
            </h2>
            <p className="dh-text-muted">
              {t('fieldsSave.summary', {
                total: snapFields.length,
                ok: okCount,
                issues: issueCount,
              })}
            </p>

            <label className="dh-field">
              <span>{t('save.targetLabel')}</span>
              <select
                className="dh-select"
                value={selectedTarget}
                disabled={fieldsSaveLocked || saveLocked}
                onChange={(event) => onSelectTarget(event.target.value)}
              >
                <option value={NEW_FIELDS_DATASET_VALUE}>{t('save.newOption')}</option>
                {fieldsDatasets.map((ds) => {
                  const compatible = areFieldSchemasCompatible(ds.columns, structuredPreview.columns);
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

            {selectedTarget === NEW_FIELDS_DATASET_VALUE && (
              <label className="dh-field">
                <span>{t('save.newNameLabel')}</span>
                <input
                  type="text"
                  className="dh-input"
                  maxLength={MAX_DATASET_NAME_CHARS}
                  placeholder={t('save.newNamePlaceholder')}
                  value={newDatasetName}
                  disabled={fieldsSaveLocked || saveLocked}
                  onChange={(event) => onChangeNewDatasetName(event.target.value)}
                />
              </label>
            )}

            {!hasPending && structuredPreview.fieldsChanged && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('fieldsSave.fieldsChangedBlocked')}
              </p>
            )}

            {!hasPending && !structuredPreview.fieldsChanged && templateOutdatedReason === 'deleted' && (
              <p className="dh-alert dh-alert-warning" role="alert">
                {t('templates.outdatedDeletedBlocked')}
              </p>
            )}

            {!hasPending && !structuredPreview.fieldsChanged && templateOutdatedReason === 'revised' && (
              <p className="dh-alert dh-alert-warning" role="alert">
                {t('templates.outdatedRevisedBlocked')}
              </p>
            )}

            {!hasPending && !structuredPreview.fieldsChanged && templateOutdatedReason === null && meaningfulCount === 0 && (
              <p className="dh-alert dh-alert-error" role="alert">
                {t('fieldsSave.noMeaningfulData')}
              </p>
            )}

            {!hasPending && isTargetIncompatible && (
              <p className="dh-alert dh-alert-error" role="alert">
                {t('fieldsSave.schemaIncompatible')}
              </p>
            )}

            {!hasPending &&
              !structuredPreview.fieldsChanged &&
              templateOutdatedReason === null &&
              meaningfulCount > 0 &&
              isPartial && (
              <label className="dh-checkbox-row">
                <input
                  type="checkbox"
                  checked={structuredPreview.partialConfirmed}
                  disabled={savingFields}
                  onChange={(event) => onTogglePartialConfirm(event.target.checked)}
                />
                <span>{t('fieldsSave.partialConfirm')}</span>
              </label>
            )}

            {!hasPending &&
              !structuredPreview.fieldsChanged &&
              templateOutdatedReason === null &&
              meaningfulCount > 0 &&
              structuredPreview.pageChanged && (
                <label className="dh-checkbox-row">
                  <input
                    type="checkbox"
                    checked={structuredPreview.staleConfirmed}
                    disabled={savingFields}
                    onChange={(event) => onToggleStaleConfirm(event.target.checked)}
                  />
                  <span>
                    {structuredPreview.snapshot.sanitizedUrl
                      ? t('fieldsSave.staleConfirmSource', {
                          source: structuredPreview.snapshot.sanitizedUrl,
                        })
                      : t('fieldsSave.staleConfirmUnknown')}
                  </span>
                </label>
              )}

            {!hasPending &&
              !structuredPreview.fieldsChanged &&
              templateOutdatedReason === null &&
              meaningfulCount > 0 &&
              !isTargetIncompatible && (
                <DedupeReviewPanel
                  mode="fields"
                  reviewState={fieldsDedupeReview}
                  currentSnapshotKey={fieldsDedupeSnapshotKey}
                  onCheckDuplicates={onCheckFieldsDuplicates}
                  onSelectPolicy={onSelectFieldsDedupePolicy}
                  onSelectAmbiguousAction={onSelectFieldsAmbiguousAction}
                  disabled={fieldsSaveLocked || saveLocked}
                  canCheck={canCheckDuplicates}
                  hasPendingSave={hasPending}
                />
              )}

            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-primary"
                disabled={!canSaveFields}
                onClick={onSaveFields}
              >
                {savingFields
                  ? t('save.saving')
                  : hasPending
                    ? t('save.retryButton')
                    : alreadySaved
                      ? t('save.savedButton')
                      : structuredPreview.lastSavedSignature
                        ? t('fieldsSave.saveNewCopyButton')
                        : t('fieldsSave.saveButton')}
              </button>
              {saveFeedback?.conflictDatasetId && (
                <button
                  type="button"
                  className="dh-btn"
                  onClick={() => onUseConflictDataset(saveFeedback.conflictDatasetId!)}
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
        );
      })()}
    </>
  );
}
