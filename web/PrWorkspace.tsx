import { useContext, useRef, type ReactNode } from 'react';
import { MenuButton, MenuItem } from './MenuButton';
import { DRAFT_HINT, OWN_PR_HINT, type ReviewAccess } from '../shared/pr-actions';
import { mergeMethodLabel, type FileItem, type PrDetail, type PrSummary } from '../shared/types';
import { BypassError, BypassStrip, type BypassControl } from './BypassMerge';
import { CommitsCard, ThreadCard, type ActionKind } from './DetailBody';
import { splitPath } from './FilesTree';
import { FixButton } from './FixMenu';
import { useFollow } from './follow';
import { openExternal } from './links';
import { PrBody } from './Markdown';
import { OrcaSessionsContext } from './orca/OrcaContext';
import { PendingDrafts } from './PendingDrafts';
import { PrChip } from './PrChip';
import { blockers, checkCount, headerPills, openThreads, type Blocker, type PrTab } from './pr-workspace';
import { repoLabel } from './repo-label';
import { StatusSummary } from './StatusSummary';
import { SKELETON_DELAY_MS, formatAge, useDelayed } from './ui';
import type { CommentControls } from './useFixComments';
import { RESOLVE_SCOPE, type FixControls, type MenuControls } from './useFixChecks';
import type { FindingControls } from './useFindings';

interface HeaderProps {
  pr: PrSummary;
  detail: PrDetail | undefined;
  access: ReviewAccess;
  disabled: boolean;
  bypass: BypassControl | undefined;
  onAction: (kind: ActionKind) => void;
  onChanged: () => void;
  onCopyLink: () => void;
}

