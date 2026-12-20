import { commentsNoun } from '../shared/fix-comments';
import { bot } from './org-settings';
import type { FixKind, MenuControls } from './useFixChecks';

/** One row of a fix menu: the desktop popover and the phone action sheet both draw these. */
export interface FixRow {
  kind: FixKind;
  title: string;
  sub: string;
  disabled: boolean;
}

/** What the rows read from the controls. The phone passes a plain object. */
export type FixRowInput = Pick<MenuControls, 'mode' | 'disabled' | 'orca' | 'busy' | 'busyKind' | 'count' | 'all'> & {
  /** The phone's dispatch starts a worker and has no bot choice. */
  workerOnly?: boolean;
};

const DISPATCHING = 'Dispatching...';
const POSTING = 'Posting...';
const UNMAPPED = 'Repo not in Orca';
/** Row kinds that are consistent across all 5 places. */
export const DISPATCH_KIND = 'dispatch';
export const BOT_KIND = 'bot';
export const COPY_KIND = 'copy';

/** Last in every mode. Needs neither Orca nor the bot, so it is never disabled. */
export const COPY_ROW: FixRow = {
  kind: COPY_KIND,
  title: 'Copy for agent',
  sub: 'Copies the prompt to paste into any agent',
  disabled: false,
};
const CONFLICTS_ORCA_SUB = 'New worktree on the PR branch. The agent merges the base branch and resolves conflicts.';

/** Uniform dispatch rows shown in all 5 places: New worker (dispatch), Orca bot, and Copy for agent.
 * Row order follows the original mode-specific ordering, but the row kinds are always the same.
 */
export function fixRowsFor(fix: FixRowInput): FixRow[] {
  const b = bot();
  const off = fix.disabled;
  const rows: FixRow[] = [];

  // Conflicts mode: Orca first; the bot, when configured, shows disabled since it cannot merge.
  if (fix.mode === 'conflicts') {
    if (fix.orca !== 'absent') {
      const unmapped = fix.orca === 'unmapped';
      rows.push({
        kind: DISPATCH_KIND,
        title: 'Dispatch with Orca',
        sub: unmapped ? UNMAPPED : off ?? (fix.busy ? DISPATCHING : CONFLICTS_ORCA_SUB),
        disabled: unmapped,
      });
    }
    if (b.enabled) {
      rows.push({
        kind: BOT_KIND,
        title: `Hand to ${b.name}`,
        sub: `${b.name} cannot resolve conflicts yet. It has no git merge.`,
        disabled: true,
      });
    }
    rows.push({...COPY_ROW});
    return rows;
  }

  // Comments mode: dispatch first, then bot, then Copy for agent.
  if (fix.mode === 'comments') {
    const what = fix.all ? commentsNoun(fix.count ?? 0) : 'this comment';
    if (fix.orca !== 'absent') {
      const unmapped = fix.orca === 'unmapped';
      rows.push({
        kind: DISPATCH_KIND,
        title: 'Dispatch with Orca',
        sub:
          off ??
          (unmapped
            ? UNMAPPED
            : fix.busy && fix.busyKind === 'dispatch'
              ? DISPATCHING
              : `New worktree on the PR branch. The agent fixes ${what}.`),
        disabled: off !== undefined || unmapped,
      });
    }
    if (b.enabled) {
      rows.push({
        kind: BOT_KIND,
        title: `Hand to ${b.name}`,
        sub:
          off ??
          (fix.busy && fix.busyKind === 'bot'
            ? POSTING
            : fix.all
              ? `Posts one ${b.command} comment listing ${what}`
              : `Posts ${b.command} asking to fix this comment`),
        disabled: off !== undefined,
      });
    }
    rows.push({...COPY_ROW});
    return rows;
  }

  // Checks mode: dispatch first, then bot, then Copy for agent.
  if (fix.orca !== 'absent') {
    const unmapped = fix.orca === 'unmapped';
    rows.push({
      kind: DISPATCH_KIND,
      title: 'Dispatch with Orca',
      sub: off ?? (unmapped ? UNMAPPED : fix.workerOnly ? 'New worktree on the PR branch' : 'A new worker or an Orca bot'),
      disabled: off !== undefined || unmapped,
    });
  }
  if (b.enabled) {
    rows.push({
      kind: BOT_KIND,
      title: `Hand to ${b.name}`,
      sub: off ?? `Posts a ${b.command} comment on the PR`,
      disabled: off !== undefined,
    });
  }
  rows.push({...COPY_ROW});
  return rows;
}

export const fixMenuLabel = (fix: Pick<MenuControls, 'mode' | 'all'>): string =>
  fix.mode === 'conflicts'
    ? 'Resolve conflicts'
    : fix.mode === 'comments'
      ? fix.all
        ? 'Fix review comments'
        : 'Fix review comment'
      : 'Fix failing checks';
