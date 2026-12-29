import {
  ActiveContextPayloadSchema,
  CaptureTextResponseSchema,
  ExtractFieldsResponseSchema,
  ProbeResponseSchema,
  RuntimeRequestSchema,
  checkContextMatch,
  type ActiveContextPayload,
  type CaptureMode,
  type CaptureTextResponse,
  type ExtractFieldsResponse,
  type PageContextToken,
  type ProbeResponse,
} from '../src/core/contracts/messages';
import type { FieldExtractionRequestItem } from '../src/core/contracts/fields';
import {
  CheckSaveDuplicatesResponseSchema,
  ListDatasetsResponseSchema,
  ListRecordsResponseSchema,
  SaveFieldsRecordResponseSchema,
  SaveListBatchResponseSchema,
  SaveTextRecordResponseSchema,
} from '../src/core/contracts/storage';
import {
  ExtractListRowsResponseSchema,
  ListScopeResponseSchema,
  ResolveListFieldResponseSchema,
  RevalidateListTemplateFieldsResponseSchema,
  hasDuplicateIds,
  validateListRowsPreviewSnapshot,
  type ExtractListRowsResponse,
  type ListFieldRuleRequest,
  type ListOverlayMessages,
  type ListScopeResponse,
  type ResolveListFieldResponse,
  type RevalidateListTemplateFieldsResponse,
} from '../src/core/contracts/list';
import {
  SelectionActionResponseSchema,
  SelectorValidationResponseSchema,
  type PickerMessages,
  type SelectionActionResponse,
  type SelectorValidationResponse,
} from '../src/core/contracts/selection';
import {
  checkSaveDuplicates,
  deleteTemplate,
  duplicateTemplate,
  listDatasets,
  listRecordsByDataset,
  listTemplates,
  getTemplateById,
  saveFieldsRecord,
  saveListBatch,
  saveListTemplate,
  saveTemplate,
  saveTextRecord,
  updateListTemplate,
  updateTemplate,
} from '../src/storage/repository';
import {
  DeleteTemplateResponseSchema,
  DuplicateTemplateResponseSchema,
  ListTemplatesResponseSchema,
  SaveTemplateResponseSchema,
  UpdateTemplateResponseSchema,
  matchesSiteRule,
  type ListContainerRule,
  type TemplateProvenance,
} from '../src/core/contracts/templates';
import { isSuspiciousSelector } from '../src/core/extraction/selectorEngine';
import { classifyTabUrl } from '../src/browser/permissions';
import { OVERLAY_HOST_ID } from '../src/browser/probeOverlay';

const SIDEPANEL_PORT_NAME = 'dataharbor-sidepanel';
const ACTION_INVOKED_EVENT = 'ACTION_INVOKED_ON_TAB';
const ACTIVE_SELECTION_SESSION_KEY = 'dataharbor.activeSelectionSession';
const ACTIVE_LIST_SCOPE_SESSION_KEY = 'dataharbor.activeListScopeSession';

interface ActiveSelectionSession {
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

const loadActiveSelectionSession = () => loadSessionByKey(ACTIVE_SELECTION_SESSION_KEY);
const saveActiveSelectionSession = (session: ActiveSelectionSession | null) =>
  saveSessionByKey(ACTIVE_SELECTION_SESSION_KEY, session);
const loadActiveListScopeSession = () => loadSessionByKey(ACTIVE_LIST_SCOPE_SESSION_KEY);
const saveActiveListScopeSession = (session: ActiveSelectionSession | null) =>
  saveSessionByKey(ACTIVE_LIST_SCOPE_SESSION_KEY, session);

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

/**
 * Ensures token objects passed to chrome.scripting.executeScript contain no `undefined`
 * property values, which Chrome rejects as "Value is unserializable".
 */
function toSerializableContext(context: PageContextToken): {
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
      func: (
        hostId: string,
        op: 'mount' | 'unmount',
        ctx: ReturnType<typeof toSerializableContext>,
      ) => {
        const normalizedCtx: PageContextToken = {
          tabId: ctx.tabId,
          frameId: ctx.frameId,
          documentId: ctx.documentId ?? undefined,
          pageUrl: ctx.pageUrl,
          requestId: ctx.requestId,
          sessionGen: ctx.sessionGen,
        };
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
          if (window.location.href !== normalizedCtx.pageUrl) {
            return { ok: false, status: 'stale-context' as const, message: 'url-changed' };
          }
          const mounted = api.mount(normalizedCtx);
          return { ok: mounted.ok, status: 'active' as const, overlayId: mounted.overlayId || hostId };
        }
        const result = api.unmount({
          requestId: normalizedCtx.requestId,
          sessionGen: normalizedCtx.sessionGen,
          documentId: normalizedCtx.documentId,
        });
        if (!result.ok) {
          return { ok: false, status: 'stale-context' as const, message: result.reason ?? 'token-mismatch' };
        }
        return { ok: true, status: 'cancelled' as const };
      },
      args: [OVERLAY_HOST_ID, action, toSerializableContext(context)],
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
            func: (ctx: ReturnType<typeof toSerializableContext>) => {
              const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PROBE__ as
                | { unmount: (expected?: { requestId?: string; sessionGen?: number; documentId?: string }) => unknown }
                | undefined;
              api?.unmount({
                requestId: ctx.requestId,
                sessionGen: ctx.sessionGen,
                documentId: ctx.documentId ?? undefined,
              });
            },
            args: [toSerializableContext(context)],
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
      func: (captureMode: CaptureMode, ctx: ReturnType<typeof toSerializableContext>) => {
        const api = (globalThis as Record<string, unknown>).__DATAHARBOR_CAPTURE__ as
          | { capture: (m: CaptureMode, c: PageContextToken) => Record<string, unknown> }
          | undefined;
        if (!api) {
          return { ok: false, status: 'error', message: 'capture-not-ready' };
        }
        return api.capture(captureMode, {
          tabId: ctx.tabId,
          frameId: ctx.frameId,
          documentId: ctx.documentId ?? undefined,
          pageUrl: ctx.pageUrl,
          requestId: ctx.requestId,
          sessionGen: ctx.sessionGen,
        });
      },
      args: [mode, toSerializableContext(context)],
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

async function runPickerOnTab(
  action: 'mount' | 'unmount',
  context: PageContextToken,
  messages?: PickerMessages,
): Promise<SelectionActionResponse> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return SelectionActionResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      message: 'tab-changed',
    });
  }

  if (action === 'mount' && !tab.active) {
    return SelectionActionResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      message: 'tab-not-active',
    });
  }

  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return SelectionActionResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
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
      return SelectionActionResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: urlCheck.reason,
      });
    }
  }

  try {
    const target = buildInjectionTarget(context);

    if (action === 'mount') {
      const injected = await chrome.scripting.executeScript({
        target,
        files: ['content-picker.js'],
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
        return SelectionActionResponseSchema.parse({
          ok: false,
          status: 'stale-context',
          message: docCheck.reason,
        });
      }
    }

    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (
        op: 'mount' | 'unmount',
        ctx: ReturnType<typeof toSerializableContext>,
        pickerMsgs: PickerMessages | null,
      ) => {
        const normalizedCtx: PageContextToken = {
          tabId: ctx.tabId,
          frameId: ctx.frameId,
          documentId: ctx.documentId ?? undefined,
          pageUrl: ctx.pageUrl,
          requestId: ctx.requestId,
          sessionGen: ctx.sessionGen,
        };
        const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as
          | {
              mount: (token: PageContextToken, msgs?: PickerMessages) => { ok: boolean; overlayId: string };
              unmount: (expected?: { requestId?: string; sessionGen?: number; documentId?: string }) => {
                ok: boolean;
                removed: boolean;
                reason?: string;
              };
            }
          | undefined;
        if (!api) {
          return { ok: false, status: 'error' as const, message: 'picker-not-ready' };
        }
        if (op === 'mount') {
          if (window.location.href !== normalizedCtx.pageUrl) {
            return { ok: false, status: 'stale-context' as const, message: 'url-changed' };
          }
          const mounted = api.mount(normalizedCtx, pickerMsgs ?? undefined);
          return { ok: mounted.ok, status: 'active' as const };
        }
        const result = api.unmount({
          requestId: normalizedCtx.requestId,
          sessionGen: normalizedCtx.sessionGen,
          documentId: normalizedCtx.documentId,
        });
        if (!result.ok) {
          return { ok: false, status: 'stale-context' as const, message: result.reason ?? 'token-mismatch' };
        }
        return { ok: true, status: 'cancelled' as const };
      },
      args: [action, toSerializableContext(context), messages ?? null],
    });

    const value = dispatch?.result;
    if (!value) {
      return SelectionActionResponseSchema.parse({
        ok: false,
        status: 'error',
        message: 'empty-picker-result',
      });
    }

    if (action === 'mount' && value.ok && value.status === 'active') {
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
            func: (ctx: ReturnType<typeof toSerializableContext>) => {
              const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as
                | { unmount: (expected?: { requestId?: string; sessionGen?: number; documentId?: string }) => unknown }
                | undefined;
              api?.unmount({
                requestId: ctx.requestId,
                sessionGen: ctx.sessionGen,
                documentId: ctx.documentId ?? undefined,
              });
            },
            args: [toSerializableContext(context)],
          })
          .catch(() => {
            // Document may already be closed.
          });
        return SelectionActionResponseSchema.parse({
          ok: false,
          status: 'stale-context',
          message: !postTab || !postTab.active ? 'tab-changed' : postCheck.matches ? 'tab-changed' : postCheck.reason,
        });
      }
    }

    return SelectionActionResponseSchema.parse(value);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return SelectionActionResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      message: msg,
    });
  }
}

