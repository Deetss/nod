import { installedApk } from './apk-version';

type Handler = (data: string) => void;

/** Server sends a `ping` every 25 s; silence past 60 s means the stream went half-open. */
export const SSE_STALE_MS = 60_000;
/** How often the watchdog checks for silence or a sleep/wake jump. */
export const SSE_CHECK_MS = 15_000;
export const SSE_RECONNECT_BASE_MS = 2_000;
export const SSE_RECONNECT_MAX_MS = 30_000;

const ES_CLOSED = 2;

/** One `/api/events` stream per page, shared by the inbox and the update watcher. */
let source: EventSource | undefined;
let lastActivityAt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let watchdogTimer: ReturnType<typeof setInterval> | undefined;
let reconnectAttempt = 0;
let listeningWindow = false;
const handlers = new Map<string, Set<Handler>>();

function hasHandlers(): boolean {
  for (const set of handlers.values()) {
    if (set.size > 0) return true;
  }
  return false;
}

function eventsUrl(): string {
  const apk = installedApk();
  return apk ? `/api/events?apk=${apk}` : '/api/events';
}

function touch(): void {
  lastActivityAt = Date.now();
}

function clearReconnect(): void {
  if (reconnectTimer !== undefined) {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
  }
}

function closeSource(): void {
  if (!source) return;
  try {
    source.close();
  } catch {
    // ignore close errors on already-dead streams
  }
  source = undefined;
}

function scheduleReconnect(): void {
  if (!hasHandlers() || reconnectTimer !== undefined) return;
  const delay = Math.min(SSE_RECONNECT_BASE_MS * 2 ** reconnectAttempt, SSE_RECONNECT_MAX_MS);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = undefined;
    if (!hasHandlers()) return;
    closeSource();
    source = open();
  }, delay);
}

function reopenNow(): void {
  if (!hasHandlers()) return;
  clearReconnect();
  closeSource();
  source = open();
}

function onWindowCheck(): void {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  ensureLiveEvents();
}

function startWatchdog(): void {
  if (watchdogTimer === undefined) {
    watchdogTimer = setInterval(() => {
      if (!hasHandlers() || reconnectTimer !== undefined) return;
      ensureLiveEvents();
    }, SSE_CHECK_MS);
  }
  if (!listeningWindow && typeof window !== 'undefined') {
    listeningWindow = true;
    window.addEventListener('online', onWindowCheck);
    window.addEventListener('focus', onWindowCheck);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onWindowCheck);
  }
}

function stopWatchdog(): void {
  clearReconnect();
  if (watchdogTimer !== undefined) {
    clearInterval(watchdogTimer);
    watchdogTimer = undefined;
  }
  if (listeningWindow && typeof window !== 'undefined') {
    listeningWindow = false;
    window.removeEventListener('online', onWindowCheck);
    window.removeEventListener('focus', onWindowCheck);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onWindowCheck);
  }
}

function open(): EventSource {
  touch();
  const es = new EventSource(eventsUrl());
  es.addEventListener('open', () => {
    if (source !== es) return;
    reconnectAttempt = 0;
    touch();
  });
  es.addEventListener('ping', () => {
    if (source !== es) return;
    touch();
  });
  es.addEventListener('error', () => {
    if (source !== es) return;
    // Browsers stop reconnecting permanently once EventSource reaches CLOSED.
    if (es.readyState === ES_CLOSED) {
      closeSource();
      scheduleReconnect();
    }
  });
  for (const name of handlers.keys()) listen(es, name);
  return es;
}

function listen(es: EventSource, name: string): void {
  es.addEventListener(name, (e) => {
    if (source !== es) return;
    touch();
    for (const fn of handlers.get(name) ?? []) fn((e as MessageEvent<string>).data);
  });
}

/**
 * Checks whether the SSE stream is closed or has been silent past SSE_STALE_MS,
 * and reopens it if so. Returns true when a reconnect was triggered.
 */
export function ensureLiveEvents(): boolean {
  if (!hasHandlers()) return false;
  const closed = !source || source.readyState === ES_CLOSED;
  const silent = lastActivityAt > 0 && Date.now() - lastActivityAt >= SSE_STALE_MS;
  if (!closed && !silent) return false;
  reopenNow();
  return true;
}

/** Calls `fn` with the data of each `name` event. Returns the unsubscribe. */
export function onLiveEvent(name: string, fn: Handler): () => void {
  let set = handlers.get(name);
  if (!set) {
    set = new Set();
    handlers.set(name, set);
    if (source) listen(source, name);
  }
  set.add(fn);
  if (!source && reconnectTimer === undefined) source = open();
  startWatchdog();
  return () => {
    set.delete(fn);
    if (hasHandlers()) return;
    stopWatchdog();
    closeSource();
    handlers.clear();
    lastActivityAt = 0;
    reconnectAttempt = 0;
  };
}
