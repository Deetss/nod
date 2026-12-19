import type { PrSummary } from '../shared/types';
import { useFollow } from './follow';
import { PrChip } from './PrChip';
import { formatAge } from './ui';
import { repoLabel } from './repo-label';

interface PrRowProps {
  pr: PrSummary;
  selected: boolean;
  onSelect: (pr: PrSummary) => void;
  onOpen: (pr: PrSummary) => void;
}

export interface RowStatus {
  glyph: string;
  label: string;
  tone: 'danger' | 'success' | 'attention' | 'muted' | 'accent';
}

/** The one status a PR row shows at its right edge (r2-spec section 2). A conflict wins over CI. */
export function rowStatus(pr: Pick<PrSummary, 'ci' | 'conflicting' | 'isDraft'>): RowStatus | undefined {
  if (pr.conflicting) return { glyph: '!', label: 'Conflict', tone: 'danger' };
  if (pr.ci === 'fail') return { glyph: '✕', label: 'CI', tone: 'danger' };
  if (pr.ci === 'running') return { glyph: '⟳', label: 'CI', tone: 'attention' };
  if (pr.ci === 'pass') return { glyph: '✓', label: 'CI', tone: 'success' };
  if (pr.isDraft) return { glyph: '○', label: 'Draft', tone: 'muted' };
  return undefined;
}

export function StatusLabel({ status }: { status: RowStatus | undefined }) {
  if (!status) return null;
  const words = status.label === 'CI' ? `CI ${status.glyph === '✕' ? 'failing' : status.glyph === '✓' ? 'passing' : 'running'}` : status.label;
  return (
    <span className={`row-state is-${status.tone}`} title={words}>
      <span aria-hidden="true">{status.glyph}</span> {status.label}
    </span>
  );
}

/**
 * Two lines, 56px (r2-spec 3): the title with the status at the right, then repo, number, author
 * and age. An unseen row has a dot and a bold title. The full title is in the tooltip.
 */
export function PrRow({ pr, selected, onSelect, onOpen }: PrRowProps) {
  const follow = useFollow(pr.id, pr.autoMerge);
  const unseen = pr.seen !== 'seen';
  return (
    <div
      id={`row-${pr.id}`}
      role="option"
      aria-selected={selected}
      className={`row row-2line${selected ? ' is-selected' : ''}${unseen ? ' is-unseen' : ''}${follow.fading ? ' is-exiting' : ''}`}
      onClick={() => onSelect(pr)}
      onDoubleClick={() => onOpen(pr)}
    >
      {unseen ? <span className="dot" aria-hidden="true" /> : null}
      <div className="row-line1">
        <span className="row-title ellipsis" title={pr.title}>
          {pr.title}
        </span>
        {follow.kind ? <PrChip kind={follow.kind} /> : <StatusLabel status={rowStatus(pr)} />}
      </div>
      <div className="row-line2 muted ellipsis">
        {repoLabel(pr.repo)} #{pr.number} · {pr.author} · {formatAge(pr.updatedAt)}
        {unseen ? <span className="sr-only">{pr.seen === 'new' ? ', new' : ', updated'}</span> : null}
      </div>
    </div>
  );
}
