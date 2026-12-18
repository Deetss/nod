import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { deriveSections } from '../shared/sections';
import type { InboxData, Section } from '../shared/types';
import { api } from './api';
import { useFollowView, type FollowView } from './follow';
import { onLiveEvent } from './live-events';

export interface SyncNotice {
  syncing: boolean;
  /** Absent from a server that predates the field: refetch on every end notice then. */
  rev?: number;
  prs?: number;
}

export function parseSyncNotice(data: string): SyncNotice {
  try {
    const e = JSON.parse(data) as { syncing?: boolean; rev?: unknown; prs?: unknown };
    return {
      syncing: e.syncing === true,
      ...(typeof e.rev === 'number' ? { rev: e.rev } : {}),
      ...(typeof e.prs === 'number' ? { prs: e.prs } : {}),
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
 * `/api/events`. The server owns the GitHub polling, so no client runs a timer.
 * Filters and search never reach this hook.
 */
export function useInbox(): Inbox {
  const [raw, setRaw] = useState<InboxData>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [ready, setReady] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  /** The newest sync time from a quiet poll, which moves the age without a refetch. */
  const [ageAt, setAgeAt] = useState<number>();
  /** The refresh the user asked for, while it runs; a second ask joins it. */
  const userRun = useRef<Promise<boolean> | undefined>(undefined);
  const started = useRef(false);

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

  // Coming back to the window asks for a poll; the change notice below then refetches the list.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') api.nudgeSync().catch(() => undefined);
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, []);

  const rev = useRef<number | undefined>(undefined);
  rev.current = raw?.rev;
  useEffect(
    () =>
      onLiveEvent('sync', (data) => {
        const e = parseSyncNotice(data);
        const action = syncAction(e, rev.current);
        if (action === 'refetch') void fetchList();
        else if (action === 'age' && e.prs) setAgeAt(e.prs);
      }),
    [fetchList],
  );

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
  const data = useMemo(
    () => (list && ageAt !== undefined && ageAt > list.syncedAt ? { ...list, syncedAt: ageAt } : list),
    [list, ageAt],
  );
  return { data, error, loading, ready, reload, refreshing, follow };
}
