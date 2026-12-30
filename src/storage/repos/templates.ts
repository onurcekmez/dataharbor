import {
  DeleteTemplateInputSchema,
  DeleteTemplateResponseSchema,
  DuplicateTemplateInputSchema,
  DuplicateTemplateResponseSchema,
  MAX_TEMPLATE_NAME_CHARS,
  SaveListTemplateInputSchema,
  SaveTemplateInputSchema,
  SaveTemplateResponseSchema,
  TEMPLATE_SCHEMA_VERSION,
  UpdateListTemplateInputSchema,
  UpdateTemplateInputSchema,
  UpdateTemplateResponseSchema,
  buildTemplateNormalizedKey,
  hasListTemplateContentChanged,
  hasTemplateContentChanged,
  normalizePathPrefix,
  normalizeTemplateFieldName,
  normalizeTemplateName,
  type DeleteTemplateResponse,
  type DuplicateTemplateResponse,
  type FieldsTemplate,
  type ListTemplate,
  type ListTemplateFieldDefinition,
  type SaveTemplateResponse,
  type SiteRule,
  type Template,
  type TemplateFieldDefinition,
  type UpdateTemplateResponse,
} from '../../core/contracts/templates';
import {
  type DataHarborDB,
  getSharedDb,
} from '../db';
import {
  ExportTemplatesInputSchema,
  ExportTemplatesResponseSchema,
  ImportTemplatesInputSchema,
  ImportTemplatesResponseSchema,
  serializeTemplateExportBundle,
  validateTemplateImportJson,
  type ExportTemplatesResponse,
  type ImportTemplatesResponse,
  type TemplateImportConflict,
  type TemplateImportDecision,
} from '../../core/contracts/templateTransfer';
import { generateId } from './shared';

