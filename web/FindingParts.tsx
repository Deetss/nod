import { useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SEVERITY_WORD, bulkTitle, firstLine, handPreview, type Banner, type Finding, type Severity } from '../shared/findings';
import { targetName, type TargetOption } from '../shared/orca-bots';
import type { BulkRow } from './useFindings';
import { bot } from './org-settings';
import { AlertIcon, Btn, CheckIcon, KeyCap } from './ui';
import { AppDialog } from './AppDialog';
import { PhoneFitSheet, PhoneSheetBar } from './phone/PhoneFitSheet';

/** 12px octagon with a bar: the Blocker and Merge blocked glyph. */
export function OctagonIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
      <path d="M5.2 1h5.6L15 5.2v5.6L10.8 15H5.2L1 10.8V5.2L5.2 1Zm2.05 3.2v4.6h1.5V4.2h-1.5Zm0 6.1v1.5h1.5v-1.5h-1.5Z" fillRule="evenodd" />
    </svg>
  );
}

/** 12px outlined triangle with a bar: the Major glyph. */
function TriangleIcon({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
      <path d="M8 1.8 14.6 13.5H1.4L8 1.8Z" />
      <path d="M8 6v3.6M8 11.2v.4" strokeLinecap="round" />
    </svg>
  );
}

/** Blocker and Major differ by fill, outline, glyph and word. */
export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span className={`sev-badge sev-${severity}`} aria-label={`Severity: ${severity}`}>
      {severity === 'blocker' ? <OctagonIcon /> : <TriangleIcon />}
      {SEVERITY_WORD[severity]}
    </span>
  );
}

interface FindingBtnProps {
  label: string;
  /** Key cap, shown on the focused card. */
  cap?: string;
  busy?: boolean;
  /** Done: dashed, with a check and the past-tense label. */
  spent?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}

/** The 28px action button. Busy keeps the label and swaps the cap for a spinner. */
export function FindingBtn({ label, cap, busy, spent, disabled, title, onClick }: FindingBtnProps) {
  const inert = busy || spent || disabled;
  return (
    <button
      type="button"
      className={`btn finding-btn${spent ? ' is-spent' : ''}${busy ? ' is-busy' : ''}`}
      aria-busy={busy || undefined}
      aria-disabled={inert || undefined}
      title={title}
      onClick={() => {
        if (!inert) onClick();
      }}
    >
      {spent ? <CheckIcon size={12} /> : null}
      {label}
      {busy ? <span className="spinner" aria-hidden="true" /> : cap && !spent ? <KeyCap>{cap}</KeyCap> : null}
    </button>
  );
}

interface PickProps {
  options: readonly TargetOption[];
  value: string | undefined;
  /** Names what the pick is for, for screen readers. */
  label: string;
  disabled?: boolean;
  onPick: (key: string) => void;
  /** Full-width select with its text shown (the bulk dialog); otherwise a caret joined to a button. */
  wide?: boolean;
}

/** The bot picker: a native select, so the phone gets its own picker sheet for free. */
export function BotPick({ options, value, label, disabled, onPick, wide }: PickProps) {
  const select = (
    <select
      className={wide ? 'finding-pick-wide' : 'finding-pick'}
      aria-label={label}
      title={wide ? undefined : label}
      value={value ?? ''}
      disabled={disabled}
      onChange={(e) => onPick(e.target.value)}
    >
      {value === undefined ? <option value="">No bot</option> : null}
      {options.map((o) => (
        <option key={o.key} value={o.key} title={o.hint}>
          {o.paused ? `${o.label} (paused)` : o.label}
        </option>
      ))}
    </select>
  );
  if (wide) return select;
  // The caret is drawn over the select in the text colour, which a background-image cannot take.
  return (
    <span className={`finding-pick-seg${disabled ? ' is-disabled' : ''}`}>
      {select}
      <svg className="finding-pick-caret" width={10} height={10} viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
        <path d="M3.6 5.6h8.8L8 10.8z" />
      </svg>
    </span>
  );
}

interface BannerProps {
  banner: Banner;
  botOn: boolean;
  /** Hand all is possible: the bot is on and an unresolved finding can take a reply. */
  canHand: boolean;
  /** The bot Hand all starts on, for its label. */
  handTo?: string;
  /** Key cap on the button, desktop only. */
  cap?: string;
  onHandAll: () => void;
  /** Dispatch all shows (`showDispatchAll`). */
  canDispatch?: boolean;
  onDispatchAll?: () => void;
  dispatchCap?: string;
  /** Findings sent to Orca from this page. */
  sent?: number;
}

