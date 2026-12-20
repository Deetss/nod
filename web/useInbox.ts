import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { deriveSections } from '../shared/sections';
import type { InboxData, RateInfo, Section } from '../shared/types';
import { api } from './api';
import { useFollowView, type FollowView } from './follow';
import { useRevisit } from './hooks';
import { ensureLiveEvents, onLiveEvent } from './live-events';

/** Hard upper bound on how stale the client sync age may grow before forcing recovery (2 minutes). */
export const MAX_CLIENT_SYNC_AGE_MS = 120_000;
/** How often the client checks whether SSE has gone quiet. */
export const SYNC_FRESHNESS_CHECK_MS = 30_000;
/** Pull the server's saved list (0 GitHub cost) if no SSE update arrived in this long. */
export const SYNC_CATCHUP_AGE_MS = 90_000;
/** Pull the server's saved list on window return if older than this. */
const REVISIT_CATCHUP_AGE_MS = 60_000;

export interface SyncNotice {
  syncing: boolean;
  /** Absent from a server that predates the field: refetch on every end notice then. */
  rev?: number;
  prs?: number;
  rate?: RateInfo;
}

function parseRate(raw: unknown): RateInfo | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.limit !== 'number' || typeof r.remaining !== 'number' || typeof r.resetAt !== 'string') return undefined;
  return {
    limit: r.limit,
    remaining: r.remaining,
    resetAt: r.resetAt,
    ...(typeof r.cost === 'number' ? { cost: r.cost } : {}),
  };
}

export function parseSyncNotice(data: string): SyncNotice {
  try {
    const e = JSON.parse(data) as { syncing?: boolean; rev?: unknown; prs?: unknown; rate?: unknown };
    const rate = parseRate(e.rate);
    return {
      syncing: e.syncing === true,
      ...(typeof e.rev === 'number' ? { rev: e.rev } : {}),
      ...(typeof e.prs === 'number' ? { prs: e.prs } : {}),
      ...(rate ? { rate } : {}),
    };
  } catch {
    return { syncing: false };
  }
}

/**
 * What a sync notice asks of the list. A quiet poll keeps `rev`, so only the sync age moves and
 * the list is not read again.
 */
export function syncAction(e: SyncNotice, rev: number | undefined): 'none' | 'age' | 'refetch' {
  if (e.syncing) return 'none';
  if (e.rev === undefined || rev === undefined || e.rev !== rev) return 'refetch';
  return 'age';
}

/** The inbox with its sections derived in the browser. */
export interface InboxView extends InboxData {
  sections: Section[];
}

export interface Inbox {
  data: InboxView | undefined;
  error: string | undefined;
  loading: boolean;
  /** True once the first list has arrived. */
  ready: boolean;
  /** Asks the server to sweep every open PR now. Resolves false when the sync failed or came back stale. */
  reload: (user?: boolean) => Promise<boolean>;
  /** True while a refresh the user asked for runs. */
  refreshing: boolean;
  /** Status chips and the merged-row hold, from the server's follow state. */
  follow: FollowView;
}

/**
 * Reads the server's saved list and refetches it when the server announces a sync on
 * `/api/events`. The server owns the GitHub polling, so no client runs a timer under normal
 * operation. A 30 s freshness guard catches up from server memory if SSE goes quiet.
 * Filters and search never reach this hook.
 */
export function useInbox(): Inbox {
  const [raw, setRaw] = useState<InboxData>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  /** The newest sync time and rate from a quiet poll, which move without a refetch. */
  const [ageAt, setAgeAt] = useState<number>();
  const [liveRate, setLiveRate] = useState<RateInfo>();
  /** The refresh the user asked for, while it runs; a second ask joins it. */
  const userRun = useRef<Promise<boolean> | undefined>(undefined);
  const started = useRef(false);
  const syncedAtRef = useRef(0);
  syncedAtRef.current = Math.max(raw?.syncedAt ?? 0, ageAt ?? 0);

  /** True when the list arrived without a stale marker. */
  const fetchList = useCallback(async (): Promise<boolean> => {
    try {
      const next = await api.inbox();
      setRaw(next);
      setError(undefined);
      return !next.stale;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  // The ref guard keeps StrictMode's second mount from starting a second fetch.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void fetchList().finally(() => setReady(true));
  }, [fetchList]);

  // Coming back to the window ensures SSE is live, asks for a poll, and catches up if stale.
  const revisit = useCallback(() => {
    ensureLiveEvents();
    void api.nudgeSync().catch(() => undefined);
    if (syncedAtRef.current > 0 && Date.now() - syncedAtRef.current >= REVISIT_CATCHUP_AGE_MS) {
      void fetchList();
    }
  }, [fetchList]);
  useRevisit(revisit);

  const rev = useRef<number | undefined>(undefined);
  rev.current = raw?.rev;
  useEffect(
    () =>
      onLiveEvent('sync', (data) => {
        const e = parseSyncNotice(data);
        const action = syncAction(e, rev.current);
        if (action === 'refetch') void fetchList();
        else if (action === 'age') {
          if (e.prs) setAgeAt(e.prs);
          if (e.rate) setLiveRate(e.rate);
        }
      }),
    [fetchList],
  );

  // Defense-in-depth: if SSE goes silent, pull the server's saved list before age passes 2 minutes.
  useEffect(() => {
    const check = () => {
      const at = syncedAtRef.current;
      if (at <= 0) return;
      const age = Date.now() - at;
      if (age < SYNC_CATCHUP_AGE_MS) return;
      ensureLiveEvents();
      if (age >= MAX_CLIENT_SYNC_AGE_MS) void api.nudgeSync().catch(() => undefined);
      void fetchList();
    };
    const timer = setInterval(check, SYNC_FRESHNESS_CHECK_MS);
    return () => clearInterval(timer);
  }, [fetchList]);

  const reload = useCallback(
    (user = false): Promise<boolean> => {
      if (user && userRun.current) return userRun.current;
      setLoading(true);
      if (user) setRefreshing(true);
      const run = api
        .refresh()
        .then(fetchList, (e: unknown) => {
          setError(e instanceof Error ? e.message : 'Request failed');
          setLoading(false);
          return false;
        })
        .finally(() => {
          if (!user) return;
          userRun.current = undefined;
          setRefreshing(false);
        });
      if (user) userRun.current = run;
      return run;
    },
    [fetchList],
  );

  const follow = useFollowView(raw?.follows);
  const list = useMemo(() => {
    if (!raw) return undefined;
    // A merged PR left the open list; its row stays while the Merged chip holds.
    const listed = new Set(raw.prs.map((p) => p.id));
    const prs = [...raw.prs, ...follow.held.filter((p) => !listed.has(p.id))];
    return { ...raw, sections: deriveSections(raw.viewer, prs, raw.teams) };
  }, [raw, follow.held]);
  // The sections keep their identity, so a quiet poll re-renders no row.
  const data = useMemo(() => {
    if (!list) return undefined;
    if (ageAt !== undefined && ageAt > list.syncedAt) {
      return { ...list, syncedAt: ageAt, ...(liveRate ? { rate: liveRate } : {}) };
    }
    return list;
  }, [list, ageAt, liveRate]);
  return { data, error, loading, ready, reload, refreshing, follow };
}
