import type { TargetOption } from '../../shared/orca-bots';

/** Whether a dispatch starts a new worker (agent in a worktree) or hands the issue to an Orca bot. */
export type DispatchMode = 'worker' | 'bot';

const KEY = 'nod-dispatch-mode';

export function loadDispatchMode(): DispatchMode {
  try {
    return window.localStorage.getItem(KEY) === 'bot' ? 'bot' : 'worker';
  } catch {
    return 'worker';
  }
}

export function saveDispatchMode(m: DispatchMode): void {
  try {
    window.localStorage.setItem(KEY, m);
  } catch {
    // storage unavailable; the choice lasts for this dialog only
  }
}

interface SwitchProps {
  mode: DispatchMode;
  /** Bots cannot be picked: Orca listed none or could not list them. */
  botsOff: boolean;
  disabled?: boolean;
  onMode: (m: DispatchMode) => void;
}

/** New worker | Orca bot, first in the dialog body. */
export function DispatchModeSwitch({ mode, botsOff, disabled, onMode }: SwitchProps) {
  const seg = (m: DispatchMode, label: string, off: boolean) => (
    <button
      type="button"
      className={mode === m ? 'is-active' : undefined}
      aria-pressed={mode === m}
      disabled={disabled || off}
      onClick={() => onMode(m)}
    >
      {label}
    </button>
  );
  return (
    <div className="seg dp-mode" role="group" aria-label="Dispatch to">
      {seg('worker', 'New worker', false)}
      {seg('bot', 'Orca bot', botsOff)}
    </div>
  );
}

interface BotProps {
  options: readonly TargetOption[];
  value: string | undefined;
  disabled?: boolean;
  onPick: (key: string) => void;
}

/** The Bot select of bot mode. A paused bot shows but cannot be picked, since it would not take the work. */
export function BotSelect({ options, value, disabled, onPick }: BotProps) {
  return (
    <>
      <label className="field-label" htmlFor="dp-bot">
        Bot
      </label>
      <select id="dp-bot" value={value ?? ''} disabled={disabled} onChange={(e) => onPick(e.target.value)}>
        {options.map((o) => (
          <option key={o.key} value={o.key} title={o.hint} disabled={o.paused}>
            {o.paused ? `${o.label} (paused)` : o.label}
          </option>
        ))}
      </select>
    </>
  );
}
