import {
  ExtractFieldsResponseSchema,
  checkContextMatch,
  type ExtractFieldsResponse,
  type PageContextToken,
} from '../../core/contracts/messages';
import { type FieldExtractionRequestItem } from '../../core/contracts/fields';
import { getTemplateById } from '../../storage/repository';
import {
  matchesSiteRule,
  type TemplateProvenance,
} from '../../core/contracts/templates';
import { isSuspiciousSelector } from '../../core/extraction/selectorEngine';
import { classifyTabUrl } from '../permissions';
import { buildInjectionTarget } from './injection';

export async function runFieldExtractionOnTab(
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

export async function runTemplateExtractionOnTab(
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

