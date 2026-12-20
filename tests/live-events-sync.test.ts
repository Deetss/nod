// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxData } from '../shared/types';
import {
  ensureLiveEvents,
  onLiveEvent,
  SSE_RECONNECT_BASE_MS,
  SSE_STALE_MS,
} from '../web/live-events';
import {
  MAX_CLIENT_SYNC_AGE_MS,
  SYNC_CATCHUP_AGE_MS,
  useInbox,
  type Inbox,
} from '../web/useInbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];

  readyState = FakeEventSource.OPEN;
  closed = false;
  private readonly listeners = new Map<string, Set<(e: Event) => void>>();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, fn: (e: Event) => void): void {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    set.add(fn);
  }

  emit(name: string, data = ''): void {
    const ev = name === 'open' || name === 'error' ? new Event(name) : new MessageEvent(name, { data });
    for (const fn of this.listeners.get(name) ?? []) fn(ev);
  }

  failClosed(): void {
    this.readyState = FakeEventSource.CLOSED;
    this.emit('error');
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('live-events SSE recovery', () => {
  it('stays on one stream while ping events arrive', () => {
    const off = onLiveEvent('sync', () => undefined);
    expect(FakeEventSource.instances).toHaveLength(1);
    const es = FakeEventSource.instances[0]!;

    for (let i = 0; i < 6; i += 1) {
      vi.advanceTimersByTime(25_000);
      es.emit('ping');
    }
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(es.closed).toBe(false);
    off();
  });

  it('reopens a half-open silent stream within SSE_STALE_MS', () => {
    const received: string[] = [];
    const off = onLiveEvent('sync', (d) => received.push(d));
    const first = FakeEventSource.instances[0]!;

    // No ping or sync arrives for 60 s -> watchdog closes and reopens.
    vi.advanceTimersByTime(SSE_STALE_MS);
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(2);

    const second = FakeEventSource.instances[1]!;
    second.emit('sync', '{"prs":2,"rev":1}');
    expect(received).toEqual(['{"prs":2,"rev":1}']);
    off();
  });

  it('reopens with bounded backoff after EventSource enters CLOSED on error', () => {
    const off = onLiveEvent('sync', () => undefined);
    const first = FakeEventSource.instances[0]!;
    first.failClosed();
    expect(FakeEventSource.instances).toHaveLength(1);

    vi.advanceTimersByTime(SSE_RECONNECT_BASE_MS);
    expect(FakeEventSource.instances).toHaveLength(2);

    // Second failure backs off 4 s, never stops retrying.
    FakeEventSource.instances[1]!.failClosed();
    vi.advanceTimersByTime(SSE_RECONNECT_BASE_MS);
    expect(FakeEventSource.instances).toHaveLength(2);
    vi.advanceTimersByTime(SSE_RECONNECT_BASE_MS);
    expect(FakeEventSource.instances).toHaveLength(3);
    off();
  });

  it('reopens immediately on online/focus when stream is stale', () => {
    const off = onLiveEvent('sync', () => undefined);
    expect(ensureLiveEvents()).toBe(false);
    vi.setSystemTime(Date.now() + SSE_STALE_MS + 5_000);
    window.dispatchEvent(new Event('online'));
    expect(FakeEventSource.instances).toHaveLength(2);
    off();
  });
});

describe('useInbox freshness and quiet sync updates', () => {
  let root: Root | undefined;
  let host: HTMLElement | undefined;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = undefined;
    host = undefined;
  });

  function mountInbox(): { current: () => Inbox | undefined } {
    let latest: Inbox | undefined;
    function Harness() {
      latest = useInbox();
      return null;
    }
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root?.render(createElement(Harness)));
    return { current: () => latest };
  }

  function inboxJson(syncedAt: number, rev: number, remaining: number): Response {
    const body: InboxData = {
      viewer: 'me',
      prs: [],
      syncedAt,
      rev,
      follows: {},
      rate: { limit: 5000, remaining, resetAt: '2026-12-20T12:56:00Z' },
    };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }

  it('updates syncedAt and rate on quiet SSE notices without refetching /api/inbox', async () => {
    const t0 = Date.now();
    const fetches: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetches.push(url);
        return inboxJson(t0, 7, 4831);
      }),
    );

    const h = mountInbox();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetches).toEqual(['/api/inbox']);
    expect(h.current()?.data?.syncedAt).toBe(t0);
    expect(h.current()?.data?.rate?.remaining).toBe(4831);

    const t1 = t0 + 30_000;
    act(() => {
      FakeEventSource.instances[0]?.emit(
        'sync',
        JSON.stringify({
          prs: t1,
          issues: t1,
          rev: 7,
          rate: { limit: 5000, remaining: 4830, resetAt: '2026-12-20T12:56:00Z' },
        }),
      );
    });
    expect(fetches).toEqual(['/api/inbox']);
    expect(h.current()?.data?.syncedAt).toBe(t1);
    expect(h.current()?.data?.rate?.remaining).toBe(4830);
  });

  it('catches up from /api/inbox within 2 minutes even if SSE stays silent', async () => {
    const t0 = Date.now();
    let serverSyncedAt = t0;
    let inboxReads = 0;
    let nudges = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/sync/nudge') {
          nudges += 1;
          return new Response(JSON.stringify({ polled: true }), { status: 200 });
        }
        inboxReads += 1;
        return inboxJson(serverSyncedAt, 7, 4900);
      }),
    );

    const h = mountInbox();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(inboxReads).toBe(1);

    // Server kept polling on its own, but SSE delivered nothing to this device.
    serverSyncedAt = t0 + SYNC_CATCHUP_AGE_MS - 5_000;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_CATCHUP_AGE_MS);
    });
    expect(inboxReads).toBeGreaterThanOrEqual(2);
    expect(h.current()?.data?.syncedAt).toBe(serverSyncedAt);
    expect(Date.now() - (h.current()?.data?.syncedAt ?? 0)).toBeLessThan(MAX_CLIENT_SYNC_AGE_MS);
    expect(nudges).toBe(0);

    // If the server itself has not moved past 2 minutes, the client also nudges sync.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(MAX_CLIENT_SYNC_AGE_MS);
    });
    expect(nudges).toBeGreaterThanOrEqual(1);
  });

  it('reopens stale SSE and catches up from /api/inbox when returning to the window', async () => {
    const t0 = Date.now();
    let serverSyncedAt = t0;
    let inboxReads = 0;
    let nudges = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/sync/nudge') {
          nudges += 1;
          return new Response(JSON.stringify({ polled: true }), { status: 200 });
        }
        inboxReads += 1;
        return inboxJson(serverSyncedAt, 7, 4950);
      }),
    );

    const h = mountInbox();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(inboxReads).toBe(1);
    expect(FakeEventSource.instances).toHaveLength(1);

    // Jump system clock forward 70 s (e.g. laptop wake) without any SSE events arriving.
    const tWake = t0 + 70_000;
    serverSyncedAt = tWake - 5_000;
    vi.setSystemTime(tWake);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(FakeEventSource.instances).toHaveLength(2);
    expect(nudges).toBe(1);
    expect(inboxReads).toBe(2);
    expect(h.current()?.data?.syncedAt).toBe(serverSyncedAt);
  });
});