/** Title, the 3 header actions, then repo, branch, age and the state pills (r2-spec 3.1). */
function WorkspaceHeader({ pr, detail, access, disabled, bypass, onAction, onChanged, onCopyLink }: HeaderProps) {
  const { available, byPr } = useContext(OrcaSessionsContext);
  const { kind } = useFollow(pr.id, pr.autoMerge);
  const session = available ? byPr[pr.id]?.related[0] : undefined;
  const open = detail?.isOpen !== false;
  const own = access.ownPr;
  const drafts = detail?.pendingReview?.drafts ?? 0;
  const control = access.bypass ? bypass : undefined;
  const busy = control?.phase === 'busy';
  const off = disabled || busy || !detail;
  return (
    <div className="ws-head">
      <div className="ws-title-row">
        <h1 className="ws-title ellipsis" title={pr.title}>
          {pr.title}
        </h1>
        {open ? (
          <div className="ws-actions">
            <button
              type="button"
              className="btn btn-primary"
              aria-keyshortcuts="a"
              disabled={off || own}
              title={own ? OWN_PR_HINT : 'Approve (a)'}
              onClick={() => onAction('approve')}
            >
              Approve
            </button>
            <MenuButton
              label={<>Review{drafts > 0 ? ` (${drafts})` : ''} ▾</>}
              title="Request changes (r), comment (c) and pending comments"
              extra={
                detail && drafts > 0 ? (
                  <div className="ws-menu-drafts">
                    <PendingDrafts detail={detail} disabled={off} onChanged={onChanged} />
                  </div>
                ) : null
              }
            >
              {(close) => (
                <>
                  <MenuItem keyHint="r" disabled={off || own} title={own ? OWN_PR_HINT : undefined} onClick={() => (close(), onAction('request'))}>
                    Request changes
                  </MenuItem>
                  <MenuItem keyHint="c" disabled={off} onClick={() => (close(), onAction('comment'))}>
                    Comment
                  </MenuItem>
                </>
              )}
            </MenuButton>
            <MenuButton label="···" className="ws-more" title="More actions">
              {(close) => (
                <>
                  {access.draft && own ? (
                    <MenuItem keyHint="y" disabled={off} onClick={() => (close(), onAction('ready'))}>
                      Ready for review
                    </MenuItem>
                  ) : null}
                  <MenuItem
                    keyHint="m"
                    disabled={off || access.draft || pr.autoMerge === true}
                    title={access.draft ? DRAFT_HINT : undefined}
                    onClick={() => (close(), onAction('merge'))}
                  >
                    {pr.autoMerge ? 'Auto-merge is on' : `Auto-merge${detail ? ` (${mergeMethodLabel(detail.mergeMethod)})` : ''}`}
                  </MenuItem>
                  {control ? (
                    <MenuItem keyHint="M" disabled={disabled || busy} onClick={() => (close(), control.open())}>
                      Merge (bypass)
                    </MenuItem>
                  ) : access.admin === 'hidden' ? null : (
                    <MenuItem
                      keyHint="M"
                      disabled={off || access.admin !== 'ready'}
                      title={access.admin === 'ready' ? 'Bypasses required review' : (access.blockerTitle ?? access.blocker)}
                      onClick={() => (close(), onAction('admin'))}
                    >
                      {access.admin === 'ready' ? 'Admin merge' : `Admin merge: ${access.blocker ?? 'waiting for checks'}`}
                    </MenuItem>
                  )}
                  <MenuItem keyHint="O" onClick={() => (close(), openExternal(pr.url))}>
                    Open on GitHub ↗
                  </MenuItem>
                  <MenuItem keyHint="Y" onClick={() => (close(), onCopyLink())}>
                    Copy link
                  </MenuItem>
                </>
              )}
            </MenuButton>
          </div>
        ) : null}
      </div>
      <div className="ws-meta">
        <span className="ws-meta-text">
          {repoLabel(pr.repo)} #{pr.number} · {pr.author}
          {detail ? ' wants to merge into' : ''}
        </span>
        {detail ? <span className="ws-branch mono">{detail.baseRef}</span> : null}
        <span className="ws-meta-text">· {formatAge(pr.createdAt)}</span>
        {pr.isDraft ? <span className="ws-pill is-muted">○ Draft</span> : null}
        {headerPills(pr, detail).map((p) => (
          <span key={p.key} className={`ws-pill is-${p.tone}`}>
            <span aria-hidden="true">{p.glyph}</span> {p.label}
          </span>
        ))}
        {session ? (
          <span className="ws-pill is-orca" title={session.reason}>
            <span aria-hidden="true">⟳</span> Orca {session.name} {session.state}
          </span>
        ) : null}
        {kind ? <PrChip kind={kind} /> : null}
      </div>
      {control?.error !== undefined ? <BypassError message={control.error} /> : null}
      {detail && control?.phase === 'confirm' ? <BypassStrip detail={detail} control={control} /> : null}
    </div>
  );
}

const TAB_LABEL: Record<PrTab, string> = {
  overview: 'Overview',
  files: 'Files',
  checks: 'Checks',
  commits: 'Commits',
  threads: 'Threads',
};

function tabCounter(tab: PrTab, pr: PrSummary, d: PrDetail | undefined): string | undefined {
  if (tab === 'files') return String(d?.files.length ?? pr.changedFiles);
  if (tab === 'commits') return String(d?.commitTotal ?? pr.commitCount);
  if (!d) return undefined;
  if (tab === 'checks') {
    const c = checkCount(d);
    return c.total > 0 ? `${c.passed}/${c.total}` : undefined;
  }
  if (tab === 'threads') {
    const n = openThreads(d);
    return n > 0 ? String(n) : undefined;
  }
  return undefined;
}

interface TabsProps {
  tab: PrTab;
  pr: PrSummary;
  detail: PrDetail | undefined;
  onTab: (t: PrTab) => void;
  /** The detail is on its way: a 2px progress line runs along the tab bar's bottom edge (r2-spec 5). */
  loading: boolean;
}

