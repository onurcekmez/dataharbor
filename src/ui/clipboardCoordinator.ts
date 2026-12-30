import { useSyncExternalStore } from 'react';

/**
 * Shared module-level clipboard write coordinator for dataset and template exports.
 * Invalidating UI feedback on context change does NOT cancel an underlying OS
 * `navigator.clipboard.writeText()` call, so we prevent overlapping writes across
 * dataset/record/template/format/instruction transitions and unmount/remount cycles.
 */
let clipboardWriteInFlight = false;
let clipboardWriteCounter = 0;
const clipboardListeners = new Set<() => void>();

function emitClipboardState(): void {
  for (const listener of clipboardListeners) {
    listener();
  }
}

function subscribeClipboardBusy(listener: () => void): () => void {
  clipboardListeners.add(listener);
  return () => {
    clipboardListeners.delete(listener);
  };
}

function getClipboardBusySnapshot(): boolean {
  return clipboardWriteInFlight;
}

export function useSharedClipboardBusy(): boolean {
  return useSyncExternalStore(
    subscribeClipboardBusy,
    getClipboardBusySnapshot,
    getClipboardBusySnapshot,
  );
}

/**
 * Attempts to acquire the exclusive clipboard write slot.
 * Returns a numeric write token, or `null` when another write is already in flight.
 */
export function tryAcquireClipboardWrite(): number | null {
  if (clipboardWriteInFlight) {
    return null;
  }
  clipboardWriteInFlight = true;
  clipboardWriteCounter += 1;
  emitClipboardState();
  return clipboardWriteCounter;
}

export function releaseClipboardWrite(writeId: number): void {
  if (clipboardWriteCounter === writeId) {
    clipboardWriteInFlight = false;
    emitClipboardState();
  }
}