async function runFieldExtractionOnTab(
  fields: FieldExtractionRequestItem[],
  context: PageContextToken,
  options?: { requireElementIdentity: boolean; templateProvenance?: TemplateProvenance },
): Promise<ExtractFieldsResponse> {
  const requireIdentity = options?.requireElementIdentity ?? true;

  // Manual picker extraction strictly requires ephemeral element identity for every field.
  if (requireIdentity && fields.some((field) => !field.selectionRefId)) {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'error',
      context,
      message: 'missing-element-identity',
    });
  }

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: 'tab-changed',
    });
  }

  if (!tab.active) {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: 'tab-not-active',
    });
  }

  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return ExtractFieldsResponseSchema.parse({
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
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: urlCheck.reason,
    });
  }

  // Strip optional `undefined` properties before passing args to chrome.scripting.executeScript.
  // Never pass selectionRefId during reusable template extraction.
  const serializableFields = fields.map((field) => ({
    id: field.id,
    name: field.name,
    selector: field.selector,
    selectionRefId: requireIdentity ? (field.selectionRefId ?? null) : null,
    extractionType: field.extractionType,
    dataType: field.dataType,
    numberLocale: field.numberLocale ?? null,
    warnings: field.warnings ?? [],
  }));

  try {
    const target = buildInjectionTarget(context);
    const injected = await chrome.scripting.executeScript({
      target,
      files: ['content-fields.js'],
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
      return ExtractFieldsResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        context,
        message: docCheck.reason,
      });
    }

    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (
        items: Array<{
          id: string;
          name: string;
          selector: string;
          selectionRefId: string | null;
          extractionType: FieldExtractionRequestItem['extractionType'];
          dataType: FieldExtractionRequestItem['dataType'];
          numberLocale: 'en' | 'tr' | null;
          warnings: string[];
        }>,
        expectedUrl: string,
        requireElementIdentityFlag: boolean,
      ) => {
        const api = (globalThis as Record<string, unknown>).__DATAHARBOR_FIELDS__ as
          | {
              extract: (
                req: FieldExtractionRequestItem[],
                url: string,
                requireIdentity: boolean,
              ) => Record<string, unknown>;
            }
          | undefined;
        if (!api) {
          return { ok: false, status: 'error', message: 'fields-extractor-not-ready' };
        }
        const normalizedItems: FieldExtractionRequestItem[] = items.map((item) => ({
          id: item.id,
          name: item.name,
          selector: item.selector,
          selectionRefId: requireElementIdentityFlag ? (item.selectionRefId ?? undefined) : undefined,
          extractionType: item.extractionType,
          dataType: item.dataType,
          numberLocale: item.numberLocale ?? undefined,
          warnings: item.warnings,
        }));
        return api.extract(normalizedItems, expectedUrl, requireElementIdentityFlag);
      },
      args: [serializableFields, context.pageUrl, requireIdentity],
    });

    const rawResult = dispatch?.result as Record<string, unknown> | undefined;
    if (!rawResult || typeof rawResult !== 'object') {
      return ExtractFieldsResponseSchema.parse({
        ok: false,
        status: 'error',
        context,
        message: 'empty-fields-result',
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
      return ExtractFieldsResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        context,
        message: !postTab || !postTab.active ? 'tab-changed' : postCheck.matches ? 'tab-changed' : postCheck.reason,
      });
    }

    if (rawResult.status === 'stale-context') {
      return ExtractFieldsResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        context,
        message: typeof rawResult.message === 'string' ? rawResult.message : 'url-changed',
      });
    }
    if (rawResult.status === 'limit-exceeded') {
      return ExtractFieldsResponseSchema.parse({
        ok: false,
        status: 'limit-exceeded',
        context,
        message: typeof rawResult.message === 'string' ? rawResult.message : 'limit-exceeded',
      });
    }
    if (rawResult.status !== 'extracted' || rawResult.ok !== true) {
      return ExtractFieldsResponseSchema.parse({
        ok: false,
        status: 'error',
        context,
        message: typeof rawResult.message === 'string' ? rawResult.message : 'fields-extract-failed',
      });
    }

    return ExtractFieldsResponseSchema.parse({
      ok: true,
      status: 'extracted',
      context,
      snapshot: {
        pageTitle: rawResult.pageTitle,
        sanitizedUrl: rawResult.sanitizedUrl,
        fields: rawResult.fields,
        totalChars: rawResult.totalChars,
        maxTotalChars: rawResult.maxTotalChars,
        maxFieldChars: rawResult.maxFieldChars,
        maxFields: rawResult.maxFields,
        warnings: rawResult.warnings,
        extractedAt: rawResult.extractedAt,
        ...(options?.templateProvenance ? { template: { ...options.templateProvenance } } : {}),
      },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      context,
      message: msg,
    });
  }
}

async function runTemplateExtractionOnTab(
  templateId: string,
  templateRevision: number,
  context: PageContextToken,
): Promise<ExtractFieldsResponse> {
  const template = await getTemplateById(templateId);
  if (!template) {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'template-not-found',
      context,
      message: 'template-not-found',
    });
  }
  if (template.mode !== 'fields') {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'template-not-found',
      context,
      message: 'template-mode-mismatch',
    });
  }
  if (template.revision !== templateRevision) {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'revision-mismatch',
      context,
      message: 'revision-mismatch',
    });
  }

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: 'tab-changed',
    });
  }
  if (!tab.active) {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      context,
      message: 'tab-not-active',
    });
  }
  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      context,
      message: check.reason,
    });
  }
  if (!matchesSiteRule(template.siteRule, tab.url)) {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'site-mismatch',
      context,
      message: 'site-mismatch',
    });
  }
  if (template.fields.some((f) => isSuspiciousSelector(f.selector))) {
    return ExtractFieldsResponseSchema.parse({
      ok: false,
      status: 'invalid-selector',
      context,
      message: 'suspicious-selector',
    });
  }

  const requestFields: FieldExtractionRequestItem[] = template.fields.map((f) => ({
    id: f.id,
    name: f.name,
    selector: f.selector,
    extractionType: f.extractionType,
    dataType: f.dataType,
    numberLocale: f.dataType === 'number' ? f.numberLocale ?? 'en' : undefined,
    warnings: [...f.warnings],
  }));

  return runFieldExtractionOnTab(requestFields, context, {
    requireElementIdentity: false,
    templateProvenance: {
      templateId: template.id,
      templateRevision: template.revision,
      templateName: template.name,
    },
  });
}

async function releaseSelectionRefOnTab(
  selectionRefId: string,
  context: PageContextToken,
): Promise<{ ok: boolean }> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return { ok: false };
  }

  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return { ok: false };
  }

  const urlCheck = checkContextMatch(context, {
    tabId: tab.id ?? -1,
    frameId: context.frameId,
    documentId: context.documentId,
    pageUrl: tab.url ?? '',
  });
  if (!urlCheck.matches) {
    return { ok: false };
  }

  try {
    const target = buildInjectionTarget(context);
    const [res] = await chrome.scripting.executeScript({
      target,
      func: (refId: string, expectedUrl: string) => {
        if (window.location.href !== expectedUrl) {
          return false;
        }
        const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as
          | { releaseRef?: (id: string) => void }
          | undefined;
        if (!api?.releaseRef) {
          return false;
        }
        api.releaseRef(refId);
        return true;
      },
      args: [selectionRefId, context.pageUrl],
    });
    const injectionDoc = (
      res as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined
    )?.documentId;
    if (context.documentId && injectionDoc && injectionDoc !== context.documentId) {
      return { ok: false };
    }
    return { ok: res?.result === true };
  } catch {
    return { ok: false };
  }
}