function Tabs({ tab, pr, detail, onTab, loading }: TabsProps) {
  return (
    <div className={`ws-tabs${loading ? ' is-loading' : ''}`} role="tablist" aria-label="Pull request" aria-busy={loading || undefined}>
      {(Object.keys(TAB_LABEL) as PrTab[]).map((t) => {
        const n = tabCounter(t, pr, detail);
        return (
          <button
            key={t}
            type="button"
            role="tab"
            id={`ws-tab-${t}`}
            aria-selected={tab === t}
            aria-controls="ws-body"
            className={`ws-tab${tab === t ? ' is-active' : ''}`}
            onClick={() => onTab(t)}
          >
            {TAB_LABEL[t]}
            {n ? <span className="ws-count">{n}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

interface BeforeMergeProps {
  detail: PrDetail;
  resolve: MenuControls | undefined;
  access: ReviewAccess;
  disabled: boolean;
  onTab: (t: PrTab) => void;
  onAction: (kind: ActionKind) => void;
}

function BlockerAction({ b, ...p }: BeforeMergeProps & { b: Blocker }) {
  if (b.kind === 'conflicts') {
    return p.resolve ? (
      <FixButton fix={p.resolve} scope={RESOLVE_SCOPE} label="Resolve conflicts" className="before-act">
        Resolve ▾
      </FixButton>
    ) : (
      <a className="btn before-act" href={`${p.detail.summary.url}/conflicts`} target="_blank" rel="noopener noreferrer">
        Resolve on GitHub ↗
      </a>
    );
  }
  if (b.kind === 'checks-fail' || b.kind === 'checks-run') {
    return (
      <button type="button" className="btn before-act" onClick={() => p.onTab('checks')}>
        View checks
      </button>
    );
  }
  if (b.kind === 'draft') {
    return p.access.ownPr ? (
      <button type="button" className="btn before-act" disabled={p.disabled} onClick={() => p.onAction('ready')}>
        Ready for review
      </button>
    ) : null;
  }
  return (
    <button type="button" className="btn before-act" onClick={() => p.onTab('threads')}>
      View threads
    </button>
  );
}

/** One row per blocker (r2-spec 3.3). No blocker means no section. */
function BeforeMerge(p: BeforeMergeProps) {
  const rows = blockers(p.detail);
  if (rows.length === 0) return null;
  return (
    <section className="ov-sec" aria-label="Before merge">
      <h2 className="ov-h">Before merge</h2>
      <ul className="before-list">
        {rows.map((b) => (
          <li key={b.kind} className="before-row">
            <span className={`before-glyph is-${b.tone}`} aria-hidden="true">
              {b.glyph}
            </span>
            <span className="before-label ellipsis" title={b.label}>
              {b.label}
            </span>
            <BlockerAction b={b} {...p} />
          </li>
        ))}
      </ul>
    </section>
  );
}

const COMMITS_SHOWN = 3;

function Overview({ detail, onOpenOrca, ...p }: BeforeMergeProps & { onOpenOrca: () => void }) {
  const { available, byPr } = useContext(OrcaSessionsContext);
  const s = detail.summary;
  const session = available ? byPr[s.id]?.related[0] : undefined;
  const reviewers = s.requested ?? [];
  return (
    <div className="ov">
      <div className="ov-main">
        <BeforeMerge detail={detail} {...p} />
        <section className="ov-sec" aria-label="Description">
          <h2 className="ov-h">Description</h2>
          <div className="ov-desc">
            {detail.body.trim() || detail.bodyHtml ? <PrBody body={detail.body} bodyHtml={detail.bodyHtml} /> : <p className="muted">No description.</p>}
          </div>
        </section>
        {detail.commits.length > 0 ? (
          <section className="ov-sec" aria-label="Latest commits">
            <h2 className="ov-h">Latest commits</h2>
            <ul className="ov-commits">
              {detail.commits.slice(-COMMITS_SHOWN).reverse().map((c) => (
                <li key={c.sha} className="ov-commit">
                  <span className="mono ov-sha">{c.sha.slice(0, 7)}</span>
                  <span className="ellipsis" title={c.message}>
                    {c.message}
                  </span>
                  {c.isNew ? <span className="ws-count">new</span> : null}
                </li>
              ))}
            </ul>
            <button type="button" className="ov-link" onClick={() => p.onTab('commits')}>
              Show all {detail.commitTotal} commits in the Commits tab
            </button>
          </section>
        ) : null}
      </div>
      <aside className="ov-rail" aria-label="Properties">
        <section className="rail-sec">
          <h2 className="rail-h">Branch</h2>
          <div className="rail-v rail-branch">
            <span className="ws-branch mono ellipsis" title={detail.headRef}>
              {detail.headRef}
            </span>
            <span aria-hidden="true">→</span>
            <span className="ws-branch mono">{detail.baseRef}</span>
          </div>
        </section>
        <section className="rail-sec">
          <h2 className="rail-h">Author</h2>
          <div className="rail-v">{s.author}</div>
        </section>
        <section className="rail-sec">
          <h2 className="rail-h">Reviewers</h2>
          <div className="rail-v">
            {reviewers.length > 0 ? reviewers.join(', ') : <span className="muted">None requested</span>}
            {(detail.approvals ?? 0) > 0 ? <span className="muted"> · {detail.approvals} approved ✓</span> : null}
          </div>
        </section>
        {session ? (
          <section className="rail-sec">
            <h2 className="rail-h">Orca</h2>
            <div className="rail-v">
              <span className="rail-orca" aria-hidden="true">
                ⟳
              </span>{' '}
              {session.name} · {session.state}
              {session.lastOutputAt ? ` · ${formatAge(new Date(session.lastOutputAt).toISOString())} ago` : ''}
            </div>
          </section>
        ) : null}
        <section className="rail-sec">
          <h2 className="rail-h">Changes</h2>
          <div className="rail-v muted">
            +{s.additions} −{s.deletions} · {s.changedFiles} file{s.changedFiles === 1 ? '' : 's'}
          </div>
        </section>
        <div className="rail-actions">
          {session ? (
            <button type="button" className="btn" aria-keyshortcuts="o" onClick={onOpenOrca}>
              Open in Orca
            </button>
          ) : null}
          <button type="button" className="btn" aria-keyshortcuts="O" onClick={() => openExternal(s.url)}>
            Open on GitHub ↗
          </button>
        </div>
      </aside>
    </div>
  );
}

/** A flat list of the PR's files with their viewed state (r2-spec 3.2). */
function FileList({ files, currentPath, onOpenFile }: { files: FileItem[]; currentPath: string | undefined; onOpenFile: (path: string) => void }) {
  const viewed = files.filter((f) => f.viewed).length;
  return (
    <nav className="ws-files" aria-label="Files">
      <div className="ws-files-h">
        {files.length} file{files.length === 1 ? '' : 's'} · {viewed} viewed
      </div>
      <ul className="ws-file-list">
        {files.map((f) => {
          const { name } = splitPath(f.path);
          return (
            <li key={f.path}>
              <button
                type="button"
                className={`ws-file${f.path === currentPath ? ' is-current' : ''}${f.viewed ? ' is-viewed' : ''}`}
                title={f.path}
                aria-current={f.path === currentPath || undefined}
                onClick={() => onOpenFile(f.path)}
              >
                <span className="ws-file-glyph" aria-label={f.viewed ? 'Viewed' : 'Not viewed'}>
                  {f.viewed ? '✓' : '○'}
                </span>
                <span className="ellipsis">{name}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The first-open skeleton in the Overview shape, so nothing moves when the data arrives. Shows after 120 ms. */
function OverviewSkeleton() {
  const shown = useDelayed(SKELETON_DELAY_MS);
  if (!shown) return null;
  return (
    <div className="ov ov-skeleton" aria-hidden="true">
      <div className="ov-main">
        <span className="sk-bar sk-label" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="sk-row">
            <span className="sk-bar" style={{ width: `${60 - i * 12}%` }} />
            <span className="sk-btn" />
          </div>
        ))}
        <span className="sk-bar sk-label sk-gap" />
        {[96, 88, 72, 90, 64].map((w) => (
          <span key={w} className="sk-bar sk-line" style={{ width: `${w}%` }} />
        ))}
      </div>
      <div className="ov-rail">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="sk-rail-sec">
            <span className="sk-bar sk-label" />
            <span className="sk-bar sk-value" />
          </div>
        ))}
      </div>
    </div>
  );
}

export interface PrWorkspaceProps {
  pr: PrSummary;
  /** The selected PR's detail. Undefined while it loads. */
  detail: PrDetail | undefined;
  error: string | undefined;
  tab: PrTab;
  onTab: (t: PrTab) => void;
  access: ReviewAccess;
  disabled: boolean;
  bypass: BypassControl | undefined;
  onAction: (kind: ActionKind) => void;
  onChanged: () => void;
  onCopyLink: () => void;
  files: FileItem[];
  currentPath: string | undefined;
  onOpenFile: (path: string) => void;
  toolbar: ReactNode;
  diff: ReactNode;
  fix: FixControls | undefined;
  resolve: MenuControls | undefined;
  comments: CommentControls | undefined;
  findings: FindingControls | undefined;
  onOpenOrca: () => void;
}

/**
 * Layout A PR workspace (r2-spec 3.1 to 3.3): a pinned header and tabs over one scrolling body.
 * While the next PR loads, the header comes from the list row and the last body stays dimmed.
 */
export function PrWorkspace(p: PrWorkspaceProps) {
  const last = useRef<{ detail: PrDetail; files: FileItem[] } | undefined>(undefined);
  if (p.detail) last.current = { detail: p.detail, files: p.files };
  const shown = p.detail ?? last.current?.detail;
  const files = p.detail ? p.files : (last.current?.files ?? []);
  const stale = !p.detail && shown !== undefined;

  let body: ReactNode;
  if (p.error && !p.detail) body = <div className="placeholder muted">{p.error}</div>;
  else if (p.tab === 'files') {
    body = (
      <div className="ws-files-tab">
        <div className={stale ? 'is-stale-area' : undefined} inert={stale || undefined}>
          <FileList files={files} currentPath={p.currentPath} onOpenFile={p.onOpenFile} />
        </div>
        <section className="ws-diff" aria-label="Diff">
          {p.toolbar}
          {p.diff}
        </section>
      </div>
    );
  } else if (!shown) body = <OverviewSkeleton />;
  else {
    const host = { repo: shown.summary.repo, number: shown.summary.number, onChanged: p.onChanged };
    const inner =
      p.tab === 'overview' ? (
        <Overview
          detail={shown}
          resolve={p.resolve}
          access={p.access}
          disabled={p.disabled}
          onTab={p.onTab}
          onAction={p.onAction}
          onOpenOrca={p.onOpenOrca}
        />
      ) : p.tab === 'checks' ? (
        <div className="ws-pad">
          <StatusSummary key={shown.summary.id} detail={shown} own={p.access.ownPr} fix={p.fix} resolve={p.resolve} />
        </div>
      ) : p.tab === 'commits' ? (
        <div className="ws-pad">
          <CommitsCard detail={shown} />
        </div>
      ) : (
        <div className="ws-pad">
          {shown.thread?.length ? (
            <ThreadCard items={shown.thread} fix={p.comments} findings={p.findings} host={host} />
          ) : (
            <p className="muted">No conversation yet.</p>
          )}
        </div>
      );
    body = (
      <div className={`ws-scroll scroll${stale ? ' is-stale' : ''}`} inert={stale || undefined} aria-busy={stale || undefined}>
        {inner}
      </div>
    );
  }

  return (
    <section className="pane pr-workspace" aria-label="Pull request">
      <WorkspaceHeader
        pr={p.pr}
        detail={p.detail}
        access={p.access}
        disabled={p.disabled}
        bypass={p.bypass}
        onAction={p.onAction}
        onChanged={p.onChanged}
        onCopyLink={p.onCopyLink}
      />
      <Tabs tab={p.tab} pr={p.pr} detail={p.detail} onTab={p.onTab} loading={!p.detail && !p.error} />
      <div className="ws-body" id="ws-body" role="tabpanel" aria-labelledby={`ws-tab-${p.tab}`}>
        {body}
      </div>
    </section>
  );
}
