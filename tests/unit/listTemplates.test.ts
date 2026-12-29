import 'fake-indexeddb/auto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataHarborDB } from '../../src/storage/db';
import {
  deleteTemplate,
  duplicateTemplate,
  listRecordsByDataset,
  saveFieldsRecord,
  saveListBatch,
  saveListTemplate,
  saveTemplate,
  updateListTemplate,
  updateTemplate,
} from '../../src/storage/repository';
import {
  buildDurableContainerRule,
  detectRepeatedCandidatesForRule,
  isSafeStructuralSignature,
} from '../../src/core/extraction/listDetection';
import {
  resolveRelativeFieldSelector,
  revalidateListFieldRules,
} from '../../src/core/extraction/listExtraction';
import { createListScopeOverlayController } from '../../src/browser/listScopeOverlay';
import {
  ListTemplateSchema,
  PersistedStructuralProfileSchema,
  buildTemplateNormalizedKey,
  type ListTemplate,
} from '../../src/core/contracts/templates';
import {
  computeListSavePayloadHash,
  type SaveListBatchInput,
  type StoredListRecord,
} from '../../src/core/contracts/storage';
import { formatExportJson, formatExportMarkdown } from '../../src/core/export/formatters';
import type { PageContextToken } from '../../src/core/contracts/messages';

let db: DataHarborDB;
let dbCounter = 0;

const makeToken = (requestId = 'ltpl-tok'): PageContextToken => ({
  tabId: 1,
  frameId: 0,
  documentId: 'doc-1',
  pageUrl: 'https://example.com/jobs',
  requestId,
  sessionGen: 1,
});