async function validateSelectorOnTab(
  selector: string,
  selectionRefId: string | undefined,
  context: PageContextToken,
): Promise<SelectorValidationResponse> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return SelectorValidationResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      selector,
      message: 'tab-changed',
    });
  }

  if (!tab.active) {
    return SelectorValidationResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      selector,
      message: 'tab-not-active',
    });
  }

  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return SelectorValidationResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      selector,
      message: check.reason,
    });
  }

  const urlCheck = checkContextMatch(context, {
    tabId: tab.id ?? -1,
    frameId: context.frameId,
    documentId: context.documentId,
    pageUrl: tab.url ?? '',
  });
  if (!urlCheck.matches) {
    return SelectorValidationResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      selector,
      message: urlCheck.reason,
    });
  }

  try {
    const target = buildInjectionTarget(context);
    const [res] = await chrome.scripting.executeScript({
      target,
      func: (sel: string, refId: string | null, expectedUrl: string) => {
        if (window.location.href !== expectedUrl) {
          return { status: 'stale-context' as const, message: 'url-changed' };
        }
        const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as
          | {
              validate: (
                s: string,
                r?: string,
              ) => {
                selector: string;
                status: 'unique' | 'ambiguous' | 'missing' | 'invalid';
                matchCount: number;
                matchesTarget: boolean;
                warnings: string[];
              };
            }
          | undefined;
        if (api) {
          const checked = api.validate(sel, refId ?? undefined);
          return {
            status: 'validated' as const,
            selectorStatus: checked.status,
            matchCount: checked.matchCount,
            matchesTarget: checked.matchesTarget,
            warnings: checked.warnings,
          };
        }
        // If picker controller is missing (e.g. after reload), the original element identity is lost.
        return {
          status: 'validated' as const,
          selectorStatus: 'missing' as const,
          matchCount: 0,
          matchesTarget: false,
          warnings: ['target-removed'],
        };
      },
      args: [selector, selectionRefId ?? null, context.pageUrl],
    });
    const injectionDoc = (res as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined)
      ?.documentId;
    if (context.documentId && injectionDoc && injectionDoc !== context.documentId) {
      return SelectorValidationResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        selector,
        message: 'document-changed',
      });
    }
    const result = res?.result;
    if (!result) {
      return SelectorValidationResponseSchema.parse({
        ok: false,
        status: 'error',
        selector,
        message: 'empty-validation-result',
      });
    }
    if (result.status === 'stale-context') {
      return SelectorValidationResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        selector,
        message: result.message,
      });
    }
    return SelectorValidationResponseSchema.parse({
      ok: true,
      status: 'validated',
      selector,
      selectorStatus: result.selectorStatus,
      matchCount: result.matchCount,
      matchesTarget: result.matchesTarget,
      warnings: result.warnings,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return SelectorValidationResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      selector,
      message: msg,
    });
  }
}

async function runListScopeActionOnTab(
  action:
    | { kind: 'detect'; selectionRefId: string; messages: ListOverlayMessages | null; purpose: 'manual' | 'repair' }
    | { kind: 'step'; direction: 'up' | 'down'; scopeSessionId: string; messages: ListOverlayMessages | null }
    | { kind: 'update'; scopeSessionId: string; excludedIds: string[]; includedAmbiguousIds: string[] }
    | { kind: 'revalidate'; scopeSessionId: string; includedIds: string[]; confirmAndClearOverlay: boolean }
    | { kind: 'clear' },
  context: PageContextToken,
): Promise<ListScopeResponse> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ListScopeResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      message: 'tab-changed',
    });
  }

  if (action.kind !== 'clear' && !tab.active) {
    return ListScopeResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      message: 'tab-not-active',
    });
  }

  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return ListScopeResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      message: check.reason,
    });
  }

  const currentPageUrl = tab.url ?? '';
  if (action.kind !== 'clear') {
    const urlCheck = checkContextMatch(context, {
      tabId: tab.id ?? -1,
      frameId: context.frameId,
      documentId: context.documentId,
      pageUrl: currentPageUrl,
    });
    if (!urlCheck.matches) {
      return ListScopeResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: urlCheck.reason,
      });
    }
  }

  try {
    const target = buildInjectionTarget(context);

    if (action.kind === 'detect') {
      const injected = await chrome.scripting.executeScript({
        target,
        files: ['content-list.js'],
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
        return ListScopeResponseSchema.parse({
          ok: false,
          status: 'stale-context',
          message: docCheck.reason,
        });
      }
    }

    const serializableAction =
      action.kind === 'detect'
        ? {
            kind: 'detect' as const,
            selectionRefId: action.selectionRefId,
            messages: action.messages,
            purpose: action.purpose,
            direction: null,
            scopeSessionId: null,
            excludedIds: null,
            includedAmbiguousIds: null,
            includedIds: null,
            confirmAndClearOverlay: false,
          }
        : action.kind === 'step'
          ? {
              kind: 'step' as const,
              selectionRefId: null,
              messages: action.messages,
              purpose: null,
              direction: action.direction,
              scopeSessionId: action.scopeSessionId,
              excludedIds: null,
              includedAmbiguousIds: null,
              includedIds: null,
              confirmAndClearOverlay: false,
            }
          : action.kind === 'update'
            ? {
                kind: 'update' as const,
                selectionRefId: null,
                messages: null,
                purpose: null,
                direction: null,
                scopeSessionId: action.scopeSessionId,
                excludedIds: action.excludedIds,
                includedAmbiguousIds: action.includedAmbiguousIds,
                includedIds: null,
                confirmAndClearOverlay: false,
              }
            : action.kind === 'revalidate'
              ? {
                  kind: 'revalidate' as const,
                  selectionRefId: null,
                  messages: null,
                  purpose: null,
                  direction: null,
                  scopeSessionId: action.scopeSessionId,
                  excludedIds: null,
                  includedAmbiguousIds: null,
                  includedIds: action.includedIds,
                  confirmAndClearOverlay: action.confirmAndClearOverlay,
                }
              : {
                  kind: 'clear' as const,
                  selectionRefId: null,
                  messages: null,
                  purpose: null,
                  direction: null,
                  scopeSessionId: null,
                  excludedIds: null,
                  includedAmbiguousIds: null,
                  includedIds: null,
                  confirmAndClearOverlay: false,
                };

    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (
        op: typeof serializableAction,
        ctx: ReturnType<typeof toSerializableContext>,
      ) => {
        const normalizedCtx: PageContextToken = {
          tabId: ctx.tabId,
          frameId: ctx.frameId,
          documentId: ctx.documentId ?? undefined,
          pageUrl: ctx.pageUrl,
          requestId: ctx.requestId,
          sessionGen: ctx.sessionGen,
        };
        const listApi = (globalThis as Record<string, unknown>).__DATAHARBOR_LIST__ as
          | {
              detect: (
                el: Element,
                t: PageContextToken,
                msgs?: ListOverlayMessages,
                purpose?: 'manual' | 'repair',
              ) => Record<string, unknown>;
              step: (dir: 'up' | 'down', id: string, t: PageContextToken, msgs?: ListOverlayMessages) => Record<string, unknown>;
              updateIncluded: (id: string, excl: string[], inclAmb: string[]) => Record<string, unknown>;
              revalidate: (id: string, incl: string[], confirmClear: boolean) => Record<string, unknown>;
              clear: (expected?: { requestId?: string; sessionGen?: number; documentId?: string }) => {
                ok: boolean;
                removed: boolean;
                reason?: string;
              };
            }
          | undefined;

        if (!listApi) {
          if (op.kind === 'clear') {
            return { ok: true, status: 'cleared' };
          }
          return { ok: false, status: 'error', message: 'list-overlay-not-ready' };
        }

        if (op.kind === 'clear') {
          const cleared = listApi.clear({
            requestId: normalizedCtx.requestId,
            sessionGen: normalizedCtx.sessionGen,
            documentId: normalizedCtx.documentId,
          });
          if (!cleared.ok) {
            return { ok: false, status: 'stale-context', message: cleared.reason ?? 'token-mismatch' };
          }
          return { ok: true, status: 'cleared' };
        }

        if (window.location.href !== normalizedCtx.pageUrl) {
          return { ok: false, status: 'stale-context', message: 'url-changed' };
        }

        if (op.kind === 'detect') {
          const pickerApi = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as
            | { resolveRef: (id: string) => Element | null; releaseRef: (id: string) => void }
            | undefined;
          const el = pickerApi && op.selectionRefId ? pickerApi.resolveRef(op.selectionRefId) : null;
          if (!el) {
            return { ok: false, status: 'target-removed', message: 'sample-ref-missing' };
          }
          const result = listApi.detect(el, normalizedCtx, op.messages ?? undefined, op.purpose ?? 'manual');
          // Immediately release the picker ref so the 32-item Fields registry is never polluted.
          pickerApi?.releaseRef(op.selectionRefId!);
          return result;
        }

        if (op.kind === 'step') {
          return listApi.step(op.direction!, op.scopeSessionId!, normalizedCtx, op.messages ?? undefined);
        }

        if (op.kind === 'update') {
          return listApi.updateIncluded(
            op.scopeSessionId!,
            op.excludedIds ?? [],
            op.includedAmbiguousIds ?? [],
          );
        }

        return listApi.revalidate(
          op.scopeSessionId!,
          op.includedIds ?? [],
          op.confirmAndClearOverlay,
        );
      },
      args: [serializableAction, toSerializableContext(context)],
    });

    const rawResult = dispatch?.result;
    if (!rawResult || typeof rawResult !== 'object') {
      return ListScopeResponseSchema.parse({
        ok: false,
        status: 'error',
        message: 'empty-list-result',
      });
    }

    return ListScopeResponseSchema.parse(rawResult);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return ListScopeResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      message: msg,
    });
  }
}

