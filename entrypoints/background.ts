import {
  ActiveContextPayloadSchema,
  CaptureTextResponseSchema,
  ProbeResponseSchema,
  RuntimeRequestSchema,
  checkContextMatch,
  type ActiveContextPayload,
  type CaptureMode,
  type CaptureTextResponse,
  type PageContextToken,
  type ProbeResponse,
} from '../src/core/contracts/messages';
import {
  ListDatasetsResponseSchema,
  ListRecordsResponseSchema,
  SaveTextRecordResponseSchema,
} from '../src/core/contracts/storage';
import { listDatasets, listRecordsByDataset, saveTextRecord } from '../src/storage/repository';
import { classifyTabUrl } from '../src/browser/permissions';
import { OVERLAY_HOST_ID } from '../src/browser/probeOverlay';

const SIDEPANEL_PORT_NAME = 'dataharbor-sidepanel';
const ACTION_INVOKED_EVENT = 'ACTION_INVOKED_ON_TAB';

function isRestrictedTabUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  return !classifyTabUrl(rawUrl).supported;
}

interface ProbeActionPayload {
  action: 'mount' | 'unmount';
  context: PageContextToken;
}

type InjectionTarget =
  | { tabId: number; documentIds: [string] }
  | { tabId: number; frameIds: [number] };

function buildInjectionTarget(context: PageContextToken): InjectionTarget {
  if (context.documentId) {
    return { tabId: context.tabId, documentIds: [context.documentId] };
  }
  return { tabId: context.tabId, frameIds: [context.frameId] };
}

async function getTabDocumentId(tabId: number): Promise<string | undefined> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => document.documentURI,
    });
    const first = results[0] as (chrome.scripting.InjectionResult<string> & { documentId?: string }) | undefined;
    return first?.documentId;
  } catch {
    return undefined;
  }
}

async function resolveActiveContext(
  requestId: string,
  sessionGen: number,
): Promise<ActiveContextPayload> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || typeof tab.id !== 'number') {
    return ActiveContextPayloadSchema.parse({
      status: 'no-active-tab',
      tabId: null,
      frameId: 0,
      pageUrl: null,
      sanitizedUrl: null,
      origin: null,
      requestId,
      sessionGen,
      reason: 'no-active-tab',
    });
  }

  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    const status = check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page';
    return ActiveContextPayloadSchema.parse({
      status,
      tabId: tab.id,
      frameId: 0,
      pageUrl: null,
      sanitizedUrl: check.sanitizedUrl,
      origin: check.origin,
      requestId,
      sessionGen,
      reason: check.reason,
    });
  }

  const documentId = await getTabDocumentId(tab.id);
  return ActiveContextPayloadSchema.parse({
    status: 'ready',
    tabId: tab.id,
    frameId: 0,
    documentId,
    // Keep full URL only in transient memory for exact query/fragment change detection.
    pageUrl: tab.url ?? null,
    sanitizedUrl: check.sanitizedUrl,
    origin: check.origin,
    requestId,
    sessionGen,
  });
}

