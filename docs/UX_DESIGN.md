# DataHarbor UX

Status: active P0 beta baseline, updated 2026-12-30. Use [PRD.md](PRD.md) for feature scope/priorities and [ARCHITECTURE.md](ARCHITECTURE.md) for trust/permission boundaries.

## Visual direction

Original, compact developer-quality utility: warm neutral surfaces, dark readable text, one indigo accent, understated borders, simple line icons and clear error/success labels. Light and dark modes use dedicated semantic design tokens in `src/ui/tokens.css` (warm dark neutrals `#171714` / `#22221F` / `#3C3B35`, text `#F2F0EB` / `#B8B3A9`, indigo accent `#6252D8`, never CSS invert). On first use the UI follows `prefers-color-scheme`; manual toggles persist in `chrome.storage.local` without affecting host pages, active capture state, or selected language. The header places a compact sun/moon icon toggle beside the language selector (no visible "Language" label, localized accessible labels preserved). Use system typography, small design tokens for spacing/type/colors/radius and visible focus. Do not copy an existing product's proprietary UI. Do not add decorative badges, marketing copy or fake metrics to the working interface.

## Surfaces

| Surface | Purpose |
|---|---|
| Side panel | Current-page extraction wizard, template selection, preview, save and quick export. Narrow layouts remain functional (design at 320–480px; test actual Chrome width). |
| Page overlay | Temporary highlight, selection instructions and Esc/cancel. No permanent host DOM/style changes; don't obstruct page content after exit. |
| Full-page dashboard (P1) | Datasets/table, template management, run history, settings. P0 can use compact local saved-data/template management with a table preview or full-page preview if needed for usability. |

## Side panel flow

1. **Context:** DataHarbor header, current authorized page indicator, English/Turkish language control in settings. If no active access, present a single explicit authorization/re-invocation action. No implicit extraction.
2. **Choose mode:** Three concise choices — Text (page/selection), Fields (detail page), List (repeating records). Reusable matching templates are optional.
3. **Configure:** Text: capture readable page / selected text / region. Fields: add field, pick, name, extraction type and data type. List: select example card, confirm candidates, define fields relative to card. Show counts, allow exclusions and reselection.
4. **Review:** Preview sample rows or text, missing/ambiguous warnings, source, and duplicate handling. Clearly distinguish actual records from candidate counts and limit truncation. Show a full preview for the data to be saved where feasible; never imply more records than captured.
5. **Save:** Choose new or compatible existing dataset. Save the reviewed snapshot; optionally save the template. Confirm created/updated/skipped counts and show next actions.
6. **Use:** View saved data, copy/export CSV, JSON, Markdown or AI-ready Markdown with user-written instructions. Never auto-send to third-party AI.

## Interaction states

- Picker active: visible border on target; click selects, Escape exits. Protect native page actions during active selection only; cleanup on cancel/navigation/error. Visual picking currently requires mouse hover and click (disclosed in UI); full keyboard-only visual element selection remains open under `NFR-05` before general release.
- Stale tab/site: cancel old selection and label prior preview stale, requiring review. Never apply it to the new page.
- Permissions: explain origin and purpose before requesting access; refusal does not block management of existing local data.
- Empty/unsupported/error/partial: state actual reason and next possible action. Never fabricate records or show a successful completion for failures. Preserve completed data.
- Loading/cancellation: progress and cancel for long work; no infinite spinner. Destructive actions have clear impact and confirmation.
- Field errors: empty distinct from null/invalid; preview raw values for ambiguous numeric conversions. No color-only status.

## P0/P1 navigation

Side panel prioritizes Extract, Templates and Datasets; Settings available from a small control. Do not implement empty fake tabs for future features. P1 full-page Dashboard includes Datasets, Templates, History and Settings with keyboard navigation, data filters and explicit export scope.

English and Turkish string lengths, Unicode, focus order, zoom, and narrow panel layout must be verified. Use synthetic example records clearly labeled as examples. UI wording, icons and styling should assist the real task, not create extra controls without functionality.