async function runResolveListFieldOnTab(
  selectionRefId: string,
  scopeSessionId: string,
  context: PageContextToken,
): Promise<ResolveListFieldResponse> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ResolveListFieldResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-changed' });
  }
  if (!tab.active) {
    return ResolveListFieldResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-not-active' });
  }
  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return ResolveListFieldResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      message: check.reason,
    });
  }
  const urlCheck = checkContextMatch(context, {
    tabId: tab.id ?? -1,
    frameId: context.frameId,
    documentId: context.documentId,
    pageUrl: tab.url ?? '',
  });
  if (!urlCheck.matches) {
    return ResolveListFieldResponseSchema.parse({ ok: false, status: 'stale-context', message: urlCheck.reason });
  }

  try {
    const target = buildInjectionTarget(context);
    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (refId: string, scopeId: string, expectedUrl: string) => {
        const pickerApi = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as
          | { resolveRef: (id: string) => Element | null; releaseRef: (id: string) => void }
          | undefined;
        try {
          if (window.location.href !== expectedUrl) {
            return { ok: false, status: 'stale-context', message: 'url-changed' };
          }
          const listApi = (globalThis as Record<string, unknown>).__DATAHARBOR_LIST__ as
            | {
                resolveListField: (
                  id: string,
                  el: Element,
                  url: string,
                ) => Record<string, unknown>;
              }
            | undefined;
          if (!listApi) {
            return { ok: false, status: 'not-confirmed', message: 'list-controller-missing' };
          }
          const pickedEl = pickerApi ? pickerApi.resolveRef(refId) : null;
          if (!pickedEl) {
            return { ok: false, status: 'error', message: 'field-ref-missing' };
          }
          return listApi.resolveListField(scopeId, pickedEl, window.location.href);
        } finally {
          // Always release the picker ref so list fields never consume the 32-item Fields registry.
          pickerApi?.releaseRef(refId);
        }
      },
      args: [selectionRefId, scopeSessionId, context.pageUrl],
    });
    const injectionDoc = (
      dispatch as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined
    )?.documentId;
    if (context.documentId && injectionDoc && injectionDoc !== context.documentId) {
      return ResolveListFieldResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: 'document-changed',
      });
    }
    const raw = dispatch?.result;
    if (!raw || typeof raw !== 'object') {
      return ResolveListFieldResponseSchema.parse({ ok: false, status: 'error', message: 'empty-result' });
    }
    return ResolveListFieldResponseSchema.parse(raw);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return ResolveListFieldResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      message: msg,
    });
  }
}

async function runBuildListContainerRuleOnTab(
  scopeSessionId: string,
  context: PageContextToken,
): Promise<{ ok: boolean; status: string; rule?: Record<string, unknown>; message?: string }> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return { ok: false, status: 'stale-context', message: 'tab-changed' };
  }
  if (!tab.active) {
    return { ok: false, status: 'stale-context', message: 'tab-not-active' };
  }
  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return {
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      message: check.reason,
    };
  }
  const urlCheck = checkContextMatch(context, {
    tabId: tab.id ?? -1,
    frameId: context.frameId,
    documentId: context.documentId,
    pageUrl: tab.url ?? '',
  });
  if (!urlCheck.matches) {
    return { ok: false, status: 'stale-context', message: urlCheck.reason };
  }

  try {
    const target = buildInjectionTarget(context);
    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (scopeId: string, expectedUrl: string) => {
        if (window.location.href !== expectedUrl) {
          return { ok: false, status: 'stale-context', message: 'url-changed' };
        }
        const listApi = (globalThis as Record<string, unknown>).__DATAHARBOR_LIST__ as
          | { buildContainerRule: (id: string) => Record<string, unknown> }
          | undefined;
        if (!listApi) {
          return { ok: false, status: 'not-confirmed', message: 'list-controller-missing' };
        }
        return listApi.buildContainerRule(scopeId);
      },
      args: [scopeSessionId, context.pageUrl],
    });
    const raw = dispatch?.result;
    if (!raw || typeof raw !== 'object') {
      return { ok: false, status: 'error', message: 'empty-result' };
    }
    return raw as { ok: boolean; status: string; rule?: Record<string, unknown>; message?: string };
  } catch (error) {
    return {
      ok: false,
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

async function runDetectListForRepairOnTab(
  containerRule: ListContainerRule,
  context: PageContextToken,
  messages: ListOverlayMessages | null,
): Promise<ListScopeResponse> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-changed' });
  }
  if (!tab.active) {
    return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-not-active' });
  }
  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return ListScopeResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      message: check.reason,
    });
  }
  const urlCheck = checkContextMatch(context, {
    tabId: tab.id ?? -1,
    frameId: context.frameId,
    documentId: context.documentId,
    pageUrl: tab.url ?? '',
  });
  if (!urlCheck.matches) {
    return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: urlCheck.reason });
  }

  const target = buildInjectionTarget(context);
  const serializableRule = {
    selector: containerRule.selector,
    strategy: containerRule.strategy,
    itemTag: containerRule.itemTag,
    itemStableClasses: [...containerRule.itemStableClasses],
    sampleProfile: {
      tagName: containerRule.sampleProfile.tagName,
      childTagCounts: containerRule.sampleProfile.childTagCounts.map(([k, v]) => [k, v]),
      maxDepth: containerRule.sampleProfile.maxDepth,
      tableRow: containerRule.sampleProfile.tableRow
        ? { ...containerRule.sampleProfile.tableRow }
        : null,
    },
    parentGuard: containerRule.parentGuard ? { ...containerRule.parentGuard } : null,
    warnings: [...containerRule.warnings],
  };

  try {
    await chrome.scripting.executeScript({ target, files: ['content-list.js'] });
    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (
        rule: typeof serializableRule,
        ctx: ReturnType<typeof toSerializableContext>,
        msgs: ListOverlayMessages | null,
      ) => {
        if (window.location.href !== ctx.pageUrl) {
          return { ok: false, status: 'stale-context', message: 'url-changed' };
        }
        const listApi = (globalThis as Record<string, unknown>).__DATAHARBOR_LIST__ as
          | {
              detectByRule: (
                r: Record<string, unknown>,
                b: null,
                t: PageContextToken,
                m?: ListOverlayMessages,
              ) => Record<string, unknown>;
            }
          | undefined;
        if (!listApi) {
          return { ok: false, status: 'error', message: 'list-overlay-not-ready' };
        }
        const normalizedRule = {
          selector: rule.selector,
          strategy: rule.strategy,
          itemTag: rule.itemTag,
          itemStableClasses: rule.itemStableClasses,
          sampleProfile: rule.sampleProfile,
          ...(rule.parentGuard ? { parentGuard: rule.parentGuard } : {}),
          warnings: rule.warnings,
        };
        const normalizedCtx: PageContextToken = {
          tabId: ctx.tabId,
          frameId: ctx.frameId,
          documentId: ctx.documentId ?? undefined,
          pageUrl: ctx.pageUrl,
          requestId: ctx.requestId,
          sessionGen: ctx.sessionGen,
        };
        // Non-extractable repair scope (templateBinding = null).
        return listApi.detectByRule(normalizedRule, null, normalizedCtx, msgs ?? undefined);
      },
      args: [serializableRule, toSerializableContext(context), messages],
    });
    const raw = dispatch?.result;
    if (!raw || typeof raw !== 'object') {
      return ListScopeResponseSchema.parse({ ok: false, status: 'error', message: 'empty-result' });
    }
    return ListScopeResponseSchema.parse(raw);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return ListScopeResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      message: msg,
    });
  }
}

