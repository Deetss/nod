import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  IssueAction,
  IssueActionResult,
  IssueDetail,
  IssueInboxData,
  RepoMeta,
} from '../shared/issue-types';
import type { ClosedIssue, ClosedKind, ClosedPage, ClosedPr, ClosedWindow } from '../shared/closed';
import { fetchClosedPage } from './closed';
import {
  connectionFeatures,
  improved,
  type Connection,
  type ConnectionCheck,
  type ConnectionFeatures,
} from '../shared/connection';
import { GithubConnection, isProjectScopeError } from './connection';
import { parsePatch } from '../shared/patch';
import { repoName, repoOwner } from '../shared/repo-name';
import {
  adminMergeState,
  bypassDoneMessage,
  bypassFields,
  bypassMergeArgs,
  bypassMethodFor,
  bypassRefusal,
  canBypassMerge,
  CONFLICT_HINT,
  deletesBranch,
  DRAFT_HINT,
  isOwnPr,
  mergeFlags,
  methodFlags,
  NO_METHOD,
  sameLogin,
  THREAD_LIMIT,
} from '../shared/pr-actions';
import { RulesetBypass } from './ruleset-bypass';
import {
  mergeMethodFor,
  type ActionResult,
  type MergeAllowed,
  type CommitItem,
  type DiffData,
  type DiffFile,
  type DiffMode,
  type FollowKind,
  type CiState,
  type FollowState,
  type InboxData,
  type PrDetail,
  type PrSummary,
  type RateInfo,
  type ReviewEvent,
  type Stale,
} from '../shared/types';
import { assetId, imageMaxAgeSeconds, type FetchedImage, type ImageTarget } from '../shared/image-url';
import { AttachmentImages } from './attachment-images';
import { ImageStore } from './image-store';
import type { UploadResult, UploadType } from '../shared/image-upload';
import { ApiError, type GithubClient } from './github-client';
import type { NumberHit } from '../shared/number-query';
import { lookupNumber } from './number-lookup';
import {
  canAdminMerge,
  ciOf,
  reviewSummary,
  reviewCounts,
  toCheck,
  toSummary,
  type RawContext,
  type RawPr,
  type RawRollup,
} from './github-map';
import {
  applyDelta,
  applyFull,
  applyOne,
  EMPTY_STATE,
  expireClosed,
  prKey as keyOf,
  type InboxState,
} from './inbox-state';
import { IssueCache } from './issue-cache';
import { issueDeltaSearch, mentionDeltaSearch, pollQuery } from './issue-queries';
import { IssueService, type RawMention } from './issue-service';
import { ProjectConfig } from './project-config';
import type { Settings } from '../shared/settings';
import type { RawIssue } from './issue-map';
import { PrCache, type ReviewBase } from './pr-cache';
import { toPrThread, type RawPrThread } from './pr-thread';
import type {
  InlineCommentArgs,
  IssueSeenMark,
  PollResult,
  DetailOptions,
  PrRef,
  Provider,
  RerunMode,
  SeenMark,
  StateQuery,
  SyncEvent,
  SyncMode,
} from './provider';
import {
  deltaSearch,
  ALL_COMMITS_QUERY,
  CHECK_CONTEXTS_QUERY,
  CHECKS_QUERY,
  DETAIL_QUERY,
  FOLLOW_QUERY,
  fullSearch,
  INBOX_QUERY,
  MERGE_STATE_QUERY,
  ownOpenSearch,
  PR_FIELDS,
  ADD_PENDING_REVIEW,
  ADD_REVIEW_THREAD,
  ADD_THREAD_REPLY,
  DELETE_PENDING_REVIEW,
  DELETE_REVIEW_COMMENT,
  MARK_READY,
  PENDING_REVIEW_QUERY,
  RESOLVE_THREAD,
  SET_VIEWED,
  SUBMIT_REVIEW,
  UNRESOLVE_THREAD,
  UPDATE_REVIEW_COMMENT,
  TEAMS_QUERY,
  UNSET_VIEWED,
} from './queries';
import { consoleSink, formatCall, type LogSink } from './request-log';
import type { MentionablePage } from '../shared/mentions';
import { mentionablePage, MENTIONABLE_QUERY, type MentionableResponse } from './mentionable';
import type { SeenStore } from './seen';
import { clampSyncDelay } from './sync-delay';

/** A delta search reaches back this far before the last sync, to catch clock skew. */
const DELTA_OVERLAP_MS = 60_000;

/** The full sweep guards against search-index lag; deltas catch everything else. */
export const FULL_SWEEP_MS = 60 * 60_000;

/** Teams and project ids almost never change. */
const META_MS = 60 * 60_000;

/** Wait this long after a rate limit that names no reset time. */
const DEFAULT_BACKOFF_MS = 60_000;

/** Prefetch stops when less than this share of the rate budget is left. */
const WARM_MIN_BUDGET = 0.2;
const CLOSED_FIRST_TTL_MS = 5 * 60_000;

/** Follow-up checks after an action, in ms from the action. */
export const FOLLOW_STEPS_MS = [3_000, 10_000, 30_000, 60_000, 120_000];

/** After the steps, an open PR with auto-merge set is checked at this interval. */
export const FOLLOW_AUTO_MERGE_MS = 60_000;

/** No follow-up check runs later than this after the action. */
export const FOLLOW_WINDOW_MS = 30 * 60_000;

/** An `approved` follow state is dropped this long after the review. */
export const FOLLOW_APPROVED_MS = 6_000;

/** A `merged` follow state, with the PR's last summary, is kept this long. */
export const FOLLOW_MERGED_MS = 10_000;

/** Offset from the action of follow-up check `step`. */
function followAt(step: number): number {
  const last = FOLLOW_STEPS_MS.length - 1;
  if (step <= last) return FOLLOW_STEPS_MS[step] ?? 0;
  return (FOLLOW_STEPS_MS[last] ?? 0) + (step - last) * FOLLOW_AUTO_MERGE_MS;
}

const execFileAsync = promisify(execFile);

export type RunGh = (args: string[]) => Promise<string>;

export const runGh: RunGh = async (args) => {
  const { stdout } = await execFileAsync('gh', args, { timeout: 60_000 });
  return stdout;
};

interface InboxResponse {
  viewer: { login: string };
  rateLimit: RateInfo;
  search: {
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: (RawPr | Record<string, never>)[];
  };
}

interface PollPage<N> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: (N | Record<string, never>)[];
}

interface PollResponse {
  viewer: { login: string; id?: string };
  prs: PollPage<RawPr>;
  /** Present only when the poll asked for it, see `watchOwn`. */
  own?: Pick<PollPage<RawPr>, 'nodes'>;
  issues: PollPage<RawIssue>;
  mentions: PollPage<RawMention>;
}

interface PendingReviewResponse {
  repository: {
    pullRequest: {
      id: string;
      headRefOid: string;
      reviews: { nodes: { id: string; comments: { totalCount: number } }[] };
    } | null;
  } | null;
}

/** The viewer's pending review for the detail payload, or nothing when there is none. */
function pendingReviewOf(raw: RawDetailPr['pendingReview'] | undefined): { pendingReview?: { id: string; drafts: number } } {
  const review = raw?.nodes[0];
  return review ? { pendingReview: { id: review.id, drafts: review.comments.totalCount } } : {};
}

/** The REST body for one inline comment. A file comment carries `subject_type` and no line. */
function restCommentBody(args: InlineCommentArgs, commitId: string): Record<string, unknown> {
  if (args.subjectType === 'file') {
    return { body: args.body, commit_id: commitId, path: args.path, subject_type: 'file' };
  }
  return {
    body: args.body,
    commit_id: commitId,
    path: args.path,
    line: args.line,
    side: args.side,
    ...(args.startLine !== undefined ? { start_line: args.startLine } : {}),
    ...(args.startSide !== undefined ? { start_side: args.startSide } : {}),
  };
}

interface TeamsResponse {
  organization: { teams: { nodes: { slug: string }[] } } | null;
}

interface RawDetailPr extends RawPr, RawPrThread {
  body: string;
  bodyHTML?: string;
  viewerCanMergeAsAdmin?: boolean;
  mergeStateStatus?: string;
  mergeable?: string;
  latestReviews?: { nodes: { state: string }[] };
  baseRefName: string;
  headRefName: string;
  isCrossRepository?: boolean;
  mergedBy?: { login: string } | null;
  commits: { nodes: { commit: RawHeadCommit }[] };
  allCommits: { nodes: { commit: { oid: string; messageHeadline: string; url: string } }[] };
  myReviews: {
    nodes: { author: { login: string } | null; state: string; commit: { oid: string } | null }[];
  };
  /** The viewer's pending review, if one exists. */
  pendingReview: { nodes: { id: string; comments: { totalCount: number } }[] };
  files: {
    pageInfo?: { hasNextPage: boolean };
    nodes: { path: string; additions: number; deletions: number; viewerViewedState: string }[];
  };
  checkCommit: {
    nodes: { commit: { statusCheckRollup: RawRollup | null } }[];
  };
}