async function runProbeOnTab(payload: ProbeActionPayload): Promise<ProbeResponse> {
  const { context, action } = payload;

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ProbeResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: 'tab-changed',
    });
  }

  // Starting a probe requires the target tab to remain actively selected.
  if (action === 'mount' && !tab.active) {
    return ProbeResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: 'tab-not-active',
    });
  }

  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    const status = check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page';
    return ProbeResponseSchema.parse({
      ok: false,
      status,
      context,
      message: check.reason,
    });
  }

  const currentPageUrl = tab.url ?? '';
  if (action === 'mount') {
    const urlCheck = checkContextMatch(context, {
      tabId: tab.id ?? -1,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: currentPageUrl,
    });
    if (!urlCheck.matches) {
      return ProbeResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        context,
        message: urlCheck.reason,
      });
    }
  }

  try {
    const target = buildInjectionTarget(context);

    if (action === 'mount') {
      const injected = await chrome.scripting.executeScript({
        target,
        files: ['content-probe.js'],
      });
      const firstInjection = injected[0] as
        | (chrome.scripting.InjectionResult<unknown> & { documentId?: string })
        | undefined;

      const docCheck = checkContextMatch(context, {
        tabId: tab.id ?? -1,
        frameId: firstInjection?.frameId ?? context.frameId,
        documentId: firstInjection?.documentId,
        pageUrl: currentPageUrl,
      });
      if (!docCheck.matches) {
        return ProbeResponseSchema.parse({
          ok: false,
          status: 'stale-context',
          context,
          message: docCheck.reason,
        });
      }
    }

    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (hostId: string, op: 'mount' | 'unmount', ctx: PageContextToken) => {
        const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PROBE__ as
          | {
              mount: (token: PageContextToken) => { ok: boolean; overlayId: string };
              unmount: (expected?: { requestId?: string; sessionGen?: number; documentId?: string }) => {
                ok: boolean;
                removed: boolean;
                reason?: string;
              };
            }
          | undefined;
        if (!api) {
          return { ok: false, status: 'error' as const, message: 'probe-not-ready' };
        }
        if (op === 'mount') {
          // Verify actual in-page URL at injection time before creating any overlay DOM.
          if (window.location.href !== ctx.pageUrl) {
            return { ok: false, status: 'stale-context' as const, message: 'url-changed' };
          }
          const mounted = api.mount(ctx);
          return { ok: mounted.ok, status: 'active' as const, overlayId: mounted.overlayId || hostId };
        }
        const result = api.unmount({
          requestId: ctx.requestId,
          sessionGen: ctx.sessionGen,
          documentId: ctx.documentId,
        });
        if (!result.ok) {
          return { ok: false, status: 'stale-context' as const, message: result.reason ?? 'token-mismatch' };
        }
        return { ok: true, status: 'cancelled' as const };
      },
      args: [OVERLAY_HOST_ID, action, context],
    });

    const value = dispatch?.result;
    if (!value) {
      return ProbeResponseSchema.parse({
        ok: false,
        status: 'error',
        context,
        message: 'empty-injection-result',
      });
    }

    if (action === 'mount' && value.ok && value.status === 'active') {
      // Confirm tab/url did not change while executeScript was in flight; clean up if it did.
      const postTab = await chrome.tabs.get(context.tabId).catch(() => null);
      const postCheck = postTab
        ? checkContextMatch(context, {
            tabId: postTab.id ?? -1,
            frameId: context.frameId,
            documentId: context.documentId,
            pageUrl: postTab.url ?? '',
          })
        : { matches: false as const, reason: 'tab-changed' as const };
      if (!postTab || !postTab.active || !postCheck.matches) {
        await chrome.scripting
          .executeScript({
            target,
            func: (ctx: PageContextToken) => {
              const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PROBE__ as
                | { unmount: (expected?: { requestId?: string; sessionGen?: number; documentId?: string }) => unknown }
                | undefined;
              api?.unmount({
                requestId: ctx.requestId,
                sessionGen: ctx.sessionGen,
                documentId: ctx.documentId,
              });
            },
            args: [context],
          })
          .catch(() => {
            // Document may already be torn down.
          });
        return ProbeResponseSchema.parse({
          ok: false,
          status: 'stale-context',
          context,
          message: !postTab || !postTab.active ? 'tab-changed' : postCheck.matches ? 'tab-changed' : postCheck.reason,
        });
      }
    }

    return ProbeResponseSchema.parse({
      ok: value.ok,
      status: value.status,
      context,
      overlayId: value.overlayId,
      message: value.message,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return ProbeResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      context,
      message: msg,
    });
  }
}