export async function saveTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<SaveTemplateResponse> {
  const parsed = SaveTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return SaveTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  const normalizedKey = buildTemplateNormalizedKey(input.siteRule, input.name);

  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.where('normalizedKey').equals(normalizedKey).first();
      if (existing) {
        return SaveTemplateResponseSchema.parse({
          ok: false,
          status: 'name-conflict',
          existingTemplateId: existing.id,
          message: 'template-name-exists',
        });
      }

      const now = new Date().toISOString();
      const template: Template = {
        id: generateId('tpl'),
        schemaVersion: TEMPLATE_SCHEMA_VERSION,
        revision: 1,
        name: input.name,
        normalizedKey,
        mode: 'fields',
        siteRule: input.siteRule,
        fields: input.fields.map((f) => ({
          id: f.id,
          name: normalizeTemplateFieldName(f.name),
          selector: f.selector.trim(),
          selectorStrategy: f.selectorStrategy,
          extractionType: f.extractionType,
          dataType: f.dataType,
          ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
          warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
        })),
        createdAt: now,
        updatedAt: now,
      };

      await db.templates.add(template);
      return SaveTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return SaveTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return SaveTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function saveListTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<SaveTemplateResponse> {
  const parsed = SaveListTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return SaveTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  const normalizedKey = buildTemplateNormalizedKey(input.siteRule, input.name, 'list');

  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.where('normalizedKey').equals(normalizedKey).first();
      if (existing) {
        return SaveTemplateResponseSchema.parse({
          ok: false,
          status: 'name-conflict',
          existingTemplateId: existing.id,
          message: 'template-name-exists',
        });
      }

      const now = new Date().toISOString();
      const template: ListTemplate = {
        id: generateId('ltpl'),
        schemaVersion: TEMPLATE_SCHEMA_VERSION,
        revision: 1,
        name: input.name,
        normalizedKey,
        mode: 'list',
        siteRule: input.siteRule,
        listContainer: input.listContainer,
        fields: input.fields.map((f) => ({
          id: f.id,
          name: normalizeTemplateFieldName(f.name),
          selector: f.selector.trim(),
          strategy: f.strategy,
          extractionType: f.extractionType,
          dataType: f.dataType,
          ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
          warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
          positionalChecks: f.positionalChecks.map((c) => ({
            parentSelector: c.parentSelector,
            childTagPattern: c.childTagPattern,
            ...(c.parentChildIndices ? { parentChildIndices: [...c.parentChildIndices] } : {}),
          })),
        })),
        createdAt: now,
        updatedAt: now,
      };

      await db.templates.add(template);
      return SaveTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return SaveTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return SaveTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function listTemplates(db: DataHarborDB = getSharedDb()): Promise<Template[]> {
  return db.templates.orderBy('updatedAt').reverse().toArray();
}

export async function getTemplateById(
  id: string,
  db: DataHarborDB = getSharedDb(),
): Promise<Template | undefined> {
  return db.templates.get(id);
}

function normalizeTemplateFields(fields: TemplateFieldDefinition[]): TemplateFieldDefinition[] {
  return fields.map((f) => ({
    id: f.id,
    name: normalizeTemplateFieldName(f.name),
    selector: f.selector.trim(),
    selectorStrategy: f.selectorStrategy,
    extractionType: f.extractionType,
    dataType: f.dataType,
    ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
    warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
  }));
}

export async function updateTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<UpdateTemplateResponse> {
  const parsed = UpdateTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  const prefixNorm = normalizePathPrefix(input.pathPrefix);
  if (!prefixNorm.ok) {
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: 'invalid-path-prefix',
    });
  }

  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.get(input.id);
      if (!existing) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'not-found',
          message: 'template-not-found',
        });
      }
      if (existing.mode !== 'fields') {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'validation-error',
          message: 'list-template-management-not-enabled',
        });
      }
      if (existing.revision !== input.expectedRevision) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'revision-conflict',
          template: existing,
          message: 'template-revision-conflict',
        });
      }

      // Origin is immutable during updates; only optional pathPrefix can be changed.
      const nextSiteRule: SiteRule = {
        origin: existing.siteRule.origin,
        ...(prefixNorm.value ? { pathPrefix: prefixNorm.value } : {}),
      };
      const nextFields = normalizeTemplateFields(input.fields);

      if (!hasTemplateContentChanged(existing, { name: input.name, siteRule: nextSiteRule, fields: nextFields })) {
        return UpdateTemplateResponseSchema.parse({
          ok: true,
          status: 'no-changes',
          template: existing,
        });
      }

      const normalizedKey = buildTemplateNormalizedKey(nextSiteRule, input.name);
      const duplicate = await db.templates.where('normalizedKey').equals(normalizedKey).first();
      if (duplicate && duplicate.id !== existing.id) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'name-conflict',
          existingTemplateId: duplicate.id,
          message: 'template-name-exists',
        });
      }

      const now = new Date().toISOString();
      const updated: FieldsTemplate = {
        id: existing.id,
        schemaVersion: existing.schemaVersion,
        revision: existing.revision + 1,
        name: input.name,
        normalizedKey,
        mode: 'fields',
        siteRule: nextSiteRule,
        fields: nextFields,
        createdAt: existing.createdAt,
        updatedAt: now,
      };

      await db.templates.put(updated);
      return UpdateTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template: updated,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return UpdateTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

function normalizeListTemplateFields(
  fields: ReadonlyArray<ListTemplateFieldDefinition>,
): ListTemplateFieldDefinition[] {
  return fields.map((f) => ({
    id: f.id,
    name: normalizeTemplateFieldName(f.name),
    selector: f.selector.trim(),
    strategy: f.strategy,
    extractionType: f.extractionType,
    dataType: f.dataType,
    ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
    warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
    positionalChecks: f.positionalChecks.map((c) => ({
      parentSelector: c.parentSelector,
      childTagPattern: c.childTagPattern,
      ...(c.parentChildIndices ? { parentChildIndices: [...c.parentChildIndices] } : {}),
    })),
  }));
}