beforeEach(() => {
  dbCounter += 1;
  db = new DataHarborDB(`dataharbor-ltpl-${dbCounter}-${Date.now()}`);
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

afterEach(async () => {
  db.close();
  await db.delete();
});

describe('Slice 4D.1 reusable list templates', () => {
  it('builds durable container rules, requires guards for fragile containers, rejects truncated profiles, and never forces a fake matched sibling', () => {
    // 1. Safe semantic container (#jobs)
    document.body.innerHTML = `
      <main>
        <section id="jobs" class="job-list">
          <article class="job-card"><h3 class="title">Frontend</h3><p class="company">Northwind</p></article>
          <article class="job-card"><h3 class="title">Backend</h3><p class="company">Harbor</p></article>
          <article class="job-card promo"><div class="ad"><a href="https://ads.example">Ad</a></div></article>
        </section>
      </main>
    `;
    const container = document.querySelector('#jobs')!;
    const sample = container.querySelector('.job-card')!;
    const built = buildDurableContainerRule(container, sample, document);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.rule.selector).toBe('#jobs');
    expect(built.rule.itemTag).toBe('article');
    expect(built.rule.sampleProfile.tagName).toBe('ARTICLE');
    // Zero captured text values or URLs in persisted rule.
    const serialized = JSON.stringify(built.rule);
    expect(serialized).not.toContain('Frontend');
    expect(serialized).not.toContain('Northwind');
    expect(serialized).not.toContain('https://');

    // Detection finds matched cards and keeps promo ambiguous (excluded by default).
    const detected = detectRepeatedCandidatesForRule(built.rule, document);
    expect(detected.ok).toBe(true);
    if (detected.ok) {
      expect(detected.result.candidates.filter((c) => c.matchStatus === 'matched').length).toBe(2);
      const promo = detected.result.candidates.find((c) => c.matchStatus === 'ambiguous');
      if (promo) expect(promo.included).toBe(false);
    }

    // Fail-closed: container missing
    document.querySelector('#jobs')!.id = 'jobs-renamed';
    expect(detectRepeatedCandidatesForRule(built.rule, document)).toEqual({
      ok: false,
      status: 'container-missing',
    });

    // Fail-closed: container ambiguous
    document.body.innerHTML = `
      <section class="job-list"><article class="job-card"><h3 class="title">A</h3></article></section>
      <section class="job-list"><article class="job-card"><h3 class="title">B</h3></article></section>
    `;
    expect(
      detectRepeatedCandidatesForRule({ ...built.rule, selector: 'section.job-list', strategy: 'class' }, document),
    ).toEqual({ ok: false, status: 'container-ambiguous' });

    // Fail-closed: no matching items (must NOT force first sibling to matched!)
    document.body.innerHTML = `
      <section id="jobs">
        <article class="completely-different"><span>X</span><span>Y</span><span>Z</span><span>W</span><div><span>1</span></div></article>
      </section>
    `;
    expect(detectRepeatedCandidatesForRule(built.rule, document)).toEqual({
      ok: false,
      status: 'no-matching-items',
    });

    // 2. Fragile container without classes gets a parentGuard and rejects altered parent structure.
    document.body.innerHTML = `
      <main>
        <p>Header</p>
        <div>
          <article><h3>T1</h3><p>C1</p></article>
          <article><h3>T2</h3><p>C2</p></article>
        </div>
      </main>
    `;
    const fragContainer = document.querySelector('main > div')!;
    const fragSample = fragContainer.querySelector('article')!;
    const fragRule = buildDurableContainerRule(fragContainer, fragSample, document);
    expect(fragRule.ok).toBe(true);
    if (!fragRule.ok) return;
    expect(fragRule.rule.parentGuard).toBeDefined();
    expect(detectRepeatedCandidatesForRule(fragRule.rule, document).ok).toBe(true);

    // Mutate sibling layout under <main> -> structural guard MUST fail closed!
    document.querySelector('main')!.prepend(document.createElement('section'));
    expect(detectRepeatedCandidatesForRule(fragRule.rule, document)).toEqual({
      ok: false,
      status: 'container-structure-mismatch',
    });

    // 3. Truncated sample profile (>64 descendants) is rejected at creation time.
    const hugeArticle = document.createElement('article');
    for (let i = 0; i < 70; i += 1) {
      hugeArticle.appendChild(document.createElement('span'));
    }
    const host = document.createElement('section');
    host.id = 'huge-list';
    host.appendChild(hugeArticle);
    document.body.appendChild(host);
    expect(buildDurableContainerRule(host, hugeArticle, document)).toEqual({
      ok: false,
      status: 'sample-profile-truncated',
    });

    // 4. Privacy checks on structural signatures.
    expect(isSafeStructuralSignature('DIV|H3.title|P.company')).toBe(true);
    expect(isSafeStructuralSignature('TD[c=2,r=1]|TD[c=1,r=1]')).toBe(true);
    expect(isSafeStructuralSignature('DIV.https://evil.example')).toBe(false);
    expect(isSafeStructuralSignature('DIV{aria-label=user@example.com}')).toBe(false);
    expect(isSafeStructuralSignature('DIV{data-testid=auth-token}')).toBe(false);
    expect(isSafeStructuralSignature('DIV\nSPAN')).toBe(false);
  });

  it('isolates manual vs template scope identity and re-verifies container DOM identity before extraction', () => {
    document.body.innerHTML = `
      <section id="jobs">
        <article class="job-card"><h3 class="title">Frontend</h3></article>
        <article class="job-card"><h3 class="title">Backend</h3></article>
      </section>
    `;
    const container = document.querySelector('#jobs')!;
    const sample = container.querySelector('.job-card')!;
    const rule = buildDurableContainerRule(container, sample, document);
    expect(rule.ok).toBe(true);
    if (!rule.ok) return;

    const fieldSel = resolveRelativeFieldSelector(sample.querySelector('h3.title')!, sample, 'https://example.com/jobs');
    expect(fieldSel.ok).toBe(true);
    const rules = [
      {
        id: 'f-title',
        name: 'Title',
        selector: fieldSel.selector!,
        strategy: fieldSel.strategy!,
        extractionType: 'visible-text' as const,
        dataType: 'text' as const,
        positionalChecks: fieldSel.positionalChecks,
      },
    ];

    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });

    // Manual scope MUST reject template extraction.
    const manualDet = ctrl.detect(sample, makeToken('man-1'));
    const manualIds = manualDet.snapshot!.candidates.map((c) => c.candidateId);
    ctrl.revalidate(manualDet.snapshot!.scopeSessionId, manualIds, true);
    expect(
      ctrl.extractRowsForTemplate(
        manualDet.snapshot!.scopeSessionId,
        manualIds,
        { templateId: 'ltpl_1', templateRevision: 1, templateName: 'Jobs', containerSelector: '#jobs', containerStrategy: 'id', containerWarnings: [] },
        rules,
        'https://example.com/jobs',
        'Jobs',
      ).status,
    ).toBe('template-scope-mismatch');

    // Template scope binds exact templateId + templateRevision and rejects manual extraction.
    const tplDet = ctrl.detectByRule(
      rule.rule,
      { templateId: 'ltpl_1', templateRevision: 1 },
      makeToken('tpl-1'),
    );
    expect(tplDet.ok).toBe(true);
    const tplIds = tplDet.snapshot!.candidates.map((c) => c.candidateId);
    expect(tplDet.snapshot!.templateId).toBe('ltpl_1');
    expect(tplDet.snapshot!.templateRevision).toBe(1);
    ctrl.revalidate(tplDet.snapshot!.scopeSessionId, tplIds, true);

    expect(
      ctrl.extractRows(tplDet.snapshot!.scopeSessionId, tplIds, rules, 'https://example.com/jobs', 'Jobs').status,
    ).toBe('template-scope-mismatch');

    // Wrong templateId or wrong revision rejected.
    expect(
      ctrl.extractRowsForTemplate(
        tplDet.snapshot!.scopeSessionId,
        tplIds,
        { templateId: 'ltpl_other', templateRevision: 1, templateName: 'Other', containerSelector: '#jobs', containerStrategy: 'id', containerWarnings: [] },
        rules,
        'https://example.com/jobs',
        'Jobs',
      ).status,
    ).toBe('template-scope-mismatch');
    expect(
      ctrl.extractRowsForTemplate(
        tplDet.snapshot!.scopeSessionId,
        tplIds,
        { templateId: 'ltpl_1', templateRevision: 2, templateName: 'Jobs', containerSelector: '#jobs', containerStrategy: 'id', containerWarnings: [] },
        rules,
        'https://example.com/jobs',
        'Jobs',
      ).status,
    ).toBe('template-scope-mismatch');

    // Valid template extraction succeeds and carries provenance.
    const okRes = ctrl.extractRowsForTemplate(
      tplDet.snapshot!.scopeSessionId,
      tplIds,
      { templateId: 'ltpl_1', templateRevision: 1, templateName: 'Jobs', containerSelector: '#jobs', containerStrategy: 'id', containerWarnings: [] },
      rules,
      'https://example.com/jobs',
      'Jobs',
    );
    expect(okRes.ok).toBe(true);
    if (okRes.ok) {
      expect(okRes.template).toEqual({
        templateId: 'ltpl_1',
        templateRevision: 1,
        templateName: 'Jobs',
      });
    }

    // Mutate container identity (replace #jobs with clone) -> container-mismatch!
    const clone = container.cloneNode(true) as Element;
    container.id = 'jobs-old';
    document.body.appendChild(clone);
    expect(
      ctrl.extractRowsForTemplate(
        tplDet.snapshot!.scopeSessionId,
        tplIds,
        { templateId: 'ltpl_1', templateRevision: 1, templateName: 'Jobs', containerSelector: '#jobs', containerStrategy: 'id', containerWarnings: [] },
        rules,
        'https://example.com/jobs',
        'Jobs',
      ).status,
    ).toBe('container-mismatch');
  });

  it('validates list template storage, isolates normalizedKeys, enforces transactional provenance, preserves retries after deletion, and keeps legacy hashes intact', async () => {
    document.body.innerHTML = `
      <section id="jobs">
        <article class="job-card"><h3 class="title">Frontend</h3><p class="company">Northwind</p></article>
      </section>
    `;
    const container = document.querySelector('#jobs')!;
    const sample = container.querySelector('.job-card')!;
    const built = buildDurableContainerRule(container, sample, document);
    if (!built.ok) throw new Error('expected rule');

    // Same name on same site allowed separately for Fields and List templates.
    const fTpl = await saveTemplate(
      {
        name: 'Jobs',
        siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
        fields: [
          {
            id: 'ft-1',
            name: 'Title',
            selector: 'h3.title',
            selectorStrategy: 'class',
            extractionType: 'visible-text',
            dataType: 'text',
            warnings: [],
          },
        ],
      },
      db,
    );
    const lTpl = await saveListTemplate(
      {
        name: 'Jobs',
        siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
        listContainer: built.rule,
        fields: [
          {
            id: 'lt-1',
            name: 'Title',
            selector: 'h3.title',
            strategy: 'class',
            extractionType: 'visible-text',
            dataType: 'text',
            warnings: [],
            positionalChecks: [],
          },
        ],
      },
      db,
    );
    expect(fTpl.ok && lTpl.ok).toBe(true);
    expect(fTpl.template!.normalizedKey).toBe(
      buildTemplateNormalizedKey({ origin: 'https://example.com', pathPrefix: '/jobs' }, 'Jobs', 'fields'),
    );
    expect(lTpl.template!.normalizedKey).toBe(
      buildTemplateNormalizedKey({ origin: 'https://example.com', pathPrefix: '/jobs' }, 'Jobs', 'list'),
    );
    expect(lTpl.template!.mode).toBe('list');
    expect(ListTemplateSchema.safeParse(lTpl.template).success).toBe(true);

    // Reject missing positional guard on bare-tag field and reject #id relative selector.
    expect(
      (
        await saveListTemplate(
          {
            name: 'Bad Guard',
            siteRule: { origin: 'https://example.com' },
            listContainer: built.rule,
            fields: [
              {
                id: 'lt-bad',
                name: 'Title',
                selector: 'h3',
                strategy: 'nth-of-type',
                extractionType: 'visible-text',
                dataType: 'text',
                warnings: ['fragile-selector'],
                positionalChecks: [],
              },
            ],
          },
          db,
        )
      ).status,
    ).toBe('validation-error');
    expect(
      (
        await saveListTemplate(
          {
            name: 'Bad ID',
            siteRule: { origin: 'https://example.com' },
            listContainer: built.rule,
            fields: [
              {
                id: 'lt-bad-id',
                name: 'Title',
                selector: '#card-1',
                strategy: 'class',
                extractionType: 'visible-text',
                dataType: 'text',
                warnings: [],
                positionalChecks: [],
              },
            ],
          },
          db,
        )
      ).status,
    ).toBe('validation-error');

    // Cross-mode management blocked in 4D.1.
    expect(
      (
        await updateTemplate(
          {
            id: lTpl.template!.id,
            expectedRevision: 1,
            name: 'Renamed',
            fields: [
              {
                id: 'lt-1',
                name: 'Title',
                selector: 'h3.title',
                selectorStrategy: 'class',
                extractionType: 'visible-text',
                dataType: 'text',
                warnings: [],
              },
            ],
          },
          db,
        )
      ).ok,
    ).toBe(false);
    // updateTemplate (Fields) still rejects list templates, and updateListTemplate rejects fields templates.
    expect(
      (
        await updateListTemplate(
          {
            id: fTpl.template!.id,
            expectedRevision: 1,
            name: 'Wrong Mode',
            listContainer: built.rule,
            fields: [
              {
                id: 'ft-1',
                name: 'Title',
                selector: 'h3.title',
                strategy: 'class',
                extractionType: 'visible-text',
                dataType: 'text',
                warnings: [],
                positionalChecks: [],
              },
            ],
          },
          db,
        )
      ).ok,
    ).toBe(false);

    // saveFieldsRecord rejects list template provenance.
    expect(
      (
        await saveFieldsRecord(
          {
            operationId: 'fop_wrong_tpl_mode',
            target: { kind: 'new', name: 'Fields DS' },
            title: 'Jobs',
            columns: [{ id: 'lt-1', name: 'Title', extractionType: 'visible-text', dataType: 'text' }],
            values: [{ fieldId: 'lt-1', value: 'Frontend', status: 'ok', rawValue: null, warnings: [] }],
            warnings: [],
            sanitizedUrl: 'https://example.com/jobs/1',
            capturedAt: '2026-12-28T17:00:00.000Z',
            template: {
              templateId: lTpl.template!.id,
              templateRevision: 1,
              templateName: 'Jobs',
            },
          },
          db,
        )
      ).status,
    ).toBe('validation-error');

    const baseBatch: SaveListBatchInput = {
      operationId: 'lop_tpl_1',
      target: { kind: 'new', name: 'Jobs Dataset' },
      title: 'Jobs Page 1',
      columns: [{ id: 'lt-1', name: 'Title', extractionType: 'visible-text', dataType: 'text' }],
      rows: [
        {
          rowIndex: 0,
          values: [{ fieldId: 'lt-1', value: 'Frontend', status: 'ok', rawValue: null, warnings: [] }],
          warnings: [],
        },
      ],
      confirmedCount: 1,
      skippedCount: 0,
      warnings: [],
      sanitizedUrl: 'https://example.com/jobs/1',
      capturedAt: '2026-12-28T17:00:00.000Z',
      template: {
        templateId: lTpl.template!.id,
        templateRevision: 1,
        templateName: 'Jobs',
      },
    };

    // Wrong site / wrong mode / wrong revision rejected transactionally.
    expect((await saveListBatch({ ...baseBatch, operationId: 'lop_bad_site', sanitizedUrl: 'https://other.example/jobs' }, db)).status).toBe('validation-error');
    expect(
      (
        await saveListBatch(
          {
            ...baseBatch,
            operationId: 'lop_bad_mode',
            template: { templateId: fTpl.template!.id, templateRevision: 1, templateName: 'Jobs' },
          },
          db,
        )
      ).status,
    ).toBe('validation-error');

    // Save batch from page 1, then append batch from compatible page 2 to the SAME dataset.
    const batch1 = await saveListBatch(baseBatch, db);
    expect(batch1.ok).toBe(true);
    const batch2 = await saveListBatch(
      {
        ...baseBatch,
        operationId: 'lop_tpl_2',
        target: { kind: 'existing', datasetId: batch1.dataset!.id },
        title: 'Jobs Page 2',
        sanitizedUrl: 'https://example.com/jobs/2',
        rows: [
          {
            rowIndex: 0,
            values: [{ fieldId: 'lt-1', value: 'Backend', status: 'ok', rawValue: null, warnings: [] }],
            warnings: [],
          },
        ],
      },
      db,
    );
    expect(batch2.ok).toBe(true);
    expect(batch2.dataset?.recordCount).toBe(2);

    // Export includes template provenance on template-saved list records.
    const stored = (await listRecordsByDataset(batch1.dataset!.id, db)) as StoredListRecord[];
    const jsonExport = JSON.parse(formatExportJson(batch2.dataset!, stored, 'dataset'));
    expect(jsonExport.records[0].template).toEqual({
      templateId: lTpl.template!.id,
      templateRevision: 1,
      templateName: 'Jobs',
    });
    const mdExport = formatExportMarkdown(batch2.dataset!, stored, 'dataset');
    expect(mdExport).toContain('- Template: Jobs (rev 1)');

    // Delete template directly -> NEW save blocked, completed retry STILL succeeds idempotently!
    await db.templates.delete(lTpl.template!.id);
    expect((await saveListBatch({ ...baseBatch, operationId: 'lop_after_del' }, db)).status).toBe('validation-error');
    const retryAfterDelete = await saveListBatch(baseBatch, db);
    expect(retryAfterDelete.ok).toBe(true);
    expect(retryAfterDelete.alreadySaved).toBe(true);

    // Slice 4C non-template list hash shape stays unchanged when template is omitted.
    const withoutTemplate = { ...baseBatch };
    delete withoutTemplate.template;
    const h1 = await computeListSavePayloadHash(withoutTemplate);
    const h2 = await computeListSavePayloadHash(baseBatch);
    expect(h1).not.toBe(h2);
    expect((lTpl.template as ListTemplate).listContainer.selector).toBe('#jobs');
  });

  it('revalidates persisted container parentGuard before template extraction even when the same DOM node remains', () => {
    document.body.innerHTML = `
      <main>
        <p>Header</p>
        <div>
          <article class="card"><h3 class="title">T1</h3><p class="company">C1</p></article>
          <article class="card"><h3 class="title">T2</h3><p class="company">C2</p></article>
        </div>
      </main>
    `;
    const container = document.querySelector('main > div')!;
    const sample = container.querySelector('article')!;
    const built = buildDurableContainerRule(container, sample, document);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.rule.parentGuard).toBeDefined();

    const fieldSel = resolveRelativeFieldSelector(
      sample.querySelector('h3.title')!,
      sample,
      'https://example.com/jobs',
    );
    expect(fieldSel.ok).toBe(true);
    const rules = [
      {
        id: 'f-title',
        name: 'Title',
        selector: fieldSel.selector!,
        strategy: fieldSel.strategy!,
        extractionType: 'visible-text' as const,
        dataType: 'text' as const,
        positionalChecks: fieldSel.positionalChecks,
      },
    ];

    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });
    const det = ctrl.detectByRule(
      built.rule,
      { templateId: 'ltpl_frag', templateRevision: 1 },
      makeToken('frag-1'),
    );
    expect(det.ok).toBe(true);
    const ids = det.snapshot!.candidates.map((c) => c.candidateId);
    ctrl.revalidate(det.snapshot!.scopeSessionId, ids, true);

    // Mutate sibling layout under <main> while keeping the exact same container node and selector match.
    const extra = document.createElement('section');
    document.querySelector('main')!.appendChild(extra);

    const res = ctrl.extractRowsForTemplate(
      det.snapshot!.scopeSessionId,
      ids,
      {
        templateId: 'ltpl_frag',
        templateRevision: 1,
        templateName: 'Fragile Jobs',
        containerSelector: built.rule.selector,
        containerStrategy: built.rule.strategy,
        containerWarnings: built.rule.warnings,
        parentGuard: built.rule.parentGuard,
      },
      rules,
      'https://example.com/jobs',
      'Jobs',
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe('container-mismatch');
  });

  it('strictly validates structural signatures and rejects silently truncated tag maps', () => {
    // Reject unknown attributes like value=..., sensitive/dynamic values, bad delimiters, and invalid spans.
    expect(isSafeStructuralSignature('DIV{value=Private text}')).toBe(false);
    expect(isSafeStructuralSignature('DIV{data-private=abc}')).toBe(false);
    expect(isSafeStructuralSignature('DIV{href=example.com}')).toBe(false);
    expect(isSafeStructuralSignature('DIV{role=button;role=link}')).toBe(false);
    expect(isSafeStructuralSignature('DIV{role=button;}')).toBe(false);
    expect(isSafeStructuralSignature('DIV{}')).toBe(false);
    expect(isSafeStructuralSignature('DIV{role=a=b}')).toBe(false);
    expect(isSafeStructuralSignature('DIV{data-testid=987654}')).toBe(false);
    expect(isSafeStructuralSignature('DIV{aria-label=abc123def456ghi789jkl012}')).toBe(false);
    expect(isSafeStructuralSignature('DIV.css-abc123')).toBe(false);
    expect(isSafeStructuralSignature('DIV.123')).toBe(false);
    expect(isSafeStructuralSignature('DIV..title')).toBe(false);
    expect(isSafeStructuralSignature('DIV|')).toBe(false);
    expect(isSafeStructuralSignature('DIV||SPAN')).toBe(false);
    expect(isSafeStructuralSignature('DIV[c=1,r=1]')).toBe(false);
    expect(isSafeStructuralSignature('TD[c=0,r=1]')).toBe(false);
    expect(isSafeStructuralSignature('TD[c=1,r=1001]')).toBe(false);
    expect(isSafeStructuralSignature('TD[c=01,r=1]')).toBe(false);

    // Valid signatures remain accepted.
    expect(isSafeStructuralSignature('DIV|H3.title|P.company')).toBe(true);
    expect(isSafeStructuralSignature('TD.cell[c=2,r=1]|TH{role=columnheader}[c=1,r=1]')).toBe(true);
    expect(isSafeStructuralSignature('ARTICLE{data-testid=job-card;aria-label=Job card}')).toBe(true);

    // Sample profile with > 32 distinct child tags (total visited <= 64) must NOT be silently sliced.
    const host = document.createElement('section');
    host.id = 'many-tags';
    const card = document.createElement('article');
    for (let i = 0; i < 34; i += 1) {
      card.appendChild(document.createElement(`x-tag-${i}`));
    }
    host.appendChild(card);
    document.body.appendChild(host);
    expect(buildDurableContainerRule(host, card, document)).toEqual({
      ok: false,
      status: 'sample-profile-truncated',
    });

    // PersistedStructuralProfileSchema must reject duplicate tag keys and sum > 64.
    expect(
      PersistedStructuralProfileSchema.safeParse({
        tagName: 'ARTICLE',
        childTagCounts: [
          ['SPAN', 2],
          ['SPAN', 3],
        ],
        maxDepth: 1,
        tableRow: null,
      }).success,
    ).toBe(false);
    expect(
      PersistedStructuralProfileSchema.safeParse({
        tagName: 'ARTICLE',
        childTagCounts: [
          ['DIV', 40],
          ['SPAN', 30],
        ],
        maxDepth: 1,
        tableRow: null,
      }).success,
    ).toBe(false);
  });

  it('retains snake_case item classes and extracts all catalog cards across varying sibling presentation classes', () => {
    const html = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/fixtures/catalog-grid.html'),
      'utf8',
    );
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    document.head.innerHTML = parsed.head.innerHTML;
    document.body.innerHTML = parsed.body.innerHTML;

    const listContainer = document.querySelector('ol.catalog_grid')!;
    const firstItem = listContainer.querySelector('li.grid_item')!;
    const ruleRes = buildDurableContainerRule(listContainer, firstItem, document);
    expect(ruleRes.ok).toBe(true);
    if (!ruleRes.ok) return;
    expect(ruleRes.rule.selector).toBe('ol.catalog_grid');
    expect(ruleRes.rule.itemStableClasses).toContain('grid_item');

    const titleSel = resolveRelativeFieldSelector(
      firstItem.querySelector('h3 > a')!,
      firstItem,
      'https://example.com/catalog',
    );
    const priceSel = resolveRelativeFieldSelector(
      firstItem.querySelector('.price_color')!,
      firstItem,
      'https://example.com/catalog',
    );
    expect(titleSel.ok).toBe(true);
    expect(priceSel.ok).toBe(true);
    expect(priceSel.strategy).toBe('class');
    expect(priceSel.selector).toBe('p.price_color');

    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });
    const det = ctrl.detectByRule(
      ruleRes.rule,
      { templateId: 'ltpl_cat', templateRevision: 1 },
      makeToken('cat-1'),
    );
    expect(det.ok).toBe(true);
    const ids = det.snapshot!.candidates.map((c) => c.candidateId);
    expect(ids).toHaveLength(5);
    ctrl.revalidate(det.snapshot!.scopeSessionId, ids, true);

    const ext = ctrl.extractRowsForTemplate(
      det.snapshot!.scopeSessionId,
      ids,
      {
        templateId: 'ltpl_cat',
        templateRevision: 1,
        templateName: 'Catalog',
        containerSelector: ruleRes.rule.selector,
        containerStrategy: ruleRes.rule.strategy,
        containerWarnings: ruleRes.rule.warnings,
        parentGuard: ruleRes.rule.parentGuard,
      },
      [
        {
          id: 'f-title',
          name: 'Title',
          selector: titleSel.selector!,
          strategy: titleSel.strategy!,
          extractionType: 'visible-text',
          dataType: 'text',
          warnings: titleSel.warnings,
          positionalChecks: titleSel.positionalChecks,
        },
        {
          id: 'f-price',
          name: 'Price',
          selector: priceSel.selector!,
          strategy: priceSel.strategy!,
          extractionType: 'visible-text',
          dataType: 'number',
          numberLocale: 'en',
          warnings: priceSel.warnings,
          positionalChecks: priceSel.positionalChecks,
        },
      ],
      'https://example.com/catalog',
      'Catalog',
    );
    expect(ext.ok).toBe(true);
    if (ext.ok) {
      expect(ext.rows.length).toBe(5);
      expect(ext.rows.every((r) => r.status === 'ok')).toBe(true);
      expect(ext.missingCellCount).toBe(0);
      expect(ext.errorCellCount).toBe(0);
    }
  });

  it('supports list template update, duplicate, delete with revision checks, stable field IDs, and historical provenance intact', async () => {
    document.body.innerHTML = `
      <section id="jobs">
        <article class="job-card"><h3 class="title">Frontend</h3><p class="company">Northwind</p></article>
      </section>
    `;
    const container = document.querySelector('#jobs')!;
    const sample = container.querySelector('.job-card')!;
    const built = buildDurableContainerRule(container, sample, document);
    if (!built.ok) throw new Error('expected rule');

    const saved = await saveListTemplate(
      {
        name: 'Jobs List',
        siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
        listContainer: built.rule,
        fields: [
          {
            id: 'lt-stable-1',
            name: 'Title',
            selector: 'h3.title',
            strategy: 'class',
            extractionType: 'visible-text',
            dataType: 'text',
            warnings: [],
            positionalChecks: [],
          },
        ],
      },
      db,
    );
    expect(saved.ok).toBe(true);
    const tpl = saved.template as ListTemplate;

    // Save a Fields template with the exact same name on the same site (list| key isolation).
    const sameNameFields = await saveTemplate(
      {
        name: 'Jobs List',
        siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
        fields: [
          {
            id: 'ft-1',
            name: 'Title',
            selector: 'h3.title',
            selectorStrategy: 'class',
            extractionType: 'visible-text',
            dataType: 'text',
            warnings: [],
          },
        ],
      },
      db,
    );
    expect(sameNameFields.ok).toBe(true);

    // Save a list batch referencing rev 1.
    const batch1 = await saveListBatch(
      {
        operationId: 'lop_4d2_1',
        target: { kind: 'new', name: 'Jobs Dataset 4D2' },
        title: 'Jobs',
        columns: [{ id: 'lt-stable-1', name: 'Title', extractionType: 'visible-text', dataType: 'text' }],
        rows: [
          {
            rowIndex: 0,
            values: [{ fieldId: 'lt-stable-1', value: 'Frontend', status: 'ok', rawValue: null, warnings: [] }],
            warnings: [],
          },
        ],
        confirmedCount: 1,
        skippedCount: 0,
        warnings: [],
        sanitizedUrl: 'https://example.com/jobs/1',
        capturedAt: '2026-12-29T07:00:00.000Z',
        template: { templateId: tpl.id, templateRevision: 1, templateName: tpl.name },
      },
      db,
    );
    expect(batch1.ok).toBe(true);

    // No-op update must NOT bump revision.
    const noop = await updateListTemplate(
      {
        id: tpl.id,
        expectedRevision: 1,
        name: 'Jobs List',
        pathPrefix: '/jobs',
        listContainer: tpl.listContainer,
        fields: tpl.fields,
      },
      db,
    );
    expect(noop.ok).toBe(true);
    expect(noop.status).toBe('no-changes');
    expect(noop.template?.revision).toBe(1);

    // Missing required positionalChecks on bare-tag leaf must fail validation.
    const badGuard = await updateListTemplate(
      {
        id: tpl.id,
        expectedRevision: 1,
        name: 'Jobs List Updated',
        pathPrefix: '/jobs',
        listContainer: tpl.listContainer,
        fields: [
          {
            id: 'lt-stable-1',
            name: 'Title',
            selector: 'h3',
            strategy: 'nth-of-type',
            extractionType: 'visible-text',
            dataType: 'text',
            warnings: ['fragile-selector'],
            positionalChecks: [],
          },
        ],
      },
      db,
    );
    expect(badGuard.ok).toBe(false);
    expect(badGuard.status).toBe('validation-error');

    // Real update bumps revision to 2, keeps id/createdAt/origin/stable field ID.
    const updated = await updateListTemplate(
      {
        id: tpl.id,
        expectedRevision: 1,
        name: 'Jobs List v2',
        pathPrefix: '/jobs/open',
        listContainer: tpl.listContainer,
        fields: [
          {
            id: 'lt-stable-1',
            name: 'Title',
            selector: 'h3.title',
            strategy: 'class',
            extractionType: 'visible-text',
            dataType: 'text',
            warnings: [],
            positionalChecks: [],
          },
        ],
      },
      db,
    );
    expect(updated.ok).toBe(true);
    expect(updated.status).toBe('saved');
    const rev2 = updated.template as ListTemplate;
    expect(rev2.id).toBe(tpl.id);
    expect(rev2.revision).toBe(2);
    expect(rev2.createdAt).toBe(tpl.createdAt);
    expect(rev2.siteRule).toEqual({ origin: 'https://example.com', pathPrefix: '/jobs/open' });
    expect(rev2.fields[0]!.id).toBe('lt-stable-1');

    // Stale expectedRevision returns revision-conflict without overwriting.
    const stale = await updateListTemplate(
      {
        id: tpl.id,
        expectedRevision: 1,
        name: 'Should Fail',
        pathPrefix: '/jobs',
        listContainer: tpl.listContainer,
        fields: tpl.fields,
      },
      db,
    );
    expect(stale.ok).toBe(false);
    expect(stale.status).toBe('revision-conflict');
    expect((await db.templates.get(tpl.id))?.name).toBe('Jobs List v2');

    // Duplicate creates new ltpl_* ID at revision 1 with preserved stable field IDs & container rule.
    const dup = await duplicateTemplate({ id: tpl.id }, db);
    expect(dup.ok).toBe(true);
    const copy = dup.template as ListTemplate;
    expect(copy.id).not.toBe(tpl.id);
    expect(copy.mode).toBe('list');
    expect(copy.revision).toBe(1);
    expect(copy.name).toBe('Jobs List v2 (copy)');
    expect(copy.fields[0]!.id).toBe('lt-stable-1');
    expect(copy.listContainer).toEqual(rev2.listContainer);

    // Duplicate appends compatibly to the original dataset.
    const batch2 = await saveListBatch(
      {
        operationId: 'lop_4d2_2',
        target: { kind: 'existing', datasetId: batch1.dataset!.id },
        title: 'Jobs 2',
        columns: [{ id: 'lt-stable-1', name: 'Title', extractionType: 'visible-text', dataType: 'text' }],
        rows: [
          {
            rowIndex: 0,
            values: [{ fieldId: 'lt-stable-1', value: 'Backend', status: 'ok', rawValue: null, warnings: [] }],
            warnings: [],
          },
        ],
        confirmedCount: 1,
        skippedCount: 0,
        warnings: [],
        sanitizedUrl: 'https://example.com/jobs/open/2',
        capturedAt: '2026-12-29T07:05:00.000Z',
        template: { templateId: copy.id, templateRevision: 1, templateName: copy.name },
      },
      db,
    );
    expect(batch2.ok).toBe(true);
    expect(batch2.dataset?.recordCount).toBe(2);

    // Delete with stale revision fails; correct revision deletes only template (records & provenance untouched).
    expect((await deleteTemplate({ id: tpl.id, expectedRevision: 1 }, db)).status).toBe('revision-conflict');
    expect((await deleteTemplate({ id: tpl.id, expectedRevision: 2 }, db)).status).toBe('deleted');
    const recordsAfterDelete = (await listRecordsByDataset(batch1.dataset!.id, db)) as StoredListRecord[];
    expect(recordsAfterDelete).toHaveLength(2);
    expect(recordsAfterDelete.find((r) => r.batchOperationId === 'lop_4d2_1')?.template).toEqual({
      templateId: tpl.id,
      templateRevision: 1,
      templateName: 'Jobs List',
    });
    expect(recordsAfterDelete.find((r) => r.batchOperationId === 'lop_4d2_2')?.template).toEqual({
      templateId: copy.id,
      templateRevision: 1,
      templateName: copy.name,
    });
  });

  it('revalidates relative list field rules strictly inside the confirmed sample card', () => {
    document.body.innerHTML = `
      <section>
        <article class="product_pod">
          <p class="star-rating One"></p>
          <h3><a>Guide</a></h3>
          <p class="price_color">19.99</p>
          <span class="dup">A</span>
          <span class="dup">B</span>
          <span class="hidden-note" style="display: none">Hidden</span>
        </article>
      </section>
    `;
    const sample = document.querySelector('article.product_pod')!;
    const h3LinkSel = resolveRelativeFieldSelector(
      sample.querySelector('h3 > a')!,
      sample,
      'https://example.com/catalog',
    );
    expect(h3LinkSel.ok).toBe(true);

    // Mutate only the non-target sibling presentation class to verify tolerance during revalidation.
    sample.querySelector('.star-rating')!.className = 'star-rating Five';

    const results = revalidateListFieldRules(
      sample,
      [
        { id: 'f-self', name: 'Card', selector: ':self', strategy: 'self', extractionType: 'visible-text', dataType: 'text' },
        { id: 'f-title', name: 'Title', selector: h3LinkSel.selector!, strategy: h3LinkSel.strategy!, extractionType: 'visible-text', dataType: 'text', positionalChecks: h3LinkSel.positionalChecks },
        { id: 'f-price', name: 'Price', selector: 'p.price_color', strategy: 'class', extractionType: 'visible-text', dataType: 'number', numberLocale: 'en' },
        { id: 'f-miss', name: 'Missing', selector: 'span.nope', strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
        { id: 'f-ambig', name: 'Ambig', selector: 'span.dup', strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
        { id: 'f-hid', name: 'Hidden', selector: 'span.hidden-note', strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
        { id: 'f-bad', name: 'Bad', selector: '#card-1', strategy: 'class', extractionType: 'visible-text', dataType: 'text' },
        { id: 'f-pos', name: 'NoGuard', selector: 'h3 > a', strategy: 'nth-of-type', extractionType: 'visible-text', dataType: 'text', positionalChecks: [] },
      ],
      'https://example.com/catalog',
    );

    const byId = Object.fromEntries(results.map((r) => [r.fieldId, r]));
    expect(byId['f-self']!.status).toBe('ok');
    expect(byId['f-title']!.status).toBe('ok');
    expect(byId['f-title']!.textPreview).toBe('Guide');
    expect(byId['f-price']!.status).toBe('ok');
    expect(byId['f-price']!.textPreview).toBe('19.99');
    expect(byId['f-miss']!.status).toBe('missing');
    expect(byId['f-ambig']!.status).toBe('ambiguous');
    expect(byId['f-ambig']!.matchCount).toBe(2);
    expect(byId['f-hid']!.status).toBe('excluded-target');
    expect(byId['f-bad']!.status).toBe('invalid-selector');
    expect(byId['f-pos']!.status).toBe('positional-mismatch');
  });

  it('enforces explicit repair scope purpose across stepping, rejects cross-purpose extraction/revalidation, and re-verifies sample parenting and confirmation', () => {
    document.body.innerHTML = `
      <section id="jobs">
        <article class="job-card"><h3 class="title">Frontend</h3><p class="company">Northwind</p></article>
        <article class="job-card"><h3 class="title">Backend</h3><p class="company">Harbor</p></article>
      </section>
    `;
    const sample = document.querySelector('.job-card')!;
    const company = sample.querySelector('.company')!;
    const rules = [
      { id: 'f1', name: 'Title', selector: 'h3.title', strategy: 'class' as const, extractionType: 'visible-text' as const, dataType: 'text' as const },
    ];
    const ctrl = createListScopeOverlayController({ onCancel: vi.fn() });

    // 1. Ordinary manual scope MUST reject revalidateFields!
    const manDet = ctrl.detect(sample, makeToken('man-iso'));
    const manIds = manDet.snapshot!.candidates.map((c) => c.candidateId);
    ctrl.revalidate(manDet.snapshot!.scopeSessionId, manIds, true);
    expect(
      ctrl.revalidateFields(manDet.snapshot!.scopeSessionId, rules, 'https://example.com/jobs').ok,
    ).toBe(false);

    // 2. Sample-based repair scope MUST preserve 'repair' purpose through STEP_LIST_SCOPE ('up').
    const repDet = (
      ctrl.detect as unknown as (
        el: Element,
        tok: PageContextToken,
        msgs?: unknown,
        purpose?: 'manual' | 'repair',
      ) => ReturnType<typeof ctrl.detect>
    )(company, makeToken('rep-iso'), undefined, 'repair');
    expect(repDet.ok).toBe(true);
    const stepped = ctrl.step('up', repDet.snapshot!.scopeSessionId, makeToken('rep-iso'));
    expect(stepped.ok).toBe(true);
    expect(stepped.snapshot!.itemTag).toBe('article');
    const repIds = stepped.snapshot!.candidates.map((c) => c.candidateId);
    ctrl.revalidate(stepped.snapshot!.scopeSessionId, repIds, true);

    // Manual extraction MUST reject the repair scope!
    expect(
      ctrl.extractRows(stepped.snapshot!.scopeSessionId, repIds, rules, 'https://example.com/jobs', 'Jobs').status,
    ).toBe('template-scope-mismatch');
    // Template extraction MUST reject the repair scope!
    expect(
      ctrl.extractRowsForTemplate(
        stepped.snapshot!.scopeSessionId,
        repIds,
        {
          templateId: 'ltpl_1',
          templateRevision: 1,
          templateName: 'Jobs',
          containerSelector: '#jobs',
          containerStrategy: 'id',
          containerWarnings: [],
        },
        rules,
        'https://example.com/jobs',
        'Jobs',
      ).status,
    ).toBe('template-scope-mismatch');
    // Repair revalidation succeeds when sample is connected, visible, parented, and confirmed.
    expect(
      ctrl.revalidateFields(stepped.snapshot!.scopeSessionId, rules, 'https://example.com/jobs').ok,
    ).toBe(true);

    // Move sample outside container -> revalidateFields MUST fail closed!
    document.body.appendChild(sample);
    expect(
      ctrl.revalidateFields(stepped.snapshot!.scopeSessionId, rules, 'https://example.com/jobs').ok,
    ).toBe(false);
  });
});