interface RawMergeState {
  id: string;
  title: string;
  state: string;
  isDraft?: boolean;
  baseRefName: string;
  headRefName: string;
  author: { login: string } | null;
  viewerCanMergeAsAdmin?: boolean;
  mergeStateStatus?: string;
  mergeable?: string;
  reviewDecision?: string | null;
  reviewThreads?: { totalCount?: number; nodes: { isResolved: boolean }[] };
  commits: { nodes: { commit: RawHeadCommit & { statusCheckRollup: RawRollup | null } }[] };
}

/** Repository merge settings, read with the detail and before Merge (bypass). */
interface RawRepoMerge {
  viewerPermission?: string;
  squashMergeAllowed?: boolean;
  mergeCommitAllowed?: boolean;
  rebaseMergeAllowed?: boolean;
  deleteBranchOnMerge?: boolean;
}

/** Absent fields (an older query shape) leave the allowed methods unknown. */
function mergeSettingsOf(r: RawRepoMerge | null | undefined): Pick<PrDetail, 'mergeAllowed' | 'deleteBranchOnMerge'> {
  if (!r || r.squashMergeAllowed === undefined) return {};
  const mergeAllowed: MergeAllowed = {
    squash: r.squashMergeAllowed === true,
    merge: r.mergeCommitAllowed === true,
    rebase: r.rebaseMergeAllowed === true,
  };
  return { mergeAllowed, deleteBranchOnMerge: r.deleteBranchOnMerge === true };
}

function threadCountsOf(
  t: { totalCount?: number; nodes: { isResolved: boolean }[] } | undefined,
): Pick<PrDetail, 'reviewThreadTotal' | 'unresolvedThreads'> {
  if (!t || t.totalCount === undefined) return {};
  return { reviewThreadTotal: t.totalCount, unresolvedThreads: t.nodes.filter((n) => !n.isResolved).length };
}

/** True when GitHub's resolved state per review thread differs from the cached detail's. */
export function threadsDrifted(cached: PrDetail, live: RawChecks['reviewThreads']): boolean {
  if (!live) return false;
  if (live.totalCount !== undefined && live.totalCount !== cached.reviewThreadTotal) return true;
  const was = new Map<string, boolean>();
  for (const item of cached.thread ?? []) if (item.kind === 'thread' && item.threadId) was.set(item.threadId, item.resolved);
  return live.nodes.some((n) => n.id !== undefined && was.has(n.id) && was.get(n.id) !== n.isResolved);
}

/** The head commit's author and committer, as GitHub logins (null when the email has no account). */
interface RawHeadCommit {
  author?: { user: { login: string } | null } | null;
  committer?: { user: { login: string } | null } | null;
}

/** Logins on the head commit's author and committer, for the latest-pusher admin merge rule. */
function headCommitLogins(commits: { nodes: { commit: RawHeadCommit }[] } | undefined): string[] {
  const c = commits?.nodes[0]?.commit;
  return [c?.author?.user?.login, c?.committer?.user?.login].filter((l): l is string => typeof l === 'string' && l !== '');
}

type RawChecks = Pick<
  RawMergeState,
  'viewerCanMergeAsAdmin' | 'mergeStateStatus' | 'mergeable' | 'reviewDecision' | 'commits'
> & {
  reviewThreads?: { totalCount?: number; nodes: { id?: string; isResolved: boolean }[] };
  viewerPermission?: string;
};

interface ChecksResponse {
  repository: { viewerPermission?: string; pullRequest: RawChecks | null } | null;
}

/** Pages of 100 checks read to settle a cut-off failing rollup. */
const MAX_CHECK_PAGES = 5;

interface CheckContextsResponse {
  repository: {
    pullRequest: {
      commits: {
        nodes: {
          commit: {
            statusCheckRollup: {
              contexts: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: RawContext[] };
            } | null;
          };
        }[];
      };
    } | null;
  } | null;
}

interface MergeStateResponse {
  viewer: { login: string };
  repository: (RawRepoMerge & { pullRequest: RawMergeState | null }) | null;
}
interface FollowResponse {
  repository: { pullRequest: (RawPr & { autoMergeRequest: { enabledAt: string } | null }) | null } | null;
}

interface DetailResponse {
  viewer: { login: string };
  rateLimit: RateInfo;
  repository: (RawRepoMerge & { pullRequest: RawDetailPr | null }) | null;
}

interface RestFile {
  filename: string;
  additions: number;
  deletions: number;
  patch?: string;
}

const hhmm = (d: Date) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

function toDiffFiles(files: RestFile[]): DiffFile[] {
  return files.map((f) => ({
    path: f.filename,
    additions: f.additions,
    deletions: f.deletions,
    hunks: f.patch ? parsePatch(f.patch) : [],
    noPatch: !f.patch,
  }));
}

export class GithubProvider implements Provider {
  readonly fixtures = false;
  private readonly cache = new Map<string, { at: Date; value: unknown }>();
  private readonly bases = new Map<string, ReviewBase>();
  /** First pages of the Closed sections, by kind, window, scope and `rev`. */
  private readonly closedFirst = new Map<string, { at: number; page: Promise<ClosedPage<ClosedPr> | ClosedPage<ClosedIssue>> }>();
  /** Numeric repo ids by name, for image uploads. A repo's id never changes. */
  private readonly repoIds = new Map<string, number>();
  private state: InboxState = EMPTY_STATE;
  private loading: Promise<void> | undefined;
  /** Syncs in flight, by effective mode. */
  private readonly syncing: Partial<Record<'delta' | 'full', Promise<boolean>>> = {};
  /**
   * Start of the last full sweep. A saved list is never counted as swept, so the first sync
   * after a start is full and picks up a changed scope or search from a settings save or update.
   */
  private fullAt = 0;
  /** Teams and project ids were refreshed at this time; 0 until the first sync. */
  private metaAt = 0;
  /** No GitHub reads until this time (ms), after a rate limit. */
  private backoffUntil = 0;
  private readonly listeners = new Set<(e: SyncEvent) => void>();
  /** The pending follow-up timer per PR key; `id` tells a restarted schedule from a stale one. */
  private readonly follows = new Map<string, { timer: NodeJS.Timeout; id: number }>();
  private followId = 0;
  /** What each followed PR is doing, by PR id, with the time (ms) the entry expires. */
  private readonly followStates = new Map<string, { value: FollowState; until: number }>();
  private teamsWarned = false;
  private readonly issueSvc: IssueService;
  /** The newest sync failure, shown on both the PR and issue lists. */
  private stale: Stale | undefined;
  /** Moves whenever the lists or the stale marker change, so clients refetch only then. */
  private rev = Date.now();
  /** The PR state minus its sync time, as last written to disk. */
  private savedKey: string | undefined;
  private readonly attachments: AttachmentImages;

  constructor(
    private readonly client: GithubClient,
    private readonly seen: SeenStore,
    private readonly gh: RunGh = runGh,
    private readonly store: PrCache = new PrCache(),
    private readonly log: LogSink = consoleSink,
    private readonly now: () => number = Date.now,
    issueStore: IssueCache = new IssueCache(),
    project: ProjectConfig = new ProjectConfig(undefined, undefined, log),
    private readonly conn: GithubConnection = new GithubConnection(client, undefined, undefined, log),
    private readonly rulesets: RulesetBypass = new RulesetBypass(client),
    private readonly images: ImageStore = new ImageStore(),
  ) {
    this.issueSvc = new IssueService(client, seen, issueStore, now, project);
    this.attachments = AttachmentImages.over(client, log, now);
  }

  /** What the token allows right now. The project switch follows it before every sync. */
  private features(): ConnectionFeatures {
    const f = connectionFeatures(this.conn.current());
    this.issueSvc.project.available = f.project;
    return f;
  }

  connection(): Connection {
    return this.conn.current();
  }

  async checkConnection(): Promise<ConnectionCheck> {
    const { before, connection, result } = await this.conn.check();
    if (improved(before, connection)) {
      // Teams and project ids are looked up again on the next sync.
      this.metaAt = 0;
      this.backoffUntil = 0;
      this.features();
      void this.refresh().catch((e: unknown) => this.log(`[gh] sync after check failed (${e instanceof Error ? e.message : 'error'})`));
    }
    return { connection, ...(result ? { result } : {}) };
  }

  private get settings(): Settings {
    return this.issueSvc.settings;
  }

  private rate(): RateInfo | undefined {
    return this.client.graphqlRate ?? this.client.lastRate;
  }

  budget(): RateInfo | undefined {
    return this.rate();
  }

  private hit(target: string): void {
    this.log(formatCall({ method: 'GET', target, cost: 0, cache: 'hit' }));
  }

