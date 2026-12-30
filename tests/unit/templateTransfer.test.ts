import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { DataHarborDB } from '../../src/storage/db';
import {
  exportTemplates,
  importTemplates,
  listDatasets,
  listRecordsByDataset,
  listTemplates,
  saveFieldsRecord,
  saveListTemplate,
  saveTemplate,
} from '../../src/storage/repository';
import {
  MAX_TEMPLATE_IMPORT_BYTES,
  MAX_TEMPLATE_IMPORT_COUNT,
  MAX_TEMPLATE_IMPORT_DEPTH,
  TEMPLATE_EXPORT_SCHEMA_VERSION,
  TEMPLATE_TRANSFER_FORMAT,
  buildSafeTemplateExportFilename,
  parseStrictTemplateJson,
  serializeTemplateExportBundle,
  utf8ByteLength,
  validateTemplateImportJson,
} from '../../src/core/contracts/templateTransfer';

const createdDbs: DataHarborDB[] = [];

function createTestDb(suffix: string): DataHarborDB {
  const db = new DataHarborDB(`dh-tpl-transfer-${suffix}-${Math.random().toString(36).slice(2)}`);
  createdDbs.push(db);
  return db;
}

afterEach(async () => {
  while (createdDbs.length > 0) {
    const db = createdDbs.pop()!;
    await db.delete();
  }
});

function sampleFieldsTemplateInput(name = 'Job Card', origin = 'https://example.com', pathPrefix = '/jobs') {
  return {
    name,
    siteRule: { origin, pathPrefix },
    fields: [
      {
        id: 'f_title_1',
        name: 'Title',
        selector: 'h1.job-title',
        selectorStrategy: 'class' as const,
        extractionType: 'visible-text' as const,
        dataType: 'text' as const,
        warnings: [],
      },
      {
        id: 'f_salary_2',
        name: 'Salary',
        selector: 'span.salary',
        selectorStrategy: 'class' as const,
        extractionType: 'visible-text' as const,
        dataType: 'number' as const,
        numberLocale: 'tr' as const,
        warnings: [],
      },
    ],
  };
}

function sampleListTemplateInput(name = 'Product Grid', origin = 'https://shop.example', pathPrefix = '/catalog') {
  return {
    name,
    siteRule: { origin, pathPrefix },
    listContainer: {
      selector: 'section.products',
      strategy: 'class' as const,
      itemTag: 'article',
      itemStableClasses: ['product-card'],
      sampleProfile: {
        tagName: 'ARTICLE',
        childTagCounts: [['H3', 1], ['SPAN', 1]] as Array<[string, number]>,
        maxDepth: 1,
        tableRow: null,
      },
      warnings: [],
    },
    fields: [
      {
        id: 'lf_name_1',
        name: 'Name',
        selector: 'h3.title',
        strategy: 'class' as const,
        extractionType: 'visible-text' as const,
        dataType: 'text' as const,
        warnings: [],
        positionalChecks: [],
      },
      {
        id: 'lf_price_2',
        name: 'Price',
        selector: 'span.price',
        strategy: 'class' as const,
        extractionType: 'visible-text' as const,
        dataType: 'number' as const,
        numberLocale: 'en' as const,
        warnings: [],
        positionalChecks: [],
      },
    ],
  };
}