function cloneListContainerRule(rule: ListTemplate['listContainer']): ListTemplate['listContainer'] {
  return {
    selector: rule.selector,
    strategy: rule.strategy,
    itemTag: rule.itemTag,
    itemStableClasses: [...rule.itemStableClasses],
    sampleProfile: {
      tagName: rule.sampleProfile.tagName,
      childTagCounts: rule.sampleProfile.childTagCounts.map(([tag, count]) => [tag, count] as [string, number]),
      maxDepth: rule.sampleProfile.maxDepth,
      tableRow: rule.sampleProfile.tableRow ? { ...rule.sampleProfile.tableRow } : null,
    },
    ...(rule.parentGuard ? { parentGuard: { ...rule.parentGuard } } : {}),
    warnings: rule.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
  };
}

export async function updateListTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<UpdateTemplateResponse> {
  const parsed = UpdateListTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  const prefixNorm = normalizePathPrefix(input.pathPrefix);
  if (!prefixNorm.ok) {
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: 'invalid-path-prefix',
    });
  }

  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.get(input.id);
      if (!existing) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'not-found',
          message: 'template-not-found',
        });
      }
      if (existing.mode !== 'list') {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'validation-error',
          message: 'template-mode-mismatch',
        });
      }
      if (existing.revision !== input.expectedRevision) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'revision-conflict',
          template: existing,
          message: 'template-revision-conflict',
        });
      }

      // Origin is immutable during updates; only optional pathPrefix can change.
      const nextSiteRule: SiteRule = {
        origin: existing.siteRule.origin,
        ...(prefixNorm.value ? { pathPrefix: prefixNorm.value } : {}),
      };
      const nextContainer = cloneListContainerRule(input.listContainer);
      const nextFields = normalizeListTemplateFields(input.fields);

      if (
        !hasListTemplateContentChanged(existing, {
          name: input.name,
          siteRule: nextSiteRule,
          listContainer: nextContainer,
          fields: nextFields,
        })
      ) {
        return UpdateTemplateResponseSchema.parse({
          ok: true,
          status: 'no-changes',
          template: existing,
        });
      }

      const normalizedKey = buildTemplateNormalizedKey(nextSiteRule, input.name, 'list');
      const duplicate = await db.templates.where('normalizedKey').equals(normalizedKey).first();
      if (duplicate && duplicate.id !== existing.id) {
        return UpdateTemplateResponseSchema.parse({
          ok: false,
          status: 'name-conflict',
          existingTemplateId: duplicate.id,
          message: 'template-name-exists',
        });
      }

      const now = new Date().toISOString();
      const updated: ListTemplate = {
        id: existing.id,
        schemaVersion: existing.schemaVersion,
        revision: existing.revision + 1,
        name: input.name,
        normalizedKey,
        mode: 'list',
        siteRule: nextSiteRule,
        listContainer: nextContainer,
        fields: nextFields,
        createdAt: existing.createdAt,
        updatedAt: now,
      };

      await db.templates.put(updated);
      return UpdateTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template: updated,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return UpdateTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return UpdateTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

function buildDuplicateName(baseName: string, attempt: number): string {
  const suffix = attempt === 1 ? ' (copy)' : ` (copy ${attempt})`;
  const maxBase = Math.max(1, MAX_TEMPLATE_NAME_CHARS - suffix.length);
  return normalizeTemplateName(`${baseName.slice(0, maxBase).trimEnd()}${suffix}`);
}