  /** Reads the saved inbox once, so the first render needs no request. */
  private load(): Promise<void> {
    this.loading ??= (async () => {
      this.state = await this.store.loadState();
      await this.expire();
    })().catch((e: unknown) => {
      this.loading = undefined;
      throw e;
    });
    return this.loading;
  }

  private async expire(): Promise<void> {
    const { state, expired } = expireClosed(this.state, this.now());
    if (expired.length === 0) return;
    this.state = state;
    await this.store.prune(expired);
  }

  private async fetchPrs(search: string, label: string, from: string | null = null) {
    const found: RawPr[] = [];
    let viewer = '';
    let after: string | null = from;
    for (;;) {
      const data: InboxResponse = await this.client.graphql<InboxResponse>(
        INBOX_QUERY,
        { q: search, after },
        label,
      );
      viewer = data.viewer.login;
      found.push(...data.search.nodes.filter((n): n is RawPr => 'id' in n));
      if (!data.search.pageInfo.hasNextPage) break;
      after = data.search.pageInfo.endCursor;
    }
    return { viewer, found };
  }

  /** The viewer's team slugs. Without permission it logs once and matches users only. */
  private async fetchTeams(viewer: string): Promise<string[]> {
    if (!this.features().teams) return [];
    try {
      const slugs: string[] = [];
      for (const org of this.settings.orgs) {
        const data = await this.client.graphql<TeamsResponse>(TEAMS_QUERY, { org, login: viewer });
        slugs.push(...(data.organization?.teams.nodes.map((n) => n.slug) ?? []));
      }
      return slugs;
    } catch (e) {
      if (!(e instanceof ApiError) || e.kind === 'ratelimit') throw e;
      if (!this.teamsWarned) {
        this.teamsWarned = true;
        this.log(`[gh] teams unavailable (${e.message}); matching user requests only`);
      }
      return [];
    }
  }

  /** Teams and project ids, on the first sync and then hourly. */
  private async refreshMeta(viewer: string, start: number): Promise<void> {
    const teams = await this.fetchTeams(viewer);
    await this.issueSvc.project.refresh(this.client);
    this.state = { ...this.state, teams };
    this.metaAt = start;
  }

  private async fullSweep(start: number): Promise<void> {
    const { viewer, found } = await this.fetchPrs(fullSearch(this.settings.orgs, this.settings.includeInvolved), 'InboxSync:full');
    if (start - this.metaAt >= META_MS) await this.refreshMeta(viewer, start);
    this.state = applyFull(this.state, viewer, found.map(toSummary), start);
    await this.issueSvc.full(start);
    this.fullAt = start;
  }

  /**
   * One small request for changed PRs, issues and mentions. A search with more hits than
   * the first page continues from its cursor, so a bulk change pages instead of sweeping.
   */
  private async pollCombined(start: number): Promise<void> {
    const { orgs, project, includeInvolved } = this.settings;
    const { viewer } = this.state;
    const withProject = this.issueSvc.project.available;
    const vars = {
      prs: deltaSearch(orgs, this.state.lastSync, DELTA_OVERLAP_MS, includeInvolved),
      own: ownOpenSearch(orgs, viewer, includeInvolved),
      watchOwn: Object.values(this.state.prs).some((p) => p.ci === 'running' && isOwnPr(p.author, viewer)),
      issues: issueDeltaSearch(orgs, this.issueSvc.state.lastSync, DELTA_OVERLAP_MS, includeInvolved),
      mentions: mentionDeltaSearch(orgs, this.issueSvc.state.lastSync, DELTA_OVERLAP_MS, includeInvolved),
      ...(withProject ? { statusField: project.statusField } : {}),
    };
    const data = await this.client.graphql<PollResponse>(pollQuery(PR_FIELDS, withProject), vars, 'Poll:delta');
    this.issueSvc.viewerId = data.viewer.id ?? this.issueSvc.viewerId;
    const prs = data.prs.nodes.filter((n): n is RawPr => 'id' in n);
    if (data.prs.pageInfo.hasNextPage) {
      prs.push(...(await this.fetchPrs(vars.prs, 'Poll:prs', data.prs.pageInfo.endCursor)).found);
    }
    const found = new Set(prs.map((p) => p.id));
    const own = (data.own?.nodes ?? []).filter((n): n is RawPr => 'id' in n);
    prs.push(...own.filter((p) => !found.has(p.id)));
    const issues = data.issues.nodes.filter((n): n is RawIssue => 'id' in n);
    if (data.issues.pageInfo.hasNextPage) {
      issues.push(...(await this.issueSvc.moreIssues(vars.issues, data.issues.pageInfo.endCursor)));
    }
    const mentions = data.mentions.nodes.filter((n): n is RawMention => 'id' in n);
    if (data.mentions.pageInfo.hasNextPage) {
      mentions.push(...(await this.issueSvc.moreMentions(vars.mentions, data.mentions.pageInfo.endCursor)));
    }
    const changed = prs.map((raw) => ({ pr: toSummary(raw), open: raw.state === 'OPEN', closedAt: raw.closedAt, merged: raw.state === 'MERGED' }));
    this.state = applyDelta(this.state, data.viewer.login, changed, start);
    await this.issueSvc.applyPoll(data.viewer.login, issues, mentions, start);
  }

  /** The saved lists without their sync times, so equal text means nothing changed. */
  private listsKey(): string {
    const { prs, closed } = this.state;
    const { issues, mentioned, closed: issuesClosed } = this.issueSvc.state;
    return JSON.stringify([prs, closed, issues, mentioned, issuesClosed]);
  }

  /**
   * Runs one sync and says whether the saved PR, issue or mention lists changed. A token with
   * unknown scopes learns from GitHub: a refused `projectItems` turns Status off and syncs again.
   */
  private async runSync(mode: Exclude<SyncMode, 'none'>): Promise<boolean> {
    this.features();
    try {
      return await this.syncOnce(mode);
    } catch (e) {
      if (!(e instanceof ApiError) || !this.issueSvc.project.available || !isProjectScopeError(e.message)) throw e;
      this.log('[gh] token cannot read projects; issue Status off');
      this.conn.projectDenied = true;
      this.features();
      return this.syncOnce(mode);
    }
  }

  private async syncOnce(mode: Exclude<SyncMode, 'none'>): Promise<boolean> {
    const start = this.now();
    await this.issueSvc.load();
    const before = this.listsKey();
    if (mode === 'full') {
      await this.fullSweep(start);
    } else {
      if (this.metaAt === 0) await this.refreshMeta(this.state.viewer, start);
      if (this.issueSvc.state.lastSync === 0) {
        // PR list is saved but issues never synced (first run after this feature): sweep issues only.
        await this.issueSvc.full(start);
      } else {
        await this.pollCombined(start);
      }
    }
    await this.expire();
    // A quiet poll only moves lastSync; a delta from an older saved lastSync is still correct.
    const saved = JSON.stringify({ ...this.state, lastSync: 0 });
    if (saved !== this.savedKey) {
      await this.store.saveState(this.state);
      this.savedKey = saved;
    }
    const changed = this.listsKey() !== before;
    if (changed) this.rev += 1;
    return changed;
  }

  /** A delta is a full sweep when nothing is saved or the last sweep is an hour old. */
  private effectiveMode(mode: Exclude<SyncMode, 'none'>): 'delta' | 'full' {
    const due = this.state.lastSync === 0 || this.now() - this.fullAt >= FULL_SWEEP_MS;
    return mode === 'full' || due ? 'full' : 'delta';
  }

  /**
   * Overlapping syncs of one mode share a request. A delta joins a running full sweep,
   * and a full sweep requested during a delta runs after it.
   */
  private sync(requested: Exclude<SyncMode, 'none'>): Promise<boolean> {
    const mode = this.effectiveMode(requested);
    const running = this.syncing[mode] ?? (mode === 'delta' ? this.syncing.full : undefined);
    if (running) return running;
    const after = mode === 'full' ? this.syncing.delta : undefined;
    const run = (after ? after.catch(() => undefined).then(() => this.runSync(mode)) : this.runSync(mode)).finally(
      () => {
        delete this.syncing[mode];
        this.emit();
      },
    );
    this.syncing[mode] = run;
    this.emit();
    return run;
  }

  /**
   * Re-reads one PR directly after an action, because the delta search can lag the change
   * by minutes. A new action on the same PR restarts the schedule.
   */
  private follow(ref: PrRef): void {
    const key = keyOf(ref);
    const prev = this.follows.get(key);
    if (prev) clearTimeout(prev.timer);
    this.followId += 1;
    this.scheduleFollow(ref, key, this.followId, 0);
  }

  private scheduleFollow(ref: PrRef, key: string, id: number, step: number): void {
    const at = followAt(step);
    if (at > FOLLOW_WINDOW_MS) {
      this.follows.delete(key);
      this.dropPending(ref);
      return;
    }
    const prevAt = step === 0 ? 0 : followAt(step - 1);
    const timer = setTimeout(() => void this.runFollow(ref, key, id, step), at - prevAt);
    timer.unref();
    this.follows.set(key, { timer, id });
  }