describe('parseStrictTemplateJson', () => {
  it('rejects duplicate object keys including unicode-escaped duplicates', () => {
    const plainDup = '{"name":"A","name":"B"}';
    expect(parseStrictTemplateJson(plainDup)).toMatchObject({
      ok: false,
      status: 'duplicate-json-key',
    });

    const escapedDup = '{"name":"A","\\u006eame":"B"}';
    expect(parseStrictTemplateJson(escapedDup)).toMatchObject({
      ok: false,
      status: 'duplicate-json-key',
    });
  });

  it('rejects __proto__, constructor, and prototype keys at any nesting level', () => {
    for (const unsafe of ['__proto__', 'constructor', 'prototype']) {
      const raw = `{"format":"x","nested":{"${unsafe}":{"polluted":true}}}`;
      expect(parseStrictTemplateJson(raw)).toMatchObject({
        ok: false,
        status: 'unsafe-key',
      });
    }
    const escapedProto = '{"\\u005f\\u005fproto\\u005f\\u005f":{}}';
    expect(parseStrictTemplateJson(escapedProto)).toMatchObject({
      ok: false,
      status: 'unsafe-key',
    });
  });

  it('enforces exact UTF-8 byte cap including multi-byte Turkish characters', () => {
    // 'ğ' encodes to 2 UTF-8 bytes.
    const prefix = '{"s":"';
    const suffix = '"}';
    const overheadBytes = utf8ByteLength(prefix + suffix);
    const exactCharCount = (MAX_TEMPLATE_IMPORT_BYTES - overheadBytes) / 2;
    const exactJson = `${prefix}${'ğ'.repeat(exactCharCount)}${suffix}`;
    expect(utf8ByteLength(exactJson)).toBe(MAX_TEMPLATE_IMPORT_BYTES);
    expect(parseStrictTemplateJson(exactJson).ok).toBe(true);

    const overJson = `${prefix}${'ğ'.repeat(exactCharCount)}a${suffix}`;
    expect(utf8ByteLength(overJson)).toBe(MAX_TEMPLATE_IMPORT_BYTES + 1);
    expect(parseStrictTemplateJson(overJson)).toMatchObject({
      ok: false,
      status: 'size-limit-exceeded',
    });
  });

  it('enforces maximum nesting depth', () => {
    const deep = `${'['.repeat(MAX_TEMPLATE_IMPORT_DEPTH + 1)}${']'.repeat(MAX_TEMPLATE_IMPORT_DEPTH + 1)}`;
    expect(parseStrictTemplateJson(deep)).toMatchObject({
      ok: false,
      status: 'depth-limit-exceeded',
    });
  });

  it('rejects trailing garbage and unescaped control chars', () => {
    expect(parseStrictTemplateJson('{"a":1} {}').ok).toBe(false);
    expect(parseStrictTemplateJson('{"a":"hello\nworld"}').ok).toBe(false);
  });
});

