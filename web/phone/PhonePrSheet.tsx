import { Fragment, useContext, useRef, useState } from 'react';
import { blockers, headerPills, openThreads, type Blocker } from '../pr-workspace';
import { OrcaSessionsContext } from '../orca/OrcaContext';
import { openExternal } from '../links';
import { latestChecks } from '../../shared/fix-checks';
import type { PrSummary } from '../../shared/types';
import { splitPath } from '../FilesTree';
import { PrBody } from '../Markdown';
import { FindingList } from '../FindingList';
import { PrThreadList } from '../PrThread';
import type { FindingControls } from '../useFindings';
import { CancelledIcon, CheckIcon, RingIcon, SkippedIcon, XIcon, formatAge } from '../ui';
import { BYPASS_NOTE, bypassBusyNote } from '../../shared/pr-actions';
import { approveDisabled } from './action-items';
import { PhoneBypassConfirm, PhoneBypassError, PhoneBypassPill, type PhoneBypass } from './PhoneBypass';
import { PhoneSheet } from './PhoneSheet';
import { SheetTabs, SwipePager, useTabPager } from './SwipePager';
import type { PhonePr } from './usePhonePr';
import type { ThreadItem } from '../inline/group-threads';
import { repoLabel } from '../repo-label';

type PrTab = 'overview' | 'files' | 'thread' | 'checks';
const TAB_ORDER: readonly PrTab[] = ['overview', 'files', 'thread', 'checks'];

interface PrSheetProps {
  pr: PrSummary;
  viewer: string;
  data: PhonePr;
  /** Present when the reviewer bot has findings on this PR. */
  findings?: FindingControls | undefined;
  writesOff: boolean;
  busy: boolean;
  /** Present when Merge (bypass) takes the Approve slot. */
  bypass?: PhoneBypass | undefined;
  depth: number;
  covered: boolean;
  onClose: () => void;
  onFile: (path: string) => void;
  onMore: () => void;
  onApprove: () => void;
  onComment: () => void;
  /** Reply on a review thread from the Thread tab. Absent while writes are off. */
  onReply?: ((thread: ThreadItem) => void) | undefined;
  /** The viewer's pending review on this PR. Absent while there are no drafts. */
  pending?: { drafts: number; onFinish: () => void; onDiscard: () => void } | undefined;
  /** Set when the checks can be fixed: the checks row opens the fix sheet instead of the Checks tab. */
  onFixChecks?: () => void;
  /** Set when the PR conflicts: the conflicts row opens the fix sheet instead of GitHub. */
  onFixConflicts?: () => void;
}

type FixTaps = Pick<PrSheetProps, 'onFixChecks' | 'onFixConflicts'>;

function FileRow(p: {
  file: PhonePr['files'][number];
  onOpen: () => void;
  onViewed: (v: boolean) => void;
}) {
  const { dir, name } = splitPath(p.file.path);
  return (
    <div className="ph-file" role="button" tabIndex={0} onClick={p.onOpen}>
      <button
        type="button"
        className="ph-file-check"
        aria-label={`${p.file.viewed ? 'Unmark' : 'Mark'} ${name} viewed`}
        aria-pressed={p.file.viewed}
        onClick={(e) => {
          e.stopPropagation();
          p.onViewed(!p.file.viewed);
        }}
      >
        <span className={`ph-box${p.file.viewed ? ' is-on' : ''}`}>{p.file.viewed ? <CheckIcon size={14} /> : null}</span>
      </button>
      <span className="ph-file-text">
        <span className="ph-file-name">{name}</span>
        <span className="ph-file-path">{dir}&lrm;</span>
      </span>
      <span className="ph-file-stat">
        <span className="add">+{p.file.additions}</span> <span className="del">-{p.file.deletions}</span>
        {p.file.changedSinceReview ? <span className="ph-changed">changed</span> : null}
      </span>
    </div>
  );
}

