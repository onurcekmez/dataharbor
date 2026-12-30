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
