import { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import { GearIcon } from '@primer/octicons-react';
import type { ConnectionsView } from './connections/useConnections';
import { StatusMenu, type Theme } from './StatusMenu';
import type { RateInfo } from '../shared/types';
import type { NotifySettings } from '../shared/notify-rules';
import type { Density } from './density';
import { api } from './api';
import { NotifyMenu } from './NotifyMenu';
import type { OrcaMenu } from './orca/useOrca';
import type { ListView } from './list-view';
import { KeyCap } from './ui';
import { Logo } from './Logo';
import { mergeHits, missText, planSearch, type SearchItem } from './search-logic';
import { useNumberLookup } from './useNumberLookup';
import { repoLabel } from './repo-label';

export type { SearchItem } from './search-logic';

export type { Theme } from './StatusMenu';

interface SearchProps {
  narrow: boolean;
  /** Every listed PR and issue. Text queries match the current view's kind only. */
  items: SearchItem[];
  issues: boolean;
  onPick: (item: SearchItem) => void;
}

const Search = forwardRef<HTMLInputElement, SearchProps>(function Search({ items, onPick, narrow, issues }, ref) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [jump, setJump] = useState(false);
  const plan = useMemo(() => planSearch(items, q, issues ? 'issue' : 'pr'), [items, q, issues]);
  const lookup = useNumberLookup(plan.number?.number, plan.lookup, jump);
  const matches = useMemo(() => mergeHits(plan.results, lookup.hits), [plan.results, lookup.hits]);
  const n = plan.number?.number;
  const miss =
    n !== undefined && matches.length === 0 && lookup.done
      ? lookup.error ?? missText(n, plan.repos.length > 0 ? plan.repos : plan.number?.repo ? [plan.number.repo] : [])
      : undefined;

  const pick = (item: SearchItem) => {
    onPick(item);
    setQ('');
    setOpen(false);
    setJump(false);
  };

  // Enter on `Repo#n` before the lookup answers opens the item once it does.
  useEffect(() => {
    const only = matches[0];
    if (jump && lookup.done && matches.length === 1 && only) pick(only);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump, lookup.done, matches]);

  return (
    <div className="search">
      <input
        ref={ref}
        value={q}
        placeholder={
          issues
            ? narrow
              ? 'Search issues'
              : 'Search or jump to an issue, repo or author'
            : narrow
              ? 'Search or jump (/)'
              : 'Search or jump to a PR, repo or author'
        }
        aria-label={issues ? 'Search or jump to an issue, repo or author' : 'Search or jump to a PR, repo or author'}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
          setJump(false);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setQ('');
            e.currentTarget.blur();
          }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive((a) => (matches.length === 0 ? 0 : (a + step + matches.length) % matches.length));
          }
          if (e.key !== 'Enter') return;
          const chosen = matches[active] ?? matches[0];
          if (chosen) pick(chosen);
          else if (plan.number?.repo !== undefined && !lookup.done) setJump(true);
        }}
      />
      {narrow ? null : <KeyCap>/</KeyCap>}
      {open && (matches.length > 0 || miss) ? (
        <ul className="search-results">
          {matches.map((p, i) => (
            <li key={p.id}>
              <button type="button" className={i === active ? 'is-active' : undefined} onMouseDown={() => pick(p)}>
                <span className={`search-kind is-${p.kind}`}>{p.kind === 'pr' ? 'PR' : 'Issue'}</span>{' '}
                <span className="muted">
                  {repoLabel(p.repo)} #{p.number}
                </span>{' '}
                <span>{p.title}</span>
              </button>
            </li>
          ))}
          {miss ? <li className="search-miss muted">{miss}</li> : null}
        </ul>
      ) : null}
    </div>
  );
});

export { syncedLabel } from './StatusMenu';

interface ViewSwitchProps {
  view: ListView;
  prUnseen: number;
  issueUnseen: number;
  activityUnseen: number;
  onView: (v: ListView) => void;
}

function UnseenBadge({ count, what }: { count: number; what: string }) {
  if (count <= 0) return null;
  const text = count > 99 ? '99+' : String(count);
  return (
    <span className="view-badge" title={`${count} unseen ${what}`}>
      {text}
    </span>
  );
}

/** PRs, Issues and Activity tabs. Each carries its unseen count; the key caps show only while Alt is held. */
function ViewSwitch({ view, prUnseen, issueUnseen, activityUnseen, onView }: ViewSwitchProps) {
  const seg = (v: ListView, label: string, unseen: number, what: string, key: string) => {
    const active = view === v;
    return (
      <button
        type="button"
        className={`view-seg${active ? ' is-active' : ''}`}
        aria-pressed={active}
        onClick={() => onView(v)}
        title={`${label} (${key})`}
      >
        <span>{label}</span>
        <UnseenBadge count={unseen} what={what} />
        <KeyCap>{key}</KeyCap>
      </button>
    );
  };
  return (
    <div className="view-switch" role="group" aria-label="List view">
      {seg('prs', 'PRs', prUnseen, 'PRs', 'g p')}
      {seg('issues', 'Issues', issueUnseen, 'issues', 'g i')}
      {seg('activity', 'Activity', activityUnseen, 'activity items', 'g a')}
    </div>
  );
}