async function runTextCaptureOnTab(
  mode: CaptureMode,
  context: PageContextToken,
): Promise<CaptureTextResponse> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return CaptureTextResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: 'tab-changed',
    });
  }

  if (!tab.active) {
    return CaptureTextResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: 'tab-not-active',
    });
  }

  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return CaptureTextResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      context,
      message: check.reason,
    });
  }

  const currentPageUrl = tab.url ?? '';
  const urlCheck = checkContextMatch(context, {
    tabId: tab.id ?? -1,
    frameId: context.frameId,
    documentId: context.documentId,
    pageUrl: currentPageUrl,
  });
  if (!urlCheck.matches) {
    return CaptureTextResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: urlCheck.reason,
    });
  }

  try {
    const target = buildInjectionTarget(context);
    const injected = await chrome.scripting.executeScript({
      target,
      files: ['content-capture.js'],
    });
    const firstInjection = injected[0] as
      | (chrome.scripting.InjectionResult<unknown> & { documentId?: string })
      | undefined;

    const docCheck = checkContextMatch(context, {
      tabId: tab.id ?? -1,
      frameId: firstInjection?.frameId ?? context.frameId,
      documentId: firstInjection?.documentId,
      pageUrl: currentPageUrl,
    });
    if (!docCheck.matches) {
      return CaptureTextResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        context,
        message: docCheck.reason,
      });
    }

    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (captureMode: CaptureMode, ctx: PageContextToken) => {
        const api = (globalThis as Record<string, unknown>).__DATAHARBOR_CAPTURE__ as
          | { capture: (m: CaptureMode, c: PageContextToken) => Record<string, unknown> }
          | undefined;
        if (!api) {
          return { ok: false, status: 'error', message: 'capture-not-ready' };
        }
        return api.capture(captureMode, ctx);
      },
      args: [mode, context],
    });

    const rawResult = dispatch?.result;
    if (!rawResult || typeof rawResult !== 'object') {
      return CaptureTextResponseSchema.parse({
        ok: false,
        status: 'error',
        context,
        message: 'empty-capture-result',
      });
    }

    // Re-check tab and URL after extraction to reject stale responses.
    const postTab = await chrome.tabs.get(context.tabId).catch(() => null);
    const postCheck = postTab
      ? checkContextMatch(context, {
          tabId: postTab.id ?? -1,
          frameId: context.frameId,
          documentId: context.documentId,
          pageUrl: postTab.url ?? '',
        })
      : { matches: false as const, reason: 'tab-changed' as const };
    if (!postTab || !postTab.active || !postCheck.matches) {
      return CaptureTextResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        context,
        message: !postTab || !postTab.active ? 'tab-changed' : postCheck.matches ? 'tab-changed' : postCheck.reason,
      });
    }

    return CaptureTextResponseSchema.parse({
      ...rawResult,
      context,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return CaptureTextResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      context,
      message: msg,
    });
  }
}

