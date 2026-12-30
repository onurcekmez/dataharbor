import {
  ActiveContextPayloadSchema,
  CaptureTextResponseSchema,
  ExtractFieldsResponseSchema,
  RuntimeRequestSchema,
  checkContextMatch,
} from '../src/core/contracts/messages';
import {
  CheckSaveDuplicatesResponseSchema,
  ListDatasetsResponseSchema,
  ListRecordsResponseSchema,
  SaveFieldsRecordResponseSchema,
  SaveListBatchResponseSchema,
  SaveTextRecordResponseSchema,
} from '../src/core/contracts/storage';
import {
  ExtractListRowsResponseSchema,
  ListScopeResponseSchema,
  ResolveListFieldResponseSchema,
  RevalidateListTemplateFieldsResponseSchema,
  type ListScopeResponse,
} from '../src/core/contracts/list';
import {
  ResolveAdvancedSelectorResponseSchema,
  SelectionActionResponseSchema,
  SelectorValidationResponseSchema,
  type SelectionActionResponse,
} from '../src/core/contracts/selection';
import {
  checkSaveDuplicates,
  deleteTemplate,
  duplicateTemplate,
  exportTemplates,
  importTemplates,
  listDatasets,
  listRecordsByDataset,
  listTemplates,
  saveFieldsRecord,
  saveListBatch,
  saveListTemplate,
  saveTemplate,
  saveTextRecord,
  updateListTemplate,
  updateTemplate,
} from '../src/storage/repository';
import {
  ExportTemplatesResponseSchema,
  ImportTemplatesResponseSchema,
} from '../src/core/contracts/templateTransfer';
import {
  DeleteTemplateResponseSchema,
  DuplicateTemplateResponseSchema,
  ListTemplatesResponseSchema,
  SaveTemplateResponseSchema,
  UpdateTemplateResponseSchema,
} from '../src/core/contracts/templates';
import {
  SIDEPANEL_PORT_NAME,
  ACTION_INVOKED_EVENT,
  type ActiveSelectionSession,
  loadActiveSelectionSession,
  saveActiveSelectionSession,
  loadActiveListScopeSession,
  saveActiveListScopeSession,
  isRestrictedTabUrl,
  resolveActiveContext,
} from '../src/browser/handlers/injection';
import { runTextCaptureOnTab } from '../src/browser/handlers/captureHandlers';
import {
  runPickerOnTab,
  releaseSelectionRefOnTab,
  runResolveAdvancedSelectorOnTab,
  validateSelectorOnTab,
} from '../src/browser/handlers/pickerHandlers';
import {
  runFieldExtractionOnTab,
  runTemplateExtractionOnTab,
} from '../src/browser/handlers/fieldHandlers';
import {
  runListScopeActionOnTab,
  runResolveListFieldOnTab,
  runExtractListRowsOnTab,
} from '../src/browser/handlers/listHandlers';
import {
  runBuildListContainerRuleOnTab,
  runDetectListForRepairOnTab,
  runRevalidateListTemplateFieldsOnTab,
  runDetectListWithTemplateOnTab,
  runExtractListWithTemplateOnTab,
} from '../src/browser/handlers/listTemplateHandlers';

