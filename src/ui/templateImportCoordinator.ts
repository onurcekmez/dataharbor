import { useSyncExternalStore } from 'react';

/**
 * Module-level coordinator preventing overlapping template imports/refreshes and
 * enforcing the uncertainty lock across unmount/remount and tab navigation
 * (without requiring a DB migration).
 */
export interface TemplateImportCoordinatorSnapshot {
  inFlight: boolean;
  refreshInFlight: boolean;
  uncertainFingerprint: string | null;
  uncertainEpoch: number;
  recoveryEpoch: number;
}

let importInFlight = false;
let importCounter = 0;
let refreshInFlight = false;
let refreshCounter = 0;
let uncertainFingerprint: string | null = null;
let uncertainEpoch = 0;
let recoveryEpoch = 0;
let snapshot: TemplateImportCoordinatorSnapshot = {
  inFlight: false,
  refreshInFlight: false,
  uncertainFingerprint: null,
  uncertainEpoch: 0,
  recoveryEpoch: 0,
};
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = {
    inFlight: importInFlight,
    refreshInFlight,
    uncertainFingerprint,
    uncertainEpoch,
    recoveryEpoch,
  };
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): TemplateImportCoordinatorSnapshot {
  return snapshot;
}

export function useTemplateImportCoordinator(): TemplateImportCoordinatorSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Acquires the exclusive import slot only when no import or recovery refresh is
 * in flight and no unresolved uncertainty lock is active.
 */
export function tryAcquireTemplateImport(): number | null {
  if (importInFlight || refreshInFlight || uncertainFingerprint !== null) {
    return null;
  }
  importInFlight = true;
  importCounter += 1;
  emit();
  return importCounter;
}

export function releaseTemplateImport(token: number): void {
  if (importCounter === token) {
    importInFlight = false;
    emit();
  }
}

export function tryAcquireTemplateRefresh(): number | null {
  if (refreshInFlight) {
    return null;
  }
  refreshInFlight = true;
  refreshCounter += 1;
  emit();
  return refreshCounter;
}

export function releaseTemplateRefresh(token: number): void {
  if (refreshCounter === token) {
    refreshInFlight = false;
    emit();
  }
}

export function getUncertainImportEpoch(): number {
  return uncertainEpoch;
}

export function getTemplateRecoveryEpoch(): number {
  return recoveryEpoch;
}

export function markTemplateImportUncertain(fingerprint: string): number {
  uncertainEpoch += 1;
  uncertainFingerprint = fingerprint;
  emit();
  return uncertainEpoch;
}

/**
 * Clears the uncertainty lock only if no newer uncertainty lock was raised
 * (epoch matches) and no import is currently in flight.
 */
export function clearTemplateImportUncertainIfEpoch(expectedEpoch: number): boolean {
  if (importInFlight || uncertainEpoch !== expectedEpoch) {
    return false;
  }
  if (uncertainFingerprint !== null) {
    uncertainFingerprint = null;
    recoveryEpoch += 1;
    emit();
  }
  return true;
}

/** Test-only helper to reset module state cleanly between isolated unit tests. */
export function resetTemplateImportCoordinatorForTests(): void {
  importInFlight = false;
  importCounter = 0;
  refreshInFlight = false;
  refreshCounter = 0;
  uncertainFingerprint = null;
  uncertainEpoch = 0;
  recoveryEpoch = 0;
  emit();
}
