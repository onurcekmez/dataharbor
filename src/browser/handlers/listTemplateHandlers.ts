import {
  checkContextMatch,
  type PageContextToken,
} from '../../core/contracts/messages';
import {
  ExtractListRowsResponseSchema,
  ListScopeResponseSchema,
  RevalidateListTemplateFieldsResponseSchema,
  hasDuplicateIds,
  validateListRowsPreviewSnapshot,
  type ExtractListRowsResponse,
  type ListFieldRuleRequest,
  type ListOverlayMessages,
  type ListScopeResponse,
  type RevalidateListTemplateFieldsResponse,
} from '../../core/contracts/list';
import { getTemplateById } from '../../storage/repository';
import {
  matchesSiteRule,
  type ListContainerRule,
} from '../../core/contracts/templates';
import { classifyTabUrl } from '../permissions';
import {
  toSerializableContext,
  buildInjectionTarget,
  verifyLiveDocumentContext,
} from './injection';

export async function runBuildListContainerRuleOnTab(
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
    const injectionDoc = (
      dispatch as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined
    )?.documentId;
    if (context.documentId && injectionDoc && injectionDoc !== context.documentId) {
      return { ok: false, status: 'stale-context', message: 'document-changed' };
    }
    const postCheck = await verifyLiveDocumentContext(context);
    if (!postCheck.matches) {
      return { ok: false, status: 'stale-context', message: postCheck.reason };
    }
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

export async function runDetectListForRepairOnTab(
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
    const injectionDoc = (
      dispatch as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined
    )?.documentId;
    const clearCreatedScope = async () => {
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

export async function runRevalidateListTemplateFieldsOnTab(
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
    const injectionDoc = (
      dispatch as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined
    )?.documentId;
    if (context.documentId && injectionDoc && injectionDoc !== context.documentId) {
      return RevalidateListTemplateFieldsResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: 'document-changed',
      });
    }
    const postCheck = await verifyLiveDocumentContext(context);
    if (!postCheck.matches) {
      return RevalidateListTemplateFieldsResponseSchema.parse({
        ok: false,
        status: 'stale-context',
        message: postCheck.reason,
      });
    }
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

export async function runDetectListWithTemplateOnTab(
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
    const injectionDoc = (
      dispatch as (chrome.scripting.InjectionResult<unknown> & { documentId?: string }) | undefined
    )?.documentId;
    const clearCreatedScope = async () => {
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

export async function runExtractListWithTemplateOnTab(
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

