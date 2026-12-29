import { useTranslation } from 'react-i18next';
import { MAX_FIELDS, MAX_FIELD_NAME_CHARS } from '../core/contracts/fields';
import {
  MAX_PATH_PREFIX_CHARS,
  MAX_TEMPLATE_NAME_CHARS,
  hasTemplateContentChanged,
  matchesSiteRule,
  normalizePathPrefix,
  normalizeTemplateFieldName,
  normalizeTemplateName,
  type Template,
  type TemplateFieldDefinition,
} from '../core/contracts/templates';
import { isValidPersistedSelector } from '../core/extraction/selectorEngine';
import type { FieldDataType, FieldExtractionType, NumberLocale } from '../core/extraction/fieldExtraction';

export interface TemplateEditDraft {
  templateId: string;
  expectedRevision: number;
  origin: string;
  name: string;
  pathPrefix: string;
  fields: TemplateFieldDefinition[];
  pathScopeConfirmed: boolean;
  confirmDiscard: boolean;
}

export interface TemplatesViewProps {
  templates: Template[];
  loading: boolean;
  busy: boolean;
  saveLocked: boolean;
  currentPageUrl: string | null;
  canInteract: boolean;
  editingDraft: TemplateEditDraft | null;
  repairingFieldId: string | null;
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
  onSaveDraft: () => void;
  onRequestCancelEdit: () => void;
  onConfirmDiscardEdit: () => void;
  onKeepEditing: () => void;
}

function getDraftFieldNameIssue(
  fields: TemplateFieldDefinition[],
  field: TemplateFieldDefinition,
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
  repairingFieldId,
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
  onSaveDraft,
  onRequestCancelEdit,
  onConfirmDiscardEdit,
  onKeepEditing,
}: TemplatesViewProps) {
  const { t } = useTranslation();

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
    const canSave =
      !busy &&
      !saveLocked &&
      !isRepairing &&
      isDirty &&
      prefixCheck.ok &&
      normalizeTemplateName(editingDraft.name).length >= 1 &&
      editingDraft.fields.length >= 1 &&
      !hasNameIssues &&
      !hasInvalidSelectors &&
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

        <ul className="dh-field-list">
          {editingDraft.fields.map((field, index) => {
            const nameIssue = getDraftFieldNameIssue(editingDraft.fields, field);
            const selectorValid = Boolean(field.selector.trim()) && isValidPersistedSelector(field.selector);
            const isThisRepairing = repairingFieldId === field.id;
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

                <dl className="dh-meta">
                  <dt>{t('fields.selectorLabel')}</dt>
                  <dd className="dh-code-block">{field.selector || '—'}</dd>
                </dl>

                {!selectorValid && (
                  <p className="dh-field-inline-error" role="alert">
                    {t('templates.repairRequired')}
                  </p>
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
                      disabled={!compatiblePage || busy || isRepairing || saveLocked}
                      onClick={() => onStartRepairSelector(field.id)}
                    >
                      {t('templates.repairButton')}
                    </button>
                  )}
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

  return (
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
                {tpl.mode === 'fields' && (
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
                    disabled={busy || saveLocked}
                    onClick={() => onRequestDelete(tpl.id)}
                  >
                    {t('templates.deleteButton')}
                  </button>
                </div>
                )}

                {tpl.mode === 'fields' && isDeleting && (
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
  );
}
