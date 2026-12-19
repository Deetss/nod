import type { IssueSummary } from '../../shared/issue-types';
import { formatAge } from '../ui';
import { statusOption } from '../org-settings';
import { StatusLabel, type RowStatus } from '../PrRow';
import { repoLabel } from '../repo-label';

interface IssueRowProps {
  issue: IssueSummary;
  selected: boolean;
  /** Checkbox state, or undefined when bulk mode is off. */
  checked: boolean | undefined;
  stale: boolean;
  /** Show the project status (when the project resolved). */
  showStatus: boolean;
  /** Dispatched to Orca this session and unchanged since. Covers the gap until Orca reports the live session. */
  orca?: boolean;
  onSelect: (issue: IssueSummary) => void;
  onOpen: (issue: IssueSummary) => void;
  onCheck: (issue: IssueSummary) => void;
}

/** The issue status at the right of the row (r2-spec section 2). */
export function issueStatus(issue: IssueSummary, showStatus: boolean): RowStatus | undefined {
  if (issue.state === 'closed') return { glyph: '✓', label: 'Closed', tone: 'muted' };
  if (showStatus && issue.status === statusOption('inProgress')) return { glyph: '◐', label: 'In progress', tone: 'attention' };
  if (issue.seen === 'new') return { glyph: '✦', label: 'New', tone: 'accent' };
  if (showStatus && issue.status && issue.status !== statusOption('backlog')) return { glyph: '○', label: issue.status, tone: 'muted' };
  return undefined;
}

/** Two lines, 56px (r2-spec 3): title and status, then repo, number, first label and age. */
export function IssueRow({ issue, selected, checked, stale, showStatus, onSelect, onOpen, onCheck }: IssueRowProps) {
  const unseen = issue.seen !== 'seen';
  const bulk = checked !== undefined;
  const lead = bulk ? (
    <input
      type="checkbox"
      className="irow-check"
      checked={checked}
      aria-label={`Select ${repoLabel(issue.repo)} #${issue.number}`}
      onClick={(e) => e.stopPropagation()}
      onChange={() => onCheck(issue)}
    />
  ) : unseen ? (
    <span className="dot" aria-hidden="true" />
  ) : null;
  const label = issue.labels[0]?.name;
  const parent = issue.parent;
  return (
    <div
      id={`row-${issue.id}`}
      role="option"
      aria-selected={selected}
      className={`row irow row-2line${selected ? ' is-selected' : ''}${unseen ? ' is-unseen' : ''}${bulk ? ' is-bulk' : ''}`}
      onClick={() => onSelect(issue)}
      onDoubleClick={() => onOpen(issue)}
    >
      {lead}
      <div className="row-line1">
        <span className={`row-title ellipsis${stale ? ' muted' : ''}`} title={issue.title}>
          {issue.title}
        </span>
        <StatusLabel status={issueStatus(issue, showStatus)} />
      </div>
      <div className="row-line2 muted ellipsis">
        {repoLabel(issue.repo)} #{issue.number}
        {parent ? ` · sub-issue of ${parent.repo === issue.repo ? '' : `${repoLabel(parent.repo)} `}#${parent.number}` : ''}
        {label ? ` · ${label}` : ''} · {formatAge(issue.updatedAt)}
      </div>
    </div>
  );
}