export async function duplicateTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<DuplicateTemplateResponse> {
  const parsed = DuplicateTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return DuplicateTemplateResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.get(input.id);
      if (!existing) {
        return DuplicateTemplateResponseSchema.parse({
          ok: false,
          status: 'not-found',
          message: 'template-not-found',
        });
      }

      const mode = existing.mode;
      let candidateName: string;
      let normalizedKey: string;
      if (input.name) {
        candidateName = input.name;
        normalizedKey = buildTemplateNormalizedKey(existing.siteRule, candidateName, mode);
        const dup = await db.templates.where('normalizedKey').equals(normalizedKey).first();
        if (dup) {
          return DuplicateTemplateResponseSchema.parse({
            ok: false,
            status: 'name-conflict',
            existingTemplateId: dup.id,
            message: 'template-name-exists',
          });
        }
      } else {
        let attempt = 1;
        candidateName = buildDuplicateName(existing.name, attempt);
        normalizedKey = buildTemplateNormalizedKey(existing.siteRule, candidateName, mode);
        while (await db.templates.where('normalizedKey').equals(normalizedKey).first()) {
          attempt += 1;
          candidateName = buildDuplicateName(existing.name, attempt);
          normalizedKey = buildTemplateNormalizedKey(existing.siteRule, candidateName, mode);
          if (attempt > 50) {
            return DuplicateTemplateResponseSchema.parse({
              ok: false,
              status: 'name-conflict',
              message: 'template-name-exists',
            });
          }
        }
      }

      const now = new Date().toISOString();
      // Preserve stable field IDs so duplicates stay schema-compatible with matching datasets.
      const copy: Template =
        existing.mode === 'list'
          ? {
              id: generateId('ltpl'),
              schemaVersion: TEMPLATE_SCHEMA_VERSION,
              revision: 1,
              name: candidateName,
              normalizedKey,
              mode: 'list',
              siteRule: {
                origin: existing.siteRule.origin,
                ...(existing.siteRule.pathPrefix ? { pathPrefix: existing.siteRule.pathPrefix } : {}),
              },
              listContainer: cloneListContainerRule(existing.listContainer),
              fields: normalizeListTemplateFields(existing.fields),
              createdAt: now,
              updatedAt: now,
            }
          : {
              id: generateId('tpl'),
              schemaVersion: TEMPLATE_SCHEMA_VERSION,
              revision: 1,
              name: candidateName,
              normalizedKey,
              mode: 'fields',
              siteRule: {
                origin: existing.siteRule.origin,
                ...(existing.siteRule.pathPrefix ? { pathPrefix: existing.siteRule.pathPrefix } : {}),
              },
              fields: normalizeTemplateFields(existing.fields),
              createdAt: now,
              updatedAt: now,
            };

      await db.templates.add(copy);
      return DuplicateTemplateResponseSchema.parse({
        ok: true,
        status: 'saved',
        template: copy,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return DuplicateTemplateResponseSchema.parse({
        ok: false,
        status: 'name-conflict',
        message: 'template-name-exists',
      });
    }
    return DuplicateTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function deleteTemplate(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<DeleteTemplateResponse> {
  const parsed = DeleteTemplateInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const fallbackId =
      rawInput && typeof rawInput === 'object' && typeof (rawInput as { id?: unknown }).id === 'string'
        ? (rawInput as { id: string }).id
        : 'unknown';
    return DeleteTemplateResponseSchema.parse({
      ok: false,
      status: 'not-found',
      id: fallbackId || 'unknown',
      message: parsed.error.issues[0]?.message ?? 'invalid-template',
    });
  }

  const input = parsed.data;
  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existing = await db.templates.get(input.id);
      if (!existing) {
        return DeleteTemplateResponseSchema.parse({
          ok: false,
          status: 'not-found',
          id: input.id,
          message: 'template-not-found',
        });
      }
      if (existing.revision !== input.expectedRevision) {
        return DeleteTemplateResponseSchema.parse({
          ok: false,
          status: 'revision-conflict',
          id: input.id,
          message: 'template-revision-conflict',
        });
      }
      await db.templates.delete(input.id);
      return DeleteTemplateResponseSchema.parse({
        ok: true,
        status: 'deleted',
        id: input.id,
      });
    });
  } catch (error) {
    const err = error as { message?: string };
    return DeleteTemplateResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      id: input.id,
      message: err?.message ?? 'storage-failure',
    });
  }
}

