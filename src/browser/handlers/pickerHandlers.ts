import {
  checkContextMatch,
  type PageContextToken,
} from '../../core/contracts/messages';
import {
  ResolveAdvancedSelectorResponseSchema,
  SelectionActionResponseSchema,
  SelectorValidationResponseSchema,
  extractLeakedSelectionRefId,
  validateResolveAdvancedSelectorResponse,
  type PickerMessages,
  type ResolveAdvancedSelectorResponse,
  type SelectionActionResponse,
  type SelectorValidationResponse,
} from '../../core/contracts/selection';
import {
  MAX_SELECTOR_LENGTH,
  isValidPersistedSelector,
} from '../../core/extraction/selectorEngine';
import { classifyTabUrl } from '../permissions';
import {
  toSerializableContext,
  buildInjectionTarget,
} from './injection';

export async function runPickerOnTab(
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


export async function releaseSelectionRefOnTab(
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

export async function validateSelectorOnTab(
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

export async function runResolveAdvancedSelectorOnTab(
  selector: string,
  context: PageContextToken,
  bindRef = true,
): Promise<ResolveAdvancedSelectorResponse> {
  const trimmed = selector.trim();
  const safeSelector = trimmed.slice(0, MAX_SELECTOR_LENGTH);

  if (!trimmed) {
    return ResolveAdvancedSelectorResponseSchema.parse({
      ok: false,
      status: 'invalid',
      selector: '',
      matchCount: 0,
      warnings: ['empty-selector'],
    });
  }

  // Validate strictly against the persisted selector rules before injecting anything.
  if (!isValidPersistedSelector(trimmed)) {
    return ResolveAdvancedSelectorResponseSchema.parse({
      ok: false,
      status: 'invalid',
      selector: safeSelector,
      matchCount: 0,
      warnings: ['invalid-selector'],
    });
  }

  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(context.tabId);
  } catch {
    return ResolveAdvancedSelectorResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      selector: safeSelector,
      message: 'tab-changed',
    });
  }

  if (!tab.active) {
    return ResolveAdvancedSelectorResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      selector: safeSelector,
      message: 'tab-not-active',
    });
  }

  const check = classifyTabUrl(tab.url);
  if (!check.supported) {
    return ResolveAdvancedSelectorResponseSchema.parse({
      ok: false,
      status: check.reason === 'permission-missing' ? 'permission-denied' : 'unsupported-page',
      selector: safeSelector,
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
    return ResolveAdvancedSelectorResponseSchema.parse({
      ok: false,
      status: 'stale-context',
      selector: safeSelector,
      message: urlCheck.reason,
    });
  }

  try {
    const target = buildInjectionTarget(context);

    // Idempotent injection allows resolving selectors on a fresh page without prior picker use.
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
      return ResolveAdvancedSelectorResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        selector: safeSelector,
        message: docCheck.reason,
      });
    }

    const [dispatch] = await chrome.scripting.executeScript({
      target,
      func: (sel: string, expectedUrl: string, shouldBindRef: boolean) => {
        if (window.location.href !== expectedUrl) {
          return {
            ok: false,
            status: 'stale-context' as const,
            selector: sel,
            message: 'url-changed',
          };
        }
        const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as
          | {
              resolveSelector?: (
                s: string,
                opts?: { bindRef?: boolean },
              ) => {
                ok: boolean;
                status: 'unique' | 'ambiguous' | 'missing' | 'invalid' | 'excluded';
                selector: string;
                matchCount: number;
                preview?: {
                  selectionRefId?: string;
                  selector: string;
                  strategy: 'id' | 'attribute' | 'class' | 'parent-relative' | 'nth-of-type';
                  status: 'unique' | 'ambiguous' | 'missing' | 'invalid';
                  matchCount: number;
                  matchesTarget: boolean;
                  tagName: string;
                  textPreview: string;
                  linkUrl: string | null;
                  imageUrl: string | null;
                  warnings: string[];
                };
                warnings: string[];
              };
              releaseRef?: (id: string) => void;
            }
          | undefined;
        if (!api?.resolveSelector) {
          return {
            ok: false,
            status: 'error' as const,
            selector: sel,
            message: 'picker-not-ready',
          };
        }
        const resolved = api.resolveSelector(sel, { bindRef: shouldBindRef });
        if (!shouldBindRef && resolved.preview?.selectionRefId) {
          api.releaseRef?.(resolved.preview.selectionRefId);
          return {
            ...resolved,
            preview: {
              ...resolved.preview,
              selectionRefId: undefined,
            },
          };
        }
        return resolved;
      },
      args: [trimmed, context.pageUrl, Boolean(bindRef)],
    });

    const injectionDoc = (
      dispatch as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined
    )?.documentId;
    const rawResult = dispatch?.result;
    const createdRefId = extractLeakedSelectionRefId(rawResult);

    const releaseCreatedRef = async (refIdToRelease: string | undefined = createdRefId) => {
      if (!refIdToRelease) {
        return;
      }
      await chrome.scripting
        .executeScript({
          target,
          func: (refId: string, expectedUrl: string) => {
            if (window.location.href !== expectedUrl) {
              return;
            }
            const api = (globalThis as Record<string, unknown>).__DATAHARBOR_PICKER__ as
              | { releaseRef?: (id: string) => void }
              | undefined;
            api?.releaseRef?.(refId);
          },
          args: [refIdToRelease, context.pageUrl],
        })
        .catch(() => {
          // Document may already be closed.
        });
    };

    if (context.documentId && injectionDoc && injectionDoc !== context.documentId) {
      await releaseCreatedRef();
      return ResolveAdvancedSelectorResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        selector: safeSelector,
        message: 'document-changed',
      });
    }

    if (!rawResult) {
      return ResolveAdvancedSelectorResponseSchema.parse({
        ok: false,
        status: 'error',
        selector: safeSelector,
        message: 'empty-resolve-result',
      });
    }

    const postTab = await chrome.tabs.get(context.tabId).catch(() => null);
    if (!postTab || !postTab.active) {
      await releaseCreatedRef();
      return ResolveAdvancedSelectorResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        selector: safeSelector,
        message: 'tab-changed',
      });
    }

    // Probe the live frame without pinning documentIds so same-URL document replacements are caught.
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
    const postCheck = checkContextMatch(context, {
      tabId: postTab.id ?? -1,
      frameId: postProbe?.frameId ?? context.frameId,
      documentId: postProbeDoc,
      pageUrl: postProbeHref ?? postTab.url ?? '',
    });
    if (!postProbe || !postProbeHref || !postCheck.matches) {
      await releaseCreatedRef();
      return ResolveAdvancedSelectorResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        selector: safeSelector,
        message: !postProbe || !postProbeHref ? 'document-changed' : postCheck.matches ? 'tab-changed' : postCheck.reason,
      });
    }

    const validated = validateResolveAdvancedSelectorResponse(rawResult, {
      selector: trimmed,
      bindRef: Boolean(bindRef),
    });
    if (!validated.ok) {
      await releaseCreatedRef(validated.leakedRefId ?? createdRefId);
      return ResolveAdvancedSelectorResponseSchema.parse({
        ok: false,
        status: 'error',
        selector: safeSelector,
        message: validated.reason,
      });
    }

    return validated.data;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isPermission =
      msg.includes('Cannot access contents') ||
      msg.includes('Extensions manifest must request permission') ||
      msg.includes('Missing host permission');
    return ResolveAdvancedSelectorResponseSchema.parse({
      ok: false,
      status: isPermission ? 'permission-denied' : 'error',
      selector: safeSelector,
      message: msg,
    });
  }
}