/** Blocker rows, 52px each, then the description under a Show more fold (r2-spec 4.2). */
function Overview({ data, onTab, fix }: { data: PhonePr; onTab: (tab: PrTab) => void; fix: FixTaps }) {
  const d = data.detail.data;
  const [more, setMore] = useState(false);
  if (!d) return <p className="ph-pad ph-muted">{data.detail.error ?? 'Loading…'}</p>;
  const tap = (b: Blocker) => {
    if (b.kind === 'conflicts') return fix.onFixConflicts ?? (() => openExternal(`${d.summary.url}/conflicts`));
    if (b.kind === 'checks-fail') return fix.onFixChecks ?? (() => onTab('checks'));
    if (b.kind === 'checks-run') return () => onTab('checks');
    return () => onTab('thread');
  };
  return (
    <>
      {blockers(d).map((b) => (
        <button key={b.kind} type="button" className="ph-blocker" onClick={tap(b)}>
          <span className={`ph-blocker-glyph is-${b.tone}`} aria-hidden="true">
            {b.glyph}
          </span>
          <span className="ph-blocker-label">{b.label}</span>
          <span className="ph-blocker-go" aria-hidden="true">
            ›
          </span>
        </button>
      ))}
      <div className="ph-pad">
        <h3 className="ph-section-h">Description</h3>
        <div className={`ph-desc${more ? '' : ' is-folded'}`}>
          <PrBody body={d.body} bodyHtml={d.bodyHtml} className="ph-pr-md" />
        </div>
        <button type="button" className="ph-showmore" aria-expanded={more} onClick={() => setMore((m) => !m)}>
          {more ? 'Show less' : 'Show more'}
        </button>
      </div>
    </>
  );
}

function Checks({ data }: { data: PhonePr }) {
  const raw = data.detail.data?.checks;
  const checks = raw && latestChecks(raw);
  if (!checks) return <p className="ph-pad ph-muted">{data.detail.error ?? 'Loading…'}</p>;
  if (checks.length === 0) return <p className="ph-pad ph-muted">No checks reported.</p>;
  return (
    <>
      {checks.map((c) => (
        <div className="ph-check" key={c.name}>
          <span className={`ph-check-word is-${c.status}`}>
            {c.status === 'pass' ? (
              <CheckIcon />
            ) : c.status === 'fail' ? (
              <XIcon />
            ) : c.status === 'cancelled' ? (
              <CancelledIcon />
            ) : c.status === 'skipped' ? (
              <SkippedIcon />
            ) : (
              <RingIcon />
            )}
          </span>
          <span className="ph-check-name">{c.name}</span>
          <span className={`ph-check-word is-${c.status}`}>{c.status}</span>
          <span className="ph-muted">{c.duration}</span>
        </div>
      ))}
    </>
  );
}

function Thread({
  data,
  pr,
  findings,
  onReply,
}: {
  data: PhonePr;
  pr: PrSummary;
  findings?: FindingControls | undefined;
  onReply?: ((thread: ThreadItem) => void) | undefined;
}) {
  if (!data.detail.data) return <p className="ph-pad ph-muted">{data.detail.error ?? 'Loading…'}</p>;
  const items = data.detail.data.thread ?? [];
  if (items.length === 0) return <p className="ph-pad ph-muted">No conversation yet.</p>;
  return (
    <div className="ph-thread">
      {findings ? (
        <FindingList c={findings} phone />
      ) : (
        <PrThreadList items={items} phone host={{ repo: pr.repo, number: pr.number, onChanged: data.reload }} onReply={onReply} />
      )}
    </div>
  );
}

