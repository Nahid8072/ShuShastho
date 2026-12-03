import { useSyncExternalStore } from 'react';

/**
 * Tracks whether the backend is reachable. Only the API client (src/services/api.ts) changes it:
 * a network failure, a timeout or a gateway error (502/503/504) turns it on; the next answer from the
 * server (any status below 500) turns it off again. A 4xx is a real answer, so it never sets it.
 * While it is on, the "Connection problem — Retry" banner shows (src/components/OfflineBadge.tsx).
 */
let offline = false;
const listeners = new Set<() => void>();

export function setOffline(value: boolean) {
  if (offline === value) return;
  offline = value;
  listeners.forEach((listener) => listener());
}

export function isOffline() {
  return offline;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOffline() {
  return useSyncExternalStore(subscribe, () => offline, () => offline);
}

/* "Retry" in the banner: screens that load data subscribe here and fetch again. */
const retryListeners = new Set<() => void>();

export function subscribeRetry(listener: () => void) {
  retryListeners.add(listener);
  return () => {
    retryListeners.delete(listener);
  };
}

export function requestRetry() {
  retryListeners.forEach((listener) => listener());
}

/** EXPO_PUBLIC_DEMO_MODE (default "false"). Use isDemoMode() from api.ts, which also covers "no backend". */
export const DEMO_MODE_FLAG = process.env.EXPO_PUBLIC_DEMO_MODE === 'true';
