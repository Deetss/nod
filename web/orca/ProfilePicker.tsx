import { useEffect, useRef, useState } from 'react';
import { AlertIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon } from '@primer/octicons-react';
import {
  HIGH_PCT,
  mostRoom,
  startProfile,
  usageAge,
  type ClauthProfile,
  type ClauthProfilesResponse,
  type UsageAge,
} from '../../shared/clauth';
import { api } from '../api';
import { agoShort } from './hosts';

/** The profiles for a host, loaded when the dialog opens or the host changes. */
export function useClauthProfiles(host: string, repo: string, enabled: boolean) {
  const [res, setRes] = useState<ClauthProfilesResponse>();
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setLoading(true);
    setPicked(undefined);
    // Nod's own endpoint failing hides the picker, so Dispatch works as before; a failed clauth read
    // comes back as `error` and shows.
    Promise.resolve()
      .then(() => api.orcaProfiles(host, repo))
      .then((r) => live && setRes(r))
      .catch(() => live && setRes({ host, available: false, profiles: [] }))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [host, repo, enabled, attempt]);
  const profiles = res?.profiles ?? [];
  const start = startProfile(profiles, res?.saved);
  const value = picked ?? start.name;
  const shown = enabled && (loading || res?.available === true);
  const allOut = shown && !loading && !res?.error && profiles.length > 0 && !profiles.some((p) => p.signedIn);
  return {
    shown,
    loading,
    res,
    value,
    savedOut: picked === undefined ? start.savedOut : undefined,
    allOut: allOut === true,
    pick: setPicked,
    retry: () => setAttempt((n) => n + 1),
    /** The request field: a name, or `null` for the host's own account. Absent when the picker is hidden. */
    request: (): { profile?: string | null } => (shown && !loading ? { profile: res?.error ? null : (value ?? null) } : {}),
  };
}

export type ClauthChoice = ReturnType<typeof useClauthProfiles>;

const usageText = (p: ClauthProfile): string => `5h ${p.fiveHour ?? 0}% · 7d ${p.sevenDay ?? 0}%`;
const high = (p: ClauthProfile): boolean => (p.fiveHour ?? 0) >= HIGH_PCT || (p.sevenDay ?? 0) >= HIGH_PCT;

function Bar({ pct, age }: { pct: number; age: UsageAge }) {
  const tone = age === 'stale' ? ' is-stale' : pct >= HIGH_PCT ? ' is-high' : '';
  return (
    <span className="progress profile-bar" aria-hidden="true">
      <div className={tone.trim()} style={{ width: `${Math.max(4, pct)}%` }} />
    </span>
  );
}

function sourceNote(hostLabel: string, age: UsageAge, oldest: number | undefined, now: number): string {
  if (age === 'unknown') return `clauth on ${hostLabel} · usage unknown`;
  return `clauth on ${hostLabel} · usage ${oldest ? agoShort(oldest) : 'now'} ago`;
}

/** Why the 5h or 7d window is spent, for the warning line. */
function spentLine(p: ClauthProfile): string {
  const window = (p.fiveHour ?? 0) >= HIGH_PCT ? '5h' : '7d';
  const resets = window === '5h' ? p.fiveHourResets : p.sevenDayResets;
  const at = resets ? new Date(resets).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : undefined;
  const used = (window === '5h' ? p.fiveHour : p.sevenDay) ?? 0;
  const head = used >= 100 ? `${p.name} has used all of its ${window} window.` : `${p.name} has used ${used}% of its ${window} window.`;
  return at ? `${head} It resets at ${at}.` : head;
}

interface FieldProps {
  c: ClauthChoice;
  hostLabel: string;
  disabled?: boolean;
  now?: number;
}

/** The Profile row of the Dispatch dialog. Hidden when the host has no clauth. */
export function ProfileField({ c, hostLabel, disabled, now = Date.now() }: FieldProps) {
  if (!c.shown) return null;
  const profiles = c.res?.profiles ?? [];
  const age = usageAge(profiles, now);
  const oldest = Math.min(...profiles.filter((p) => p.signedIn && p.fetchedAt).map((p) => p.fetchedAt as number));
  const label = (note: string) => (
    <span className="profile-label">
      <span className="field-label">Profile</span>
      <span className="muted small">{note}</span>
    </span>
  );
  if (c.loading) {
    return (
      <div className="profile-field">
        {label(`clauth on ${hostLabel}`)}
        <div className="profile-dead">
          <span>{`Reading profiles on ${hostLabel}...`}</span>
          <span className="spinner" aria-hidden="true" />
        </div>
      </div>
    );
  }
  if (c.res?.error) {
    return (
      <div className="profile-field">
        {label(`clauth on ${hostLabel}`)}
        <div className="profile-dead">Host default account</div>
        <p className="profile-warn">
          <AlertIcon size={14} />
          <span>{`Could not read clauth on ${hostLabel}.`}</span>
        </p>
        <span className="muted small">The host is online; only the clauth read failed. Dispatch runs under the host default account.</span>
        <span>
          <button type="button" className="btn profile-retry" disabled={disabled} onClick={c.retry}>
            Retry
          </button>
        </span>
      </div>
    );
  }
  if (c.allOut) {
    return (
      <div className="profile-field">
        {label(`clauth on ${hostLabel}`)}
        <div className="profile-dead">No profile is signed in</div>
        <p className="profile-warn">
          <AlertIcon size={14} />
          <span>{`Every clauth profile on ${hostLabel} is signed out.`}</span>
        </p>
        <span className="muted small">Run clauth login &lt;profile&gt; on that host, then reopen Dispatch.</span>
      </div>
    );
  }
  const current = profiles.find((p) => p.name === c.value);
  return (
    <div className="profile-field">
      {label(sourceNote(hostLabel, age, Number.isFinite(oldest) ? oldest : undefined, now))}
      <ProfileSelect profiles={profiles} value={c.value} age={age} disabled={disabled} onPick={c.pick} />
      {c.savedOut ? (
        <>
          <p className="profile-warn">
            <AlertIcon size={14} />
            <span>{`${c.savedOut} is signed out. Run clauth login ${c.savedOut} to use it.`}</span>
          </p>
          <span className="muted small">{`${c.value ?? 'The host default'} is picked for now. Your saved choice stays.`}</span>
        </>
      ) : current && high(current) && age !== 'unknown' ? (
        <>
          <p className="profile-warn">
            <AlertIcon size={14} />
            <span>{spentLine(current)}</span>
          </p>
          <span className="muted small">Still pickable; the agent waits or stops until the reset.</span>
        </>
      ) : null}
    </div>
  );
}

