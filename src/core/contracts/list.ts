import { z } from 'zod';

export const MAX_LIST_CANDIDATES = 100;
export const MAX_LIST_SIBLINGS_SCANNED = 500;
export const MAX_LIST_PREVIEW_CHARS = 120;

export const ListCandidateStatusSchema = z.enum(['matched', 'ambiguous']);
export type ListCandidateStatus = z.infer<typeof ListCandidateStatusSchema>;

export const ListCandidateIssueSchema = z.enum(['removed', 'hidden', 'moved']);
export type ListCandidateIssue = z.infer<typeof ListCandidateIssueSchema>;

export const ListScanLimitReasonSchema = z.enum(['candidates', 'siblings']).nullable();
export type ListScanLimitReason = z.infer<typeof ListScanLimitReasonSchema>;

export const ListCandidatePreviewSchema = z.object({
  candidateId: z.string().min(1).max(128),
  index: z.number().int().nonnegative(),
  tagName: z.string().min(1).max(64),
  textPreview: z.string().max(MAX_LIST_PREVIEW_CHARS + 16),
  matchStatus: ListCandidateStatusSchema,
  included: z.boolean(),
  score: z.number().min(0).max(1),
  issue: ListCandidateIssueSchema.optional(),
});
export type ListCandidatePreview = z.infer<typeof ListCandidatePreviewSchema>;

export const ListScopeSnapshotSchema = z.object({
  scopeSessionId: z.string().min(1).max(128),
  parentSelector: z.string().max(512),
  parentTag: z.string().min(1).max(64),
  itemTag: z.string().min(1).max(64),
  sampleCandidateId: z.string().min(1).max(128),
  candidates: z.array(ListCandidatePreviewSchema).max(MAX_LIST_CANDIDATES),
  candidateCount: z.number().int().nonnegative(),
  includedCount: z.number().int().nonnegative(),
  ambiguousCount: z.number().int().nonnegative(),
  hiddenSkippedCount: z.number().int().nonnegative(),
  scannedSiblingCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
  scanLimitReason: ListScanLimitReasonSchema,
  maxCandidates: z.number().int().positive(),
  maxSiblingsScanned: z.number().int().positive(),
  canStepUp: z.boolean(),
  canStepDown: z.boolean(),
  warnings: z.array(z.string()).max(20),
});
export type ListScopeSnapshot = z.infer<typeof ListScopeSnapshotSchema>;

export const ListOverlayMessagesSchema = z.object({
  bannerHint: z.string().min(1).max(200),
  cancel: z.string().min(1).max(40),
  sampleBadge: z.string().min(1).max(40),
  ambiguousBadge: z.string().min(1).max(40),
});
export type ListOverlayMessages = z.infer<typeof ListOverlayMessagesSchema>;

export const ListScopeResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum([
    'detected',
    'updated',
    'validated',
    'cleared',
    'stale-candidates',
    'no-parent',
    'no-child-history',
    'target-removed',
    'target-hidden',
    'stale-context',
    'permission-denied',
    'unsupported-page',
    'error',
  ]),
  snapshot: ListScopeSnapshotSchema.optional(),
  invalidCandidateIds: z.array(z.string()).max(MAX_LIST_CANDIDATES).optional(),
  message: z.string().optional(),
});
export type ListScopeResponse = z.infer<typeof ListScopeResponseSchema>;