async function runRevalidateListTemplateFieldsOnTab(
  scopeSessionId: string,
  fields: ListFieldRuleRequest[],
  context: PageContextToken,
): Promise<RevalidateListTemplateFieldsResponse> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return RevalidateListTemplateFieldsResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      message: 'tab-changed',
    });
  }
  if (!tab.active) {
    return RevalidateListTemplateFieldsResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      message: 'tab-not-active',
    });
  }
  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return RevalidateListTemplateFieldsResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      message: check.reason,
    });
  }
  const urlCheck = checkContextMatch(context, {
    tabId: tab.id ?? -1,
    frameId: context.frameId,
    documentId: context.documentId,
    pageUrl: tab.url ?? '',
  });
  if (!urlCheck.matches) {
    return RevalidateListTemplateFieldsResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      message: urlCheck.reason,
    });
  }

  const serializableFields = fields.map((f) => ({
    id: f.id,
    name: f.name,
    selector: f.selector,
    strategy: f.strategy,
    extractionType: f.extractionType,
    dataType: f.dataType,
    numberLocale: f.dataType === 'number' ? f.numberLocale ?? 'en' : null,
    warnings: f.warnings ? [...f.warnings] : [],
    positionalChecks: f.positionalChecks
      ? f.positionalChecks.map((c) => ({
          parentSelector: c.parentSelector,
          childTagPattern: c.childTagPattern,
          parentChildIndices: c.parentChildIndices ? [...c.parentChildIndices] : null,
        }))
      : [],
  }));

  try {
    const target = buildInjectionTarget(context);
    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (scopeId: string, items: typeof serializableFields, expectedUrl: string) => {
        if (window.location.href !== expectedUrl) {
          return { ok: false, status: 'stale-context', message: 'url-changed' };
        }
        const listApi = (globalThis as Record<string, unknown>).__DATAHARBOR_LIST__ as
          | {
              revalidateFields: (
                id: string,
                rules: Array<Record<string, unknown>>,
                url: string,
              ) => Record<string, unknown>;
            }
          | undefined;
        if (!listApi) {
          return { ok: false, status: 'not-confirmed', message: 'list-controller-missing' };
        }
        const normalizedRules = items.map((item) => ({
          id: item.id,
          name: item.name,
          selector: item.selector,
          strategy: item.strategy,
          extractionType: item.extractionType,
          dataType: item.dataType,
          ...(item.numberLocale ? { numberLocale: item.numberLocale } : {}),
          warnings: item.warnings,
          positionalChecks: item.positionalChecks.map((c) => ({
            parentSelector: c.parentSelector,
            childTagPattern: c.childTagPattern,
            ...(c.parentChildIndices ? { parentChildIndices: c.parentChildIndices } : {}),
          })),
        }));
        return listApi.revalidateFields(scopeId, normalizedRules, window.location.href);
      },
      args: [scopeSessionId, serializableFields, context.pageUrl],
    });
    const raw = dispatch?.result;
    if (!raw || typeof raw !== 'object') {
      return RevalidateListTemplateFieldsResponseSchema.parse({
        ok: false,
        status: 'error',
        message: 'empty-result',
      });
    }
    return RevalidateListTemplateFieldsResponseSchema.parse(raw);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return RevalidateListTemplateFieldsResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      message: msg,
    });
  }
}

async function runDetectListWithTemplateOnTab(
  templateId: string,
  templateRevision: number,
  context: PageContextToken,
  messages: ListOverlayMessages | null,
): Promise<ListScopeResponse> {
  const template = await getTemplateById(templateId);
  if (!template || template.mode !== 'list') {
    return ListScopeResponseSchema.parse({
      ok: false,
      status: 'template-not-found',
      message: 'template-not-found',
    });
  }
  if (template.revision !== templateRevision) {
    return ListScopeResponseSchema.parse({
      ok: false,
      status: 'revision-mismatch',
      message: 'revision-mismatch',
    });
  }

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-changed' });
  }
  if (!tab.active) {
    return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-not-active' });
  }
  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return ListScopeResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      message: check.reason,
    });
  }
  if (!matchesSiteRule(template.siteRule, tab.url)) {
    return ListScopeResponseSchema.parse({ ok: false, status: 'site-mismatch', message: 'site-mismatch' });
  }
  const urlCheck = checkContextMatch(context, {
    tabId: tab.id ?? -1,
    frameId: context.frameId,
    documentId: context.documentId,
    pageUrl: tab.url ?? '',
  });
  if (!urlCheck.matches) {
    return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: urlCheck.reason });
  }

  const target = buildInjectionTarget(context);
  const serializableRule = {
    selector: template.listContainer.selector,
    strategy: template.listContainer.strategy,
    itemTag: template.listContainer.itemTag,
    itemStableClasses: [...template.listContainer.itemStableClasses],
    sampleProfile: {
      tagName: template.listContainer.sampleProfile.tagName,
      childTagCounts: template.listContainer.sampleProfile.childTagCounts.map(([k, v]) => [k, v]),
      maxDepth: template.listContainer.sampleProfile.maxDepth,
      tableRow: template.listContainer.sampleProfile.tableRow
        ? { ...template.listContainer.sampleProfile.tableRow }
        : null,
    },
    parentGuard: template.listContainer.parentGuard
      ? { ...template.listContainer.parentGuard }
      : null,
    warnings: [...template.listContainer.warnings],
  };

  try {
    await chrome.scripting.executeScript({ target, files: ['content-list.js'] });
    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (
        rule: typeof serializableRule,
        binding: { templateId: string; templateRevision: number },
        ctx: ReturnType<typeof toSerializableContext>,
        msgs: ListOverlayMessages | null,
      ) => {
        if (window.location.href !== ctx.pageUrl) {
          return { ok: false, status: 'stale-context', message: 'url-changed' };
        }
        const listApi = (globalThis as Record<string, unknown>).__DATAHARBOR_LIST__ as
          | {
              detectByRule: (
                r: Record<string, unknown>,
                b: { templateId: string; templateRevision: number },
                t: PageContextToken,
                m?: ListOverlayMessages,
              ) => Record<string, unknown>;
            }
          | undefined;
        if (!listApi) {
          return { ok: false, status: 'error', message: 'list-overlay-not-ready' };
        }
        const normalizedRule = {
          selector: rule.selector,
          strategy: rule.strategy,
          itemTag: rule.itemTag,
          itemStableClasses: rule.itemStableClasses,
          sampleProfile: rule.sampleProfile,
          ...(rule.parentGuard ? { parentGuard: rule.parentGuard } : {}),
          warnings: rule.warnings,
        };
        const normalizedCtx: PageContextToken = {
          tabId: ctx.tabId,
          frameId: ctx.frameId,
          documentId: ctx.documentId ?? undefined,
          pageUrl: ctx.pageUrl,
          requestId: ctx.requestId,
          sessionGen: ctx.sessionGen,
        };
        return listApi.detectByRule(normalizedRule, binding, normalizedCtx, msgs ?? undefined);
      },
      args: [
        serializableRule,
        { templateId: template.id, templateRevision: template.revision },
        toSerializableContext(context),
        messages,
      ],
    });
    const raw = dispatch?.result;
    if (!raw || typeof raw !== 'object') {
      return ListScopeResponseSchema.parse({ ok: false, status: 'error', message: 'empty-result' });
    }
    return ListScopeResponseSchema.parse(raw);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return ListScopeResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      message: msg,
    });
  }
}

