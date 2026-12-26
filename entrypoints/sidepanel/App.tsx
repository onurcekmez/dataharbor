import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActionInvokedEventSchema,
  ActiveContextPayloadSchema,
  CaptureTextResponseSchema,
  type ActiveContextPayload,
  type CaptureMode,
  type CaptureSnapshot,
  type CaptureStrategy,
  type Locale,
  type PageContextToken,
} from '../../src/core/contracts/messages';
import { i18next, saveLocale } from '../../src/i18n';
import { applyTheme, saveTheme, type ThemeMode } from '../../src/ui/theme';

interface AppProps {
  initialLocale: Locale;
  initialTheme?: ThemeMode;
}

interface PreviewState {
  snapshot: CaptureSnapshot;
  editedText: string;
  isEdited: boolean;
  isStale: boolean;
}

const SIDEPANEL_PORT_NAME = 'dataharbor-sidepanel';

function nextRequestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function App({ initialLocale, initialTheme = 'light' }: AppProps) {
  const { t } = useTranslation();
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [theme, setTheme] = useState<ThemeMode>(initialTheme);
  const [context, setContext] = useState<ActiveContextPayload | null>(null);
  const [isContextStale, setIsContextStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);

  const sessionGenRef = useRef(0);
  const activeOpIdRef = useRef<string | null>(null);
  const activeTabIdRef = useRef<number | null>(null);

  const invalidateContext = useCallback(() => {
    sessionGenRef.current += 1;
    activeOpIdRef.current = null;
    setBusy(false);
    setLoading(false);
    setIsContextStale(true);
    setPreview((prev) => (prev ? { ...prev, isStale: true } : null));
  }, []);

  const refreshContext = useCallback(async () => {
    const gen = sessionGenRef.current + 1;
    const requestId = nextRequestId('ctx');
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

    const handleTabActivated = () => {
      invalidateContext();
    };

    const handleTabUpdated = (tabId: number, changeInfo: { url?: string; status?: string }) => {
      if (activeTabIdRef.current === tabId && (changeInfo.url || changeInfo.status === 'loading')) {
        invalidateContext();
      }
    };

    const handleRuntimeMessage = (raw: unknown) => {
      const invoked = ActionInvokedEventSchema.safeParse(raw);
      if (invoked.success) {
        void refreshContext();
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
  }, [invalidateContext, refreshContext]);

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
    if (!context || context.status !== 'ready' || context.tabId === null || !context.pageUrl) {
      return;
    }

    const gen = sessionGenRef.current;
    const requestId = nextRequestId('cap');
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
        const snapshot = parsed.data.snapshot;
        setPreview({
          snapshot,
          editedText: snapshot.text,
          isEdited: false,
          isStale: false,
        });
        return;
      }

      if (parsed.data.status === 'empty-selection') {
        setErrorMessage(t('capture.errorEmptySelection'));
      } else if (parsed.data.status === 'empty-content') {
        setErrorMessage(t('capture.errorEmptyContent'));
      } else if (parsed.data.status === 'too-large') {
        const max = parsed.data.maxChars ?? 100000;
        if (typeof parsed.data.charCount === 'number') {
          setErrorMessage(t('capture.errorTooLarge', { count: parsed.data.charCount, max }));
        } else {
          setErrorMessage(t('capture.errorTooLargeNoCount', { max }));
        }
      } else if (parsed.data.status === 'stale-context') {
        setIsContextStale(true);
        setPreview((prev) => (prev ? { ...prev, isStale: true } : null));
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
    setPreview((prev) => {
      if (!prev) {
        return null;
      }
      return {
        ...prev,
        editedText: value,
        isEdited: value !== prev.snapshot.text,
      };
    });
  };

  const handleResetText = () => {
    setPreview((prev) => {
      if (!prev) {
        return null;
      }
      return {
        ...prev,
        editedText: prev.snapshot.text,
        isEdited: false,
      };
    });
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

  const canCapture = !busy && !isContextStale && context?.status === 'ready';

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
                  onClick={handleResetText}
                >
                  {t('capture.resetButton')}
                </button>
              )}
            </div>
          </>
        )}
      </section>
    </main>
  );
}
