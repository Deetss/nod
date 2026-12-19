import { useCallback, useEffect, useRef, useState } from 'react';
import type { RateInfo } from '../shared/types';
import { ConnectionsPopover } from './connections/ConnectionsMenu';
import { chipFor, LOCAL_MODE_CHIP } from './connections/model';
import { useConnectionsKey } from './connections/useConnectionsKey';
import type { ConnectionsView } from './connections/useConnections';
import { formatReset } from './inbox-utils';
import { clockFormatLabel, nextClockFormat, useClockFormat } from './time-format';
import { formatNum } from './ui';

export type Theme = 'dark' | 'light';

/** The pill reads `! API 18%` below this share of the GraphQL budget. */
const LOW_API = 0.2;
/** The sync age inside the popover ticks this often (r2-spec section 5). */
const AGE_TICK_MS = 30_000;

export type Health =
  | { tone: 'ok'; glyph: '✓'; label: string }
  | { tone: 'busy'; glyph: '⟳'; label: string }
  | { tone: 'attention'; glyph: '!'; label: string }
  | { tone: 'danger'; glyph: '✕'; label: string };

export interface HealthInput {
  refreshing: boolean;
  rate: RateInfo | undefined;
  connections: ConnectionsView['data'];
  localMode: boolean;
}

/** One state for the top bar pill, worst first. Background polls never change it. */
export function healthOf(i: HealthInput): Health {
  const chip = i.localMode ? LOCAL_MODE_CHIP : chipFor(i.connections, { now: Date.now(), clock: '12h' });
  if (chip.tone === 'danger') return { tone: 'danger', glyph: '✕', label: chip.label };
  if (i.refreshing) return { tone: 'busy', glyph: '⟳', label: 'Syncing' };
  if (i.rate && i.rate.limit > 0 && i.rate.remaining < i.rate.limit * LOW_API) {
    return { tone: 'attention', glyph: '!', label: `API ${Math.floor((i.rate.remaining / i.rate.limit) * 100)}%` };
  }
  if (chip.tone === 'attention') return { tone: 'attention', glyph: '!', label: chip.label };
  return { tone: 'ok', glyph: '✓', label: 'All good' };
}

export function syncedLabel(syncedAt: number, now: number): string {
  const s = Math.max(0, Math.round((now - syncedAt) / 1000));
  return s < 60 ? 'Synced just now' : `Synced ${Math.round(s / 60)}m ago`;
}

interface StatusMenuProps {
  syncedAt: number | undefined;
  rate: RateInfo | undefined;
  refreshing: boolean;
  refreshDisabled: boolean;
  onRefresh: () => void;
  connections: ConnectionsView;
  localMode: boolean;
  onPairDevice: () => void;
  /** Opens the phone pairing dialog (`P`). */
  onPairPhone: () => void;
  onGithub: () => void;
  /** `g c` opens the popover on its Connections page while no dialog owns the keyboard. */
  keys: boolean;
  pairCount: number | undefined;
  theme: Theme;
  onToggleTheme: () => void;
}

/**
 * The top bar health pill and its popover: sync, GitHub API, connections, paired phone and theme
 * in one place (r2-spec 3 and 5). The pill stays `✓ All good` while everything is healthy.
 */
export function StatusMenu(p: StatusMenuProps) {
  const [open, setOpen] = useState<false | 'status' | 'connections'>(false);
  const root = useRef<HTMLDivElement>(null);
  const health = healthOf({ refreshing: p.refreshing, rate: p.rate, connections: p.connections.data, localMode: p.localMode });
  const close = useCallback(() => setOpen(false), []);
  useConnectionsKey(p.keys, () => setOpen((o) => (o === 'connections' ? false : 'connections')));

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);

  return (
    <div className="status-menu cx-menu" ref={root}>
      <button
        type="button"
        className={`status-pill is-${health.tone}`}
        aria-expanded={open !== false}
        aria-haspopup="dialog"
        aria-keyshortcuts="g c"
        title="Status: sync, GitHub API, connections and theme (g c)"
        onClick={() => setOpen((o) => (o ? false : 'status'))}
      >
        <span className="status-glyph" aria-hidden="true">
          {health.glyph}
        </span>
        <span className="status-label">{health.label}</span>
      </button>
      {open === 'connections' ? (
        <ConnectionsPopover view={p.connections} onClose={close} onPair={p.onPairDevice} onGithub={p.onGithub} />
      ) : open === 'status' ? (
        <StatusPopover {...p} health={health} onConnections={() => setOpen('connections')} onClose={close} />
      ) : null}
    </div>
  );
}

function StatusPopover(p: StatusMenuProps & { health: Health; onConnections: () => void; onClose: () => void }) {
  const [now, setNow] = useState(Date.now());
  const [clock, cycleClock] = useClockFormat();
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(t);
  }, []);
  const chip = p.localMode ? LOCAL_MODE_CHIP : chipFor(p.connections.data, { now, clock });
  const reset = p.rate ? formatReset(p.rate.resetAt, now, clock) : undefined;
  const pairs = p.pairCount ?? 0;
  return (
    <div className="status-pop" role="dialog" aria-label="Status">
      <section className="status-sec">
        <h2 className="status-h">Sync</h2>
        <div className="status-row">
          <span>{p.refreshing ? 'Syncing...' : p.syncedAt ? syncedLabel(p.syncedAt, now) : 'Not synced yet'}</span>
          <button
            type="button"
            className="status-link"
            aria-keyshortcuts="R"
            title="Refresh (R)"
            disabled={(p.refreshDisabled && !p.refreshing) || p.refreshing}
            aria-busy={p.refreshing || undefined}
            onClick={p.onRefresh}
          >
            Refresh
          </button>
        </div>
      </section>
      {p.rate && reset ? (
        <section className="status-sec">
          <h2 className="status-h">GitHub API</h2>
          <div className="status-row">
            <span>
              {formatNum(p.rate.remaining)} of {formatNum(p.rate.limit)} · resets{' '}
              <button
                type="button"
                className="status-link"
                title={`Time: ${clockFormatLabel(clock)}. Click for ${clockFormatLabel(nextClockFormat(clock))}`}
                onClick={cycleClock}
              >
                {reset.at}
              </button>{' '}
              ({reset.left})
            </span>
          </div>
        </section>
      ) : null}
      <section className="status-sec">
        <h2 className="status-h">Connections</h2>
        <div className="status-row">
          <span className={`status-conn is-${chip.tone}`}>{chip.label}</span>
          <button type="button" className="status-link" aria-keyshortcuts="g c" onClick={p.onConnections}>
            Details
          </button>
        </div>
      </section>
      {p.pairCount === undefined ? null : (
        <section className="status-sec">
          <h2 className="status-h">Paired phone</h2>
          <div className="status-row">
            <span>{pairs === 0 ? 'No phones paired' : pairs === 1 ? '1 phone' : `${pairs} phones`}</span>
            <button
              type="button"
              className="status-link"
              aria-keyshortcuts="P"
              title="Pair phone (P)"
              onClick={() => {
                p.onClose();
                p.onPairPhone();
              }}
            >
              Pair phone
            </button>
          </div>
        </section>
      )}
      <section className="status-sec status-theme">
        <h2 className="status-h">Theme</h2>
        <div className="status-row" role="group" aria-label="Theme">
          {(['dark', 'light'] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={`status-link${p.theme === t ? ' is-on' : ''}`}
              aria-pressed={p.theme === t}
              onClick={() => p.theme !== t && p.onToggleTheme()}
            >
              {t === 'dark' ? 'Dark' : 'Light'}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