export async function exportTemplates(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<ExportTemplatesResponse> {
  const parsed = ExportTemplatesInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    const code = parsed.error.issues[0]?.message ?? 'invalid-export-request';
    const isCountLimit = code.includes('too_big') || parsed.error.issues[0]?.code === 'too_big';
    return ExportTemplatesResponseSchema.parse({
      ok: false,
      status: isCountLimit ? 'count-limit-exceeded' : 'validation-error',
      message: code,
    });
  }

  try {
    const templates = await db.transaction('r', [db.templates], async () => {
      const found: Template[] = [];
      for (const id of parsed.data.templateIds) {
        const tpl = await db.templates.get(id);
        if (!tpl) {
          return null;
        }
        found.push(tpl);
      }
      return found;
    });

    if (!templates) {
      return ExportTemplatesResponseSchema.parse({
        ok: false,
        status: 'not-found',
        message: 'template-not-found',
      });
    }

    const serialized = serializeTemplateExportBundle(templates);
    if (!serialized.ok) {
      return ExportTemplatesResponseSchema.parse({
        ok: false,
        status: serialized.status,
        message: serialized.message,
      });
    }

    return ExportTemplatesResponseSchema.parse({
      ok: true,
      status: 'exported',
      bundle: serialized.bundle,
      json: serialized.json,
      byteLength: serialized.byteLength,
      templateCount: serialized.templateCount,
      totalFields: serialized.totalFields,
      filename: serialized.filename,
    });
  } catch (error) {
    const err = error as { message?: string };
    return ExportTemplatesResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      message: err?.message ?? 'storage-failure',
    });
  }
}

function buildCopyNameForImport(
  baseName: string,
  takenKeys: Map<string, string | null>,
  siteRule: SiteRule,
  mode: 'fields' | 'list',
): { name: string; normalizedKey: string } | null {
  for (let attempt = 1; attempt <= 200; attempt += 1) {
    const name = buildDuplicateName(baseName, attempt);
    const key = buildTemplateNormalizedKey(siteRule, name, mode);
    if (!takenKeys.has(key)) {
      return { name, normalizedKey: key };
    }
  }
  return null;
}