async function runExtractListWithTemplateOnTab(
  templateId: string,
  templateRevision: number,
  scopeSessionId: string,
  confirmedCandidateIds: string[],
  context: PageContextToken,
): Promise<ExtractListRowsResponse> {
  if (hasDuplicateIds(confirmedCandidateIds)) {
    return ExtractListRowsResponseSchema.parse({
      ok: false,
      status: 'error',
      message: 'duplicate-candidate-id',
    });
  }
  const template = await getTemplateById(templateId);
  if (!template || template.mode !== 'list') {
    return ExtractListRowsResponseSchema.parse({
      ok: false,
      status: 'template-not-found',
      message: 'template-not-found',
    });
  }
  if (template.revision !== templateRevision) {
    return ExtractListRowsResponseSchema.parse({
      ok: false,
      status: 'revision-mismatch',
      message: 'revision-mismatch',
    });
  }

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ExtractListRowsResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-changed' });
  }
  if (!tab.active) {
    return ExtractListRowsResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-not-active' });
  }
  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return ExtractListRowsResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      message: check.reason,
    });
  }
  if (!matchesSiteRule(template.siteRule, tab.url)) {
    return ExtractListRowsResponseSchema.parse({ ok: false, status: 'site-mismatch', message: 'site-mismatch' });
  }
  const urlCheck = checkContextMatch(context, {
    tabId: tab.id ?? -1,
    frameId: context.frameId,
    documentId: context.documentId,
    pageUrl: tab.url ?? '',
  });
  if (!urlCheck.matches) {
    return ExtractListRowsResponseSchema.parse({ ok: false, status: 'stale-context', message: urlCheck.reason });
  }

  const serializableFields = template.fields.map((f) => ({
    id: f.id,
    name: f.name,
    selector: f.selector,
    strategy: f.strategy,
    extractionType: f.extractionType,
    dataType: f.dataType,
    numberLocale: f.dataType === 'number' ? f.numberLocale ?? 'en' : null,
    warnings: [...f.warnings],
    positionalChecks: f.positionalChecks.map((c) => ({
      parentSelector: c.parentSelector,
      childTagPattern: c.childTagPattern,
      parentChildIndices: c.parentChildIndices ? [...c.parentChildIndices] : null,
    })),
  }));

  try {
    const target = buildInjectionTarget(context);
    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (
        scopeId: string,
        candidateIds: string[],
        binding: {
          templateId: string;
          templateRevision: number;
          templateName: string;
          containerSelector: string;
          containerStrategy: string;
          containerWarnings: string[];
          parentGuard: {
            parentTagName: string;
            containerTagName: string;
            containerChildIndex: number;
            parentChildPattern: string;
          } | null;
        },
        items: typeof serializableFields,
        expectedUrl: string,
      ) => {
        if (window.location.href !== expectedUrl) {
          return { ok: false, status: 'stale-context', message: 'url-changed' };
        }
        const listApi = (globalThis as Record<string, unknown>).__DATAHARBOR_LIST__ as
          | {
              extractRowsForTemplate: (
                id: string,
                ids: string[],
                b: Record<string, unknown>,
                rules: Array<Record<string, unknown>>,
                url: string,
                title: string,
              ) => Record<string, unknown>;
            }
          | undefined;
        if (!listApi) {
          return { ok: false, status: 'not-confirmed', message: 'list-controller-missing' };
        }
        const normalizedBinding = {
          templateId: binding.templateId,
          templateRevision: binding.templateRevision,
          templateName: binding.templateName,
          containerSelector: binding.containerSelector,
          containerStrategy: binding.containerStrategy,
          containerWarnings: binding.containerWarnings,
          ...(binding.parentGuard ? { parentGuard: binding.parentGuard } : {}),
        };
        const normalizedRules = items.map((item) => ({
          id: item.id,
          name: item.name,
          selector: item.selector,
          strategy: item.strategy,
          extractionType: item.extractionType,
          dataType: item.dataType,
          ...(item.numberLocale ? { numberLocale: item.numberLocale } : {}),
          warnings: item.warnings,
          positionalChecks: item.positionalChecks.map((c) => ({
            parentSelector: c.parentSelector,
            childTagPattern: c.childTagPattern,
            ...(c.parentChildIndices ? { parentChildIndices: c.parentChildIndices } : {}),
          })),
        }));
        const res = listApi.extractRowsForTemplate(
          scopeId,
          candidateIds,
          normalizedBinding,
          normalizedRules,
          window.location.href,
          document.title || '',
        );
        if (res.ok !== true) {
          return res;
        }
        return {
          ok: true,
          status: res.status === 'partial-limit' ? 'partial-limit' : 'extracted',
          snapshot: res,
        };
      },
      args: [
        scopeSessionId,
        confirmedCandidateIds,
        {
          templateId: template.id,
          templateRevision: template.revision,
          templateName: template.name,
          containerSelector: template.listContainer.selector,
          containerStrategy: template.listContainer.strategy,
          containerWarnings: [...template.listContainer.warnings],
          parentGuard: template.listContainer.parentGuard
            ? { ...template.listContainer.parentGuard }
            : null,
        },
        serializableFields,
        context.pageUrl,
      ],
    });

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
      return ExtractListRowsResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: !postTab || !postTab.active ? 'tab-changed' : postCheck.matches ? 'tab-changed' : postCheck.reason,
      });
    }

    const raw = dispatch?.result;
    if (!raw || typeof raw !== 'object') {
      return ExtractListRowsResponseSchema.parse({ ok: false, status: 'error', message: 'empty-result' });
    }
    const parsed = ExtractListRowsResponseSchema.parse(raw);
    if (parsed.ok && parsed.snapshot) {
      const integrity = validateListRowsPreviewSnapshot(parsed.status, parsed.snapshot, {
        scopeSessionId,
        candidateIds: confirmedCandidateIds,
        fields: template.fields.map((f) => ({
          id: f.id,
          name: f.name,
          extractionType: f.extractionType,
          dataType: f.dataType,
          ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
        })),
      });
      if (!integrity.ok) {
        return ExtractListRowsResponseSchema.parse({
          ok: false,
          status: 'error',
          message: integrity.reason,
        });
      }
      if (
        !parsed.snapshot.template ||
        parsed.snapshot.template.templateId !== template.id ||
        parsed.snapshot.template.templateRevision !== template.revision ||
        parsed.snapshot.template.templateName !== template.name
      ) {
        return ExtractListRowsResponseSchema.parse({
          ok: false,
          status: 'error',
          message: 'template-provenance-mismatch',
        });
      }
    }
    return parsed;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return ExtractListRowsResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      message: msg,
    });
  }
}

async function runExtractListRowsOnTab(
  scopeSessionId: string,
  confirmedCandidateIds: string[],
  fields: ListFieldRuleRequest[],
  context: PageContextToken,
): Promise<ExtractListRowsResponse> {
  if (hasDuplicateIds(confirmedCandidateIds)) {
    return ExtractListRowsResponseSchema.parse({
      ok: false,
      status: 'error',
      message: 'duplicate-candidate-id',
    });
  }
  if (hasDuplicateIds(fields.map((f) => f.id))) {
    return ExtractListRowsResponseSchema.parse({
      ok: false,
      status: 'error',
      message: 'duplicate-field-id',
    });
  }
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ExtractListRowsResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-changed' });
  }
  if (!tab.active) {
    return ExtractListRowsResponseSchema.parse({ ok: false, status: 'stale-context', message: 'tab-not-active' });
  }
  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return ExtractListRowsResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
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
    return ExtractListRowsResponseSchema.parse({ ok: false, status: 'stale-context', message: urlCheck.reason });
  }

  // Strip optional `undefined` properties before passing args to chrome.scripting.executeScript.
  const serializableFields = fields.map((f) => ({
    id: f.id,
    name: f.name,
    selector: f.selector,
    strategy: f.strategy,
    extractionType: f.extractionType,
    dataType: f.dataType,
    numberLocale: f.numberLocale ?? null,
    warnings: f.warnings ?? [],
    positionalChecks: f.positionalChecks ?? [],
  }));

  try {
    const target = buildInjectionTarget(context);
    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (
        scopeId: string,
        candidateIds: string[],
        items: typeof serializableFields,
        expectedUrl: string,
      ) => {
        if (window.location.href !== expectedUrl) {
          return { ok: false, status: 'stale-context', message: 'url-changed' };
        }
        const listApi = (globalThis as Record<string, unknown>).__DATAHARBOR_LIST__ as
          | {
              extractRows: (
                id: string,
                ids: string[],
                rules: Array<{
                  id: string;
                  name: string;
                  selector: string;
                  strategy: ListFieldRuleRequest['strategy'];
                  extractionType: ListFieldRuleRequest['extractionType'];
                  dataType: ListFieldRuleRequest['dataType'];
                  numberLocale?: 'en' | 'tr';
                  warnings?: string[];
                  positionalChecks?: Array<{ parentSelector: string; childTagPattern: string }>;
                }>,
                url: string,
                title: string,
              ) => Record<string, unknown>;
            }
          | undefined;
        if (!listApi) {
          return { ok: false, status: 'not-confirmed', message: 'list-controller-missing' };
        }
        const normalizedRules = items.map((item) => ({
          id: item.id,
          name: item.name,
          selector: item.selector,
          strategy: item.strategy,
          extractionType: item.extractionType,
          dataType: item.dataType,
          ...(item.numberLocale ? { numberLocale: item.numberLocale } : {}),
          warnings: item.warnings,
          positionalChecks: item.positionalChecks,
        }));
        const res = listApi.extractRows(scopeId, candidateIds, normalizedRules, window.location.href, document.title || '');
        if (res.ok !== true) {
          return res;
        }
        return {
          ok: true,
          status: res.status === 'partial-limit' ? 'partial-limit' : 'extracted',
          snapshot: res,
        };
      },
      args: [scopeSessionId, confirmedCandidateIds, serializableFields, context.pageUrl],
    });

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
      return ExtractListRowsResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: !postTab || !postTab.active ? 'tab-changed' : postCheck.matches ? 'tab-changed' : postCheck.reason,
      });
    }

    const raw = dispatch?.result;
    if (!raw || typeof raw !== 'object') {
      return ExtractListRowsResponseSchema.parse({ ok: false, status: 'error', message: 'empty-result' });
    }
    const parsed = ExtractListRowsResponseSchema.parse(raw);
    if (parsed.ok && parsed.snapshot) {
      const integrity = validateListRowsPreviewSnapshot(parsed.status, parsed.snapshot, {
        scopeSessionId,
        candidateIds: confirmedCandidateIds,
        fields,
      });
      if (!integrity.ok) {
        return ExtractListRowsResponseSchema.parse({
          ok: false,
          status: 'error',
          message: integrity.reason,
        });
      }
    }
    return parsed;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return ExtractListRowsResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      message: msg,
    });
  }
}