  private async runFollow(ref: PrRef, key: string, id: number, step: number): Promise<void> {
    let again = true;
    try {
      const seen = await this.followCheck(ref);
      again = seen !== null && seen.open && (step < FOLLOW_STEPS_MS.length - 1 || seen.autoMerge);
    } catch (e) {
      this.log(`[follow] ${key}: ${e instanceof Error ? e.message : 'check failed'}`);
    }
    if (this.follows.get(key)?.id !== id) return;
    if (again) this.scheduleFollow(ref, key, id, step + 1);
    else {
      this.follows.delete(key);
      this.dropPending(ref);
    }
  }

  private prIdOf(ref: PrRef): string | undefined {
    return Object.values(this.state.prs).find((p) => p.repo === ref.repo && p.number === ref.number)?.id;
  }

  /** Sets or clears one PR's follow state. Returns whether anything changed. */
  private putFollow(id: string, kind: FollowKind | undefined, pr?: PrSummary): boolean {
    const prev = this.followStates.get(id);
    if (!kind) return prev !== undefined && this.followStates.delete(id);
    if (prev?.value.state === kind) return false;
    const now = this.now();
    const ttl = kind === 'approved' ? FOLLOW_APPROVED_MS : kind === 'merged' ? FOLLOW_MERGED_MS : Infinity;
    const value: FollowState = { state: kind, at: new Date(now).toISOString(), ...(pr ? { pr } : {}) };
    this.followStates.set(id, { value, until: now + ttl });
    return true;
  }

  private setFollow(ref: PrRef, kind: FollowKind): void {
    const id = this.prIdOf(ref);
    if (id) this.putFollow(id, kind);
  }

  /** The schedule ended with the PR still open: auto-merge and merging no longer hold. */
  private dropPending(ref: PrRef): void {
    const id = this.prIdOf(ref);
    const kind = id ? this.followStates.get(id)?.value.state : undefined;
    if (id && (kind === 'auto-merge' || kind === 'merging') && this.putFollow(id, undefined)) this.emit();
  }

  private followSnapshot(): Record<string, FollowState> {
    const now = this.now();
    const out: Record<string, FollowState> = {};
    for (const [id, e] of this.followStates) {
      if (e.until <= now) this.followStates.delete(id);
      else out[id] = e.value;
    }
    return out;
  }

  /** Folds one PR into the saved list. Returns null when the PR is gone. */
  private async followCheck(ref: PrRef): Promise<{ open: boolean; autoMerge: boolean } | null> {
    await this.load();
    const data = await this.client.graphql<FollowResponse>(
      FOLLOW_QUERY,
      { owner: repoOwner(ref.repo), name: repoName(ref.repo), number: ref.number },
      'Follow',
    );
    const raw = data.repository?.pullRequest;
    if (!raw) return null;
    const pr = toSummary(raw);
    const open = raw.state === 'OPEN';
    const before = this.state.prs[pr.id];
    this.state = applyOne(this.state, { pr, open, closedAt: raw.closedAt, merged: raw.state === 'MERGED' }, this.now());
    await this.store.saveState(this.state);
    await this.store.invalidate(keyOf(ref));
    // The auto-merge flag is tracked by the follow entry, so it does not count as a row change.
    const sansFlag = (p: PrSummary | undefined) => JSON.stringify(p && { ...p, autoMerge: undefined });
    const rowChanged = open !== (before !== undefined) || (open && sansFlag(before) !== sansFlag(pr));
    const autoMerge = raw.autoMergeRequest !== null;
    const prev = this.followStates.get(pr.id)?.value.state;
    let kind: FollowKind | undefined;
    if (!open) kind = raw.state === 'MERGED' ? 'merged' : undefined;
    else if (prev === 'approved' && !rowChanged) kind = 'approved';
    else kind = autoMerge ? 'auto-merge' : prev === 'merging' ? 'merging' : undefined;
    const followChanged = this.putFollow(pr.id, kind, kind === 'merged' ? (before ?? pr) : undefined);
    if (rowChanged || followChanged) {
      this.rev += 1;
      this.emit();
    }
    return { open, autoMerge: raw.autoMergeRequest !== null };
  }

  private emit(): void {
    const e = this.syncState();
    for (const fn of [...this.listeners]) {
      try {
        fn(e);
      } catch (err) {
        this.log(`[sync] listener failed (${err instanceof Error ? err.message : 'error'})`);
      }
    }
  }