/** Badge text for the paired phone count. Nothing at 0, `9+` above 9. */
export function pairBadge(count: number): string | undefined {
  if (count <= 0) return undefined;
  return count > 9 ? '9+' : String(count);
}

/**
 * Paired phone count, or undefined until loaded or when the request fails (the phone is not
 * loopback). Fetches on mount and each time the dialog closes.
 */
function usePairedCount(dialogOpen: boolean): number | undefined {
  const [count, setCount] = useState<number | undefined>();
  useEffect(() => {
    if (dialogOpen) return;
    let live = true;
    api
      .devices()
      .then((r) => live && setCount(r.devices.length))
      .catch(() => live && setCount(undefined));
    return () => {
      live = false;
    };
  }, [dialogOpen]);
  return count;
}

/** Opens the settings dialog (`,`). The gear. `mark` adds the `!` when the GitHub token needs attention. */
export function SettingsButton({ onClick, mark }: { onClick: () => void; mark?: 'danger' | 'attention' }) {
  return (
    <button
      type="button"
      className={`btn icon-btn${mark ? ' has-mark' : ''}`}
      aria-label={mark ? 'Settings, GitHub needs attention' : 'Settings'}
      aria-keyshortcuts=","
      title="Settings (,)"
      onClick={onClick}
    >
      <GearIcon size={14} />
      {mark ? (
        <span className={`top-mark is-${mark}`} aria-hidden="true">
          !
        </span>
      ) : null}
    </button>
  );
}

interface TopbarProps {
  view: ListView;
  onView: (v: ListView) => void;
  prUnseen: number;
  issueUnseen: number;
  activityUnseen: number;
  items: SearchItem[];
  syncedAt: number | undefined;
  rate: RateInfo | undefined;
  refreshDisabled: boolean;
  /** A user refresh is running: the pill reads Syncing. */
  refreshing: boolean;
  theme: Theme;
  searchRef: React.Ref<HTMLInputElement>;
  narrow: boolean;
  onRefresh: () => void;
  onToggleTheme: () => void;
  onPick: (item: SearchItem) => void;
  notify: {
    settings: NotifySettings;
    onChange: (next: NotifySettings) => void;
    density: Density;
    onDensity: (d: Density) => void;
    /** The Orca messages group. Absent when Orca is not reachable. */
    orca?: OrcaMenu | undefined;
  };
  pairOpen: boolean;
  onPairPhone: () => void;
  onSettings: () => void;
  /** The gear's `!` while the GitHub token needs attention. */
  settingsMark?: 'danger' | 'attention';
  connections: {
    view: ConnectionsView;
    onPair: () => void;
    onGithub: () => void;
    keys: boolean;
    localMode?: boolean;
  };
}

/** Layout A top bar (r2-spec 3): Nod and the views, search, then the status pill, bell and gear. */
export function Topbar(p: TopbarProps) {
  const pairCount = usePairedCount(p.pairOpen);
  const [syncNote, setSyncNote] = useState('');
  const wasRefreshing = useRef(false);

  // Only a user refresh is announced. Background syncs stay silent.
  useEffect(() => {
    if (p.refreshing) setSyncNote('Syncing');
    else if (wasRefreshing.current) setSyncNote('Synced');
    wasRefreshing.current = p.refreshing;
  }, [p.refreshing]);

  return (
    <header className="topbar">
      <span className="app-name">
        <Logo size={20} />
        <span className="app-name-text">Nod</span>
      </span>
      <ViewSwitch
        view={p.view}
        prUnseen={p.prUnseen}
        issueUnseen={p.issueUnseen}
        activityUnseen={p.activityUnseen}
        onView={p.onView}
      />
      <Search ref={p.searchRef} items={p.items} issues={p.view === 'issues'} onPick={p.onPick} narrow={p.narrow} />
      <div className="top-right">
        <StatusMenu
          syncedAt={p.syncedAt}
          rate={p.rate}
          refreshing={p.refreshing}
          refreshDisabled={p.refreshDisabled}
          onRefresh={() => !p.refreshing && p.onRefresh()}
          connections={p.connections.view}
          localMode={p.connections.localMode ?? false}
          onPairDevice={p.connections.onPair}
          onPairPhone={p.onPairPhone}
          onGithub={p.connections.onGithub}
          keys={p.connections.keys}
          pairCount={pairCount}
          theme={p.theme}
          onToggleTheme={p.onToggleTheme}
        />
        <NotifyMenu
          settings={p.notify.settings}
          onChange={p.notify.onChange}
          density={p.notify.density}
          onDensity={p.notify.onDensity}
          orca={p.notify.orca}
        />
        <SettingsButton onClick={p.onSettings} mark={p.settingsMark} />
        <span className="sr-only" role="status">
          {syncNote}
        </span>
      </div>
    </header>
  );
}