export default defineBackground(() => {
  // Best-effort transient trackers; activeSelectionSession and activeListScopeSession are
  // mirrored to chrome.storage.session so lease/disconnect cleanup survives SW restarts.
  let activeProbeToken: PageContextToken | null = null;
  let activeSelectionSession: ActiveSelectionSession | null = null;
  let activeListScopeSession: ActiveSelectionSession | null = null;
  let selectionSequence = 0;
  let listScopeSequence = 0;

  const clearSelectionIfMatching = async (requestId: string): Promise<void> => {
    const current = activeSelectionSession ?? (await loadActiveSelectionSession());
    if (current && current.token.requestId === requestId) {
      activeSelectionSession = null;
      await saveActiveSelectionSession(null);
    }
  };

  const clearListScopeIfMatching = async (requestId: string): Promise<void> => {
    const current = activeListScopeSession ?? (await loadActiveListScopeSession());
    if (current && current.token.requestId === requestId) {
      activeListScopeSession = null;
      await saveActiveListScopeSession(null);
    }
  };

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

    // If a prior panel closed abruptly across a service worker restart, clean up any stale overlay.
    void (async () => {
      const orphaned = activeSelectionSession ?? (await loadActiveSelectionSession());
      if (orphaned) {
        await clearSelectionIfMatching(orphaned.token.requestId);
        await runPickerOnTab('unmount', orphaned.token).catch(() => {
          // Tab or document may already be gone.
        });
      }
      const orphanedList = activeListScopeSession ?? (await loadActiveListScopeSession());
      if (orphanedList) {
        await clearListScopeIfMatching(orphanedList.token.requestId);
        await runListScopeActionOnTab({ kind: 'clear' }, orphanedList.token).catch(() => {
          // Tab or document may already be gone.
        });
      }
    })();

    port.onDisconnect.addListener(() => {
      const probeToken = activeProbeToken;
      activeProbeToken = null;
      if (probeToken) {
        void runProbeOnTab({ action: 'unmount', context: probeToken }).catch(() => {
          // Tab or document may already be gone.
        });
      }
      selectionSequence += 1;
      listScopeSequence += 1;
      const inMemorySession = activeSelectionSession;
      activeSelectionSession = null;
      const inMemoryListSession = activeListScopeSession;
      activeListScopeSession = null;
      void (async () => {
        const session = inMemorySession ?? (await loadActiveSelectionSession());
        if (session) {
          await clearSelectionIfMatching(session.token.requestId);
          await runPickerOnTab('unmount', session.token).catch(() => {
            // Tab or document may already be gone.
          });
        }
        const listSession = inMemoryListSession ?? (await loadActiveListScopeSession());
        if (listSession) {
          await clearListScopeIfMatching(listSession.token.requestId);
          await runListScopeActionOnTab({ kind: 'clear' }, listSession.token).catch(() => {
            // Tab or document may already be gone.
          });
        }
      })();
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

    if (request.type === 'CHECK_SELECTION_LEASE' || request.type === 'CHECK_LIST_LEASE') {
      const isListLease = request.type === 'CHECK_LIST_LEASE';
      const isMatchingContentSender =
        sender.id === chrome.runtime.id && sender.tab?.id === request.context.tabId;
      if (!isMatchingContentSender) {
        sendResponse({ active: false, reason: 'panel-closed' });
        return false;
      }

      void (async () => {
        const storedSession = isListLease
          ? (activeListScopeSession ?? (await loadActiveListScopeSession()))
          : (activeSelectionSession ?? (await loadActiveSelectionSession()));
        const clearMatching = isListLease ? clearListScopeIfMatching : clearSelectionIfMatching;
        if (!storedSession) {
          sendResponse({ active: false, reason: 'panel-closed' });
          return;
        }
        const match = checkContextMatch(storedSession.token, {
          tabId: sender.tab!.id!,
          frameId: sender.frameId ?? 0,
          documentId: (sender as { documentId?: string }).documentId,
          pageUrl: request.context.pageUrl,
          requestId: request.context.requestId,
          sessionGen: request.context.sessionGen,
        });
        if (!match.matches) {
          sendResponse({ active: false, reason: 'lease-expired' });
          return;
        }

        // Check the owning Side Panel by documentId (Chrome reports tabId/windowId as -1 on global panels).
        // Fail closed if getContexts fails or the owning panel document is gone.
        if (typeof chrome.runtime.getContexts === 'function') {
          try {
            const filter: chrome.runtime.ContextFilter = storedSession.panelDocumentId
              ? { contextTypes: ['SIDE_PANEL'], documentIds: [storedSession.panelDocumentId] }
              : { contextTypes: ['SIDE_PANEL'] };
            const sidePanels = await chrome.runtime.getContexts(filter);
            if (sidePanels.length === 0) {
              await clearMatching(storedSession.token.requestId);
              sendResponse({ active: false, reason: 'panel-closed' });
              return;
            }
          } catch {
            await clearMatching(storedSession.token.requestId);
            sendResponse({ active: false, reason: 'panel-closed' });
            return;
          }
        }

        sendResponse({ active: true });
      })();
      return true;
    }

    if (request.type === 'LIST_OVERLAY_CANCELLED') {
      void (async () => {
        const storedSession = activeListScopeSession ?? (await loadActiveListScopeSession());
        const isMatchingSender =
          sender.id === chrome.runtime.id &&
          sender.tab?.id === request.context.tabId &&
          storedSession !== null &&
          checkContextMatch(storedSession.token, {
            tabId: sender.tab.id,
            frameId: sender.frameId ?? 0,
            documentId: (sender as { documentId?: string }).documentId,
            pageUrl: request.context.pageUrl,
            requestId: request.context.requestId,
            sessionGen: request.context.sessionGen,
          }).matches;
        if (isMatchingSender) {
          await clearListScopeIfMatching(storedSession.token.requestId);
        }
      })();
      return false;
    }

    if (request.type === 'ELEMENT_SELECTED' || request.type === 'SELECTION_CANCELLED') {
      // Only accept picker events from the exact extension content script and active selection session.
      void (async () => {
        const storedSession = activeSelectionSession ?? (await loadActiveSelectionSession());
        const isMatchingSender =
          sender.id === chrome.runtime.id &&
          sender.tab?.id === request.context.tabId &&
          storedSession !== null &&
          checkContextMatch(storedSession.token, {
            tabId: sender.tab.id,
            frameId: sender.frameId ?? 0,
            documentId: (sender as { documentId?: string }).documentId,
            pageUrl: request.context.pageUrl,
            requestId: request.context.requestId,
            sessionGen: request.context.sessionGen,
          }).matches;
        if (isMatchingSender) {
          await clearSelectionIfMatching(storedSession.token.requestId);
        }
      })();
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

    if (request.type === 'SAVE_FIELDS_RECORD') {
      saveFieldsRecord(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              operationId: request.payload.operationId,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'SAVE_LIST_BATCH') {
      saveListBatch(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              operationId: request.payload.operationId,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'CHECK_SAVE_DUPLICATES') {
      checkSaveDuplicates(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            CheckSaveDuplicatesResponseSchema.parse({
              ok: false,
              status: 'storage-error',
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

    if (request.type === 'START_SELECTION') {
      const seq = selectionSequence + 1;
      selectionSequence = seq;
      const panelDocumentId = (sender as { documentId?: string }).documentId ?? null;
      const startNext = async (): Promise<SelectionActionResponse> => {
        const previous = activeSelectionSession ?? (await loadActiveSelectionSession());
        if (previous) {
          await runPickerOnTab('unmount', previous.token).catch(() => undefined);
          await clearSelectionIfMatching(previous.token.requestId);
        }
        // If a newer START_SELECTION or CANCEL_SELECTION superseded this call, abort before mounting.
        if (seq !== selectionSequence) {
          return SelectionActionResponseSchema.parse({
            ok: false,
            status: 'stale-context',
            message: 'superseded',
          });
        }
        const res = await runPickerOnTab('mount', request.context, request.messages);
        if (res.ok && res.status === 'active') {
          if (seq !== selectionSequence) {
            await runPickerOnTab('unmount', request.context).catch(() => undefined);
            return SelectionActionResponseSchema.parse({
              ok: false,
              status: 'stale-context',
              message: 'superseded',
            });
          }
          const session: ActiveSelectionSession = { token: request.context, panelDocumentId };
          activeSelectionSession = session;
          await saveActiveSelectionSession(session);
        }
        return res;
      };
      startNext()
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SelectionActionResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'CANCEL_SELECTION') {
      selectionSequence += 1;
      runPickerOnTab('unmount', request.context)
        .then(async (response) => {
          if (response.ok) {
            await clearSelectionIfMatching(request.context.requestId);
          }
          sendResponse(response);
        })
        .catch((error) =>
          sendResponse(
            SelectionActionResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'VALIDATE_SELECTOR') {
      validateSelectorOnTab(request.selector, request.selectionRefId, request.context)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SelectorValidationResponseSchema.parse({
              ok: false,
              status: 'error',
              selector: request.selector,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'EXTRACT_FIELDS') {
      runFieldExtractionOnTab(request.fields, request.context, { requireElementIdentity: true })
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ExtractFieldsResponseSchema.parse({
              ok: false,
              status: 'error',
              context: request.context,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'SAVE_TEMPLATE') {
      saveTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'SAVE_LIST_TEMPLATE') {
      saveListTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'BUILD_LIST_CONTAINER_RULE') {
      void (async () => {
        const stored = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (stored && stored.token.requestId === request.context.requestId && stored.purpose === 'template') {
          sendResponse({ ok: false, status: 'template-scope-mismatch', message: 'expected-manual-or-repair-scope' });
          return;
        }
        const res = await runBuildListContainerRuleOnTab(request.scopeSessionId, request.context);
        sendResponse(res);
      })().catch((error) =>
        sendResponse({
          ok: false,
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      return true;
    }

    if (request.type === 'DETECT_LIST_WITH_TEMPLATE') {
      const seq = listScopeSequence + 1;
      listScopeSequence = seq;
      const panelDocumentId = (sender as { documentId?: string }).documentId ?? null;
      const runDetectTpl = async (): Promise<ListScopeResponse> => {
        const previous = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (previous) {
          await runListScopeActionOnTab({ kind: 'clear' }, previous.token).catch(() => undefined);
          await clearListScopeIfMatching(previous.token.requestId);
        }
        if (seq !== listScopeSequence) {
          return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
        }
        const res = await runDetectListWithTemplateOnTab(
          request.templateId,
          request.templateRevision,
          request.context,
          request.messages ?? null,
        );
        if (res.ok && res.status === 'detected') {
          if (seq !== listScopeSequence) {
            await runListScopeActionOnTab({ kind: 'clear' }, request.context).catch(() => undefined);
            return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
          }
          const session: ActiveSelectionSession = {
            token: request.context,
            panelDocumentId,
            purpose: 'template',
          };
          activeListScopeSession = session;
          await saveActiveListScopeSession(session);
        }
        return res;
      };
      runDetectTpl()
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'EXTRACT_LIST_WITH_TEMPLATE') {
      void (async () => {
        const stored = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (stored && stored.token.requestId === request.context.requestId && stored.purpose !== 'template') {
          sendResponse(
            ExtractListRowsResponseSchema.parse({
              ok: false,
              status: 'template-scope-mismatch',
              message: 'expected-template-scope',
            }),
          );
          return;
        }
        const res = await runExtractListWithTemplateOnTab(
          request.templateId,
          request.templateRevision,
          request.scopeSessionId,
          request.confirmedCandidateIds,
          request.context,
        );
        sendResponse(res);
      })().catch((error) =>
        sendResponse(
          ExtractListRowsResponseSchema.parse({
            ok: false,
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
      return true;
    }

    if (request.type === 'LIST_TEMPLATES') {
      listTemplates()
        .then((templates) =>
          sendResponse(ListTemplatesResponseSchema.parse({ ok: true, templates })),
        )
        .catch((error) =>
          sendResponse(
            ListTemplatesResponseSchema.parse({
              ok: false,
              templates: [],
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'UPDATE_TEMPLATE') {
      updateTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            UpdateTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'UPDATE_LIST_TEMPLATE') {
      updateListTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            UpdateTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'DETECT_LIST_FOR_REPAIR') {
      const seq = listScopeSequence + 1;
      listScopeSequence = seq;
      const panelDocumentId = (sender as { documentId?: string }).documentId ?? null;
      const runRepairDetect = async (): Promise<ListScopeResponse> => {
        const previous = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (previous) {
          await runListScopeActionOnTab({ kind: 'clear' }, previous.token).catch(() => undefined);
          await clearListScopeIfMatching(previous.token.requestId);
        }
        if (seq !== listScopeSequence) {
          return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
        }
        const res = await runDetectListForRepairOnTab(
          request.rule,
          request.context,
          request.messages ?? null,
        );
        if (res.ok && res.status === 'detected') {
          if (seq !== listScopeSequence) {
            await runListScopeActionOnTab({ kind: 'clear' }, request.context).catch(() => undefined);
            return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
          }
          const session: ActiveSelectionSession = {
            token: request.context,
            panelDocumentId,
            purpose: 'repair',
          };
          activeListScopeSession = session;
          await saveActiveListScopeSession(session);
        }
        return res;
      };
      runRepairDetect()
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'REVALIDATE_LIST_TEMPLATE_FIELDS') {
      void (async () => {
        const stored = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (stored && stored.token.requestId === request.context.requestId && stored.purpose !== 'repair') {
          sendResponse(
            RevalidateListTemplateFieldsResponseSchema.parse({
              ok: false,
              status: 'repair-scope-mismatch',
              message: 'expected-repair-scope',
            }),
          );
          return;
        }
        const res = await runRevalidateListTemplateFieldsOnTab(
          request.scopeSessionId,
          request.fields,
          request.context,
        );
        sendResponse(res);
      })().catch((error) =>
        sendResponse(
          RevalidateListTemplateFieldsResponseSchema.parse({
            ok: false,
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
      return true;
    }

    if (request.type === 'DUPLICATE_TEMPLATE') {
      duplicateTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            DuplicateTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'DELETE_TEMPLATE') {
      deleteTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            DeleteTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              id: request.payload.id,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'EXTRACT_WITH_TEMPLATE') {
      runTemplateExtractionOnTab(
        request.templateId,
        request.templateRevision,
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ExtractFieldsResponseSchema.parse({
              ok: false,
              status: 'error',
              context: request.context,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'RELEASE_SELECTION_REF') {
      releaseSelectionRefOnTab(request.selectionRefId, request.context)
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (request.type === 'DETECT_LIST_SCOPE') {
      const seq = listScopeSequence + 1;
      listScopeSequence = seq;
      const panelDocumentId = (sender as { documentId?: string }).documentId ?? null;
      const runDetect = async (): Promise<ListScopeResponse> => {
        const previous = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (previous) {
          await runListScopeActionOnTab({ kind: 'clear' }, previous.token).catch(() => undefined);
          await clearListScopeIfMatching(previous.token.requestId);
        }
        if (seq !== listScopeSequence) {
          return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
        }
        const detectPurpose = request.purpose ?? 'manual';
        const res = await runListScopeActionOnTab(
          {
            kind: 'detect',
            selectionRefId: request.selectionRefId,
            messages: request.messages ?? null,
            purpose: detectPurpose,
          },
          request.context,
        );
        if (res.ok && res.status === 'detected') {
          if (seq !== listScopeSequence) {
            await runListScopeActionOnTab({ kind: 'clear' }, request.context).catch(() => undefined);
            return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
          }
          const session: ActiveSelectionSession = {
            token: request.context,
            panelDocumentId,
            purpose: detectPurpose,
          };
          activeListScopeSession = session;
          await saveActiveListScopeSession(session);
        }
        return res;
      };
      runDetect()
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'STEP_LIST_SCOPE') {
      runListScopeActionOnTab(
        {
          kind: 'step',
          direction: request.direction,
          scopeSessionId: request.scopeSessionId,
          messages: request.messages ?? null,
        },
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'UPDATE_LIST_OVERLAY') {
      runListScopeActionOnTab(
        {
          kind: 'update',
          scopeSessionId: request.scopeSessionId,
          excludedIds: request.excludedIds,
          includedAmbiguousIds: request.includedAmbiguousIds,
        },
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'REVALIDATE_LIST_SCOPE') {
      runListScopeActionOnTab(
        {
          kind: 'revalidate',
          scopeSessionId: request.scopeSessionId,
          includedIds: request.includedIds,
          confirmAndClearOverlay: Boolean(request.confirmAndClearOverlay),
        },
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'CLEAR_LIST_OVERLAY') {
      listScopeSequence += 1;
      runListScopeActionOnTab({ kind: 'clear' }, request.context)
        .then(async (res) => {
          if (res.ok) {
            await clearListScopeIfMatching(request.context.requestId);
          }
          sendResponse(res);
        })
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'RESOLVE_LIST_FIELD') {
      runResolveListFieldOnTab(
        request.selectionRefId,
        request.scopeSessionId,
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ResolveListFieldResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'EXTRACT_LIST_ROWS') {
      void (async () => {
        const stored = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (stored && stored.token.requestId === request.context.requestId && stored.purpose !== 'manual') {
          sendResponse(
            ExtractListRowsResponseSchema.parse({
              ok: false,
              status: 'template-scope-mismatch',
              message: 'expected-manual-scope',
            }),
          );
          return;
        }
        const res = await runExtractListRowsOnTab(
          request.scopeSessionId,
          request.confirmedCandidateIds,
          request.fields,
          request.context,
        );
        sendResponse(res);
      })().catch((error) =>
          sendResponse(
            ExtractListRowsResponseSchema.parse({
              ok: false,
              status: 'error',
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