export default defineBackground(() => {
  // Best-effort transient trackers; activeSelectionSession and activeListScopeSession are
  // mirrored to chrome.storage.session so lease/disconnect cleanup survives SW restarts.
  let activeSelectionSession: ActiveSelectionSession | null = null;
  let activeListScopeSession: ActiveSelectionSession | null = null;
  let selectionSequence = 0;
  let listScopeSequence = 0;

  const clearSelectionIfMatching = async (requestId: string): Promise<void> => {
    const current = activeSelectionSession ?? (await loadActiveSelectionSession());
    if (current && current.token.requestId === requestId) {
      activeSelectionSession = null;
      await saveActiveSelectionSession(null);
    }
  };

  const clearListScopeIfMatching = async (requestId: string): Promise<void> => {
    const current = activeListScopeSession ?? (await loadActiveListScopeSession());
    if (current && current.token.requestId === requestId) {
      activeListScopeSession = null;
      await saveActiveListScopeSession(null);
    }
  };

  // Do NOT use setPanelBehavior({ openPanelOnActionClick: true }): Chrome handles that
  // as a browser-level UI toggle without invoking the extension, so activeTab is not granted
  // (Chromium issue #336592430). Handle toolbar clicks explicitly via action.onClicked instead.
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {
      // Older Chromium builds may not expose setPanelBehavior; ignore safely.
    });
  }

  chrome.action.onClicked.addListener((tab) => {
    if (typeof tab.windowId === 'number' && chrome.sidePanel?.open) {
      // Keep chrome.sidePanel.open directly inside the click handler to preserve the user gesture.
      chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {
        // Panel open may fail on unsupported contexts; surface state when panel loads.
      });
    }

    // Notify an already-open side panel so it refreshes context with the newly granted activeTab access.
    if (typeof tab.id === 'number' && chrome.runtime?.sendMessage) {
      chrome.runtime
        .sendMessage({
          type: ACTION_INVOKED_EVENT,
          tabId: tab.id,
          restricted: isRestrictedTabUrl(tab.url),
        })
        .catch(() => {
          // Side panel may still be mounting; it fetches GET_ACTIVE_CONTEXT on startup.
        });
    }
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== SIDEPANEL_PORT_NAME) {
      return;
    }

    // If a prior panel closed abruptly across a service worker restart, clean up any stale overlay.
    void (async () => {
      const orphaned = activeSelectionSession ?? (await loadActiveSelectionSession());
      if (orphaned) {
        await clearSelectionIfMatching(orphaned.token.requestId);
        await runPickerOnTab('unmount', orphaned.token).catch(() => {
          // Tab or document may already be gone.
        });
      }
      const orphanedList = activeListScopeSession ?? (await loadActiveListScopeSession());
      if (orphanedList) {
        await clearListScopeIfMatching(orphanedList.token.requestId);
        await runListScopeActionOnTab({ kind: 'clear' }, orphanedList.token).catch(() => {
          // Tab or document may already be gone.
        });
      }
    })();

    port.onDisconnect.addListener(() => {
      selectionSequence += 1;
      listScopeSequence += 1;
      const inMemorySession = activeSelectionSession;
      activeSelectionSession = null;
      const inMemoryListSession = activeListScopeSession;
      activeListScopeSession = null;
      void (async () => {
        const session = inMemorySession ?? (await loadActiveSelectionSession());
        if (session) {
          await clearSelectionIfMatching(session.token.requestId);
          await runPickerOnTab('unmount', session.token).catch(() => {
            // Tab or document may already be gone.
          });
        }
        const listSession = inMemoryListSession ?? (await loadActiveListScopeSession());
        if (listSession) {
          await clearListScopeIfMatching(listSession.token.requestId);
          await runListScopeActionOnTab({ kind: 'clear' }, listSession.token).catch(() => {
            // Tab or document may already be gone.
          });
        }
      })();
    });
  });

  chrome.runtime.onMessage.addListener((rawMessage, sender, sendResponse) => {
    const parsed = RuntimeRequestSchema.safeParse(rawMessage);
    if (!parsed.success) {
      return false;
    }

    const request = parsed.data;

    if (request.type === 'CHECK_SELECTION_LEASE' || request.type === 'CHECK_LIST_LEASE') {
      const isListLease = request.type === 'CHECK_LIST_LEASE';
      const isMatchingContentSender =
        sender.id === chrome.runtime.id && sender.tab?.id === request.context.tabId;
      if (!isMatchingContentSender) {
        sendResponse({ active: false, reason: 'panel-closed' });
        return false;
      }

      void (async () => {
        const storedSession = isListLease
          ? (activeListScopeSession ?? (await loadActiveListScopeSession()))
          : (activeSelectionSession ?? (await loadActiveSelectionSession()));
        const clearMatching = isListLease ? clearListScopeIfMatching : clearSelectionIfMatching;
        if (!storedSession) {
          sendResponse({ active: false, reason: 'panel-closed' });
          return;
        }
        const match = checkContextMatch(storedSession.token, {
          tabId: sender.tab!.id!,
          frameId: sender.frameId ?? 0,
          documentId: (sender as { documentId?: string }).documentId,
          pageUrl: request.context.pageUrl,
          requestId: request.context.requestId,
          sessionGen: request.context.sessionGen,
        });
        if (!match.matches) {
          sendResponse({ active: false, reason: 'lease-expired' });
          return;
        }

        // Check the owning Side Panel by documentId (Chrome reports tabId/windowId as -1 on global panels).
        // Fail closed if getContexts fails or the owning panel document is gone.
        if (typeof chrome.runtime.getContexts === 'function') {
          try {
            const filter: chrome.runtime.ContextFilter = storedSession.panelDocumentId
              ? { contextTypes: ['SIDE_PANEL'], documentIds: [storedSession.panelDocumentId] }
              : { contextTypes: ['SIDE_PANEL'] };
            const sidePanels = await chrome.runtime.getContexts(filter);
            if (sidePanels.length === 0) {
              await clearMatching(storedSession.token.requestId);
              sendResponse({ active: false, reason: 'panel-closed' });
              return;
            }
          } catch {
            await clearMatching(storedSession.token.requestId);
            sendResponse({ active: false, reason: 'panel-closed' });
            return;
          }
        }

        sendResponse({ active: true });
      })();
      return true;
    }

    if (request.type === 'LIST_OVERLAY_CANCELLED') {
      void (async () => {
        const storedSession = activeListScopeSession ?? (await loadActiveListScopeSession());
        const isMatchingSender =
          sender.id === chrome.runtime.id &&
          sender.tab?.id === request.context.tabId &&
          storedSession !== null &&
          checkContextMatch(storedSession.token, {
            tabId: sender.tab.id,
            frameId: sender.frameId ?? 0,
            documentId: (sender as { documentId?: string }).documentId,
            pageUrl: request.context.pageUrl,
            requestId: request.context.requestId,
            sessionGen: request.context.sessionGen,
          }).matches;
        if (isMatchingSender) {
          await clearListScopeIfMatching(storedSession.token.requestId);
        }
      })();
      return false;
    }

    if (request.type === 'ELEMENT_SELECTED' || request.type === 'SELECTION_CANCELLED') {
      // Only accept picker events from the exact extension content script and active selection session.
      void (async () => {
        const storedSession = activeSelectionSession ?? (await loadActiveSelectionSession());
        const isMatchingSender =
          sender.id === chrome.runtime.id &&
          sender.tab?.id === request.context.tabId &&
          storedSession !== null &&
          checkContextMatch(storedSession.token, {
            tabId: sender.tab.id,
            frameId: sender.frameId ?? 0,
            documentId: (sender as { documentId?: string }).documentId,
            pageUrl: request.context.pageUrl,
            requestId: request.context.requestId,
            sessionGen: request.context.sessionGen,
          }).matches;
        if (isMatchingSender) {
          await clearSelectionIfMatching(storedSession.token.requestId);
        }
      })();
      return false;
    }

    // Reject privileged control requests originating from content scripts/webpages.
    // Extension pages (side panel or extension tab) always carry the extension's own URL origin.
    const extensionOrigin = chrome.runtime.getURL('');
    const isExtensionPage =
      sender.id === chrome.runtime.id &&
      (!sender.tab || Boolean(sender.url && sender.url.startsWith(extensionOrigin)));
    if (!isExtensionPage) {
      sendResponse({ ok: false, status: 'permission-denied', message: 'unauthorized-sender' });
      return false;
    }

    if (request.type === 'GET_ACTIVE_CONTEXT') {
      resolveActiveContext(request.requestId, request.sessionGen)
        .then(sendResponse)
        .catch(() =>
          sendResponse(
            ActiveContextPayloadSchema.parse({
              status: 'no-active-tab',
              tabId: null,
              frameId: 0,
              pageUrl: null,
              sanitizedUrl: null,
              origin: null,
              requestId: request.requestId,
              sessionGen: request.sessionGen,
              reason: 'context-lookup-failed',
            }),
          ),
        );
      return true;
    }

    if (request.type === 'SAVE_TEXT_RECORD') {
      saveTextRecord(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveTextRecordResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              operationId: request.payload.operationId,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'SAVE_FIELDS_RECORD') {
      saveFieldsRecord(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveFieldsRecordResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              operationId: request.payload.operationId,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'SAVE_LIST_BATCH') {
      saveListBatch(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveListBatchResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              operationId: request.payload.operationId,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'CHECK_SAVE_DUPLICATES') {
      checkSaveDuplicates(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            CheckSaveDuplicatesResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'LIST_DATASETS') {
      listDatasets()
        .then((datasets) => sendResponse(ListDatasetsResponseSchema.parse({ ok: true, datasets })))
        .catch((error) =>
          sendResponse(
            ListDatasetsResponseSchema.parse({
              ok: false,
              datasets: [],
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'LIST_RECORDS') {
      listRecordsByDataset(request.datasetId)
        .then((records) =>
          sendResponse(
            ListRecordsResponseSchema.parse({ ok: true, datasetId: request.datasetId, records }),
          ),
        )
        .catch((error) =>
          sendResponse(
            ListRecordsResponseSchema.parse({
              ok: false,
              datasetId: request.datasetId,
              records: [],
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'START_SELECTION') {
      const seq = selectionSequence + 1;
      selectionSequence = seq;
      const panelDocumentId = (sender as { documentId?: string }).documentId ?? null;
      const startNext = async (): Promise<SelectionActionResponse> => {
        const previous = activeSelectionSession ?? (await loadActiveSelectionSession());
        if (previous) {
          await runPickerOnTab('unmount', previous.token).catch(() => undefined);
          await clearSelectionIfMatching(previous.token.requestId);
        }
        // If a newer START_SELECTION or CANCEL_SELECTION superseded this call, abort before mounting.
        if (seq !== selectionSequence) {
          return SelectionActionResponseSchema.parse({
            ok: false,
            status: 'stale-context',
            message: 'superseded',
          });
        }
        const res = await runPickerOnTab('mount', request.context, request.messages);
        if (res.ok && res.status === 'active') {
          if (seq !== selectionSequence) {
            await runPickerOnTab('unmount', request.context).catch(() => undefined);
            return SelectionActionResponseSchema.parse({
              ok: false,
              status: 'stale-context',
              message: 'superseded',
            });
          }
          const session: ActiveSelectionSession = { token: request.context, panelDocumentId };
          activeSelectionSession = session;
          await saveActiveSelectionSession(session);
        }
        return res;
      };
      startNext()
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SelectionActionResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'CANCEL_SELECTION') {
      selectionSequence += 1;
      runPickerOnTab('unmount', request.context)
        .then(async (response) => {
          if (response.ok) {
            await clearSelectionIfMatching(request.context.requestId);
          }
          sendResponse(response);
        })
        .catch((error) =>
          sendResponse(
            SelectionActionResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'VALIDATE_SELECTOR') {
      validateSelectorOnTab(request.selector, request.selectionRefId, request.context)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SelectorValidationResponseSchema.parse({
              ok: false,
              status: 'error',
              selector: request.selector,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'RESOLVE_ADVANCED_SELECTOR') {
      runResolveAdvancedSelectorOnTab(request.selector, request.context, request.bindRef ?? true)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ResolveAdvancedSelectorResponseSchema.parse({
              ok: false,
              status: 'error',
              selector: request.selector,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'EXTRACT_FIELDS') {
      runFieldExtractionOnTab(request.fields, request.context, { requireElementIdentity: true })
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ExtractFieldsResponseSchema.parse({
              ok: false,
              status: 'error',
              context: request.context,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'SAVE_TEMPLATE') {
      saveTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'SAVE_LIST_TEMPLATE') {
      saveListTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            SaveTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'BUILD_LIST_CONTAINER_RULE') {
      void (async () => {
        const stored = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (stored && stored.token.requestId === request.context.requestId && stored.purpose === 'template') {
          sendResponse({ ok: false, status: 'template-scope-mismatch', message: 'expected-manual-or-repair-scope' });
          return;
        }
        const res = await runBuildListContainerRuleOnTab(request.scopeSessionId, request.context);
        sendResponse(res);
      })().catch((error) =>
        sendResponse({
          ok: false,
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      return true;
    }

    if (request.type === 'DETECT_LIST_WITH_TEMPLATE') {
      const seq = listScopeSequence + 1;
      listScopeSequence = seq;
      const panelDocumentId = (sender as { documentId?: string }).documentId ?? null;
      const runDetectTpl = async (): Promise<ListScopeResponse> => {
        const previous = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (previous) {
          await runListScopeActionOnTab({ kind: 'clear' }, previous.token).catch(() => undefined);
          await clearListScopeIfMatching(previous.token.requestId);
        }
        if (seq !== listScopeSequence) {
          return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
        }
        const res = await runDetectListWithTemplateOnTab(
          request.templateId,
          request.templateRevision,
          request.context,
          request.messages ?? null,
        );
        if (res.ok && res.status === 'detected') {
          if (seq !== listScopeSequence) {
            await runListScopeActionOnTab({ kind: 'clear' }, request.context).catch(() => undefined);
            return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
          }
          const session: ActiveSelectionSession = {
            token: request.context,
            panelDocumentId,
            purpose: 'template',
          };
          activeListScopeSession = session;
          await saveActiveListScopeSession(session);
        }
        return res;
      };
      runDetectTpl()
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'EXTRACT_LIST_WITH_TEMPLATE') {
      void (async () => {
        const stored = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (stored && stored.token.requestId === request.context.requestId && stored.purpose !== 'template') {
          sendResponse(
            ExtractListRowsResponseSchema.parse({
              ok: false,
              status: 'template-scope-mismatch',
              message: 'expected-template-scope',
            }),
          );
          return;
        }
        const res = await runExtractListWithTemplateOnTab(
          request.templateId,
          request.templateRevision,
          request.scopeSessionId,
          request.confirmedCandidateIds,
          request.context,
        );
        sendResponse(res);
      })().catch((error) =>
        sendResponse(
          ExtractListRowsResponseSchema.parse({
            ok: false,
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
      return true;
    }

    if (request.type === 'LIST_TEMPLATES') {
      listTemplates()
        .then((templates) =>
          sendResponse(ListTemplatesResponseSchema.parse({ ok: true, templates })),
        )
        .catch((error) =>
          sendResponse(
            ListTemplatesResponseSchema.parse({
              ok: false,
              templates: [],
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'UPDATE_TEMPLATE') {
      updateTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            UpdateTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'UPDATE_LIST_TEMPLATE') {
      updateListTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            UpdateTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'DETECT_LIST_FOR_REPAIR') {
      const seq = listScopeSequence + 1;
      listScopeSequence = seq;
      const panelDocumentId = (sender as { documentId?: string }).documentId ?? null;
      const runRepairDetect = async (): Promise<ListScopeResponse> => {
        const previous = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (previous) {
          await runListScopeActionOnTab({ kind: 'clear' }, previous.token).catch(() => undefined);
          await clearListScopeIfMatching(previous.token.requestId);
        }
        if (seq !== listScopeSequence) {
          return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
        }
        const res = await runDetectListForRepairOnTab(
          request.rule,
          request.context,
          request.messages ?? null,
        );
        if (res.ok && res.status === 'detected') {
          if (seq !== listScopeSequence) {
            await runListScopeActionOnTab({ kind: 'clear' }, request.context).catch(() => undefined);
            return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
          }
          const session: ActiveSelectionSession = {
            token: request.context,
            panelDocumentId,
            purpose: 'repair',
          };
          activeListScopeSession = session;
          await saveActiveListScopeSession(session);
        }
        return res;
      };
      runRepairDetect()
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'REVALIDATE_LIST_TEMPLATE_FIELDS') {
      void (async () => {
        const stored = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (stored && stored.token.requestId === request.context.requestId && stored.purpose !== 'repair') {
          sendResponse(
            RevalidateListTemplateFieldsResponseSchema.parse({
              ok: false,
              status: 'repair-scope-mismatch',
              message: 'expected-repair-scope',
            }),
          );
          return;
        }
        const res = await runRevalidateListTemplateFieldsOnTab(
          request.scopeSessionId,
          request.fields,
          request.context,
        );
        sendResponse(res);
      })().catch((error) =>
        sendResponse(
          RevalidateListTemplateFieldsResponseSchema.parse({
            ok: false,
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
      return true;
    }

    if (request.type === 'DUPLICATE_TEMPLATE') {
      duplicateTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            DuplicateTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'EXPORT_TEMPLATES') {
      exportTemplates(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ExportTemplatesResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'IMPORT_TEMPLATES') {
      importTemplates(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ImportTemplatesResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              importedCount: 0,
              skippedCount: 0,
              importedTemplateIds: [],
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'DELETE_TEMPLATE') {
      deleteTemplate(request.payload)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            DeleteTemplateResponseSchema.parse({
              ok: false,
              status: 'storage-error',
              id: request.payload.id,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'EXTRACT_WITH_TEMPLATE') {
      runTemplateExtractionOnTab(
        request.templateId,
        request.templateRevision,
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ExtractFieldsResponseSchema.parse({
              ok: false,
              status: 'error',
              context: request.context,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'RELEASE_SELECTION_REF') {
      releaseSelectionRefOnTab(request.selectionRefId, request.context)
        .then(sendResponse)
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    if (request.type === 'DETECT_LIST_SCOPE') {
      const seq = listScopeSequence + 1;
      listScopeSequence = seq;
      const panelDocumentId = (sender as { documentId?: string }).documentId ?? null;
      const runDetect = async (): Promise<ListScopeResponse> => {
        const previous = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (previous) {
          await runListScopeActionOnTab({ kind: 'clear' }, previous.token).catch(() => undefined);
          await clearListScopeIfMatching(previous.token.requestId);
        }
        if (seq !== listScopeSequence) {
          return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
        }
        const detectPurpose = request.purpose ?? 'manual';
        const res = await runListScopeActionOnTab(
          {
            kind: 'detect',
            selectionRefId: request.selectionRefId,
            messages: request.messages ?? null,
            purpose: detectPurpose,
          },
          request.context,
        );
        if (res.ok && res.status === 'detected') {
          if (seq !== listScopeSequence) {
            await runListScopeActionOnTab({ kind: 'clear' }, request.context).catch(() => undefined);
            return ListScopeResponseSchema.parse({ ok: false, status: 'stale-context', message: 'superseded' });
          }
          const session: ActiveSelectionSession = {
            token: request.context,
            panelDocumentId,
            purpose: detectPurpose,
          };
          activeListScopeSession = session;
          await saveActiveListScopeSession(session);
        }
        return res;
      };
      runDetect()
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'STEP_LIST_SCOPE') {
      runListScopeActionOnTab(
        {
          kind: 'step',
          direction: request.direction,
          scopeSessionId: request.scopeSessionId,
          messages: request.messages ?? null,
        },
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'UPDATE_LIST_OVERLAY') {
      runListScopeActionOnTab(
        {
          kind: 'update',
          scopeSessionId: request.scopeSessionId,
          excludedIds: request.excludedIds,
          includedAmbiguousIds: request.includedAmbiguousIds,
        },
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'REVALIDATE_LIST_SCOPE') {
      runListScopeActionOnTab(
        {
          kind: 'revalidate',
          scopeSessionId: request.scopeSessionId,
          includedIds: request.includedIds,
          confirmAndClearOverlay: Boolean(request.confirmAndClearOverlay),
        },
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'CLEAR_LIST_OVERLAY') {
      listScopeSequence += 1;
      runListScopeActionOnTab({ kind: 'clear' }, request.context)
        .then(async (res) => {
          if (res.ok) {
            await clearListScopeIfMatching(request.context.requestId);
          }
          sendResponse(res);
        })
        .catch((error) =>
          sendResponse(
            ListScopeResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'RESOLVE_LIST_FIELD') {
      runResolveListFieldOnTab(
        request.selectionRefId,
        request.scopeSessionId,
        request.context,
      )
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            ResolveListFieldResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'EXTRACT_LIST_ROWS') {
      void (async () => {
        const stored = activeListScopeSession ?? (await loadActiveListScopeSession());
        if (stored && stored.token.requestId === request.context.requestId && stored.purpose !== 'manual') {
          sendResponse(
            ExtractListRowsResponseSchema.parse({
              ok: false,
              status: 'template-scope-mismatch',
              message: 'expected-manual-scope',
            }),
          );
          return;
        }
        const res = await runExtractListRowsOnTab(
          request.scopeSessionId,
          request.confirmedCandidateIds,
          request.fields,
          request.context,
        );
        sendResponse(res);
      })().catch((error) =>
          sendResponse(
            ExtractListRowsResponseSchema.parse({
              ok: false,
              status: 'error',
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    if (request.type === 'CAPTURE_TEXT') {
      runTextCaptureOnTab(request.mode, request.context)
        .then(sendResponse)
        .catch((error) =>
          sendResponse(
            CaptureTextResponseSchema.parse({
              ok: false,
              status: 'error',
              context: request.context,
              message: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      return true;
    }

    return false;
  });
});