export async function importTemplates(
  rawInput: unknown,
  db: DataHarborDB = getSharedDb(),
): Promise<ImportTemplatesResponse> {
  const parsedInput = ImportTemplatesInputSchema.safeParse(rawInput);
  if (!parsedInput.success) {
    return ImportTemplatesResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      importedCount: 0,
      skippedCount: 0,
      importedTemplateIds: [],
      message: parsedInput.error.issues[0]?.message ?? 'invalid-import-request',
    });
  }

  const { rawJson, expectedBundleFingerprint, decisions } = parsedInput.data;
  const validated = await validateTemplateImportJson(rawJson);
  if (!validated.ok) {
    return ImportTemplatesResponseSchema.parse({
      ok: false,
      status: validated.status,
      importedCount: 0,
      skippedCount: 0,
      importedTemplateIds: [],
      message: validated.message,
    });
  }

  if (validated.bundleFingerprint !== expectedBundleFingerprint) {
    return ImportTemplatesResponseSchema.parse({
      ok: false,
      status: 'fingerprint-mismatch',
      importedCount: 0,
      skippedCount: 0,
      importedTemplateIds: [],
      bundleFingerprint: validated.bundleFingerprint,
      message: 'preview-fingerprint-mismatch',
    });
  }

  const { bundle } = validated;
  const decisionMap = new Map<number, TemplateImportDecision>();
  for (const decision of decisions) {
    if (decision.index < 0 || decision.index >= bundle.templates.length) {
      return ImportTemplatesResponseSchema.parse({
        ok: false,
        status: 'validation-error',
        importedCount: 0,
        skippedCount: 0,
        importedTemplateIds: [],
        bundleFingerprint: validated.bundleFingerprint,
        message: 'decision-index-out-of-range',
      });
    }
    decisionMap.set(decision.index, decision);
  }
  if (decisionMap.size !== bundle.templates.length) {
    return ImportTemplatesResponseSchema.parse({
      ok: false,
      status: 'validation-error',
      importedCount: 0,
      skippedCount: 0,
      importedTemplateIds: [],
      bundleFingerprint: validated.bundleFingerprint,
      message: 'incomplete-decisions',
    });
  }

  try {
    return await db.transaction('rw', [db.templates], async () => {
      const existingAll = await db.templates.toArray();
      // Keep pre-existing DB keys separate from keys staged earlier in this batch.
      const existingKeys = new Map<string, string>();
      const stagedKeys = new Set<string>();
      for (const existing of existingAll) {
        existingKeys.set(existing.normalizedKey, existing.id);
      }

      const conflicts: TemplateImportConflict[] = [];
      const toInsert: Template[] = [];
      let skippedCount = 0;
      const now = new Date().toISOString();

      for (let i = 0; i < bundle.templates.length; i += 1) {
        const item = bundle.templates[i]!;
        const decision = decisionMap.get(i)!;
        const originalKey = buildTemplateNormalizedKey(item.siteRule, item.name, item.mode);
        const actualExistingId = existingKeys.get(originalKey) ?? null;

        if (decision.action === 'skip') {
          if (actualExistingId !== decision.expectedExistingTemplateId) {
            conflicts.push({
              index: i,
              name: item.name,
              mode: item.mode,
              origin: item.siteRule.origin,
              ...(item.siteRule.pathPrefix ? { pathPrefix: item.siteRule.pathPrefix } : {}),
              ...(actualExistingId !== null ? { existingTemplateId: actualExistingId } : {}),
              reason: 'stale-conflict',
            });
            continue;
          }
          skippedCount += 1;
          continue;
        }

        let targetName = item.name;
        let targetKey = originalKey;

        if (decision.action === 'import') {
          if (existingKeys.has(originalKey) || stagedKeys.has(originalKey)) {
            const existingOwner = existingKeys.get(originalKey);
            conflicts.push({
              index: i,
              name: item.name,
              mode: item.mode,
              origin: item.siteRule.origin,
              ...(item.siteRule.pathPrefix ? { pathPrefix: item.siteRule.pathPrefix } : {}),
              ...(existingOwner !== undefined ? { existingTemplateId: existingOwner } : {}),
              reason: existingOwner !== undefined ? 'existing-name' : 'intra-bundle-conflict',
            });
            continue;
          }
        } else if (decision.action === 'rename') {
          if (actualExistingId !== decision.expectedExistingTemplateId) {
            conflicts.push({
              index: i,
              name: item.name,
              mode: item.mode,
              origin: item.siteRule.origin,
              ...(item.siteRule.pathPrefix ? { pathPrefix: item.siteRule.pathPrefix } : {}),
              ...(actualExistingId !== null ? { existingTemplateId: actualExistingId } : {}),
              reason: 'stale-conflict',
            });
            continue;
          }
          targetName = decision.newName;
          targetKey = buildTemplateNormalizedKey(item.siteRule, targetName, item.mode);
          if (existingKeys.has(targetKey) || stagedKeys.has(targetKey)) {
            const targetOwner = existingKeys.get(targetKey);
            conflicts.push({
              index: i,
              name: targetName,
              mode: item.mode,
              origin: item.siteRule.origin,
              ...(item.siteRule.pathPrefix ? { pathPrefix: item.siteRule.pathPrefix } : {}),
              ...(actualExistingId !== null ? { existingTemplateId: actualExistingId } : {}),
              ...(targetOwner !== undefined ? { targetExistingTemplateId: targetOwner } : {}),
              reason: targetOwner !== undefined ? 'rename-conflict' : 'intra-bundle-conflict',
            });
            continue;
          }
        } else if (decision.action === 'save-as-copy') {
          if (actualExistingId !== decision.expectedExistingTemplateId) {
            conflicts.push({
              index: i,
              name: item.name,
              mode: item.mode,
              origin: item.siteRule.origin,
              ...(item.siteRule.pathPrefix ? { pathPrefix: item.siteRule.pathPrefix } : {}),
              ...(actualExistingId !== null ? { existingTemplateId: actualExistingId } : {}),
              reason: 'stale-conflict',
            });
            continue;
          }
          const combinedTaken = new Map<string, string | null>();
          for (const [k, v] of existingKeys.entries()) combinedTaken.set(k, v);
          for (const k of stagedKeys.values()) combinedTaken.set(k, null);
          const copyTarget = buildCopyNameForImport(item.name, combinedTaken, item.siteRule, item.mode);
          if (!copyTarget) {
            conflicts.push({
              index: i,
              name: item.name,
              mode: item.mode,
              origin: item.siteRule.origin,
              ...(item.siteRule.pathPrefix ? { pathPrefix: item.siteRule.pathPrefix } : {}),
              ...(actualExistingId !== null ? { existingTemplateId: actualExistingId } : {}),
              reason: 'rename-conflict',
            });
            continue;
          }
          targetName = copyTarget.name;
          targetKey = copyTarget.normalizedKey;
        }

        // Reserve key inside batch to detect intra-bundle rename/copy collisions atomically.
        stagedKeys.add(targetKey);

        const siteRule: SiteRule = {
          origin: item.siteRule.origin,
          ...(item.siteRule.pathPrefix ? { pathPrefix: item.siteRule.pathPrefix } : {}),
        };

        const template: Template =
          item.mode === 'list'
            ? {
                id: generateId('ltpl'),
                schemaVersion: TEMPLATE_SCHEMA_VERSION,
                revision: 1,
                name: targetName,
                normalizedKey: targetKey,
                mode: 'list',
                siteRule,
                listContainer: cloneListContainerRule(item.listContainer),
                fields: item.fields.map((f) => ({
                  id: f.id,
                  name: normalizeTemplateFieldName(f.name),
                  selector: f.selector.trim(),
                  strategy: f.strategy,
                  extractionType: f.extractionType,
                  dataType: f.dataType,
                  ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
                  warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
                  positionalChecks: f.positionalChecks.map((check) => ({
                    parentSelector: check.parentSelector,
                    childTagPattern: check.childTagPattern,
                    ...(check.parentChildIndices !== undefined
                      ? { parentChildIndices: [...check.parentChildIndices] }
                      : {}),
                  })),
                })),
                createdAt: now,
                updatedAt: now,
              }
            : {
                id: generateId('tpl'),
                schemaVersion: TEMPLATE_SCHEMA_VERSION,
                revision: 1,
                name: targetName,
                normalizedKey: targetKey,
                mode: 'fields',
                siteRule,
                fields: item.fields.map((f) => ({
                  id: f.id,
                  name: normalizeTemplateFieldName(f.name),
                  selector: f.selector.trim(),
                  selectorStrategy: f.selectorStrategy,
                  extractionType: f.extractionType,
                  dataType: f.dataType,
                  ...(f.dataType === 'number' ? { numberLocale: f.numberLocale ?? 'en' } : {}),
                  warnings: f.warnings.filter((w): w is 'fragile-selector' => w === 'fragile-selector'),
                })),
                createdAt: now,
                updatedAt: now,
              };

        toInsert.push(template);
      }

      if (conflicts.length > 0) {
        return ImportTemplatesResponseSchema.parse({
          ok: false,
          status: 'conflict',
          importedCount: 0,
          skippedCount: 0,
          importedTemplateIds: [],
          conflicts,
          bundleFingerprint: validated.bundleFingerprint,
          message: 'template-import-conflict',
        });
      }

      if (toInsert.length > 0) {
        await db.templates.bulkAdd(toInsert);
      }

      return ImportTemplatesResponseSchema.parse({
        ok: true,
        status: 'imported',
        importedCount: toInsert.length,
        skippedCount,
        importedTemplateIds: toInsert.map((t) => t.id),
        bundleFingerprint: validated.bundleFingerprint,
      });
    });
  } catch (error) {
    const err = error as { name?: string; message?: string };
    if (err?.name === 'ConstraintError') {
      return ImportTemplatesResponseSchema.parse({
        ok: false,
        status: 'conflict',
        importedCount: 0,
        skippedCount: 0,
        importedTemplateIds: [],
        bundleFingerprint: validated.bundleFingerprint,
        message: 'template-name-exists',
      });
    }
    return ImportTemplatesResponseSchema.parse({
      ok: false,
      status: 'storage-error',
      importedCount: 0,
      skippedCount: 0,
      importedTemplateIds: [],
      bundleFingerprint: validated.bundleFingerprint,
      message: err?.message ?? 'storage-failure',
    });
  }
}
