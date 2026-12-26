import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActionInvokedEventSchema,
  ActiveContextPayloadSchema,
  ProbeCancelledEventSchema,
  ProbeResponseSchema,
  checkContextMatch,
  type ActiveContextPayload,
  type Locale,
  type PageContextToken,
} from '../../src/core/contracts/messages';
import { i18next, saveLocale } from '../../src/i18n';

interface AppProps {
  initialLocale: Locale;
}

type ProbeUiState = 'idle' | 'active' | 'cancelled' | 'cancel-failed' | 'stale' | 'error';

const SIDEPANEL_PORT_NAME = 'dataharbor-sidepanel';

function nextRequestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function App({ initialLocale }: AppProps) {
  const { t } = useTranslation();
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [context, setContext] = useState<ActiveContextPayload | null>(null);
  const [isStale, setIsStale] = useState(false);
  const [probeState, setProbeState] = useState<ProbeUiState>('idle');
  const [probeDetail, setProbeDetail] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const sessionGenRef = useRef(0);
  const activeOpIdRef = useRef<string | null>(null);
  const activeTabIdRef = useRef<number | null>(null);
  const activeTokenRef = useRef<PageContextToken | null>(null);

  const invalidateContext = useCallback(() => {
    const previousToken = activeTokenRef.current;
    sessionGenRef.current += 1;
    activeOpIdRef.current = null;
    activeTokenRef.current = null;
    // Never leave the UI locked if a tab switch/navigation interrupts an in-flight call.
    setBusy(false);
    setIsStale(true);
    setProbeState((prev) => (prev === 'active' ? 'stale' : prev));

    if (previousToken && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: 'CANCEL_PROBE', context: previousToken }).catch(() => {
        // Best-effort cleanup when navigating away or switching tabs.
      });
    }
  }, []);

  const refreshContext = useCallback(async () => {
    const previousToken = activeTokenRef.current;
    const gen = sessionGenRef.current + 1;
    const requestId = nextRequestId('ctx');
    sessionGenRef.current = gen;
    activeOpIdRef.current = requestId;
    setBusy(true);
    setProbeDetail('');

    try {
      // Clear any active overlay before switching to a refreshed context.
      if (previousToken) {
        const cancelRaw = await chrome.runtime.sendMessage({
          type: 'CANCEL_PROBE',
          context: previousToken,
        });
        if (gen !== sessionGenRef.current || activeOpIdRef.current !== requestId) {
          return;
        }
        const cancelParsed = ProbeResponseSchema.safeParse(cancelRaw);
        const cleared =
          cancelParsed.success &&
          cancelParsed.data.context.requestId === previousToken.requestId &&
          cancelParsed.data.context.sessionGen === previousToken.sessionGen &&
          cancelParsed.data.ok &&
          cancelParsed.data.status === 'cancelled';
        if (!cleared) {
          // Keep token and surface failure so the overlay is not silently orphaned.
          setProbeState('cancel-failed');
          setProbeDetail(
            cancelParsed.success
              ? (cancelParsed.data.message ?? cancelParsed.data.status)
              : 'invalid-cancel-response',
          );
          return;
        }
        activeTokenRef.current = null;
      }

      setIsStale(false);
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
        setProbeState(previousToken ? 'cancelled' : 'idle');
      } else {
        setProbeState('error');
        setProbeDetail('invalid-context-response');
      }
    } catch (error) {
      if (gen !== sessionGenRef.current || activeOpIdRef.current !== requestId) {
        return;
      }
      if (previousToken && activeTokenRef.current) {
        setProbeState('cancel-failed');
      } else {
        setProbeState('error');
      }
      setProbeDetail(error instanceof Error ? error.message : String(error));
    } finally {
      if (gen === sessionGenRef.current && activeOpIdRef.current === requestId) {
        activeOpIdRef.current = null;
        setBusy(false);
      }
    }
  }, []);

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
      // Re-query context when the user clicks the toolbar icon while the panel is already open.
      const invoked = ActionInvokedEventSchema.safeParse(raw);
      if (invoked.success) {
        void refreshContext();
        return;
      }

      const parsed = ProbeCancelledEventSchema.safeParse(raw);
      if (!parsed.success) {
        return;
      }
      const currentToken = activeTokenRef.current;
      if (!currentToken) {
        return;
      }
      const match = checkContextMatch(currentToken, {
        tabId: parsed.data.context.tabId,
        frameId: parsed.data.context.frameId,
        documentId: parsed.data.context.documentId,
        pageUrl: parsed.data.context.pageUrl,
        requestId: parsed.data.context.requestId,
        sessionGen: parsed.data.context.sessionGen,
      });
      if (match.matches) {
        activeTokenRef.current = null;
        setProbeState('cancelled');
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

  const handleStartProbe = async () => {
    if (!context || context.status !== 'ready' || context.tabId === null || !context.pageUrl) {
      return;
    }

    const gen = sessionGenRef.current;
    const requestId = nextRequestId('probe');
    const token: PageContextToken = {
      tabId: context.tabId,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: context.pageUrl,
      requestId,
      sessionGen: gen,
    };

    activeOpIdRef.current = requestId;
    activeTokenRef.current = token;
    setBusy(true);
    setProbeDetail('');

    try {
      const raw = await chrome.runtime.sendMessage({ type: 'START_PROBE', context: token });
      const parsed = ProbeResponseSchema.safeParse(raw);
      if (gen !== sessionGenRef.current || activeOpIdRef.current !== requestId) {
        // If a late START_PROBE still mounted an overlay after context changed, request cleanup.
        if (parsed.success && parsed.data.ok && parsed.data.status === 'active') {
          chrome.runtime.sendMessage({ type: 'CANCEL_PROBE', context: parsed.data.context }).catch(() => {
            // Document may already be closed or navigated away.
          });
        }
        return;
      }

      if (!parsed.success) {
        activeTokenRef.current = null;
        setProbeState('error');
        setProbeDetail('invalid-probe-response');
        return;
      }

      if (parsed.data.context.requestId !== requestId || parsed.data.context.sessionGen !== gen) {
        return;
      }

      if (parsed.data.status === 'active' && parsed.data.ok) {
        setProbeState('active');
      } else if (parsed.data.status === 'stale-context') {
        activeTokenRef.current = null;
        setIsStale(true);
        setProbeState('stale');
        setProbeDetail(parsed.data.message ?? '');
      } else if (parsed.data.status === 'permission-denied') {
        activeTokenRef.current = null;
        setContext((prev) => (prev ? { ...prev, status: 'permission-denied' } : prev));
        setProbeState('error');
        setProbeDetail(parsed.data.message ?? '');
      } else {
        activeTokenRef.current = null;
        setProbeState('error');
        setProbeDetail(parsed.data.message ?? '');
      }
    } catch (error) {
      if (gen !== sessionGenRef.current || activeOpIdRef.current !== requestId) {
        return;
      }
      activeTokenRef.current = null;
      setProbeState('error');
      setProbeDetail(error instanceof Error ? error.message : String(error));
    } finally {
      if (gen === sessionGenRef.current && activeOpIdRef.current === requestId) {
        activeOpIdRef.current = null;
        setBusy(false);
      }
    }
  };

  const handleCancelProbe = async () => {
    const token = activeTokenRef.current;
    if (!token) {
      return;
    }

    const gen = sessionGenRef.current;
    const cancelOpId = nextRequestId('cancel');
    activeOpIdRef.current = cancelOpId;
    setBusy(true);
    setProbeDetail('');

    try {
      const raw = await chrome.runtime.sendMessage({ type: 'CANCEL_PROBE', context: token });
      if (gen !== sessionGenRef.current || activeOpIdRef.current !== cancelOpId) {
        return;
      }

      const parsed = ProbeResponseSchema.safeParse(raw);
      if (
        parsed.success &&
        parsed.data.context.requestId === token.requestId &&
        parsed.data.context.sessionGen === token.sessionGen &&
        parsed.data.ok &&
        parsed.data.status === 'cancelled'
      ) {
        activeTokenRef.current = null;
        setProbeState('cancelled');
      } else {
        setProbeState('cancel-failed');
        setProbeDetail(parsed.success ? (parsed.data.message ?? parsed.data.status) : 'invalid-cancel-response');
      }
    } catch (error) {
      if (gen !== sessionGenRef.current || activeOpIdRef.current !== cancelOpId) {
        return;
      }
      setProbeState('cancel-failed');
      setProbeDetail(error instanceof Error ? error.message : String(error));
    } finally {
      if (gen === sessionGenRef.current && activeOpIdRef.current === cancelOpId) {
        activeOpIdRef.current = null;
        setBusy(false);
      }
    }
  };

  const renderContextStatus = () => {
    if (isStale) {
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

  const canStartProbe = !busy && !isStale && context?.status === 'ready';

  return (
    <main className="dh-shell">
      <header className="dh-header">
        <div>
          <h1 className="dh-title">{t('app.name')}</h1>
          <p className="dh-subtitle">{t('app.subtitle')}</p>
        </div>
        <label className="dh-lang-select">
          <span>{t('settings.language')}</span>
          <select
            className="dh-select"
            aria-label={t('settings.language')}
            value={locale}
            onChange={(event) => void handleLanguageChange(event.target.value as Locale)}
          >
            <option value="en">{t('settings.english')}</option>
            <option value="tr">{t('settings.turkish')}</option>
          </select>
        </label>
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

      <section className="dh-card" aria-labelledby="dh-probe-heading">
        <h2 id="dh-probe-heading" className="dh-card-title">
          {t('probe.heading')}
        </h2>
        <p className="dh-text-muted">{t('probe.description')}</p>
        <div className="dh-actions">
          <button
            type="button"
            className="dh-btn dh-btn-primary"
            disabled={!canStartProbe}
            onClick={() => void handleStartProbe()}
          >
            {t('probe.start')}
          </button>
          <button
            type="button"
            className="dh-btn"
            disabled={busy || (probeState !== 'active' && probeState !== 'cancel-failed')}
            onClick={() => void handleCancelProbe()}
          >
            {t('probe.cancel')}
          </button>
          <button
            type="button"
            className="dh-btn"
            disabled={busy}
            onClick={() => void refreshContext()}
          >
            {t('probe.refresh')}
          </button>
        </div>
        <p className="dh-text-muted" role="status">
          {probeState === 'idle' && t('probe.statusIdle')}
          {probeState === 'active' && t('probe.statusActive')}
          {probeState === 'cancelled' && t('probe.statusCancelled')}
          {probeState === 'cancel-failed' &&
            `${t('probe.statusCancelFailed')}${probeDetail ? `: ${probeDetail}` : ''}`}
          {probeState === 'stale' && t('probe.statusStale')}
          {probeState === 'error' && `${t('probe.statusError')}${probeDetail ? `: ${probeDetail}` : ''}`}
        </p>
      </section>

      <section className="dh-card" aria-labelledby="dh-scope-heading">
        <h2 id="dh-scope-heading" className="dh-card-title">
          {t('scope.heading')}
        </h2>
        <p className="dh-text-muted">{t('scope.note')}</p>
      </section>
    </main>
  );
}
