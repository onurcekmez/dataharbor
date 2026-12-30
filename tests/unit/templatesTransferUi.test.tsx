import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initI18n, i18next } from '../../src/i18n';
import { TemplatesView } from '../../src/ui/TemplatesView';
import { ExportPanel } from '../../src/ui/ExportPanel';
import { TEMPLATE_PREVIEW_MAX_CHARS } from '../../src/ui/TemplateTransferPanel';
import { resetTemplateImportCoordinatorForTests } from '../../src/ui/templateImportCoordinator';
import { TEMPLATE_TRANSFER_FORMAT } from '../../src/core/contracts/templateTransfer';
import type { Template } from '../../src/core/contracts/templates';
import type { Dataset, StoredRecord } from '../../src/core/contracts/storage';

const mockChrome = {
  runtime: {
    sendMessage: vi.fn(),
  },
};

// @ts-expect-error test mock
globalThis.chrome = mockChrome;

const mockWriteText = vi.fn<(_text: string) => Promise<void>>();
Object.defineProperty(globalThis.navigator, 'clipboard', {
  configurable: true,
  value: { writeText: mockWriteText },
});

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeFieldsTemplate(id: string, name: string): Template {
  return {
    id,
    schemaVersion: 1,
    revision: 1,
    name,
    normalizedKey: `https://example.com|/jobs|${name.toLocaleLowerCase('en-US')}`,
    mode: 'fields',
    siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
    fields: [
      {
        id: 'f_title',
        name: 'Title',
        selector: 'h1.title',
        selectorStrategy: 'class',
        extractionType: 'visible-text',
        dataType: 'text',
        warnings: ['fragile-selector'],
      },
    ],
    createdAt: '2026-12-30T10:00:00.000Z',
    updatedAt: '2026-12-30T10:00:00.000Z',
  };
}

function getButton(container: HTMLElement, label: string): HTMLButtonElement {
  const btn = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  ) as HTMLButtonElement | undefined;
  if (!btn) {
    throw new Error(`Button not found: ${label}`);
  }
  return btn;
}