describe('Template transfer contracts and validation', () => {
  it('exports strict allowlist fields and excludes internal metadata', async () => {
    const db = createTestDb('allowlist');
    const savedF = await saveTemplate(sampleFieldsTemplateInput(), db);
    const savedL = await saveListTemplate(sampleListTemplateInput(), db);
    expect(savedF.ok && savedF.template).toBeTruthy();
    expect(savedL.ok && savedL.template).toBeTruthy();

    const exported = await exportTemplates(
      { templateIds: [savedF.template!.id, savedL.template!.id] },
      db,
    );
    expect(exported.ok).toBe(true);
    expect(exported.status).toBe('exported');
    expect(exported.templateCount).toBe(2);
    expect(exported.totalFields).toBe(4);
    expect(exported.filename).toBe('dataharbor-templates-2.json');

    const raw = JSON.parse(exported.json!) as Record<string, unknown>;
    expect(raw.format).toBe(TEMPLATE_TRANSFER_FORMAT);
    expect(raw.schemaVersion).toBe(TEMPLATE_EXPORT_SCHEMA_VERSION);
    for (const item of raw.templates as Array<Record<string, unknown>>) {
      expect(item).not.toHaveProperty('id');
      expect(item).not.toHaveProperty('normalizedKey');
      expect(item).not.toHaveProperty('revision');
      expect(item).not.toHaveProperty('createdAt');
      expect(item).not.toHaveProperty('updatedAt');
      expect(item).not.toHaveProperty('records');
    }

    const validated = await validateTemplateImportJson(exported.json!);
    expect(validated.ok).toBe(true);
    expect(buildSafeTemplateExportFilename(['Türkçe Şablon'])).toBe('dataharbor-template-türkçe-şablon.json');
  });

  it('rejects nested unknown properties, sensitive fields, unsupported versions, and numberLocale on non-number fields', async () => {
    const base = {
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: 'Valid',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f1',
              name: 'Title',
              selector: 'h1.title',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      ],
    };

    // Unknown root property
    expect(await validateTemplateImportJson(JSON.stringify({ ...base, permissions: ['<all_urls>'] }))).toMatchObject({
      ok: false,
      status: 'validation-error',
    });

    // Unknown template property (captured records / cookies)
    const withRecords = structuredClone(base);
    (withRecords.templates[0] as Record<string, unknown>).records = [{ secret: 'cookie=1' }];
    expect(await validateTemplateImportJson(JSON.stringify(withRecords))).toMatchObject({
      ok: false,
      status: 'validation-error',
    });

    // Unknown nested siteRule property
    const withExtraSiteRule = structuredClone(base);
    (withExtraSiteRule.templates[0]!.siteRule as Record<string, unknown>).token = 'abc';
    expect(await validateTemplateImportJson(JSON.stringify(withExtraSiteRule))).toMatchObject({
      ok: false,
      status: 'validation-error',
    });

    // Unknown nested field property
    const withExtraField = structuredClone(base);
    (withExtraField.templates[0]!.fields[0] as Record<string, unknown>).rawValue = 'secret';
    expect(await validateTemplateImportJson(JSON.stringify(withExtraField))).toMatchObject({
      ok: false,
      status: 'validation-error',
    });

    // numberLocale on text field must be rejected
    const withBadLocale = structuredClone(base);
    (withBadLocale.templates[0]!.fields[0] as Record<string, unknown>).numberLocale = 'tr';
    expect(await validateTemplateImportJson(JSON.stringify(withBadLocale))).toMatchObject({
      ok: false,
      status: 'validation-error',
      message: 'unexpected-number-locale',
    });

    // Unsupported schema version
    expect(await validateTemplateImportJson(JSON.stringify({ ...base, schemaVersion: 2 }))).toMatchObject({
      ok: false,
      status: 'unsupported-version',
    });

    // Suspicious CSS escape selector
    const withSuspicious = structuredClone(base);
    withSuspicious.templates[0]!.fields[0]!.selector = '#to\\6b en';
    expect(await validateTemplateImportJson(JSON.stringify(withSuspicious))).toMatchObject({
      ok: false,
      status: 'validation-error',
    });

    // Path traversal in siteRule
    const withTraversal = structuredClone(base);
    withTraversal.templates[0]!.siteRule.pathPrefix = '/jobs/%2e%2e/admin';
    expect(await validateTemplateImportJson(JSON.stringify(withTraversal))).toMatchObject({
      ok: false,
      status: 'validation-error',
    });

    // Duplicate field ID
    const withDupFieldId = structuredClone(base);
    withDupFieldId.templates[0]!.fields.push({
      ...withDupFieldId.templates[0]!.fields[0]!,
      name: 'Other',
    });
    expect(await validateTemplateImportJson(JSON.stringify(withDupFieldId))).toMatchObject({
      ok: false,
      status: 'validation-error',
    });

    // Intra-bundle duplicate template normalizedKey
    const withDupTemplate = structuredClone(base);
    withDupTemplate.templates.push(structuredClone(base.templates[0]!));
    expect(await validateTemplateImportJson(JSON.stringify(withDupTemplate))).toMatchObject({
      ok: false,
      status: 'duplicate-in-bundle',
    });
  });

  it('rejects oversized export counts (>50) and total fields (>500) without silently omitting templates', async () => {
    const db = createTestDb('limits');
    const many = Array.from({ length: MAX_TEMPLATE_IMPORT_COUNT + 1 }, (_, i) => ({
      id: `tpl_${i}`,
      schemaVersion: 1 as const,
      revision: 1,
      name: `Tpl ${i}`,
      normalizedKey: `https://example.com||tpl ${i}`,
      mode: 'fields' as const,
      siteRule: { origin: 'https://example.com' },
      fields: [
        {
          id: `f_${i}`,
          name: 'Title',
          selector: 'h1.title',
          selectorStrategy: 'class' as const,
          extractionType: 'visible-text' as const,
          dataType: 'text' as const,
          warnings: [],
        },
      ],
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    }));

    expect(serializeTemplateExportBundle(many)).toMatchObject({
      ok: false,
      status: 'count-limit-exceeded',
    });

    const exportResp = await exportTemplates({ templateIds: many.map((t) => t.id) }, db);
    expect(exportResp).toMatchObject({
      ok: false,
      status: 'count-limit-exceeded',
    });

    // 21 templates x 24 fields = 504 total fields > 500
    const tooManyFields = Array.from({ length: 21 }, (_, tIdx) => ({
      id: `tpl_f_${tIdx}`,
      schemaVersion: 1 as const,
      revision: 1,
      name: `Fields ${tIdx}`,
      normalizedKey: `https://example.com||fields ${tIdx}`,
      mode: 'fields' as const,
      siteRule: { origin: 'https://example.com' },
      fields: Array.from({ length: 24 }, (__, fIdx) => ({
        id: `f_${tIdx}_${fIdx}`,
        name: `Field ${fIdx}`,
        selector: `span.item-${fIdx}`,
        selectorStrategy: 'class' as const,
        extractionType: 'visible-text' as const,
        dataType: 'text' as const,
        warnings: [],
      })),
      createdAt: '2026-12-30T12:00:00.000Z',
      updatedAt: '2026-12-30T12:00:00.000Z',
    }));
    expect(serializeTemplateExportBundle(tooManyFields)).toMatchObject({
      ok: false,
      status: 'field-limit-exceeded',
    });
  });

  it('rejects export when a requested template ID is missing instead of silently omitting it', async () => {
    const db = createTestDb('missing-export');
    const saved = await saveTemplate(sampleFieldsTemplateInput(), db);
    expect(saved.ok && saved.template).toBeTruthy();

    const resp = await exportTemplates(
      { templateIds: [saved.template!.id, 'tpl_does_not_exist'] },
      db,
    );
    expect(resp).toMatchObject({ ok: false, status: 'not-found' });
  });
});