interface SelectProps {
  profiles: readonly ClauthProfile[];
  value: string | undefined;
  age: UsageAge;
  disabled?: boolean;
  onPick: (name: string) => void;
}

/** A select in the host menu's style. Signed-out profiles are listed greyed and cannot be picked. */
function ProfileSelect({ profiles, value, age, disabled, onPick }: SelectProps) {
  const [open, setOpen] = useState(false);
  const usable = profiles.filter((p) => p.signedIn);
  const [focus, setFocus] = useState(0);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const room = age === 'unknown' ? undefined : mostRoom(profiles);
  useEffect(() => {
    if (!open) return;
    setFocus(Math.max(0, usable.findIndex((p) => p.name === value)));
    menu.current?.focus({ preventScroll: true });
    const away = (e: MouseEvent) => {
      if (!menu.current?.parentElement?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
    // Runs on opening only.
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const pick = (name: string) => {
    onPick(name);
    close();
  };
  const current = profiles.find((p) => p.name === value);
  const showUsage = age !== 'unknown';
  return (
    <div className="profile-select">
      <button
        ref={button}
        type="button"
        className="profile-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Profile: ${value ?? 'none'}`}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        <span className="profile-name">{value ?? 'Host default'}</span>
        {current?.plan ? <span className="profile-plan">{current.plan}</span> : null}
        <span className={`profile-usage${current && high(current) && showUsage ? ' is-high' : ''}`}>
          {current && showUsage ? usageText(current) : ''}
        </span>
        {open ? <ChevronUpIcon size={14} /> : <ChevronDownIcon size={14} />}
      </button>
      {open ? (
        <div
          ref={menu}
          className="orca-host-menu profile-menu"
          role="listbox"
          tabIndex={-1}
          aria-label="clauth profile"
          aria-activedescendant={`profile-${usable[focus]?.name ?? ''}`}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              close();
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              e.stopPropagation();
              setFocus((f) => Math.min(usable.length - 1, Math.max(0, f + (e.key === 'ArrowDown' ? 1 : -1))));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              const p = usable[focus];
              if (p) pick(p.name);
            }
          }}
        >
          {profiles.map((p) => {
            const on = p.name === value;
            const i = usable.indexOf(p);
            if (!p.signedIn) {
              return (
                <div key={p.name} role="option" aria-disabled="true" aria-selected={false} className="profile-row is-out">
                  <span className="profile-row-name">{p.name}</span>
                  <span className="profile-row-plan">{p.plan ?? ''}</span>
                  <span className="profile-row-note">{`signed out. Run clauth login ${p.name} to use it.`}</span>
                </div>
              );
            }
            const tag = p.isDefault ? 'clauth default' : p.name === room ? 'most room' : '';
            return (
              <div
                key={p.name}
                id={`profile-${p.name}`}
                role="option"
                aria-selected={on}
                className={`profile-row${on ? ' is-on' : ''}${i === focus ? ' is-focus' : ''}`}
                onMouseEnter={() => setFocus(i)}
                onClick={() => pick(p.name)}
              >
                <span className="profile-row-name">{p.name}</span>
                <span className="profile-row-plan">{p.plan ?? ''}</span>
                {showUsage ? (
                  <>
                    <span className="profile-row-win">5h</span>
                    <Bar pct={p.fiveHour ?? 0} age={age} />
                    <span className={`profile-row-pct${age === 'stale' ? ' muted' : ''}`}>{`${p.fiveHour ?? 0}%`}</span>
                    <span className="profile-row-win">7d</span>
                    <Bar pct={p.sevenDay ?? 0} age={age} />
                    <span className={`profile-row-pct${age === 'stale' ? ' muted' : ''}`}>{`${p.sevenDay ?? 0}%`}</span>
                  </>
                ) : (
                  <span className="profile-row-note">usage unknown</span>
                )}
                <span className="profile-row-tag">{tag}</span>
                <span className="profile-row-check">{on ? <CheckIcon size={14} /> : null}</span>
              </div>
            );
          })}
          <div className="orca-host-divider" role="separator" />
          <p className="orca-host-foot">Usage from clauth. Your last pick is kept for this repo.</p>
        </div>
      ) : null}
    </div>
  );
}
