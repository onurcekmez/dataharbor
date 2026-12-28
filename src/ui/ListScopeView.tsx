import { useTranslation } from 'react-i18next';
import type { ListScopeSnapshot } from '../core/contracts/list';
import type { PageContextToken } from '../core/contracts/messages';

export interface ListScopeState {
  snapshot: ListScopeSnapshot;
  sourceContext: PageContextToken;
  isStale: boolean;
  isConfirmed: boolean;
  confirmedCount: number | null;
  partialScopeConfirmed: boolean;
  staleCandidateIds: string[];
}

interface ListScopeViewProps {
  canInteract: boolean;
  busy: boolean;
  isPickingSample: boolean;
  scope: ListScopeState | null;
  errorMessage: string | null;
  statusMessage: string | null;
  onPickSample: () => void;
  onCancelPick: () => void;
  onStep: (direction: 'up' | 'down') => void;
  onToggleCandidate: (candidateId: string, included: boolean) => void;
  onTogglePartialConfirm: (checked: boolean) => void;
  onRevalidate: () => void;
  onConfirmScope: () => void;
  onClearScope: () => void;
}

export function ListScopeView({
  canInteract,
  busy,
  isPickingSample,
  scope,
  errorMessage,
  statusMessage,
  onPickSample,
  onCancelPick,
  onStep,
  onToggleCandidate,
  onTogglePartialConfirm,
  onRevalidate,
  onConfirmScope,
  onClearScope,
}: ListScopeViewProps) {
  const { t } = useTranslation();

  const snapshot = scope?.snapshot ?? null;
  const hasStaleCandidates = Boolean(scope && scope.staleCandidateIds.length > 0);
  const canConfirm =
    Boolean(scope) &&
    Boolean(snapshot) &&
    !scope!.isConfirmed &&
    !scope!.isStale &&
    !hasStaleCandidates &&
    !busy &&
    !isPickingSample &&
    canInteract &&
    snapshot!.includedCount > 0 &&
    (!snapshot!.truncated || scope!.partialScopeConfirmed);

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

        <div className="dh-actions">
          {isPickingSample ? (
            <button type="button" className="dh-btn" disabled={busy} onClick={onCancelPick}>
              {t('fields.cancelButton')}
            </button>
          ) : (
            <button
              type="button"
              className="dh-btn dh-btn-primary"
              disabled={!canInteract || busy}
              onClick={onPickSample}
            >
              {scope ? t('list.reselectButton') : t('list.pickSampleButton')}
            </button>
          )}
          {scope && (
            <button type="button" className="dh-btn" disabled={busy || isPickingSample} onClick={onClearScope}>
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
                      disabled={busy || scope.isConfirmed || scope.isStale || isIssue}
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
        </section>
      )}
    </>
  );
}