  subscribe(fn: (e: SyncEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  syncState(): SyncEvent {
    const rate = this.rate();
    const e: SyncEvent = {
      prs: this.state.lastSync,
      issues: this.issueSvc.state.lastSync,
      rev: this.rev,
      ...(rate ? { rate } : {}),
    };
    return Object.keys(this.syncing).length > 0 ? { ...e, syncing: true } : e;
  }

  /**
   * When to try GitHub again after a rate limit. True primary quota exhaustion waits until
   * `resetAt`; secondary rate limits (quota remaining > 0) back off within the 2-minute cap.
   */
  private backoffEnd(e: ApiError): number {
    const now = this.now();
    if (e.quotaExhausted === false) {
      const waitMs = e.retryAfterSec ? e.retryAfterSec * 1000 : DEFAULT_BACKOFF_MS;
      return now + clampSyncDelay(waitMs);
    }
    const fallbackReset = this.client.lastRate?.remaining === 0 ? this.client.lastRate.resetAt : undefined;
    const at = Date.parse(e.resetAt ?? fallbackReset ?? '');
    if (!Number.isNaN(at) && at > now) return at;
    const waitMs = e.retryAfterSec ? e.retryAfterSec * 1000 : DEFAULT_BACKOFF_MS;
    return now + clampSyncDelay(waitMs);
  }

  /**
   * One sync, then a change notice. After a rate limit it reads nothing from GitHub until
   * `resetAt` and keeps serving the saved lists. With nothing saved a failure throws.
   */
  async poll(mode: Exclude<SyncMode, 'none'>): Promise<PollResult> {
    await this.load();
    if (this.now() < this.backoffUntil) return { changed: false };
    // No token, or one without `repo`: sync pauses and the saved lists stay as they are.
    if (!this.features().sync) return { changed: false };
    let changed = false;
    const wasStale = JSON.stringify(this.stale);
    try {
      changed = await this.sync(mode);
      this.stale = undefined;
      this.backoffUntil = 0;
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.kind === 'ratelimit') this.backoffUntil = this.backoffEnd(e);
      if (this.state.lastSync === 0) throw e;
      this.stale = {
        ...this.staleFrom(e),
        cachedAt: hhmm(new Date(this.state.lastSync)),
      };
    }
    // The sync's own end notice went out before the stale marker moved, so send another only then.
    if (JSON.stringify(this.stale) !== wasStale) {
      this.rev += 1;
      this.emit();
    }
    if (changed || !this.warmedOnce) this.warm();
    return { changed };
  }

  async refresh(): Promise<void> {
    await this.poll('full');
  }

  /** The running prefetch, so a poll never starts a second one. */
  private warming: Promise<void> | undefined;
  private warmedOnce = false;

  /**
   * Reads detail and files for every listed PR in the background, so opening one is a
   * cache hit. A PR already saved at its head costs a disk read and no request. It stops
   * while rate limited or with less than a fifth of the budget left.
   */
  private warm(): void {
    if (this.warming) return;
    this.warmedOnce = true;
    const canSpend = () => {
      if (this.now() < this.backoffUntil) return false;
      const rate = this.budget();
      return !rate || rate.remaining >= rate.limit * WARM_MIN_BUDGET;
    };
    this.warming = (async () => {
      for (const pr of Object.values(this.state.prs)) {
        if (!canSpend()) return;
        try {
          await this.diff({ repo: pr.repo, number: pr.number }, 'all');
        } catch (e) {
          this.log(`[warm] ${pr.repo}#${pr.number}: ${e instanceof Error ? e.message : 'failed'}`);
        }
      }
      for (const ref of this.issueSvc.warmRefs(this.state.viewer)) {
        if (!canSpend()) return;
        try {
          await this.issueSvc.detail(ref, () => undefined);
        } catch (e) {
          this.log(`[warm] issue ${ref.repo}#${ref.number}: ${e instanceof Error ? e.message : 'failed'}`);
        }
      }
    })().finally(() => {
      this.warming = undefined;
    });
  }

  /** Resolves once the running prefetch, if any, has finished. */
  async whenWarm(): Promise<void> {
    await this.warming;
  }

  private listed(ref: PrRef): PrSummary | undefined {
    return Object.values(this.state.prs).find((p) => p.repo === ref.repo && p.number === ref.number);
  }

  /** Run a read; on failure return the last good response marked stale. */
  private async cached<T extends object>(key: string, fn: () => Promise<T>): Promise<T> {
    try {
      const value = await fn();
      this.cache.set(key, { at: new Date(), value });
      return value;
    } catch (e) {
      const hit = this.cache.get(key);
      if (!hit || !(e instanceof ApiError)) throw e;
      return { ...(hit.value as T), stale: { ...this.staleFrom(e), cachedAt: hhmm(hit.at) } };
    }
  }

  /** The failure half of a stale marker; the caller adds when the cache is from. */
  private staleFrom(e: ApiError): Omit<Stale, 'cachedAt'> {
    const resetAt = e.resetAt ?? (e.quotaExhausted === false ? undefined : this.client.lastRate?.resetAt);
    return {
      kind: e.kind === 'ratelimit' ? 'ratelimit' : 'error',
      message: e.message,
      at: hhmm(new Date(this.now())),
      ...(e.status !== undefined ? { status: e.status } : {}),
      ...(e.operation ? { operation: e.operation } : {}),
      ...(resetAt ? { resetAt } : {}),
    };
  }

  /**
   * `none` serves the saved list with no request, `delta` fetches only PRs changed
   * since the last sync, `full` sweeps every open PR.
   */
  async inbox(_state?: StateQuery, mode: SyncMode = 'full'): Promise<InboxData> {
    await this.load();
    if (mode !== 'none') await this.poll(mode);
    else if (this.state.lastSync === 0) {
      // Nothing saved yet: wait for the first sweep, which the server loop shares.
      if (this.now() < this.backoffUntil) {
        throw new ApiError('GitHub rate limit reached', 'ratelimit', 403, new Date(this.backoffUntil).toISOString());
      }
      await this.poll('full');
    }
    const { stale } = this;
    const prs = await this.seen.annotate(Object.values(this.state.prs));
    return {
      viewer: this.state.viewer,
      teams: this.state.teams,
      prs,
      follows: this.followSnapshot(),
      shipped: this.state.shipped,
      syncedAt: this.state.lastSync,
      rev: this.rev,
      rate: this.rate(),
      ...(stale ? { stale } : {}),
      connection: this.conn.current(),
    };
  }

  /** A patch body by immutable key: served from the cache, fetched once otherwise. */
  private async patch<T, R = T>(
    ref: PrRef,
    key: string,
    path: string,
    pick?: (raw: R) => T,
  ): Promise<T> {
    const prKey = keyOf(ref);
    const cached = await this.store.getPatch<T>(prKey, key);
    if (cached) {
      this.hit(path);
      return cached.body;
    }
    const got = await this.client.restConditional<T, R>(path, undefined, pick);
    await this.store.putPatch(prKey, key, got);
    return got.body;
  }

  private async compareFiles(ref: PrRef, base: string, head: string): Promise<RestFile[] | 'gone'> {
    try {
      return await this.patch<RestFile[], { files?: RestFile[] }>(
        ref,
        `compare:${base}...${head}`,
        `/repos/${ref.repo}/compare/${base}...${head}?per_page=100`,
        (raw) => raw.files ?? [],
      );
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 422)) return 'gone';
      throw e;
    }
  }

  async detail(ref: PrRef, _state?: StateQuery, opts: DetailOptions = {}): Promise<PrDetail> {
    return this.attachments.prDetail(await this.withBypass(ref, await this.loadDetail(ref, opts)));
  }

  /** Asks the rulesets only when every other Merge (bypass) row holds, so most PRs cost no REST call. */
  private async withBypass(ref: PrRef, d: PrDetail): Promise<PrDetail> {
    const input = {
      author: d.summary.author,
      viewer: this.state.viewer,
      ci: d.summary.ci,
      isDraft: d.summary.isDraft,
      ...bypassFields(d),
    };
    if (!canBypassMerge({ ...input, rulesetBypass: true })) return { ...d, rulesetBypass: false };
    const verdict = await this.rulesets.check(ref.repo, d.baseRef);
    return { ...d, rulesetBypass: verdict.bypass, requiredApprovals: verdict.required };
  }

  private loadDetail(ref: PrRef, opts: DetailOptions): Promise<PrDetail> {
    return this.cached(`detail:${ref.repo}#${ref.number}`, async () => {
      await this.load();
      const prKey = keyOf(ref);
      const listed = this.listed(ref);
      if (listed) {
        const entry = await this.store.getDetail(prKey, listed.headSha);
        if (entry && Date.parse(entry.updatedAt) >= Date.parse(listed.updatedAt)) {
          this.hit(`detail ${prKey}@${listed.headSha.slice(0, 7)}`);
          this.bases.set(prKey, entry.base);
          const summary = (await this.seen.annotate([listed]))[0] ?? listed;
          if (opts.quick) return { ...entry.detail, summary, checksCached: true, rate: this.rate() };
          // Checks and merge state move without the PR's updatedAt, so they are never cached.
          const fresh = await this.liveChecks(ref);
          // Resolving a thread does not bump updatedAt, so a cached detail can hold stale thread state.
          if (threadsDrifted(entry.detail, fresh.reviewThreads)) return this.fetchDetail(ref, prKey);
          const rollup = fresh.commits.nodes[0]?.commit.statusCheckRollup;
          return {
            ...entry.detail,
            summary: { ...summary, ci: await this.settledCi(ref, rollup) },
            checks: (rollup?.contexts.nodes ?? []).map(toCheck),
            checksTruncated: rollup?.contexts.pageInfo?.hasNextPage === true,
            viewerCanMergeAsAdmin: canAdminMerge(fresh.viewerCanMergeAsAdmin, fresh.viewerPermission),
            mergeStateStatus: fresh.mergeStateStatus,
            mergeable: fresh.mergeable,
            reviewDecision: fresh.reviewDecision ?? undefined,
            rate: this.rate(),
          };
        }
      }
      return this.fetchDetail(ref, prKey);
    });
  }

  /** Detail fetches in flight, so a user opening a PR the prefetch is loading shares its request. */
  private readonly fetching = new Map<string, Promise<PrDetail>>();

  private fetchDetail(ref: PrRef, prKey: string): Promise<PrDetail> {
    const running = this.fetching.get(prKey);
    if (running) return running;
    const p = (async () => {
      const data = await this.client.graphql<DetailResponse>(DETAIL_QUERY, {
        owner: repoOwner(ref.repo),
        name: repoName(ref.repo),
        number: ref.number,
        viewer: this.state.viewer,
      });
      const pr = data.repository?.pullRequest;
      if (!pr) throw new ApiError('Pull request not found', 'http', 404);
      const detail = await this.buildDetail(ref, data.viewer.login, pr, data.rateLimit, data.repository);
      const base = this.bases.get(prKey);
      if (base) {
        await this.store.putDetail({
          prKey,
          head: pr.headRefOid,
          updatedAt: pr.updatedAt,
          detail,
          base,
        });
      }
      return detail;
    })().finally(() => this.fetching.delete(prKey));
    this.fetching.set(prKey, p);
    return p;
  }

  private async buildDetail(
    ref: PrRef,
    viewer: string,
    pr: RawDetailPr,
    rate: RateInfo,
    repo?: RawRepoMerge | null,
  ): Promise<PrDetail> {
    const viewerPermission = repo?.viewerPermission;
    const mine = pr.myReviews.nodes.filter((r) => r.author?.login === viewer && r.commit);
    const last = mine[mine.length - 1];
    const lastSha = last?.commit?.oid;
    const head = pr.headRefOid;

    let changed = new Set<string>();
    let gone = false;
    if (lastSha && lastSha !== head) {
      const cmp = await this.compareFiles(ref, lastSha, head);
      if (cmp === 'gone') gone = true;
      else changed = new Set(cmp.map((f) => f.filename));
    }
    this.bases.set(`${ref.repo}#${ref.number}`, { sha: lastSha, head, gone });

    let nodes = pr.allCommits.nodes;
    const reached = !lastSha || lastSha === head || nodes.some((n) => n.commit.oid === lastSha);
    if (!reached && pr.commitCount.totalCount > nodes.length) nodes = await this.fetchCommits(ref);
    const all = nodes.map((n) => n.commit);
    const idx = lastSha ? all.findIndex((c) => c.oid === lastSha) : -1;
    const fresh = idx >= 0 ? all.slice(idx + 1) : [];
    const shown: CommitItem[] =
      idx >= 0
        ? [
            ...fresh.reverse().map((c) => ({
              sha: c.oid.slice(0, 7),
              message: c.messageHeadline,
              isNew: true,
              lastReviewed: false,
              url: c.url,
            })),
            ...(all[idx]
              ? [
                  {
                    sha: all[idx].oid.slice(0, 7),
                    message: all[idx].messageHeadline,
                    isNew: false,
                    lastReviewed: true,
                    url: all[idx].url,
                  },
                ]
              : []),
          ]
        : all
            .slice(-3)
            .reverse()
            .map((c) => ({
              sha: c.oid.slice(0, 7),
              message: c.messageHeadline,
              isNew: false,
              lastReviewed: false,
              url: c.url,
            }));

    const rollup = pr.checkCommit.nodes[0]?.commit.statusCheckRollup;
    const contexts = rollup?.contexts.nodes ?? [];
    const listed = { ...toSummary(pr), ci: await this.settledCi(ref, rollup) };
    const summary = (await this.seen.annotate([listed]))[0] ?? listed;
    return {
      summary,
      body: pr.body,
      bodyHtml: pr.bodyHTML,
      baseRef: pr.baseRefName,
      headRef: pr.headRefName,
      headIsFork: pr.isCrossRepository === true,
      isOpen: pr.state === undefined || pr.state === 'OPEN',
      checks: contexts.map(toCheck),
      checksTruncated: rollup?.contexts.pageInfo?.hasNextPage === true,
      filesTruncated: pr.files.pageInfo?.hasNextPage === true,
      reviewLine: last
        ? `${viewer}: ${reviewSummary(last.state)} (last at ${(lastSha ?? '').slice(0, 7)})`
        : `${viewer}: no review yet`,
      lastReviewedSha: lastSha?.slice(0, 7),
      commits: shown,
      commitTotal: pr.commitCount.totalCount,
      newCommits: idx >= 0 ? all.length - idx - 1 : 0,
      files: pr.files.nodes.map((f) => ({
        path: f.path,
        additions: f.additions,
        deletions: f.deletions,
        viewed: f.viewerViewedState === 'VIEWED',
        changedSinceReview: changed.has(f.path),
      })),
      reviewBaseGone: gone,
      mergeMethod: mergeMethodFor(pr.title, pr.baseRefName, pr.headRefName, this.settings),
      viewerCanMergeAsAdmin: canAdminMerge(pr.viewerCanMergeAsAdmin, viewerPermission),
      headCommitLogins: headCommitLogins(pr.commits),
      mergeStateStatus: pr.mergeStateStatus,
      mergeable: pr.mergeable,
      ...reviewCounts(pr),
      merged: pr.state === 'MERGED',
      ...(pr.closedAt ? { closedAt: pr.closedAt } : {}),
      ...(pr.mergedBy ? { mergedBy: pr.mergedBy.login } : {}),
      reviewDecision: pr.reviewDecision ?? undefined,
      ...threadCountsOf(pr.reviewThreads),
      ...mergeSettingsOf(repo),
      thread: toPrThread(pr),
      ...pendingReviewOf(pr.pendingReview),
      rate,
    };
  }

  async diff(ref: PrRef, mode: DiffMode): Promise<DiffData> {
    return this.cached(`diff:${ref.repo}#${ref.number}:${mode}`, async () => {
      const key = `${ref.repo}#${ref.number}`;
      const head = this.listed(ref)?.headSha;
      const readBase = () => this.loadDetail(ref, { quick: true }).then(() => this.bases.get(key));
      // A cold `all` diff knows its head from the list, so the files request need not wait on the detail query.
      if (mode === 'all' && head && !this.bases.has(key)) {
        const [known, files] = await Promise.all([readBase(), this.filesAt(ref, head)]);
        const range = known?.sha ? `${known.sha.slice(0, 7)}..${known.head.slice(0, 7)}` : '';
        return { mode, range, baseGone: false, files: toDiffFiles(files), commitsInRange: 0 };
      }
      const known = this.bases.get(key) ?? (await readBase());
      const range = known?.sha ? `${known.sha.slice(0, 7)}..${known.head.slice(0, 7)}` : '';
      if (mode === 'since' && known?.sha && !known.gone) {
        const cmp = await this.compareFiles(ref, known.sha, known.head);
        if (cmp !== 'gone') {
          return { mode, range, baseGone: false, files: toDiffFiles(cmp), commitsInRange: 0 };
        }
      }
      const files = await this.filesAt(ref, known?.head ?? 'unknown');
      const baseGone = mode === 'since' && (known?.gone ?? false);
      return { mode: 'all' as const, range, baseGone, files: toDiffFiles(files), commitsInRange: 0 };
    });
  }

  /** The PR's changed files at `head`, cached under that head. */
  private filesAt(ref: PrRef, head: string): Promise<RestFile[]> {
    return this.patch<RestFile[]>(ref, `files:${head}`, `/repos/${ref.repo}/pulls/${ref.number}/files?per_page=100`);
  }

  private fail(e: unknown): ActionResult {
    const stderr = (e as { stderr?: unknown } | null)?.stderr;
    if (typeof stderr === 'string' && stderr.trim() !== '') {
      return { ok: false, message: stderr.trim().slice(0, 200) };
    }
    return { ok: false, message: e instanceof Error ? e.message : 'Request failed' };
  }

  async setViewed(prId: string, path: string, viewed: boolean): Promise<ActionResult> {
    try {
      await this.client.graphql(viewed ? SET_VIEWED : UNSET_VIEWED, { id: prId, path });
      await this.store.setViewed(prId, path, viewed);
      return { ok: true, message: viewed ? 'Marked viewed' : 'Marked unviewed' };
    } catch (e) {
      return this.fail(e);
    }
  }

  async review(ref: PrRef, event: ReviewEvent, body: string): Promise<ActionResult> {
    try {
      const { review } = await this.prState(ref);
      if (review) {
        // Finishing the viewer's pending review submits it. No new review is created.
        await this.client.graphql(SUBMIT_REVIEW, { id: review.id, event, body: body || null }, 'SubmitReview');
      } else {
        await this.client.rest(`/repos/${ref.repo}/pulls/${ref.number}/reviews`, {
          method: 'POST',
          body: JSON.stringify({ event, body }),
        });
      }
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      if (event === 'APPROVE') this.setFollow(ref, 'approved');
      return { ok: true, message: `Review submitted (${event.toLowerCase().replace('_', ' ')})` };
    } catch (e) {
      return this.fail(e);
    }
  }

  /** The PR's node id, head sha and the viewer's pending review (absent when there is none). One read. */
  private async prState(ref: PrRef): Promise<{ prId: string; head: string; review?: { id: string; drafts: number } }> {
    const data = await this.client.graphql<PendingReviewResponse>(
      PENDING_REVIEW_QUERY,
      { owner: repoOwner(ref.repo), name: repoName(ref.repo), number: ref.number },
      'PendingReview',
    );
    const pr = data.repository?.pullRequest;
    if (!pr) throw new ApiError('Pull request not found', 'http', 404);
    const review = pr.reviews.nodes[0];
    return {
      prId: pr.id,
      head: pr.headRefOid,
      ...(review ? { review: { id: review.id, drafts: review.comments.totalCount } } : {}),
    };
  }

  /**
   * One line or file comment, posted now against the head commit. GitHub rejects a standalone
   * comment while the viewer has a pending review, so it joins that review as a draft instead.
   */
  async addReviewComment(args: InlineCommentArgs): Promise<ActionResult> {
    const ref = { repo: args.repo, number: args.number };
    try {
      const { head, review } = await this.prState(ref);
      if (review) {
        await this.addThread(review.id, args);
        await this.store.invalidate(keyOf(ref));
        this.follow(ref);
        return {
          ok: true,
          message: `Added to your pending review (${review.drafts + 1} pending). Submit the review to post it.`,
        };
      }
      await this.client.rest(`/repos/${args.repo}/pulls/${args.number}/comments`, {
        method: 'POST',
        body: JSON.stringify(restCommentBody(args, head)),
      });
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      return { ok: true, message: `Comment posted on ${args.path}` };
    } catch (e) {
      return this.fail(e);
    }
  }

  /** One line or file comment, added to the viewer's pending review. The review is created first if needed. */
  async addDraftComment(args: InlineCommentArgs): Promise<ActionResult> {
    const ref = { repo: args.repo, number: args.number };
    try {
      const st = await this.prState(ref);
      const reviewId = st.review?.id ?? (await this.createPendingReview(ref, st));
      await this.addThread(reviewId, args);
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      return { ok: true, message: `Draft comment added (${(st.review?.drafts ?? 0) + 1} pending)` };
    } catch (e) {
      return this.fail(e);
    }
  }

  /**
   * Starts the viewer's pending review. When a parallel draft already started one, GitHub refuses
   * a second, so the review that won is used instead.
   */
  private async createPendingReview(ref: PrRef, st: { prId: string; head: string }): Promise<string> {
    try {
      const created = await this.client.graphql<{ addPullRequestReview: { pullRequestReview: { id: string } } }>(
        ADD_PENDING_REVIEW,
        { pullRequestId: st.prId, commitOID: st.head },
        'AddPendingReview',
      );
      return created.addPullRequestReview.pullRequestReview.id;
    } catch (e) {
      const existing = (await this.prState(ref)).review;
      if (existing) return existing.id;
      throw e;
    }
  }

  private async addThread(reviewId: string, args: InlineCommentArgs): Promise<void> {
    await this.client.graphql(
      ADD_REVIEW_THREAD,
      {
        pullRequestReviewId: reviewId,
        path: args.path,
        body: args.body,
        line: args.subjectType === 'line' ? args.line : null,
        side: args.subjectType === 'line' ? args.side : null,
        startLine: args.startLine ?? null,
        startSide: args.startSide ?? null,
        subjectType: args.subjectType === 'file' ? 'FILE' : 'LINE',
      },
      'AddReviewThread',
    );
  }

  async replyToThread(args: { repo: string; number: number; threadId: string; body: string }): Promise<ActionResult> {
    const ref = { repo: args.repo, number: args.number };
    try {
      await this.client.graphql(ADD_THREAD_REPLY, { threadId: args.threadId, body: args.body }, 'AddThreadReply');
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      return { ok: true, message: 'Reply posted' };
    } catch (e) {
      return this.fail(e);
    }
  }

  async resolveThread(args: { repo: string; number: number; threadId: string }): Promise<ActionResult> {
    return this.setThreadResolved(args, true);
  }

  async unresolveThread(args: { repo: string; number: number; threadId: string }): Promise<ActionResult> {
    return this.setThreadResolved(args, false);
  }

  private async setThreadResolved(
    args: { repo: string; number: number; threadId: string },
    resolved: boolean,
  ): Promise<ActionResult> {
    const ref = { repo: args.repo, number: args.number };
    try {
      await this.client.graphql(
        resolved ? RESOLVE_THREAD : UNRESOLVE_THREAD,
        { threadId: args.threadId },
        resolved ? 'ResolveThread' : 'UnresolveThread',
      );
      await this.store.invalidate(keyOf(ref));
      return { ok: true, message: resolved ? 'Thread resolved' : 'Thread reopened' };
    } catch (e) {
      return this.fail(e);
    }
  }

  async editDraftComment(args: { repo: string; number: number; commentId: string; body: string }): Promise<ActionResult> {
    const ref = { repo: args.repo, number: args.number };
    try {
      await this.client.graphql(UPDATE_REVIEW_COMMENT, { id: args.commentId, body: args.body }, 'UpdateReviewComment');
      await this.store.invalidate(keyOf(ref));
      return { ok: true, message: 'Draft updated' };
    } catch (e) {
      return this.fail(e);
    }
  }

  async deleteDraftComment(args: { repo: string; number: number; commentId: string }): Promise<ActionResult> {
    const ref = { repo: args.repo, number: args.number };
    try {
      await this.client.graphql(DELETE_REVIEW_COMMENT, { id: args.commentId }, 'DeleteReviewComment');
      await this.store.invalidate(keyOf(ref));
      return { ok: true, message: 'Draft deleted' };
    } catch (e) {
      return this.fail(e);
    }
  }

  async discardPendingReview(ref: PrRef): Promise<ActionResult> {
    try {
      const { review } = await this.prState(ref);
      if (!review) return { ok: true, message: 'No pending review' };
      await this.client.graphql(DELETE_PENDING_REVIEW, { id: review.id }, 'DeletePendingReview');
      await this.store.invalidate(keyOf(ref));
      return { ok: true, message: 'Pending review discarded' };
    } catch (e) {
      return this.fail(e);
    }
  }

  async comment(ref: PrRef, body: string): Promise<ActionResult> {
    try {
      await this.client.rest(`/repos/${ref.repo}/issues/${ref.number}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      });
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      return { ok: true, message: `Comment posted on ${ref.repo} #${ref.number}` };
    } catch (e) {
      return this.fail(e);
    }
  }

  async merge(ref: PrRef): Promise<ActionResult> {
    try {
      // The guard query already carries the title and branches, so no separate title read.
      const { pr } = await this.mergeState(ref);
      if (pr.isDraft === true) return { ok: false, message: `Auto-merge refused. ${DRAFT_HINT}` };
      if (pr.mergeable === 'CONFLICTING') return { ok: false, message: `Auto-merge refused. ${CONFLICT_HINT}` };
      await this.gh([
        'pr', 'merge', '--auto', '--repo', ref.repo, String(ref.number),
        ...mergeFlags({ title: pr.title, base: pr.baseRefName, head: pr.headRefName }, this.settings),
      ]);
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      this.setFollow(ref, 'auto-merge');
      return { ok: true, message: 'Auto-merge enabled' };
    } catch (e) {
      return this.fail(e);
    }
  }

  /** Live checks and merge state for a cached detail: the smallest query that has them. */
  private async liveChecks(ref: PrRef): Promise<RawChecks> {
    const data = await this.client.graphql<ChecksResponse>(
      CHECKS_QUERY,
      { owner: repoOwner(ref.repo), name: repoName(ref.repo), number: ref.number },
      'Checks',
    );
    const pr = data.repository?.pullRequest;
    if (!pr) throw new ApiError('Pull request not found', 'http', 404);
    return { ...pr, viewerPermission: data.repository?.viewerPermission };
  }

  /**
   * The rollup corrected for superseded runs. A failing rollup whose 50 checks were cut off
   * pages through every check first, up to MAX_CHECK_PAGES; past that the rollup stands.
   */
  private async settledCi(ref: PrRef, rollup: RawRollup | null | undefined): Promise<CiState> {
    if (rollup?.state !== 'FAILURE' || rollup.contexts.pageInfo?.hasNextPage !== true) return ciOf(rollup);
    const nodes: RawContext[] = [];
    let after: string | null = null;
    try {
      for (let page = 0; page < MAX_CHECK_PAGES; page++) {
        const data: CheckContextsResponse = await this.client.graphql<CheckContextsResponse>(
          CHECK_CONTEXTS_QUERY,
          { owner: repoOwner(ref.repo), name: repoName(ref.repo), number: ref.number, after },
          'CheckContexts',
        );
        const contexts = data.repository?.pullRequest?.commits?.nodes[0]?.commit.statusCheckRollup?.contexts;
        if (!contexts?.pageInfo) return ciOf(rollup);
        nodes.push(...contexts.nodes);
        if (!contexts.pageInfo.hasNextPage) return ciOf({ state: rollup.state, contexts: { nodes } });
        after = contexts.pageInfo.endCursor;
      }
    } catch (e) {
      // The rollup's own answer still stands, so a failed page only loses the correction.
      console.warn(`[checks] paging ${ref.repo}#${ref.number} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return ciOf(rollup);
  }

  /** The last 100 commits, when the detail query's 30 do not reach the last review. */
  private async fetchCommits(ref: PrRef): Promise<RawDetailPr['allCommits']['nodes']> {
    const data = await this.client.graphql<{
      repository: { pullRequest: { commits: RawDetailPr['allCommits'] } | null } | null;
    }>(ALL_COMMITS_QUERY, { owner: repoOwner(ref.repo), name: repoName(ref.repo), number: ref.number }, 'AllCommits');
    return data.repository?.pullRequest?.commits.nodes ?? [];
  }

  /** Fresh author, permission, checks, refs and title. Never read from a cache. */
  private async mergeState(
    ref: PrRef,
  ): Promise<{ viewer: string; pr: RawMergeState; viewerPermission?: string; repo: RawRepoMerge }> {
    const data = await this.client.graphql<MergeStateResponse>(
      MERGE_STATE_QUERY,
      { owner: repoOwner(ref.repo), name: repoName(ref.repo), number: ref.number },
      'MergeState',
    );
    const pr = data.repository?.pullRequest;
    if (!data.repository || !pr) throw new ApiError('Pull request not found', 'http', 404);
    return { viewer: data.viewer.login, pr, viewerPermission: data.repository.viewerPermission, repo: data.repository };
  }

  /** Takes a draft PR out of draft through the GraphQL mutation. */
  async markReady(ref: PrRef): Promise<ActionResult> {
    try {
      const { pr } = await this.mergeState(ref);
      if (pr.state !== 'OPEN') return { ok: false, message: 'Not marked ready: the PR is not open' };
      if (pr.isDraft !== true) return { ok: true, message: 'Already ready for review' };
      await this.client.graphql(MARK_READY, { id: pr.id }, 'MarkReady');
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      return { ok: true, message: 'Marked ready for review' };
    } catch (e) {
      return this.fail(e);
    }
  }

  /** Re-runs a workflow run through the REST rerun endpoints, in the configured org. */
  async rerun(args: { repo: string; number: number; runId: number; mode: RerunMode }): Promise<ActionResult> {
    const ref = { repo: args.repo, number: args.number };
    try {
      await this.client.rerunRun(repoOwner(args.repo), repoName(args.repo), args.runId, args.mode);
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      return { ok: true, message: args.mode === 'failed' ? 'Failed jobs re-run' : 'All jobs re-run' };
    } catch (e) {
      return this.fail(e);
    }
  }

  /** GitHub's sanitised HTML for `text`, rendered in the context of `repo`. */
  async renderMarkdown(args: { repo: string; text: string }): Promise<{ html: string }> {
    return { html: await this.client.markdown(args.text, args.repo) };
  }

  /** The server enforces the same rule as the UI; the typed confirmation is not a guard. */
  async adminMerge(ref: PrRef): Promise<ActionResult> {
    try {
      const { viewer, pr, viewerPermission, repo } = await this.mergeState(ref);
      const author = pr.author?.login ?? '';
      const headLogins = headCommitLogins(pr.commits);
      if (pr.state !== 'OPEN') return { ok: false, message: 'Admin merge refused: the PR is not open' };
      if (!isOwnPr(author, viewer) && !headLogins.some((l) => sameLogin(l, viewer))) {
        return { ok: false, message: 'Admin merge refused: only the PR author or the latest pusher can admin merge' };
      }
      if (!canAdminMerge(pr.viewerCanMergeAsAdmin, viewerPermission)) {
        return { ok: false, message: 'Admin merge refused: you do not have admin merge permission' };
      }
      if (pr.isDraft === true) return { ok: false, message: `Admin merge refused. ${DRAFT_HINT}` };
      if (pr.mergeable === 'CONFLICTING') return { ok: false, message: `Admin merge refused. ${CONFLICT_HINT}` };
      const ci = await this.settledCi(ref, pr.commits.nodes[0]?.commit.statusCheckRollup);
      const state = adminMergeState({
        author,
        viewer,
        viewerCanMergeAsAdmin: true,
        ci,
        isDraft: false,
        headCommitLogins: headLogins,
        mergeable: pr.mergeable,
      });
      if (state !== 'ready') {
        return { ok: false, message: 'Admin merge refused: every check must pass first' };
      }
      const preferred = mergeMethodFor(pr.title, pr.baseRefName, pr.headRefName, this.settings);
      const method = bypassMethodFor(preferred, mergeSettingsOf(repo).mergeAllowed);
      if (!method) return { ok: false, message: `Admin merge refused: ${NO_METHOD}` };
      await this.gh(bypassMergeArgs(ref.repo, ref.number, methodFlags(method)));
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      this.setFollow(ref, 'merging');
      return { ok: true, message: 'Merged with admin rights' };
    } catch (e) {
      return this.fail(e);
    }
  }

  /** Re-checks the whole gate on fresh data, then merges through the Admin merge send path. */
  async bypassMerge(ref: PrRef): Promise<ActionResult> {
    let base: string | undefined;
    try {
      const { viewer, pr, repo } = await this.mergeState(ref);
      base = pr.baseRefName;
      const threads = threadCountsOf(pr.reviewThreads);
      const input = {
        author: pr.author?.login ?? '',
        viewer,
        ci: await this.settledCi(ref, pr.commits.nodes[0]?.commit.statusCheckRollup),
        isDraft: pr.isDraft === true,
        state: pr.state,
        mergeable: pr.mergeable,
        mergeStateStatus: pr.mergeStateStatus,
        reviewDecision: pr.reviewDecision ?? undefined,
        unresolvedThreads: threads.unresolvedThreads ?? 0,
        threadsComplete: threads.reviewThreadTotal !== undefined && threads.reviewThreadTotal <= THREAD_LIMIT,
      };
      const early = bypassRefusal({ ...input, rulesetBypass: true });
      if (early) return { ok: false, message: `Merge (bypass) refused: ${early}` };
      const verdict = await this.rulesets.check(ref.repo, base, { fresh: true });
      const late = bypassRefusal({ ...input, rulesetBypass: verdict.bypass });
      if (late) return { ok: false, message: `Merge (bypass) refused: ${late}` };
      const settings = mergeSettingsOf(repo);
      const preferred = mergeMethodFor(pr.title, pr.baseRefName, pr.headRefName, this.settings);
      const method = bypassMethodFor(preferred, settings.mergeAllowed);
      if (!method) return { ok: false, message: `Merge (bypass) refused: ${NO_METHOD}` };
      const deleted = deletesBranch(method, settings.deleteBranchOnMerge);
      await this.gh(bypassMergeArgs(ref.repo, ref.number, methodFlags(method)));
      await this.store.invalidate(keyOf(ref));
      this.follow(ref);
      this.setFollow(ref, 'merging');
      return { ok: true, message: bypassDoneMessage(ref.number, deleted) };
    } catch (e) {
      // GitHub refused what the cache allowed, so the next look asks the rulesets again.
      if (base !== undefined && (e as { stderr?: unknown } | null)?.stderr !== undefined) {
        await this.rulesets.drop(ref.repo, base);
      }
      return this.fail(e);
    }
  }

  async markSeen(mark: SeenMark): Promise<void> {
    await this.seen.mark(mark);
  }

  async issues(_state?: StateQuery): Promise<IssueInboxData> {
    this.features();
    return { ...(await this.issueSvc.snapshot(this.stale)), connection: this.conn.current() };
  }

  async issueDetail(ref: PrRef, _state?: StateQuery): Promise<IssueDetail> {
    const detail = await this.cached(`issue:${ref.repo}#${ref.number}`, () =>
      this.issueSvc.detail(ref, (what) => this.hit(what)),
    );
    return this.attachments.issueDetail(detail);
  }

  closed(
    kind: ClosedKind,
    window: ClosedWindow,
    after: string | undefined,
    _state?: StateQuery,
  ): Promise<ClosedPage<ClosedPr> | ClosedPage<ClosedIssue>> {
    const { orgs, includeInvolved } = this.settings;
    const read = () => fetchClosedPage(this.client, this.log, { kind, orgs, includeInvolved, window, after, now: this.now() });
    if (after) return read();
    // The first page is kept for 5 minutes. A sync that changes the lists moves `rev`, which
    // also catches a tracked item that just closed.
    const key = JSON.stringify([kind, window, orgs, includeInvolved, this.rev]);
    const hit = this.closedFirst.get(key);
    if (hit && this.now() - hit.at < CLOSED_FIRST_TTL_MS) return hit.page;
    const page = read().catch((e: unknown) => {
      this.closedFirst.delete(key);
      throw e;
    });
    for (const [k, v] of this.closedFirst) if (this.now() - v.at >= CLOSED_FIRST_TTL_MS) this.closedFirst.delete(k);
    this.closedFirst.set(key, { at: this.now(), page });
    return page;
  }

  repoMeta(repo: string, _state?: StateQuery): Promise<RepoMeta> {
    return this.issueSvc.repoMeta(repo);
  }

  /** One page of `repository.mentionableUsers`. The first page logs its rate-limit cost. */
  async mentionable(repo: string, cursor: string | undefined, _state?: StateQuery): Promise<MentionablePage> {
    const data = await this.client.graphql<MentionableResponse>(
      MENTIONABLE_QUERY,
      { owner: repoOwner(repo), name: repoName(repo), cursor: cursor ?? null },
      'Mentionable',
    );
    if (!cursor) this.log(`[gh] mentionableUsers ${repo} rateLimit.cost=${data.rateLimit?.cost ?? 'unknown'}`);
    return mentionablePage(repo, data);
  }

  async lookup(number: number, repos: readonly string[], _state?: StateQuery): Promise<NumberHit[]> {
    await this.load();
    const issues = await this.issueSvc.snapshot(this.stale);
    const listed = new Set([...Object.values(this.state.prs), ...issues.issues].map((x) => x.repo));
    return lookupNumber(this.client, number, repos.filter((r) => listed.has(r)));
  }

  image(target: ImageTarget): Promise<FetchedImage> {
    if (target.kind === 'contents') return this.client.image(target);
    const id = assetId(target);
    return this.images.get(id ?? target.url, imageMaxAgeSeconds(target) * 1000, () => {
      if (!id) return this.client.image(target);
      const node = target.kind === 'attachment' ? target.node : undefined;
      return this.attachments.image(id, () => this.client.image(target), node);
    });
  }

  async uploadImage(repo: string, name: string, contentType: UploadType, bytes: Uint8Array): Promise<UploadResult> {
    let id = this.repoIds.get(repo);
    if (id === undefined) {
      ({ id } = await this.client.rest<{ id: number }>(`/repos/${repo}`));
      this.repoIds.set(repo, id);
    }
    return { url: await this.client.uploadAsset(id, name, contentType, bytes) };
  }

  async issueAction(action: IssueAction): Promise<IssueActionResult> {
    try {
      return await this.issueSvc.act(action);
    } catch (e) {
      return this.fail(e);
    }
  }

  markIssueSeen(mark: IssueSeenMark): Promise<void> {
    return this.issueSvc.markSeen(mark);
  }

  mergeSeen(marks: readonly (SeenMark | IssueSeenMark)[]): Promise<number> {
    return this.seen.merge(marks);
  }
}