describe('importTemplates atomic persistence and conflict semantics', () => {
  it('assigns new template IDs and revision 1, preserves valid field IDs, and leaves datasets/provenance intact', async () => {
    const srcDb = createTestDb('src');
    const dstDb = createTestDb('dst');

    const fSaved = await saveTemplate(sampleFieldsTemplateInput(), srcDb);
    const lSaved = await saveListTemplate(sampleListTemplateInput(), srcDb);
    expect(fSaved.ok && lSaved.ok).toBe(true);

    const exported = await exportTemplates(
      { templateIds: [fSaved.template!.id, lSaved.template!.id] },
      srcDb,
    );
    expect(exported.ok).toBe(true);

    // Seed an existing dataset record with template provenance in dstDb.
    const existingTpl = await saveTemplate(sampleFieldsTemplateInput('Existing Tpl', 'https://other.example', '/p'), dstDb);
    const savedRec = await saveFieldsRecord(
      {
        operationId: 'op_seed_1',
        target: { kind: 'new', name: 'Existing Data' },
        title: 'Record 1',
        columns: [
          { id: 'f_title_1', name: 'Title', extractionType: 'visible-text', dataType: 'text' },
          { id: 'f_salary_2', name: 'Salary', extractionType: 'visible-text', dataType: 'number', numberLocale: 'tr' },
        ],
        values: [
          { fieldId: 'f_title_1', value: 'Engineer', status: 'ok', rawValue: null, warnings: [] },
          { fieldId: 'f_salary_2', value: 120000, status: 'ok', rawValue: null, warnings: [] },
        ],
        warnings: [],
        sanitizedUrl: 'https://other.example/p/1',
        capturedAt: '2026-12-30T12:00:00.000Z',
        template: {
          templateId: existingTpl.template!.id,
          templateRevision: 1,
          templateName: 'Existing Tpl',
        },
      },
      dstDb,
    );
    expect(savedRec.ok).toBe(true);

    const validated = await validateTemplateImportJson(exported.json!);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const imported = await importTemplates(
      {
        rawJson: exported.json!,
        expectedBundleFingerprint: validated.bundleFingerprint,
        decisions: [
          { index: 0, action: 'import' },
          { index: 1, action: 'import' },
        ],
      },
      dstDb,
    );
    expect(imported.ok).toBe(true);
    expect(imported.importedCount).toBe(2);
    expect(imported.skippedCount).toBe(0);

    const allTemplates = await listTemplates(dstDb);
    const importedFields = allTemplates.find((t) => t.name === 'Job Card')!;
    const importedList = allTemplates.find((t) => t.name === 'Product Grid')!;
    expect(importedFields.id).not.toBe(fSaved.template!.id);
    expect(importedFields.revision).toBe(1);
    expect(importedFields.fields.map((f) => f.id)).toEqual(['f_title_1', 'f_salary_2']);
    expect(importedList.id).not.toBe(lSaved.template!.id);
    expect(importedList.revision).toBe(1);
    expect(importedList.fields.map((f) => f.id)).toEqual(['lf_name_1', 'lf_price_2']);

    // Existing dataset and provenance remain completely untouched.
    const dsList = await listDatasets(dstDb);
    expect(dsList).toHaveLength(1);
    const recs = await listRecordsByDataset(dsList[0]!.id, dstDb);
    expect(recs).toHaveLength(1);
    expect(recs[0]!.recordKind === 'fields' && recs[0]!.template?.templateId).toBe(existingTpl.template!.id);
  });

  it('rolls back the entire batch atomically when a later entry conflicts or fingerprint mismatches', async () => {
    const db = createTestDb('rollback');
    const existing = await saveTemplate(sampleFieldsTemplateInput('Existing One'), db);
    expect(existing.ok).toBe(true);

    const freshTpl = sampleFieldsTemplateInput('Brand New');
    const bundleJson = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        { mode: 'fields', ...freshTpl },
        { mode: 'fields', ...sampleFieldsTemplateInput('Existing One') },
      ],
    });
    const validated = await validateTemplateImportJson(bundleJson);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    // Wrong fingerprint rejects with zero writes.
    const badFp = await importTemplates(
      {
        rawJson: bundleJson,
        expectedBundleFingerprint: '0'.repeat(64),
        decisions: [
          { index: 0, action: 'import' },
          { index: 1, action: 'skip', expectedExistingTemplateId: existing.template!.id },
        ],
      },
      db,
    );
    expect(badFp).toMatchObject({ ok: false, status: 'fingerprint-mismatch', importedCount: 0 });

    // Entry 0 would succeed, but entry 1 claims 'import' against an existing template -> zero writes!
    const conflictResp = await importTemplates(
      {
        rawJson: bundleJson,
        expectedBundleFingerprint: validated.bundleFingerprint,
        decisions: [
          { index: 0, action: 'import' },
          { index: 1, action: 'import' },
        ],
      },
      db,
    );
    expect(conflictResp).toMatchObject({ ok: false, status: 'conflict', importedCount: 0 });
    expect(conflictResp.conflicts?.[0]).toMatchObject({
      index: 1,
      existingTemplateId: existing.template!.id,
      reason: 'existing-name',
    });
    expect(await listTemplates(db)).toHaveLength(1);
  });

  it('supports skip, save-as-copy, and rename decisions without overwriting existing templates', async () => {
    const db = createTestDb('decisions');
    const t1 = await saveTemplate(sampleFieldsTemplateInput('Job Card'), db);
    const t2 = await saveListTemplate(sampleListTemplateInput('Product Grid'), db);
    const exported = await exportTemplates({ templateIds: [t1.template!.id, t2.template!.id] }, db);
    expect(exported.ok).toBe(true);

    const validated = await validateTemplateImportJson(exported.json!);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    // Skip index 0, save-as-copy index 1
    const res1 = await importTemplates(
      {
        rawJson: exported.json!,
        expectedBundleFingerprint: validated.bundleFingerprint,
        decisions: [
          { index: 0, action: 'skip', expectedExistingTemplateId: t1.template!.id },
          { index: 1, action: 'save-as-copy', expectedExistingTemplateId: t2.template!.id },
        ],
      },
      db,
    );
    expect(res1).toMatchObject({ ok: true, status: 'imported', importedCount: 1, skippedCount: 1 });
    const after1 = await listTemplates(db);
    expect(after1.some((t) => t.name === 'Product Grid (copy)')).toBe(true);
    // Original templates untouched (still rev 1 with original IDs)
    expect(after1.find((t) => t.id === t1.template!.id)?.revision).toBe(1);
    expect(after1.find((t) => t.id === t2.template!.id)?.revision).toBe(1);

    // Rename index 0 to a fresh name, skip index 1
    const res2 = await importTemplates(
      {
        rawJson: exported.json!,
        expectedBundleFingerprint: validated.bundleFingerprint,
        decisions: [
          {
            index: 0,
            action: 'rename',
            newName: 'Job Card Renamed',
            expectedExistingTemplateId: t1.template!.id,
          },
          { index: 1, action: 'skip', expectedExistingTemplateId: t2.template!.id },
        ],
      },
      db,
    );
    expect(res2).toMatchObject({ ok: true, status: 'imported', importedCount: 1, skippedCount: 1 });
    const after2 = await listTemplates(db);
    expect(after2.some((t) => t.name === 'Job Card Renamed')).toBe(true);
  });

  it('detects stale conflict expectations when a template is deleted between preview and commit', async () => {
    const db = createTestDb('stale-conflict');
    const existing = await saveTemplate(sampleFieldsTemplateInput('Job Card'), db);
    const exported = await exportTemplates({ templateIds: [existing.template!.id] }, db);
    const validated = await validateTemplateImportJson(exported.json!);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    await db.templates.delete(existing.template!.id);

    const resp = await importTemplates(
      {
        rawJson: exported.json!,
        expectedBundleFingerprint: validated.bundleFingerprint,
        decisions: [
          { index: 0, action: 'skip', expectedExistingTemplateId: existing.template!.id },
        ],
      },
      db,
    );
    expect(resp).toMatchObject({ ok: false, status: 'conflict' });
    expect(resp.conflicts?.[0]?.reason).toBe('stale-conflict');
  });

  it('rejects reserved prototype and inherited Object.prototype field IDs', async () => {
    for (const badId of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty']) {
      const raw = JSON.stringify({
        format: TEMPLATE_TRANSFER_FORMAT,
        schemaVersion: 1,
        exportedAt: '2026-12-30T12:00:00.000Z',
        templates: [
          {
            mode: 'fields',
            name: 'Unsafe Field Id',
            siteRule: { origin: 'https://example.com' },
            fields: [
              {
                id: badId,
                name: 'Title',
                selector: 'h1.title',
                selectorStrategy: 'class',
                extractionType: 'visible-text',
                dataType: 'text',
                warnings: [],
              },
            ],
          },
        ],
      });
      const res = await validateTemplateImportJson(raw);
      expect(res.ok, `Expected field ID "${badId}" to be rejected`).toBe(false);
    }
  });

  it('separates original and rename-target template IDs on rename-conflict', async () => {
    const db = createTestDb('rename-conflict-ids');
    const orig = await saveTemplate(sampleFieldsTemplateInput('Alpha'), db);
    const target = await saveTemplate(sampleFieldsTemplateInput('Beta'), db);
    const exported = await exportTemplates({ templateIds: [orig.template!.id] }, db);
    const validated = await validateTemplateImportJson(exported.json!);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const resp = await importTemplates(
      {
        rawJson: exported.json!,
        expectedBundleFingerprint: validated.bundleFingerprint,
        decisions: [
          {
            index: 0,
            action: 'rename',
            newName: 'Beta',
            expectedExistingTemplateId: orig.template!.id,
          },
        ],
      },
      db,
    );
    expect(resp).toMatchObject({ ok: false, status: 'conflict' });
    const conflict = resp.conflicts?.[0] as Record<string, unknown>;
    expect(conflict?.reason).toBe('rename-conflict');
    expect(conflict?.existingTemplateId).toBe(orig.template!.id);
    expect(conflict?.targetExistingTemplateId).toBe(target.template!.id);
  });

  it('requires explicit expectedExistingTemplateId (null for absence) on skip/save-as-copy/rename and omits obsolete deleted IDs', async () => {
    const db = createTestDb('explicit-expected-absence');
    const existing = await saveTemplate(sampleFieldsTemplateInput('Gamma'), db);
    const exported = await exportTemplates({ templateIds: [existing.template!.id] }, db);
    const validated = await validateTemplateImportJson(exported.json!);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    // Omitting expectedExistingTemplateId on save-as-copy / rename / skip must fail validation.
    for (const badDecision of [
      { index: 0, action: 'save-as-copy' },
      { index: 0, action: 'rename', newName: 'Gamma Renamed' },
      { index: 0, action: 'skip' },
    ]) {
      const resp = await importTemplates(
        {
          rawJson: exported.json!,
          expectedBundleFingerprint: validated.bundleFingerprint,
          decisions: [badDecision],
        },
        db,
      );
      expect(resp.ok, `Expected omitted expectation on ${badDecision.action} to fail`).toBe(false);
    }

    // Explicit null expectation fails with stale-conflict when Gamma exists.
    const unexpectedExist = await importTemplates(
      {
        rawJson: exported.json!,
        expectedBundleFingerprint: validated.bundleFingerprint,
        decisions: [{ index: 0, action: 'save-as-copy', expectedExistingTemplateId: null }],
      },
      db,
    );
    expect(unexpectedExist).toMatchObject({ ok: false, status: 'conflict' });
    expect(unexpectedExist.conflicts?.[0]).toMatchObject({
      reason: 'stale-conflict',
      existingTemplateId: existing.template!.id,
    });

    // When Gamma is deleted between preview and commit, stale-conflict must NOT retain Gamma's obsolete ID.
    const oldId = existing.template!.id;
    await db.templates.delete(oldId);
    const deletedResp = await importTemplates(
      {
        rawJson: exported.json!,
        expectedBundleFingerprint: validated.bundleFingerprint,
        decisions: [{ index: 0, action: 'skip', expectedExistingTemplateId: oldId }],
      },
      db,
    );
    expect(deletedResp).toMatchObject({ ok: false, status: 'conflict' });
    expect(deletedResp.conflicts?.[0]?.reason).toBe('stale-conflict');
    expect(deletedResp.conflicts?.[0]?.existingTemplateId).toBeUndefined();
  });

  it('rejects contradictory ImportTemplatesResponseSchema success/failure payloads', async () => {
    const { ImportTemplatesResponseSchema } = await import('../../src/core/contracts/templateTransfer');
    const contradictory = ImportTemplatesResponseSchema.safeParse({
      ok: true,
      status: 'storage-error',
      importedCount: 999,
      skippedCount: 0,
      importedTemplateIds: [],
    });
    expect(contradictory.success).toBe(false);

    const mismatchedIds = ImportTemplatesResponseSchema.safeParse({
      ok: true,
      status: 'imported',
      importedCount: 2,
      skippedCount: 0,
      importedTemplateIds: ['tpl_1'],
      bundleFingerprint: 'a'.repeat(64),
    });
    expect(mismatchedIds.success).toBe(false);

    const failedWithCounts = ImportTemplatesResponseSchema.safeParse({
      ok: false,
      status: 'conflict',
      importedCount: 1,
      skippedCount: 0,
      importedTemplateIds: ['tpl_1'],
    });
    expect(failedWithCounts.success).toBe(false);
  });
});
