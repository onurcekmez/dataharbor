import {
  ActiveContextPayloadSchema,
  checkContextMatch,
  type ActiveContextPayload,
  type PageContextToken,
} from '../../core/contracts/messages';
import { classifyTabUrl } from '../permissions';

export const SIDEPANEL_PORT_NAME = 'dataharbor-sidepanel';
export const ACTION_INVOKED_EVENT = 'ACTION_INVOKED_ON_TAB';
const ACTIVE_SELECTION_SESSION_KEY = 'dataharbor.activeSelectionSession';
const ACTIVE_LIST_SCOPE_SESSION_KEY = 'dataharbor.activeListScopeSession';

export interface ActiveSelectionSession {
  token: PageContextToken;
  panelDocumentId: string | null;
  purpose?: 'manual' | 'template' | 'repair';
}

async function loadSessionByKey(key: string): Promise<ActiveSelectionSession | null> {
  try {
    if (chrome.storage?.session) {
      const data = await chrome.storage.session.get(key);
      const raw = data[key] as ActiveSelectionSession | undefined;
      if (raw && raw.token) {
        return raw;
      }
    }
  } catch {
    // Ignore storage.session unavailability.
  }
  return null;
}

async function saveSessionByKey(key: string, session: ActiveSelectionSession | null): Promise<void> {
  try {
    if (chrome.storage?.session) {
      if (session) {
        await chrome.storage.session.set({ [key]: session });
      } else {
        await chrome.storage.session.remove(key);
      }
    }
  } catch {
    // Ignore storage.session unavailability.
  }
}

export const loadActiveSelectionSession = () => loadSessionByKey(ACTIVE_SELECTION_SESSION_KEY);
export const saveActiveSelectionSession = (session: ActiveSelectionSession | null) =>
  saveSessionByKey(ACTIVE_SELECTION_SESSION_KEY, session);
export const loadActiveListScopeSession = () => loadSessionByKey(ACTIVE_LIST_SCOPE_SESSION_KEY);
export const saveActiveListScopeSession = (session: ActiveSelectionSession | null) =>
  saveSessionByKey(ACTIVE_LIST_SCOPE_SESSION_KEY, session);

export function isRestrictedTabUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  return !classifyTabUrl(rawUrl).supported;
}

export type InjectionTarget =
  | { tabId: number; documentIds: [string] }
  | { tabId: number; frameIds: [number] };

/**
 * Ensures token objects passed to chrome.scripting.executeScript contain no `undefined`
 * property values, which Chrome rejects as "Value is unserializable".
 */
export function toSerializableContext(context: PageContextToken): {
  tabId: number;
  frameId: number;
  documentId: string | null;
  pageUrl: string;
  requestId: string;
  sessionGen: number;
} {
  return {
    tabId: context.tabId,
    frameId: context.frameId,
    documentId: context.documentId ?? null,
    pageUrl: context.pageUrl,
    requestId: context.requestId,
    sessionGen: context.sessionGen,
  };
}

export function buildInjectionTarget(context: PageContextToken): InjectionTarget {
  if (context.documentId) {
    return { tabId: context.tabId, documentIds: [context.documentId] };
  }
  return { tabId: context.tabId, frameIds: [context.frameId] };
}

/**
 * Probes the live frame WITHOUT pinning `documentIds` so same-URL document replacements,
 * redirects, and SPA pushState/replaceState URL changes are detected after script execution.
 */
export async function verifyLiveDocumentContext(
  context: PageContextToken,
): Promise<{ matches: true } | { matches: false; reason: string }> {
  const postTab = await chrome.tabs.get(context.tabId).catch(() => null);
  if (!postTab || !postTab.active) {
    return { matches: false, reason: 'tab-changed' };
  }
  if (postTab.url && postTab.url !== context.pageUrl) {
    return { matches: false, reason: 'url-changed' };
  }
  const postProbe = await chrome.scripting
    .executeScript({
      target: { tabId: context.tabId, frameIds: [context.frameId] },
      func: () => ({ href: window.location.href }),
    })
    .then((results) => results[0])
    .catch(() => null);
  const postProbeDoc = (
    postProbe as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | null
  )?.documentId;
  const postProbeHref = postProbe?.result?.href;
  if (!postProbe || !postProbeHref) {
    return { matches: false, reason: 'document-changed' };
  }
  const check = checkContextMatch(context, {
    tabId: postTab.id ?? -1,
    frameId: postProbe.frameId ?? context.frameId,
    documentId: postProbeDoc,
    pageUrl: postProbeHref,
  });
  return check.matches ? { matches: true } : { matches: false, reason: check.reason };
}

export async function getTabDocumentId(tabId: number): Promise<string | undefined> {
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

export async function resolveActiveContext(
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