/** Pinned above the findings: unresolved count, Merge blocked or Ready to merge, Hand all and Dispatch all. */
export function FindingBanner({ banner, botOn, canHand, handTo = bot().name, cap, onHandAll, canDispatch, onDispatchAll, dispatchCap, sent = 0 }: BannerProps) {
  const hand =
    banner.blocked && botOn && canHand ? (
      <button type="button" className="btn finding-btn finding-banner-btn" onClick={onHandAll}>
        <span className="finding-banner-label">{`Hand all to ${handTo}`}</span>
        {cap ? <KeyCap>{cap}</KeyCap> : null}
      </button>
    ) : null;
  const dispatch =
    banner.blocked && canDispatch && onDispatchAll ? (
      <button type="button" className="btn finding-btn finding-banner-btn" onClick={onDispatchAll}>
        <span className="finding-banner-label">Dispatch all</span>
        {dispatchCap ? <KeyCap>{dispatchCap}</KeyCap> : null}
      </button>
    ) : null;
  const both = hand !== null && dispatch !== null;
  return (
    <div className={`finding-banner ${banner.blocked ? 'is-blocked' : 'is-ready'}${both ? ' has-actions' : ''}`} role="status">
      <span className="finding-banner-icon">{banner.blocked ? <OctagonIcon size={16} /> : <CheckIcon size={16} />}</span>
      <span className="finding-banner-text">
        <strong>{banner.blocked ? 'Merge blocked' : 'Ready to merge'}</strong>
        <span className="finding-banner-sub">
          {banner.unresolved} unresolved{sent > 0 ? ` · ${sent} sent to Orca` : ''}
        </span>
      </span>
      {both ? (
        <span className="finding-banner-actions">
          {hand}
          {dispatch}
        </span>
      ) : (
        <>
          {hand}
          {banner.blocked && !botOn ? <span className="finding-banner-sub finding-banner-note">No bot set</span> : null}
          {dispatch}
        </>
      )}
    </div>
  );
}

