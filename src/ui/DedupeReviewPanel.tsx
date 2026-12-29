import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type {
  DedupeAmbiguousAction,
  DedupePolicy,
} from '../core/contracts/dedupe';
import {
  validateCheckSaveDuplicatesResponse,
  type CheckDuplicatesValidationContext,
  type CheckSaveDuplicatesResponse,
  type DatasetDedupeConfig,
  type DedupeCounts,
  type DuplicateCheckItem,
  type FieldColumn,
} from '../core/contracts/storage';

export interface DedupeReviewState {
  status: 'idle' | 'checking' | 'ready' | 'error';
  snapshotKey: string | null;
  response: CheckSaveDuplicatesResponse | null;
  error: string | null;
  policy: DedupePolicy | null;
  ambiguousAction: DedupeAmbiguousAction | null;
}

export function createIdleDedupeReviewState(): DedupeReviewState {
  return {
    status: 'idle',
    snapshotKey: null,
    response: null,
    error: null,
    policy: null,
    ambiguousAction: null,
  };
}

export function isDedupeReviewReadyToSave(
  reviewState: DedupeReviewState,
  currentSnapshotKey: string | null,
  expectedContext?: CheckDuplicatesValidationContext,
): boolean {
  if (
    currentSnapshotKey === null ||
    reviewState.snapshotKey !== currentSnapshotKey ||
    reviewState.status !== 'ready' ||
    !reviewState.response
  ) {
    return false;
  }
  const semantic = validateCheckSaveDuplicatesResponse(reviewState.response, expectedContext);
  if (!semantic.ok) {
    return false;
  }
  const actualRequiresResolution = semantic.matched > 0 || semantic.ambiguous > 0;
  if (actualRequiresResolution) {
    if (!reviewState.policy) {
      return false;
    }
    if (semantic.ambiguous > 0 && reviewState.policy !== 'keep' && !reviewState.ambiguousAction) {
      return false;
    }
  }
  return true;
}

export function formatDedupeResultSummary(
  t: TFunction,
  counts: DedupeCounts,
  datasetName: string,
  datasetRecordCount: number,
  options?: { skippedEmptyCount?: number; alreadySaved?: boolean },
): string {
  const parts: string[] = [];
  if (counts.created > 0) parts.push(t('dedupe.resultCreated', { count: counts.created }));
  if (counts.updated > 0) parts.push(t('dedupe.resultUpdated', { count: counts.updated }));
  if (counts.skipped > 0) parts.push(t('dedupe.resultSkipped', { count: counts.skipped }));
  if (counts.kept > 0) parts.push(t('dedupe.resultKept', { count: counts.kept }));
  if (counts.ambiguous > 0) parts.push(t('dedupe.resultAmbiguous', { count: counts.ambiguous }));
  if (options?.skippedEmptyCount && options.skippedEmptyCount > 0) {
    parts.push(t('dedupe.resultSkippedEmpty', { count: options.skippedEmptyCount }));
  }

  const allSkipped =
    counts.created === 0 &&
    counts.updated === 0 &&
    counts.kept === 0 &&
    counts.skipped > 0;
  const header = options?.alreadySaved
    ? t('dedupe.resultAlreadySaved', { name: datasetName })
    : allSkipped
      ? t('dedupe.resultAllSkipped', { name: datasetName, count: datasetRecordCount })
      : t('dedupe.resultCompleted', { name: datasetName, count: datasetRecordCount });
  return parts.length > 0 ? `${header} ${parts.join(' · ')}.` : header;
}

export interface DedupeReviewPanelProps {
  mode: 'text' | 'fields' | 'list';
  textMode?: 'page' | 'selection';
  enableSelectionDedupe?: boolean;
  onToggleSelectionDedupe?: (enabled: boolean) => void;
  listColumns?: FieldColumn[];
  existingListDedupeConfig?: DatasetDedupeConfig;
  selectedKeyFieldIds?: string[];
  onChangeKeyFieldIds?: (ids: string[]) => void;
  reviewState: DedupeReviewState;
  currentSnapshotKey: string | null;
  onCheckDuplicates: () => void;
  onSelectPolicy: (policy: DedupePolicy) => void;
  onSelectAmbiguousAction: (action: DedupeAmbiguousAction) => void;
  disabled: boolean;
  canCheck: boolean;
  hasPendingSave: boolean;
}

function isUrlColumn(col: FieldColumn): boolean {
  return (
    col.dataType === 'url' ||
    col.extractionType === 'link-url' ||
    col.extractionType === 'image-url'
  );
}

function formatMatchReason(
  t: TFunction,
  item: DuplicateCheckItem,
): string | null {
  switch (item.reason) {
    case 'potential-url-match':
      return t('dedupe.reasonPotentialUrl');
    case 'no-sanitized-url':
      return t('dedupe.reasonNoUrl');
    case 'selection-dedupe-disabled':
      return t('dedupe.reasonSelectionOff');
    case 'no-list-key-configured':
      return t('dedupe.reasonNoListKey');
    case 'missing-key-field':
      return t('dedupe.reasonMissingKey');
    case 'empty-key-field':
      return t('dedupe.reasonEmptyKey');
    case 'invalid-key-value':
      return t('dedupe.reasonInvalidKey');
    case 'duplicate-key-in-batch':
      return t('dedupe.reasonDuplicateInBatch');
    case 'multiple-existing-matches':
      return t('dedupe.reasonMultipleMatches');
    default:
      return null;
  }
}