describe('TemplateTransferPanel & TemplatesView transfer UI', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await initI18n('en');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    mockChrome.runtime.sendMessage.mockReset();
    mockWriteText.mockReset();
    mockWriteText.mockResolvedValue(undefined);
    resetTemplateImportCoordinatorForTests();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-url');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function renderTemplates(templates: Template[], onRefresh = vi.fn().mockResolvedValue(undefined)) {
    return (
      <TemplatesView
        templates={templates}
        loading={false}
        busy={false}
        saveLocked={false}
        currentPageUrl={null}
        canInteract={false}
        editingDraft={null}
        editingListDraft={null}
        listRepairScope={null}
        listRepairBusy={false}
        listRepairPickingContainer={false}
        listRepairPickingFieldId={null}
        listRepairClearFailed={false}
        repairingFieldId={null}
        testingTemplateFieldId={null}
        deletingTemplateId={null}
        feedback={null}
        onRefresh={onRefresh}
        onStartEdit={vi.fn()}
        onDuplicate={vi.fn()}
        onRequestDelete={vi.fn()}
        onCancelDelete={vi.fn()}
        onConfirmDelete={vi.fn()}
        onUpdateDraftName={vi.fn()}
        onUpdateDraftPathPrefix={vi.fn()}
        onTogglePathScopeConfirm={vi.fn()}
        onAddDraftField={vi.fn()}
        onRenameDraftField={vi.fn()}
        onUpdateDraftFieldType={vi.fn()}
        onMoveDraftField={vi.fn()}
        onRemoveDraftField={vi.fn()}
        onStartRepairSelector={vi.fn()}
        onCancelRepairSelector={vi.fn()}
        onUpdateDraftFieldSelector={vi.fn()}
        onTestDraftFieldSelector={vi.fn()}
        onSaveDraft={vi.fn()}
        onRequestCancelEdit={vi.fn()}
        onConfirmDiscardEdit={vi.fn()}
        onKeepEditing={vi.fn()}
        onStartRepairListContainer={vi.fn()}
        onCancelRepairListContainer={vi.fn()}
        onDetectCurrentListContainer={vi.fn()}
        onStepListRepairScope={vi.fn()}
        onToggleListRepairPartialConfirm={vi.fn()}
        onConfirmListRepairContainer={vi.fn()}
        onClearListRepairScope={vi.fn()}
        onVerifyListDraftFields={vi.fn()}
        onStartRepairListField={vi.fn()}
        onCancelRepairListField={vi.fn()}
      />
    );
  }

  it('exports via EXPORT_TEMPLATES IPC, truncates preview display only, warns about sensitive rules, and copies full JSON', async () => {
    const tpl = makeFieldsTemplate('tpl_1', 'Job Card');
    const longJson = JSON.stringify(
      {
        format: TEMPLATE_TRANSFER_FORMAT,
        schemaVersion: 1,
        exportedAt: '2026-12-30T12:00:00.000Z',
        templates: [
          {
            mode: 'fields',
            name: 'Job Card',
            siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
            fields: [
              {
                id: 'f_title',
                name: 'Title',
                selector: 'h1.title',
                selectorStrategy: 'class',
                extractionType: 'visible-text',
                dataType: 'text',
                warnings: ['fragile-selector'],
              },
            ],
          },
        ],
      },
      null,
      2,
    ) + ' '.repeat(TEMPLATE_PREVIEW_MAX_CHARS);

    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string }) => {
      if (msg.type === 'EXPORT_TEMPLATES') {
        return Promise.resolve({
          ok: true,
          status: 'exported',
          bundle: JSON.parse(longJson.trim()),
          json: longJson,
          byteLength: longJson.length,
          templateCount: 1,
          totalFields: 1,
          filename: 'dataharbor-template-job-card.json',
        });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(renderTemplates([tpl]));
    });
    await act(async () => {
      getButton(container, 'Export JSON').click();
    });
    await flushPromises();

    // Sensitive-data warning and fragile rule badge visible before expanding JSON preview.
    expect(container.textContent).toContain('may themselves contain sensitive information');
    expect(container.textContent).toContain('Fragile selector');
    expect(getButton(container, 'Show preview').getAttribute('aria-expanded')).toBe('false');

    act(() => {
      getButton(container, 'Show preview').click();
    });
    expect(getButton(container, 'Hide preview').getAttribute('aria-expanded')).toBe('true');
    const pre = container.querySelector('.dh-export-preview')!;
    expect(pre.textContent!.length).toBe(TEMPLATE_PREVIEW_MAX_CHARS);
    expect(container.textContent).toContain('Copy and Download always export the complete file');

    await act(async () => {
      getButton(container, 'Copy').click();
    });
    await flushPromises();
    expect(mockWriteText).toHaveBeenCalledWith(longJson);
  });

  it('prevents overlapping clipboard writes between Dataset ExportPanel and TemplateTransferPanel via shared coordinator', async () => {
    let resolveCopy: (() => void) | null = null;
    mockWriteText.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );

    const tpl = makeFieldsTemplate('tpl_clip', 'Shared Clip');
    const ds: Dataset = {
      id: 'ds_clip',
      schemaVersion: 2,
      kind: 'text',
      name: 'Notes',
      normalizedKey: 'notes',
      recordCount: 1,
      createdAt: '2026-12-30T10:00:00.000Z',
      updatedAt: '2026-12-30T10:00:00.000Z',
    };
    const rec: StoredRecord = {
      id: 'rec_clip',
      schemaVersion: 2,
      recordKind: 'text',
      datasetId: 'ds_clip',
      runId: 'run_clip',
      operationId: 'op_clip',
      payloadHash: 'hash_clip',
      mode: 'page',
      strategy: 'readability',
      title: 'Note 1',
      text: 'Body text',
      isEdited: false,
      warnings: [],
      provenance: {
        sanitizedUrl: 'https://example.com/n',
        capturedAt: '2026-12-30T10:00:00.000Z',
        savedAt: '2026-12-30T10:00:00.000Z',
      },
    };

    mockChrome.runtime.sendMessage.mockResolvedValue({
      ok: true,
      status: 'exported',
      bundle: {
        format: TEMPLATE_TRANSFER_FORMAT,
        schemaVersion: 1,
        exportedAt: '2026-12-30T12:00:00.000Z',
        templates: [
          {
            mode: 'fields',
            name: 'Shared Clip',
            siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
            fields: [
              {
                id: 'f_title',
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
      },
      json: '{}',
      byteLength: 2,
      templateCount: 1,
      totalFields: 1,
      filename: 'dataharbor-template-shared-clip.json',
    });

    await act(async () => {
      root.render(
        <div>
          {renderTemplates([tpl])}
          <ExportPanel
            dataset={ds}
            records={[rec]}
            scope="dataset"
            selectedRecordId={null}
            recordsLoading={false}
            recordsError={null}
            recordsVersion={1}
          />
        </div>,
      );
    });
    await act(async () => {
      getButton(container, 'Export JSON').click();
    });
    await flushPromises();

    const copyButtons = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'Copy',
    ) as HTMLButtonElement[];
    expect(copyButtons).toHaveLength(2);

    // Start copy in TemplateTransferPanel -> Dataset ExportPanel Copy must also become disabled!
    await act(async () => {
      copyButtons[0]!.click();
    });
    const busyButtons = Array.from(container.querySelectorAll('button')).filter(
      (b) => b.textContent?.trim() === 'Copying...',
    ) as HTMLButtonElement[];
    expect(busyButtons).toHaveLength(2);
    expect(busyButtons[0]!.disabled).toBe(true);
    expect(busyButtons[1]!.disabled).toBe(true);

    await act(async () => {
      resolveCopy?.();
    });
    await flushPromises();
    expect(mockWriteText).toHaveBeenCalledTimes(1);
  });

  it('renders import preview safely as plain text, defaults conflicts to skip, requires fresh review on commit conflict, and translates TR', async () => {
    const existing = makeFieldsTemplate('tpl_existing', '<img src=x onerror=alert(1)>');
    const importJson = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: '<img src=x onerror=alert(1)>',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_title',
              name: '<script>window.__xss=1</script>',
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

    const onRefresh = vi.fn().mockResolvedValue(undefined);
    let importAttempts = 0;
    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string; payload?: { expectedBundleFingerprint?: string } }) => {
      if (msg.type === 'LIST_TEMPLATES') {
        return Promise.resolve({ ok: true, templates: [existing] });
      }
      if (msg.type === 'IMPORT_TEMPLATES') {
        importAttempts += 1;
        if (importAttempts === 1) {
          return Promise.resolve({
            ok: false,
            status: 'conflict',
            importedCount: 0,
            skippedCount: 0,
            importedTemplateIds: [],
            conflicts: [
              {
                index: 0,
                name: '<img src=x onerror=alert(1)>',
                mode: 'fields',
                origin: 'https://example.com',
                pathPrefix: '/jobs',
                existingTemplateId: 'tpl_existing',
                reason: 'stale-conflict',
              },
            ],
          });
        }
        return Promise.resolve({
          ok: true,
          status: 'imported',
          importedCount: 1,
          skippedCount: 0,
          importedTemplateIds: ['tpl_copy_1'],
          bundleFingerprint: msg.payload?.expectedBundleFingerprint,
        });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(renderTemplates([existing], onRefresh));
    });

    act(() => {
      getButton(container, 'Paste JSON instead').click();
    });
    const textarea = container.querySelector('textarea.dh-textarea') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, importJson);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton(container, 'Preview pasted JSON').click();
    });
    await flushPromises();

    // Never auto-saves; XSS payloads stay plain text, no <script> element created.
    expect(importAttempts).toBe(0);
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<script>window.__xss=1</script>');
    expect(container.textContent).toContain('never grants site permissions');
    expect(container.textContent).toContain('Name conflict');

    // First submit is disabled while defaulted to Skip (0 items approved); switch to Save as copy -> 1 item approved.
    expect(getButton(container, 'Import approved (0)').disabled).toBe(true);
    const saveAsCopyRadio = Array.from(container.querySelectorAll('input[type="radio"]'))[1] as HTMLInputElement;
    act(() => {
      saveAsCopyRadio.click();
    });
    expect(getButton(container, 'Import approved (1)').disabled).toBe(false);

    // First submit triggers commit-time conflict -> requiresFreshReview disables submit until acknowledged.
    await act(async () => {
      getButton(container, 'Import approved (1)').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Review the updated conflicts');
    expect(getButton(container, 'Import approved (1)').disabled).toBe(true);

    act(() => {
      getButton(container, 'Review updated conflicts').click();
    });
    expect(getButton(container, 'Import approved (1)').disabled).toBe(false);

    await act(async () => {
      getButton(container, 'Import approved (1)').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Import completed: 1 imported, 0 skipped.');
    expect(onRefresh).toHaveBeenCalled();

    // Switch to Turkish and verify localized headings render cleanly.
    await act(async () => {
      await i18next.changeLanguage('tr');
    });
    expect(container.textContent).toContain('Şablon içe / dışa aktar (JSON)');
    expect(container.textContent).toContain('Aktarım v1');
  });

  it('disables import submission when all conflicted templates are set to skip', async () => {
    const existing = makeFieldsTemplate('tpl_skip_only', 'Only Conflict');
    const json = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: 'Only Conflict',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_title',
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
    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string }) => {
      if (msg.type === 'LIST_TEMPLATES') {
        return Promise.resolve({ ok: true, templates: [existing] });
      }
      return Promise.resolve({ ok: true });
    });
    await act(async () => {
      root.render(renderTemplates([existing]));
    });
    act(() => {
      getButton(container, 'Paste JSON instead').click();
    });
    const textarea = container.querySelector('textarea.dh-textarea') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, json);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton(container, 'Preview pasted JSON').click();
    });
    await flushPromises();
    expect(getButton(container, 'Import approved (0)').disabled).toBe(true);
  });

  it('preserves prior Skip decisions across multi-conflict responses and prevents unsafe retry after IPC rejection', async () => {
    const existingA = makeFieldsTemplate('tpl_a', 'Template A');
    const existingB = makeFieldsTemplate('tpl_b', 'Template B');
    const bundleJson = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: 'Template A',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_a',
              name: 'Title',
              selector: 'h1.a',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
        {
          mode: 'fields',
          name: 'Template B',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_b',
              name: 'Title',
              selector: 'h1.b',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
        {
          mode: 'fields',
          name: 'Template C',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_c',
              name: 'Title',
              selector: 'h1.c',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      ],
    });

    const submittedDecisions: Array<Array<{ index: number; action: string; expectedExistingTemplateId?: string }>> = [];
    let attempt = 0;
    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string; payload?: { decisions: Array<{ index: number; action: string; expectedExistingTemplateId?: string }> } }) => {
      if (msg.type === 'LIST_TEMPLATES') {
        return Promise.resolve({ ok: true, templates: [existingA, existingB] });
      }
      if (msg.type === 'IMPORT_TEMPLATES') {
        attempt += 1;
        submittedDecisions.push(msg.payload?.decisions ?? []);
        if (attempt === 1) {
          // Conflict ONLY returned for index 1 (Template B); index 0 (Template A) must stay Skipped!
          return Promise.resolve({
            ok: false,
            status: 'conflict',
            importedCount: 0,
            skippedCount: 0,
            importedTemplateIds: [],
            conflicts: [
              {
                index: 1,
                name: 'Template B',
                mode: 'fields',
                origin: 'https://example.com',
                pathPrefix: '/jobs',
                existingTemplateId: 'tpl_b',
                reason: 'rename-conflict',
                targetExistingTemplateId: 'tpl_target_other',
              },
            ],
          });
        }
        return Promise.reject(new Error('channel-closed'));
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(renderTemplates([existingA, existingB]));
    });
    act(() => {
      getButton(container, 'Paste JSON instead').click();
    });
    const textarea = container.querySelector('textarea.dh-textarea') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, bundleJson);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton(container, 'Preview pasted JSON').click();
    });
    await flushPromises();

    // Template A & B default to skip, Template C is new -> count is 1.
    expect(getButton(container, 'Import approved (1)').disabled).toBe(false);

    await act(async () => {
      getButton(container, 'Import approved (1)').click();
    });
    await flushPromises();

    // After partial conflict response, Template A MUST still be conflicted & skipped (count MUST stay 1, never jump to 2!).
    expect(container.textContent).toContain('Import approved (1)');
    expect(container.textContent).not.toContain('Import approved (2)');

    // Acknowledge conflicts, then submit again -> IPC rejects (uncertain outcome).
    act(() => {
      getButton(container, 'Review updated conflicts').click();
    });
    await act(async () => {
      getButton(container, 'Import approved (1)').click();
    });
    await flushPromises();

    expect(submittedDecisions[1]?.find((d) => d.index === 0)?.action).toBe('skip');
    expect(submittedDecisions[1]?.find((d) => d.index === 1)?.expectedExistingTemplateId).toBe('tpl_b');
    // After uncertain IPC rejection, submit must be blocked until refreshed/re-reviewed.
    expect(getButton(container, 'Import approved (1)').disabled).toBe(true);
  });

  it('allows inspecting full export JSON beyond 16,000 characters', async () => {
    const tpl = makeFieldsTemplate('tpl_full', 'Large Export');
    const longJson = JSON.stringify(
      {
        format: TEMPLATE_TRANSFER_FORMAT,
        schemaVersion: 1,
        exportedAt: '2026-12-30T12:00:00.000Z',
        templates: [
          {
            mode: 'fields',
            name: 'Large Export',
            siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
            fields: [
              {
                id: 'f_title',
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
      },
      null,
      2,
    ) + '\n' + ' '.repeat(TEMPLATE_PREVIEW_MAX_CHARS + 50);

    mockChrome.runtime.sendMessage.mockResolvedValue({
      ok: true,
      status: 'exported',
      bundle: JSON.parse(longJson.trim()),
      json: longJson,
      byteLength: longJson.length,
      templateCount: 1,
      totalFields: 1,
      filename: 'dataharbor-template-large-export.json',
    });

    await act(async () => {
      root.render(renderTemplates([tpl]));
    });
    await act(async () => {
      getButton(container, 'Export JSON').click();
    });
    await flushPromises();

    act(() => {
      getButton(container, 'Show preview').click();
    });
    expect(container.querySelector('.dh-export-preview')!.textContent!.length).toBe(TEMPLATE_PREVIEW_MAX_CHARS);

    const showFullBtn = getButton(container, 'Show full JSON');
    act(() => {
      showFullBtn.click();
    });
    expect(container.querySelector('.dh-export-preview')!.textContent).toBe(longJson);
  });

  it('invalidates obsolete preview when paste input changes and ignores delayed file validation', async () => {
    const existing = makeFieldsTemplate('tpl_seq', 'Alpha');
    const validA = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: 'First Preview',
          siteRule: { origin: 'https://example.com' },
          fields: [
            {
              id: 'f_1',
              name: 'Title',
              selector: 'h1.first',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      ],
    });
    const validB = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: 'Second Preview',
          siteRule: { origin: 'https://example.com' },
          fields: [
            {
              id: 'f_2',
              name: 'Title',
              selector: 'h1.second',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      ],
    });

    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string }) => {
      if (msg.type === 'LIST_TEMPLATES') {
        return Promise.resolve({ ok: true, templates: [existing] });
      }
      return Promise.resolve({ ok: true });
    });
    await act(async () => {
      root.render(renderTemplates([existing]));
    });
    act(() => {
      getButton(container, 'Paste JSON instead').click();
    });
    const textarea = container.querySelector('textarea.dh-textarea') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, validA);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton(container, 'Preview pasted JSON').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('First Preview');

    // Editing the paste input MUST invalidate the obsolete preview immediately.
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, validB);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).not.toContain('First Preview');
    expect(container.textContent).not.toContain('Import approved');
  });

  it('ignores delayed file.text() reads and preserves uncertain import lock across unmount/remount', async () => {
    const existing = makeFieldsTemplate('tpl_um', 'Existing');
    let resolveSlowFile: ((val: string) => void) | null = null;
    const validSlow = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: 'Slow File Result',
          siteRule: { origin: 'https://example.com' },
          fields: [
            {
              id: 'f_slow',
              name: 'Title',
              selector: 'h1.slow',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      ],
    });
    const validNew = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: 'Newer Paste Result',
          siteRule: { origin: 'https://example.com' },
          fields: [
            {
              id: 'f_new',
              name: 'Title',
              selector: 'h1.new',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      ],
    });

    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string }) => {
      if (msg.type === 'LIST_TEMPLATES') {
        return Promise.resolve({ ok: true, templates: [existing] });
      }
      if (msg.type === 'IMPORT_TEMPLATES') {
        return Promise.resolve({ ok: 'not-a-boolean' }); // malformed IPC response -> uncertain lock
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(renderTemplates([existing]));
    });

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const slowFile = {
      size: validSlow.length,
      text: () => new Promise<string>((resolve) => { resolveSlowFile = resolve; }),
    };
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [slowFile] });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });

    // User switches to Paste JSON and previews validNew before slow file resolves.
    act(() => {
      getButton(container, 'Paste JSON instead').click();
    });
    const textarea = container.querySelector('textarea.dh-textarea') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, validNew);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton(container, 'Preview pasted JSON').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Newer Paste Result');

    // Now the delayed file read finishes — must NOT overwrite Newer Paste Result!
    await act(async () => {
      resolveSlowFile?.(validSlow);
    });
    await flushPromises();
    expect(container.textContent).toContain('Newer Paste Result');
    expect(container.textContent).not.toContain('Slow File Result');

    // Submit -> malformed IPC response triggers module-level uncertain lock.
    await act(async () => {
      getButton(container, 'Import approved (1)').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Import result is uncertain');

    // Unmount & remount -> uncertain lock MUST still be active!
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => {
      root.render(renderTemplates([existing]));
    });
    expect(container.textContent).toContain('Import result is uncertain');
    expect(getButton(container, 'Refresh templates and clear lock').disabled).toBe(false);

    // Explicit refresh clears the lock cleanly.
    await act(async () => {
      getButton(container, 'Refresh templates and clear lock').click();
    });
    await flushPromises();
    expect(container.textContent).not.toContain('Import result is uncertain');
  });

  it('enforces uncertainty lock inside coordinator, fails closed on refresh failure, and blocks stale refreshes', async () => {
    const coord = await import('../../src/ui/templateImportCoordinator');
    coord.resetTemplateImportCoordinatorForTests();
    coord.markTemplateImportUncertain('a'.repeat(64));
    // Coordinator itself must refuse acquisition while locked uncertain!
    expect(coord.tryAcquireTemplateImport()).toBeNull();

    const existing = makeFieldsTemplate('tpl_fc', 'Existing FC');
    let resolveSlowRefresh: ((val: unknown) => void) | null = null;
    let listCallCount = 0;

    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string }) => {
      if (msg.type === 'LIST_TEMPLATES') {
        listCallCount += 1;
        if (listCallCount === 1) {
          return Promise.reject(new Error('list-failed'));
        }
        return new Promise((resolve) => {
          resolveSlowRefresh = resolve;
        });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(renderTemplates([existing]));
    });
    expect(container.textContent).toContain('Import result is uncertain');

    // 1. Failed refresh must KEEP the uncertainty lock active.
    await act(async () => {
      getButton(container, 'Refresh templates and clear lock').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Import result is uncertain');
    expect(coord.tryAcquireTemplateImport()).toBeNull();

    // 2. Start a second refresh, then trigger a newer uncertainty lock before it resolves.
    await act(async () => {
      getButton(container, 'Refresh templates and clear lock').click();
    });
    coord.markTemplateImportUncertain('b'.repeat(64));
    await act(async () => {
      resolveSlowRefresh?.({ ok: true, templates: [existing] });
    });
    await flushPromises();
    // Stale refresh MUST NOT clear the newer uncertainty lock!
    expect(container.textContent).toContain('Import result is uncertain');
    expect(coord.tryAcquireTemplateImport()).toBeNull();
  });

  it('treats mismatched ok=true import responses as uncertain and keeps deleted conflicts skipped without obsolete IDs', async () => {
    const existing = makeFieldsTemplate('tpl_del_orig', 'Del Orig');
    const bundleJson = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: 'Del Orig',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_1',
              name: 'Title',
              selector: 'h1.a',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
        {
          mode: 'fields',
          name: 'New Item',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_2',
              name: 'Title',
              selector: 'h1.b',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      ],
    });

    const sentDecisions: Array<Array<{ index: number; action: string; expectedExistingTemplateId?: string | null }>> = [];
    let attempt = 0;
    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string; payload?: { decisions: Array<{ index: number; action: string; expectedExistingTemplateId?: string | null }> } }) => {
      if (msg.type === 'LIST_TEMPLATES') {
        // After preview, Del Orig was deleted from DB.
        return Promise.resolve({ ok: true, templates: [] });
      }
      if (msg.type === 'IMPORT_TEMPLATES') {
        attempt += 1;
        sentDecisions.push(msg.payload?.decisions ?? []);
        if (attempt === 1) {
          return Promise.resolve({
            ok: false,
            status: 'conflict',
            importedCount: 0,
            skippedCount: 0,
            importedTemplateIds: [],
            conflicts: [
              {
                index: 0,
                name: 'Del Orig',
                mode: 'fields',
                origin: 'https://example.com',
                pathPrefix: '/jobs',
                reason: 'stale-conflict',
              },
            ],
          });
        }
        // Contradictory ok=true response with wrong fingerprint & counts!
        return Promise.resolve({
          ok: true,
          status: 'imported',
          importedCount: 1,
          skippedCount: 1,
          importedTemplateIds: ['tpl_new_1'],
          bundleFingerprint: 'f'.repeat(64),
        });
      }
      return Promise.resolve({ ok: true });
    });

    await act(async () => {
      root.render(renderTemplates([existing]));
    });
    act(() => {
      getButton(container, 'Paste JSON instead').click();
    });
    const textarea = container.querySelector('textarea.dh-textarea') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, bundleJson);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // First preview sees existing Del Orig via LIST_TEMPLATES -> let's override temporarily.
    mockChrome.runtime.sendMessage.mockImplementationOnce(() =>
      Promise.resolve({ ok: true, templates: [existing] }),
    );
    await act(async () => {
      getButton(container, 'Preview pasted JSON').click();
    });
    await flushPromises();
    expect(getButton(container, 'Import approved (1)').disabled).toBe(false);

    await act(async () => {
      getButton(container, 'Import approved (1)').click();
    });
    await flushPromises();

    // Del Orig was deleted, so fresh review must preserve Skip WITH null (NOT obsolete 'tpl_del_orig').
    act(() => {
      getButton(container, 'Review updated conflicts').click();
    });
    await act(async () => {
      getButton(container, 'Import approved (1)').click();
    });
    await flushPromises();

    expect(sentDecisions[1]?.find((d) => d.index === 0)).toMatchObject({
      action: 'skip',
      expectedExistingTemplateId: null,
    });
    // Wrong fingerprint in ok=true response must trigger uncertainty lock!
    expect(container.textContent).toContain('Import result is uncertain');
  });

  it('invalidates pre-recovery previews across unmount/remount and blocks import while recovery refresh is in flight', async () => {
    const coord = await import('../../src/ui/templateImportCoordinator');
    coord.resetTemplateImportCoordinatorForTests();
    coord.markTemplateImportUncertain('c'.repeat(64));

    const existing = makeFieldsTemplate('tpl_rec', 'Existing Rec');
    const previewJson = JSON.stringify({
      format: TEMPLATE_TRANSFER_FORMAT,
      schemaVersion: 1,
      exportedAt: '2026-12-30T12:00:00.000Z',
      templates: [
        {
          mode: 'fields',
          name: 'Fresh Candidate',
          siteRule: { origin: 'https://example.com', pathPrefix: '/jobs' },
          fields: [
            {
              id: 'f_rec_1',
              name: 'Title',
              selector: 'h1.rec',
              selectorStrategy: 'class',
              extractionType: 'visible-text',
              dataType: 'text',
              warnings: [],
            },
          ],
        },
      ],
    });

    let resolveOldRefresh: ((val: unknown) => void) | null = null;
    let listCalls = 0;
    let importCalls = 0;

    mockChrome.runtime.sendMessage.mockImplementation((msg: { type: string }) => {
      if (msg.type === 'LIST_TEMPLATES') {
        listCalls += 1;
        if (listCalls === 1) {
          return new Promise((resolve) => {
            resolveOldRefresh = resolve;
          });
        }
        return Promise.resolve({ ok: true, templates: [existing] });
      }
      if (msg.type === 'IMPORT_TEMPLATES') {
        importCalls += 1;
        return Promise.resolve({ ok: true, status: 'imported' });
      }
      return Promise.resolve({ ok: true });
    });

    // 1. Mount panel with uncertain lock and start Refresh.
    await act(async () => {
      root.render(renderTemplates([existing]));
    });
    await act(async () => {
      getButton(container, 'Refresh templates and clear lock').click();
    });
    expect(listCalls).toBe(1);
    // Coordinator must block import acquisition while recovery refresh is in flight.
    expect(coord.tryAcquireTemplateImport()).toBeNull();

    // 2. Unmount while old LIST_TEMPLATES is still pending.
    act(() => root.unmount());

    // 3. Remount and prepare a new import preview while the old recovery refresh is still pending.
    root = createRoot(container);
    await act(async () => {
      root.render(renderTemplates([existing]));
    });
    act(() => {
      getButton(container, 'Paste JSON instead').click();
    });
    const textarea = container.querySelector('textarea.dh-textarea') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, previewJson);
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      getButton(container, 'Preview pasted JSON').click();
    });
    await flushPromises();
    expect(container.textContent).toContain('Fresh Candidate');

    // 4. Resolve the OLD panel's recovery refresh.
    await act(async () => {
      resolveOldRefresh?.({ ok: true, templates: [existing] });
    });
    await flushPromises();

    // The remounted panel's pre-recovery preview MUST be invalidated so Import cannot run without a fresh preview!
    expect(container.querySelector('[aria-label="Import preview (not yet saved)"]')).toBeNull();
    expect(container.textContent).not.toContain('Import approved');
    expect(importCalls).toBe(0);
    // And clicking Preview again after recovery succeeds builds a genuinely fresh preview!
    await act(async () => {
      getButton(container, 'Preview pasted JSON').click();
    });
    await flushPromises();
    expect(container.querySelector('[aria-label="Import preview (not yet saved)"]')).not.toBeNull();
    expect(getButton(container, 'Import approved (1)').disabled).toBe(false);
  });
});