interface BulkProps {
  rows: BulkRow[];
  busy: boolean;
  target: TargetOption | undefined;
  targets: readonly TargetOption[];
  /** Why Orca's bots are not in `targets`. */
  botsError: string | undefined;
  onPick: (key: string) => void;
  phone?: boolean;
  onToggle: (id: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}

const COMMENT_NOTE = 'One reply per thread. The command comes from Settings.';

/** What the dialog says it will do for this bot. */
function bulkNote(t: TargetOption | undefined): string {
  if (!t) return 'Pick a bot to hand these findings to.';
  return t.target.kind === 'comment' ? COMMENT_NOTE : `One handoff to ${t.target.name} in Orca, with every ticked finding and its link.`;
}

/** The row text: the reply the comment bot gets, or the place and finding an Orca bot gets. */
function rowPreview(f: Finding, t: TargetOption | undefined): string {
  if (t?.target.kind === 'orca') return `${f.thread.path}${f.thread.line ? `:${f.thread.line}` : ''} ${firstLine(f.text, 200)}`;
  return handPreview(f, bot());
}

/** The To picker and, when Orca could not list its bots, why. */
function BulkTo({ target, targets, botsError, busy, onPick }: Pick<BulkProps, 'target' | 'targets' | 'botsError' | 'busy' | 'onPick'>) {
  return (
    <div className="finding-bulk-to">
      <label className="finding-bulk-to-row">
        <span className="finding-bulk-to-label">To</span>
        <BotPick wide options={targets} value={target?.key} label="Hand all to" disabled={busy || targets.length === 0} onPick={onPick} />
      </label>
      {botsError ? (
        <p className="finding-bulk-warn" role="alert">
          <AlertIcon size={14} />
          <span>{targets.some((t) => t.target.kind === 'orca') ? botsError : `Orca bots unavailable: ${botsError}`}</span>
        </p>
      ) : null}
    </div>
  );
}

/** One row per finding: the tick, its severity and what the bot will get. */
function BulkRows({ rows, busy, onToggle, target }: Pick<BulkProps, 'rows' | 'busy' | 'onToggle' | 'target'>) {
  return (
    <ul className="finding-bulk-rows">
      {rows.map(({ finding, checked }) => {
        const preview = rowPreview(finding, target);
        return (
          <li key={finding.thread.id} className="finding-bulk-row">
            <label className="finding-bulk-check">
              <input type="checkbox" checked={checked} disabled={busy} onChange={() => onToggle(finding.thread.id)} />
              <SeverityBadge severity={finding.severity} />
            </label>
            <code className="finding-bulk-cmd" title={preview}>
              {preview}
            </code>
          </li>
        );
      })}
    </ul>
  );
}

/** Confirm for Hand all: one reply per ticked finding. Human threads never appear. */
export function BulkDialog(p: BulkProps) {
  return p.phone ? <PhoneBulk {...p} /> : <DesktopBulk {...p} />;
}

const nameOf = (t: TargetOption | undefined): string => (t ? targetName(t.target, bot().name) : 'a bot');

function DesktopBulk({ rows, busy, target, targets, botsError, onPick, onToggle, onCancel, onConfirm }: BulkProps) {
  const n = rows.filter((r) => r.checked).length;
  const ready = n > 0 && target !== undefined;
  const primary = useRef<HTMLButtonElement>(null);
  const go = (): void => {
    if (!busy && ready) onConfirm();
  };
  return (
    <AppDialog
      title={bulkTitle(n, nameOf(target))}
      busy={busy}
      width={520}
      className="finding-bulk"
      initialFocusRef={primary}
      onClose={onCancel}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        if (e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement) return;
        e.preventDefault();
        go();
      }}
      footer={
        <>
          <Btn disabled={busy} onClick={onCancel}>
            Cancel <KeyCap>Esc</KeyCap>
          </Btn>
          <button
            ref={primary}
            type="button"
            className={`btn btn-primary${busy ? ' is-busy' : ''}`}
            disabled={!busy && !ready}
            aria-busy={busy || undefined}
            onClick={go}
          >
            {busy ? <span className="spinner" aria-hidden="true" /> : null}
            {`Hand ${n} to ${nameOf(target)}`}
            <KeyCap>Enter</KeyCap>
          </button>
        </>
      }
    >
      <BulkTo target={target} targets={targets} botsError={botsError} busy={busy} onPick={onPick} />
      <p className="muted small">{bulkNote(target)}</p>
      <BulkRows rows={rows} busy={busy} onToggle={onToggle} target={target} />
    </AppDialog>
  );
}

/** The phone's bottom sheet, mounted on the phone root because the Thread tab sits in a transformed pager. */
function PhoneBulk({ rows, busy, target, targets, botsError, onPick, onToggle, onCancel, onConfirm }: BulkProps) {
  const n = rows.filter((r) => r.checked).length;
  const label = `Hand ${n} to ${nameOf(target)}`;
  return createPortal(
    <PhoneFitSheet
      title={bulkTitle(n, nameOf(target))}
      sub={bulkNote(target)}
      busy={busy}
      onClose={onCancel}
      bar={
        <PhoneSheetBar busy={busy} primary={label} busyLabel={label} disabled={n === 0 || !target} onCancel={onCancel} onPrimary={onConfirm} />
      }
    >
      <div className="finding-bulk is-phone">
        <BulkTo target={target} targets={targets} botsError={botsError} busy={busy} onPick={onPick} />
        <BulkRows rows={rows} busy={busy} onToggle={onToggle} target={target} />
      </div>
    </PhoneFitSheet>,
    document.querySelector('.phone') ?? document.body,
  );
}

/** A status line under the actions: waiting, confirmed, or failed with Retry. */
export function StatusLine({
  tone,
  children,
  retry,
  retryKey,
}: {
  tone: 'wait' | 'ok' | 'err';
  children: ReactNode;
  retry?: () => void;
  retryKey?: string;
}) {
  return (
    <div className={`finding-status is-${tone}`} role={tone === 'err' ? 'alert' : 'status'}>
      <span className="finding-status-icon">
        {tone === 'ok' ? <CheckIcon size={14} /> : tone === 'err' ? <AlertIcon size={14} /> : <span className="finding-clock" aria-hidden="true" />}
      </span>
      <span className="finding-status-text">{children}</span>
      {retry ? (
        <button type="button" className="btn finding-retry" onClick={retry}>
          Retry
          {retryKey ? <KeyCap>{retryKey}</KeyCap> : null}
        </button>
      ) : null}
    </div>
  );
}