export function DedupeReviewPanel({
  mode,
  textMode,
  enableSelectionDedupe = false,
  onToggleSelectionDedupe,
  listColumns,
  existingListDedupeConfig,
  selectedKeyFieldIds = [],
  onChangeKeyFieldIds,
  reviewState,
  currentSnapshotKey,
  onCheckDuplicates,
  onSelectPolicy,
  onSelectAmbiguousAction,
  disabled,
  canCheck,
  hasPendingSave,
}: DedupeReviewPanelProps) {
  const { t } = useTranslation();

  const isCurrentReview =
    currentSnapshotKey !== null && reviewState.snapshotKey === currentSnapshotKey;
  const activeStatus = isCurrentReview ? reviewState.status : 'idle';
  const activeResp =
    isCurrentReview && reviewState.status === 'ready' ? reviewState.response : null;
  const activeError =
    isCurrentReview && reviewState.status === 'error' ? reviewState.error : null;

  const summary = activeResp?.summary;
  const items = activeResp?.items ?? [];
  const interestingItems = items.filter(
    (item) => item.identityStatus === 'matched' || item.identityStatus === 'ambiguous',
  );
  const hasMatches = (summary?.matched ?? 0) > 0;
  const hasAmbiguous = (summary?.ambiguous ?? 0) > 0;
  const requiresResolution = Boolean(activeResp?.requiresExplicitResolution);
  const hasPotentialUrlMatch = interestingItems.some(
    (item) => item.matchBasis === 'potential-url',
  );

  const toggleKeyField = (fieldId: string, checked: boolean) => {
    if (!onChangeKeyFieldIds) return;
    const next = checked
      ? Array.from(new Set([...selectedKeyFieldIds, fieldId]))
      : selectedKeyFieldIds.filter((id) => id !== fieldId);
    onChangeKeyFieldIds(next);
  };

  const configuredKeyNames =
    existingListDedupeConfig?.mode === 'fields' && listColumns
      ? existingListDedupeConfig.keyFieldIds.map(
          (id) => listColumns.find((c) => c.id === id)?.name ?? id,
        )
      : [];

  return (
    <div className="dh-dedupe-panel">
      <div className="dh-card-header">
        <h3 className="dh-dedupe-heading">{t('dedupe.heading')}</h3>
        <button
          type="button"
          className="dh-btn dh-btn-small"
          disabled={disabled || !canCheck || activeStatus === 'checking' || hasPendingSave}
          onClick={onCheckDuplicates}
        >
          {activeStatus === 'checking'
            ? t('dedupe.checking')
            : activeStatus === 'ready'
              ? t('dedupe.recheckButton')
              : t('dedupe.checkButton')}
        </button>
      </div>

      {mode === 'text' && textMode === 'selection' && onToggleSelectionDedupe && (
        <label className="dh-checkbox-row">
          <input
            type="checkbox"
            checked={enableSelectionDedupe}
            disabled={disabled || hasPendingSave}
            onChange={(event) => onToggleSelectionDedupe(event.target.checked)}
          />
          <span>{t('dedupe.selectionOptIn')}</span>
        </label>
      )}

      {mode === 'list' && listColumns && listColumns.length > 0 && (
        <div className="dh-dedupe-keys">
          {existingListDedupeConfig?.mode === 'fields' ? (
            <p className="dh-text-muted">
              {t('dedupe.configuredKeyRule', { keys: configuredKeyNames.join(', ') })}
            </p>
          ) : existingListDedupeConfig?.mode === 'none' ? (
            <p className="dh-text-muted">{t('dedupe.configuredNoKeyRule')}</p>
          ) : (
            <>
              <p className="dh-text-muted">{t('dedupe.listKeyPrompt')}</p>
              <ul className="dh-dedupe-key-list">
                {listColumns.map((col) => {
                  const checked = selectedKeyFieldIds.includes(col.id);
                  const recommended = isUrlColumn(col);
                  return (
                    <li key={col.id}>
                      <label className="dh-checkbox-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled || hasPendingSave}
                          onChange={(event) => toggleKeyField(col.id, event.target.checked)}
                        />
                        <span>
                          {col.name}
                          {recommended && (
                            <span className="dh-status dh-status-neutral dh-dedupe-badge">
                              {t('dedupe.recommendedBadge')}
                            </span>
                          )}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}

      {activeStatus === 'idle' && !hasPendingSave && (
        <p className="dh-text-muted">{t('dedupe.reviewRequiredHint')}</p>
      )}

      {activeError && (
        <p className="dh-alert dh-alert-error" role="alert">
          {activeError}
        </p>
      )}

      {summary && (
        <>
          <div className="dh-list-counts" role="status">
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{summary.unique}</span>
              <span className="dh-list-count-label">{t('dedupe.countUnique')}</span>
            </div>
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{summary.matched}</span>
              <span className="dh-list-count-label">{t('dedupe.countMatching')}</span>
            </div>
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{summary.ambiguous}</span>
              <span className="dh-list-count-label">{t('dedupe.countAmbiguous')}</span>
            </div>
            <div className="dh-list-count-item">
              <span className="dh-list-count-value">{summary.noKey}</span>
              <span className="dh-list-count-label">{t('dedupe.countNoKey')}</span>
            </div>
          </div>

          {hasPotentialUrlMatch && (
            <p className="dh-alert dh-alert-warning" role="status">
              {t('dedupe.potentialUrlWarning')}
            </p>
          )}

          {!requiresResolution && (
            <p className="dh-text-muted">{t('dedupe.noMatchesStatus')}</p>
          )}

          {interestingItems.length > 0 && (
            <ul className="dh-dedupe-matches">
              {interestingItems.slice(0, 6).map((item) => {
                const reasonLabel = formatMatchReason(t, item);
                return (
                  <li key={item.index} className="dh-dedupe-match-item">
                    <div className="dh-badge-group">
                      <strong>
                        {mode === 'list'
                          ? t('datasets.rowLabel', { index: item.index + 1 })
                          : t('dedupe.currentRecordLabel')}
                      </strong>
                      <span
                        className={`dh-status ${
                          item.identityStatus === 'ambiguous'
                            ? 'dh-status-warning'
                            : 'dh-status-neutral'
                        }`}
                      >
                        {item.identityStatus === 'ambiguous'
                          ? t('dedupe.statusAmbiguous')
                          : t('dedupe.statusMatching')}
                      </span>
                    </div>
                    {reasonLabel && <p className="dh-text-muted">{reasonLabel}</p>}
                    {item.matches.slice(0, 2).map((match) => (
                      <p key={match.id} className="dh-list-item-meta">
                        {match.title || t('datasets.untitled')} · rev {match.revision}
                        {match.sanitizedUrl ? ` · ${match.sanitizedUrl}` : ''}
                      </p>
                    ))}
                    {item.matches.length > 2 && (
                      <p className="dh-text-muted">
                        {t('dedupe.moreMatches', { count: item.matches.length - 2 })}
                      </p>
                    )}
                  </li>
                );
              })}
              {interestingItems.length > 6 && (
                <li className="dh-text-muted">
                  {t('dedupe.moreItems', { count: interestingItems.length - 6 })}
                </li>
              )}
            </ul>
          )}

          {requiresResolution && !hasPendingSave && (
            <fieldset className="dh-dedupe-fieldset">
              <legend className="dh-dedupe-legend">{t('dedupe.policyLegend')}</legend>
              <label className="dh-checkbox-row">
                <input
                  type="radio"
                  name={`dh-dedupe-policy-${mode}`}
                  checked={reviewState.policy === 'skip'}
                  disabled={disabled}
                  onChange={() => onSelectPolicy('skip')}
                />
                <span>{t('dedupe.policySkip')}</span>
              </label>
              <label className="dh-checkbox-row">
                <input
                  type="radio"
                  name={`dh-dedupe-policy-${mode}`}
                  checked={reviewState.policy === 'update'}
                  disabled={disabled}
                  onChange={() => onSelectPolicy('update')}
                />
                <span>{t('dedupe.policyUpdate')}</span>
              </label>
              <label className="dh-checkbox-row">
                <input
                  type="radio"
                  name={`dh-dedupe-policy-${mode}`}
                  checked={reviewState.policy === 'keep'}
                  disabled={disabled}
                  onChange={() => onSelectPolicy('keep')}
                />
                <span>{t('dedupe.policyKeep')}</span>
              </label>

              {reviewState.policy === 'update' && (
                <p className="dh-alert dh-alert-warning" role="status">
                  {hasMatches
                    ? t('dedupe.updateReplacesWarning')
                    : t('dedupe.updateNoSingleMatchHint')}
                </p>
              )}

              {hasAmbiguous &&
                (reviewState.policy === 'skip' || reviewState.policy === 'update') && (
                  <div className="dh-dedupe-ambiguous">
                    <p className="dh-text-muted">{t('dedupe.ambiguousActionPrompt')}</p>
                    <label className="dh-checkbox-row">
                      <input
                        type="radio"
                        name={`dh-dedupe-amb-${mode}`}
                        checked={reviewState.ambiguousAction === 'keep'}
                        disabled={disabled}
                        onChange={() => onSelectAmbiguousAction('keep')}
                      />
                      <span>{t('dedupe.ambiguousKeep')}</span>
                    </label>
                    <label className="dh-checkbox-row">
                      <input
                        type="radio"
                        name={`dh-dedupe-amb-${mode}`}
                        checked={reviewState.ambiguousAction === 'skip'}
                        disabled={disabled}
                        onChange={() => onSelectAmbiguousAction('skip')}
                      />
                      <span>{t('dedupe.ambiguousSkip')}</span>
                    </label>
                  </div>
                )}
            </fieldset>
          )}
        </>
      )}
    </div>
  );
}