export default defineBackground(() => {
  // Best-effort transient tracker for panel-disconnect cleanup only; never durable state.
  let activeProbeToken: PageContextToken | null = null;

  // Do NOT use setPanelBehavior({ openPanelOnActionClick: true }): Chrome handles that
  // as a browser-level UI toggle without invoking the extension, so activeTab is not granted
  // (Chromium issue #336592430). Handle toolbar clicks explicitly via action.onClicked instead.
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {
      // Older Chromium builds may not expose setPanelBehavior; ignore safely.
    });
  }

  chrome.action.onClicked.addListener((tab) => {
    if (typeof tab.windowId === 'number' && chrome.sidePanel?.open) {
      // Keep chrome.sidePanel.open directly inside the click handler to preserve the user gesture.
      chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {
        // Panel open may fail on unsupported contexts; surface state when panel loads.
      });
    }

    // Notify an already-open side panel so it refreshes context with the newly granted activeTab access.
    if (typeof tab.id === 'number' && chrome.runtime?.sendMessage) {
      chrome.runtime
        .sendMessage({
          type: ACTION_INVOKED_EVENT,
          tabId: tab.id,
          restricted: isRestrictedTabUrl(tab.url),
        })
        .catch(() => {
          // Side panel may still be mounting; it fetches GET_ACTIVE_CONTEXT on startup.
        });
    }
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== SIDEPANEL_PORT_NAME) {
      return;
    }
    port.onDisconnect.addListener(() => {
      const token = activeProbeToken;
      activeProbeToken = null;
      if (token) {
        void runProbeOnTab({ action: 'unmount', context: token }).catch(() => {
          // Tab or document may already be gone.
        });
      }
    });
  });

  chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
    const parsed = RuntimeRequestSchema.safeParse(rawMessage);
    if (!parsed.success) {
      return false;
    }

    const request = parsed.data;

    if (request.type === 'PROBE_CANCELLED_BY_USER') {
      if (
        activeProbeToken &&
        activeProbeToken.requestId === request.context.requestId &&
        activeProbeToken.sessionGen === request.context.sessionGen
      ) {
        activeProbeToken = null;
      }
      return false;
    }

    // Reject privileged control requests originating from content scripts/webpages.
    // Extension pages (side panel or extension tab) always carry the extension's own URL origin.
    const extensionOrigin = chrome.runtime.getURL('');
    const isExtensionPage =
      sender.id === chrome.runtime.id &&
      (!sender.tab || Boolean(sender.url && sender.url.startsWith(extensionOrigin)));
    if (!isExtensionPage) {
      sendResponse({ ok: false, status: 'permission-denied', message: 'unauthorized-sender' });
      return false;
    }

    if (request.type === 'GET_ACTIVE_CONTEXT') {
      resolveActiveContext(request.requestId, request.sessionGen)
        .then(sendResponse)
        .catch(() =>
          sendResponse(
            ActiveContextPayloadSchema.parse({
              status: 'no-active-tab',
              tabId: null,
              frameId: 0,
              pageUrl: null,
              sanitizedUrl: null,
              origin: null,
              requestId: request.requestId,
              sessionGen: request.sessionGen,
              reason: 'context-lookup-failed',
            }),
          ),
        );
      return true;
    }

    if (request.type === 'SAVE_TEXT_RECORD') {
      saveTextRecord(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              operationId: request.payload.operationId,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'LIST_DATASETS') {
      listDatasets()
        .then((datasets) => sendResponse(ListDatasetsResponseSchema.parse({ ok: true, datasets })))
        .catch((error) =>
          sendResponse(
            ListDatasetsResponseSchema.parse({
              ok: false,
              datasets: [],
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'LIST_RECORDS') {
      listRecordsByDataset(request.datasetId)
        .then((records) =>
          sendResponse(
            ListRecordsResponseSchema.parse({ ok: true, datasetId: request.datasetId, records }),
          ),
        )
        .catch((error) =>
          sendResponse(
            ListRecordsResponseSchema.parse({
              ok: false,
              datasetId: request.datasetId,
              records: [],
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'CAPTURE_TEXT') {
      runTextCaptureOnTab(request.mode, request.context)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            CaptureTextResponseSchema.parse({
              ok: false,
              status: 'error',
              context: request.context,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'START_PROBE') {
      runProbeOnTab({ action: 'mount', context: request.context })
        .then((response) => {
          if (response.ok && response.status === 'active') {
            activeProbeToken = request.context;
          }
          sendResponse(response);
        })
        .catch((error) =>
          sendResponse(
            ProbeResponseSchema.parse({
              ok: false,
              status: 'error',
              context: request.context,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'CANCEL_PROBE') {
      runProbeOnTab({ action: 'unmount', context: request.context })
        .then((response) => {
          if (
            response.ok &&
            activeProbeToken &&
            activeProbeToken.requestId === request.context.requestId
          ) {
            activeProbeToken = null;
          }
          sendResponse(response);
        })
        .catch((error) =>
          sendResponse(
            ProbeResponseSchema.parse({
              ok: false,
              status: 'error',
              context: request.context,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    return false;
  });
});
