import {
  checkContextMatch,
  type PageContextToken,
} from '../../core/contracts/messages';
import {
  ExtractListRowsResponseSchema,
  ListScopeResponseSchema,
  ResolveListFieldResponseSchema,
  hasDuplicateIds,
  validateListRowsPreviewSnapshot,
  type ExtractListRowsResponse,
  type ListFieldRuleRequest,
  type ListOverlayMessages,
  type ListScopeResponse,
  type ResolveListFieldResponse,
} from '../../core/contracts/list';
import { classifyTabUrl } from '../permissions';
import {
  toSerializableContext,
  buildInjectionTarget,
  verifyLiveDocumentContext,
} from './injection';

export async function runListScopeActionOnTab(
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

    if (action.kind !== 'clear') {
      const injectionDoc = (
        dispatch as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined
      )?.documentId;
      const clearCreatedScope = async () => {
        if (action.kind !== 'detect') {
          return;
        }
        await chrome.scripting
          .executeScript({
            target,
            func: (ctx: ReturnType<typeof toSerializableContext>) => {
              if (window.location.href !== ctx.pageUrl) {
                return;
              }
              const listApi = (globalThis as Record<string, unknown>).__DATAHARBOR_LIST__ as
                | { clear?: (expected?: { requestId?: string; sessionGen?: number; documentId?: string }) => unknown }
                | undefined;
              listApi?.clear?.({
                requestId: ctx.requestId,
                sessionGen: ctx.sessionGen,
                documentId: ctx.documentId ?? undefined,
              });
            },
            args: [toSerializableContext(context)],
          })
          .catch(() => {
            // Original document may already be closed.
          });
      };

      if (context.documentId && injectionDoc && injectionDoc !== context.documentId) {
        await clearCreatedScope();
        return ListScopeResponseSchema.parse({
          ok: false,
          status: 'stale-context',
          message: 'document-changed',
        });
      }
      const postCheck = await verifyLiveDocumentContext(context);
      if (!postCheck.matches) {
        await clearCreatedScope();
        return ListScopeResponseSchema.parse({
          ok: false,
          status: 'stale-context',
          message: postCheck.reason,
        });
      }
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

export async function runResolveListFieldOnTab(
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
    const postCheck = await verifyLiveDocumentContext(context);
    if (!postCheck.matches) {
      return ResolveListFieldResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: postCheck.reason,
      });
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


export async function runExtractListRowsOnTab(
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
    positionalChecks: (f.positionalChecks ?? []).map((c) => ({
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
                  positionalChecks?: Array<{
                    parentSelector: string;
                    childTagPattern: string;
                    parentChildIndices?: number[];
                  }>;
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
          positionalChecks: item.positionalChecks.map((c) => ({
            parentSelector: c.parentSelector,
            childTagPattern: c.childTagPattern,
            ...(c.parentChildIndices ? { parentChildIndices: c.parentChildIndices } : {}),
          })),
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

    const injectionDoc = (
      dispatch as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined
    )?.documentId;
    if (context.documentId && injectionDoc && injectionDoc !== context.documentId) {
      return ExtractListRowsResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: 'document-changed',
      });
    }

    const postCheck = await verifyLiveDocumentContext(context);
    if (!postCheck.matches) {
      return ExtractListRowsResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: postCheck.reason,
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

