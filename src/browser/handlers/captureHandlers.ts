import {
  CaptureTextResponseSchema,
  checkContextMatch,
  type CaptureMode,
  type CaptureTextResponse,
  type PageContextToken,
} from '../../core/contracts/messages';
import { classifyTabUrl } from '../permissions';
import {
  toSerializableContext,
  buildInjectionTarget,
} from './injection';

export async function runTextCaptureOnTab(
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

