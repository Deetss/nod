import { failingChecks, latestChecks } from '../shared/fix-checks';
import { bucketChecks } from '../shared/status-box';
import type { PrDetail, PrSummary } from '../shared/types';

/** The PR workspace tabs (r2-spec 3.1). */
export type PrTab = 'overview' | 'files' | 'checks' | 'commits' | 'threads';

export const PR_TABS: readonly PrTab[] = ['overview', 'files', 'checks', 'commits', 'threads'];

/** A PR opens on Files while it has an unviewed file, otherwise on Overview (r2-spec 3). */
export function defaultTab(d: Pick<PrDetail, 'files'>): PrTab {
  return d.files.some((f) => !f.viewed) ? 'files' : 'overview';
}

export interface CheckCount {
  passed: number;
  total: number;
  failing: number;
  running: number;
}

export function checkCount(d: Pick<PrDetail, 'checks'>): CheckCount {
  const b = bucketChecks(latestChecks(d.checks));
  return { passed: b.successful + b.skipped, total: b.total, failing: b.failing + b.cancelled, running: b.pending };
}

/** Review threads that are open: posted, not resolved. */
export function openThreads(d: Pick<PrDetail, 'thread'>): number {
  return (d.thread ?? []).filter((t) => t.kind === 'thread' && !t.pending && !t.resolved).length;
}

export type BlockerKind = 'conflicts' | 'checks-fail' | 'checks-run' | 'threads' | 'changes' | 'draft';

export interface Blocker {
  kind: BlockerKind;
  glyph: '✕' | '!' | '⟳' | '○';
  tone: 'danger' | 'attention' | 'muted';
  label: string;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One row per thing that stops a merge, worst first. An open PR with none has no `Before merge` list. */
export function blockers(d: PrDetail): Blocker[] {
  if (d.isOpen === false) return [];
  const out: Blocker[] = [];
  if (d.mergeable === 'CONFLICTING') out.push({ kind: 'conflicts', glyph: '✕', tone: 'danger', label: `Conflicts with ${d.baseRef}` });
  const failing = failingChecks(latestChecks(d.checks)).map((c) => c.name);
  if (failing.length > 0) {
    out.push({ kind: 'checks-fail', glyph: '✕', tone: 'danger', label: `${plural(failing.length, 'check fails', 'checks fail')}: ${failing.join(', ')}` });
  }
  const c = checkCount(d);
  if (c.running > 0) out.push({ kind: 'checks-run', glyph: '⟳', tone: 'attention', label: `${plural(c.running, 'check', 'checks')} still running` });
  if (d.reviewDecision === 'CHANGES_REQUESTED') out.push({ kind: 'changes', glyph: '!', tone: 'attention', label: 'Changes requested' });
  const open = openThreads(d);
  if (open > 0) out.push({ kind: 'threads', glyph: '!', tone: 'attention', label: `${plural(open, 'review thread', 'review threads')} open` });
  // A detail cached without its summary has no draft flag; the list row shows Draft then.
  if (d.summary?.isDraft) out.push({ kind: 'draft', glyph: '○', tone: 'muted', label: 'Draft: not ready for review' });
  return out;
}

export interface HeaderPill {
  key: string;
  glyph: string;
  label: string;
  tone: 'danger' | 'attention' | 'success' | 'accent';
}

/** The state pills in the header meta row. With no detail yet they come from the list row. */
export function headerPills(pr: PrSummary, d: PrDetail | undefined): HeaderPill[] {
  const out: HeaderPill[] = [];
  if (d ? d.mergeable === 'CONFLICTING' : pr.conflicting) out.push({ key: 'conflicts', glyph: '✕', label: 'Conflicts', tone: 'danger' });
  if (d) {
    const c = checkCount(d);
    if (c.total > 0) {
      const tone = c.failing > 0 ? 'danger' : c.running > 0 ? 'attention' : 'success';
      const glyph = c.failing > 0 ? '✕' : c.running > 0 ? '⟳' : '✓';
      out.push({ key: 'checks', glyph, label: `Checks ${c.passed}/${c.total}`, tone });
    }
  } else if (pr.ci !== 'none') {
    const fail = pr.ci === 'fail';
    out.push({ key: 'checks', glyph: fail ? '✕' : pr.ci === 'running' ? '⟳' : '✓', label: 'Checks', tone: fail ? 'danger' : pr.ci === 'running' ? 'attention' : 'success' });
  }
  return out;
}