export function PhonePrSheet(p: PrSheetProps) {
  const [tab, setTab] = useState<PrTab>('overview');
  const { available, byPr } = useContext(OrcaSessionsContext);
  const session = available ? byPr[p.pr.id]?.related[0] : undefined;
  const { pr, data } = p;
  const viewed = data.files.filter((f) => f.viewed).length;
  const total = data.files.length;
  const blocked = approveDisabled({ ownPr: pr.author === p.viewer, writesOff: p.writesOff });
  const tabs: [PrTab, string][] = [
    ['overview', 'Overview'],
    ['files', total ? `Files ${total}` : 'Files'],
    // The same count as the desktop Threads tab: open review threads.
    ['thread', data.detail.data ? `Thread ${openThreads(data.detail.data)}` : 'Thread'],
    ['checks', 'Checks'],
  ];
  const bodyRef = useRef<HTMLDivElement>(null);
  const pager = useTabPager(TAB_ORDER, tab, setTab, { disabled: p.covered, scroller: bodyRef });
  const { bypass } = p;
  const merged = data.detail.data?.isOpen === false && data.detail.data.merged === true;
  const bypassBusy = bypass?.phase === 'busy';
  const note = bypass
    ? bypassBusy
      ? bypassBusyNote(pr.number)
      : BYPASS_NOTE
    : blocked && !p.writesOff
      ? blocked
      : undefined;

  return (
    <PhoneSheet
      bodyRef={bodyRef}
      title={`${repoLabel(pr.repo)} #${pr.number}`}
      sub={pr.title}
      depth={p.depth}
      covered={p.covered}
      onClose={p.onClose}
      onMore={p.onMore}
      bar={
        merged ? undefined : bypass?.phase === 'confirm' ? (
          <PhoneBypassConfirm bypass={bypass} />
        ) : (
        <>
          {bypass?.error !== undefined ? <PhoneBypassError message={bypass.error} onClear={bypass.clearError} /> : null}
          {p.pending ? (
            <div className="ph-pending-bar" role="status">
              <span className="ph-pending-text">
                <strong>
                  {p.pending.drafts} pending {p.pending.drafts === 1 ? 'comment' : 'comments'}
                </strong>
                <span>Visible only to you</span>
              </span>
              <button type="button" className="ph-btn" disabled={p.writesOff || p.busy} onClick={p.pending.onDiscard}>
                Discard
              </button>
              <button type="button" className="ph-btn is-primary" disabled={p.writesOff || p.busy} onClick={p.pending.onFinish}>
                Finish
              </button>
            </div>
          ) : null}
          {bypass ? (
            <PhoneBypassPill bypass={bypass} off={p.writesOff} />
          ) : (
            <button type="button" className="ph-btn is-primary" disabled={!!blocked || p.busy} onClick={p.onApprove}>
              Approve
            </button>
          )}
          <button
            type="button"
            className={`ph-btn${p.writesOff ? ' is-off' : ''}`}
            aria-haspopup="dialog"
            onClick={p.onMore}
          >
            Review ▾
          </button>
        </>
        )
      }
    >
      <div className="ph-pad" style={{ paddingBottom: 8 }}>
        <h1 className="ph-sheet-h1">{pr.title}</h1>
        <p className="ph-meta">
          {repoLabel(pr.repo)} #{pr.number} · {pr.author} · {formatAge(pr.createdAt)}
        </p>
        <div className="ph-pills ph-state-pills">
          {merged ? <span className="ph-pill is-done">Merged</span> : null}
          {pr.isDraft ? <span className="ws-pill is-muted">○ Draft</span> : null}
          {headerPills(pr, data.detail.data).map((x) => (
            <span key={x.key} className={`ws-pill is-${x.tone}`}>
              <span aria-hidden="true">{x.glyph}</span> {x.label}
            </span>
          ))}
          {session ? (
            <span className="ws-pill is-orca">
              <span aria-hidden="true">⟳</span> Orca {session.state}
            </span>
          ) : null}
        </div>
        {note && !merged ? <p className="ph-meta ellipsis">{note}</p> : null}
      </div>
      <SheetTabs tabs={tabs} value={tab} onChange={setTab} pager={pager} sticky />
      <SwipePager
        pager={pager}
        flow
        panes={[
          <Overview
            key="overview"
            data={data}
            onTab={setTab}
            fix={{ onFixChecks: p.onFixChecks, onFixConflicts: p.onFixConflicts }}
          />,
          <Fragment key="files">
            {data.detail.data?.lastReviewedSha ? (
              <div className="ph-seg ph-since" role="group" aria-label="Diff mode">
                {(['all', 'since'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={data.mode === m ? 'is-neutral' : undefined}
                    aria-pressed={data.mode === m}
                    onClick={() => data.setMode(m)}
                  >
                    {m === 'all' ? 'All changes' : 'Since my review'}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="ph-progress" aria-label="Viewed progress">
              <div style={{ width: total ? `${(viewed / total) * 100}%` : 0 }} />
            </div>
            {data.files.map((f) => (
              <FileRow key={f.path} file={f} onOpen={() => p.onFile(f.path)} onViewed={(v) => void data.toggleViewed(f.path, v)} />
            ))}
            {total === 0 ? (
              <p className="ph-pad ph-muted">{data.detail.error ?? (data.mode === 'since' ? 'No changes since your review.' : 'No files.')}</p>
            ) : null}
          </Fragment>,
          <Thread key="thread" data={data} pr={pr} findings={p.findings} onReply={p.onReply} />,
          <Checks key="checks" data={data} />,
        ]}
      />
    </PhoneSheet>
  );
}
