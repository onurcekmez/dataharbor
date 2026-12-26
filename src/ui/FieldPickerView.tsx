import { useTranslation } from 'react-i18next';
import type { PageContextToken } from '../core/contracts/messages';
import type { SelectionPreview } from '../core/contracts/selection';

export interface SelectedElementState {
  preview: SelectionPreview;
  sourceContext: PageContextToken;
  isStale: boolean;
}

interface FieldPickerViewProps {
  canInteract: boolean;
  selecting: boolean;
  busy: boolean;
  validating: boolean;
  selected: SelectedElementState | null;
  errorMessage: string | null;
  statusMessage: string | null;
  onStartSelection: () => void;
  onCancelSelection: () => void;
  onValidateSelector: () => void;
}

export function FieldPickerView({
  canInteract,
  selecting,
  busy,
  validating,
  selected,
  errorMessage,
  statusMessage,
  onStartSelection,
  onCancelSelection,
  onValidateSelector,
}: FieldPickerViewProps) {
  const { t } = useTranslation();

  const strategyLabel = (strategy: SelectionPreview['strategy']): string => {
    if (strategy === 'id') return t('fields.strategyId');
    if (strategy === 'attribute') return t('fields.strategyAttribute');
    if (strategy === 'class') return t('fields.strategyClass');
    if (strategy === 'parent-relative') return t('fields.strategyParent');
    return t('fields.strategyStructural');
  };

  const renderMatchBadge = (preview: SelectionPreview) => {
    if (preview.status === 'unique') {
      return (
        <span className="dh-status dh-status-ready">{t('fields.matchUnique')}</span>
      );
    }
    if (preview.status === 'ambiguous') {
      return (
        <span className="dh-status dh-status-warning">
          {t('fields.matchAmbiguous', { count: preview.matchCount })}
        </span>
      );
    }
    if (preview.status === 'missing') {
      return (
        <span className="dh-status dh-status-error">{t('fields.matchMissing')}</span>
      );
    }
    return <span className="dh-status dh-status-error">{t('fields.matchInvalid')}</span>;
  };

  return (
    <>
      <section className="dh-card" aria-labelledby="dh-fields-heading">
        <h2 id="dh-fields-heading" className="dh-card-title">
          {t('fields.heading')}
        </h2>
        <p className="dh-text-muted">{t('fields.description')}</p>
        <div className="dh-actions">
          {!selecting && (
            <button
              type="button"
              className="dh-btn dh-btn-primary"
              disabled={!canInteract || busy}
              onClick={onStartSelection}
            >
              {selected ? t('fields.reselectButton') : t('fields.startButton')}
            </button>
          )}
          {selecting && (
            <button
              type="button"
              className="dh-btn"
              disabled={busy}
              onClick={onCancelSelection}
            >
              {t('fields.cancelButton')}
            </button>
          )}
        </div>
        {selecting && (
          <p className="dh-text-muted" role="status">
            {t('fields.selectingHint')}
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

      <section className="dh-card" aria-labelledby="dh-selected-heading">
        <div className="dh-card-header">
          <h2 id="dh-selected-heading" className="dh-card-title">
            {t('fields.previewHeading')}
          </h2>
          {selected && renderMatchBadge(selected.preview)}
        </div>

        {!selected && <p className="dh-text-muted">{t('fields.emptyPreview')}</p>}

        {selected && (
          <>
            {selected.isStale && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('context.stale')}
              </p>
            )}
            <dl className="dh-meta">
              <dt>{t('fields.tagLabel')}</dt>
              <dd>{selected.preview.tagName}</dd>
              <dt>{t('fields.strategyLabel')}</dt>
              <dd className="dh-meta-plain">{strategyLabel(selected.preview.strategy)}</dd>
              <dt>{t('fields.selectorLabel')}</dt>
              <dd className="dh-code-block">{selected.preview.selector || '—'}</dd>
            </dl>
            <div className="dh-field">
              <span>{t('fields.textLabel')}</span>
              <pre className="dh-pre dh-pre-compact">{selected.preview.textPreview || '—'}</pre>
            </div>
            {(selected.preview.linkUrl || selected.preview.imageUrl) && (
              <dl className="dh-meta">
                {selected.preview.linkUrl && (
                  <>
                    <dt>{t('fields.linkLabel')}</dt>
                    <dd>{selected.preview.linkUrl}</dd>
                  </>
                )}
                {selected.preview.imageUrl && (
                  <>
                    <dt>{t('fields.imageLabel')}</dt>
                    <dd>{selected.preview.imageUrl}</dd>
                  </>
                )}
              </dl>
            )}
            {selected.preview.warnings.includes('fragile-selector') && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('fields.warningFragile')}
              </p>
            )}
            {selected.preview.warnings.includes('target-removed') && (
              <p className="dh-alert dh-alert-error" role="alert">
                {t('fields.warningTargetRemoved')}
              </p>
            )}
            {selected.preview.warnings.includes('target-hidden') && (
              <p className="dh-alert dh-alert-error" role="alert">
                {t('fields.warningTargetHidden')}
              </p>
            )}
            {selected.preview.warnings.includes('target-replaced') && (
              <p className="dh-alert dh-alert-error" role="alert">
                {t('fields.warningTargetReplaced')}
              </p>
            )}
            {selected.preview.warnings.includes('multiple-links-skipped') && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('fields.warningMultipleLinks')}
              </p>
            )}
            {selected.preview.warnings.includes('multiple-images-skipped') && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('fields.warningMultipleImages')}
              </p>
            )}
            {selected.preview.warnings.includes('unsafe-link-skipped') && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('fields.warningUnsafeLink')}
              </p>
            )}
            {selected.preview.warnings.includes('unsafe-image-skipped') && (
              <p className="dh-alert dh-alert-warning" role="status">
                {t('fields.warningUnsafeImage')}
              </p>
            )}
            <div className="dh-actions">
              <button
                type="button"
                className="dh-btn dh-btn-small"
                disabled={
                  !canInteract ||
                  selected.isStale ||
                  busy ||
                  validating ||
                  !selected.preview.selector
                }
                onClick={onValidateSelector}
              >
                {validating ? t('fields.validating') : t('fields.validateButton')}
              </button>
            </div>
          </>
        )}
      </section>
    </>
  );
}
