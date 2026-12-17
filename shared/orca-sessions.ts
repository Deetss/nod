import type { OrcaPrefs } from './orca-prefs';

/** What Nod shows for an Orca agent session. `unknown` covers any value it does not recognise. */
/** `terminal`: a clauth launch Orca does not list as an agent, so Nod knows only that it started. */
export type SessionState = 'working' | 'waiting' | 'done' | 'unknown' | 'terminal';

/** `working`, `waiting` and `done` are the values Orca reports today; anything else reads as unknown. */
export function mapSessionState(raw: unknown): SessionState {
  return raw === 'working' || raw === 'waiting' || raw === 'done' ? raw : 'unknown';
}

export const STATE_WORD: Record<SessionState, string> = {
  working: 'working',
  waiting: 'waiting',
  done: 'done',
  unknown: 'unknown',
  terminal: 'in terminal',
};

/** A PR or issue link on a worktree. `repo` is a lower-case GitHub repo name when the link says which. */
export interface LinkedItem {
  number: number;
  repo?: string;
}

/**
 * One live agent session, reduced to the fields matching needs. The server builds it from
 * `worktree ps` and never copies prompts or assistant text.
 */
export interface SessionCandidate {
  /** `<worktreeId>|<paneKey>`. Stable while the agent pane lives. Unique on its host only. */
  id: string;
  /** The Orca host that owns the session and its terminal. */
  host: string;
  worktreeId: string;
  name: string;
  state: SessionState;
  /** Lower-case GitHub repo name of the worktree's Orca repo, when Orca maps it. */
  repo?: string;
  /** Branch with `refs/heads/` stripped. Empty for a detached head. */
  branch: string;
  linkedPrs: LinkedItem[];
  linkedIssues: LinkedItem[];
  /** The clauth profile Nod launched the session under. */
  profile?: string;
  /** The agent row has a live pty. A session without one is never offered. */
  live: boolean;
  /** Last terminal output, ms. */
  lastOutputAt?: number;
}

/**
 * One Orca worktree, whether or not an agent runs in it. Lets a PR find the worktree an earlier
 * dispatch made after that agent exits. Main and archived worktrees are left out.
 */
export interface WorktreeCandidate {
  host: string;
  worktreeId: string;
  name: string;
  repo?: string;
  branch: string;
  linkedPrs: LinkedItem[];
  linkedIssues: LinkedItem[];
  /** Some agent in the worktree has a live pty. */
  live: boolean;
  lastOutputAt?: number;
}

/** A worktree with no live agent, as the client sees it. A dispatch for its PR reuses it. */
export interface WorktreeView {
  worktreeId: string;
  host: string;
  name: string;
  branch: string;
  via: MatchVia;
  reason: string;
  lastOutputAt?: number;
}

export type MatchVia = 'pr' | 'branch' | 'issue' | 'number' | 'chosen';

/** A candidate as the client sees it. */
export interface SessionView {
  id: string;
  /** The Orca host the session runs on. Sends and opens go back to it. */
  host: string;
  name: string;
  state: SessionState;
  branch: string;
  via: MatchVia;
  /** The clauth profile Nod launched the session under. */
  profile?: string;
  /** Short reason for the picker, e.g. `linked PR #1355`. */
  reason: string;
  lastOutputAt?: number;
}

/** What a write needs to reach a session: its id and the host it runs on. */
export type SessionRef = Pick<SessionView, 'id' | 'host'>;

export interface PrSessions {
  related: SessionView[];
  possible: SessionView[];
  /** The remembered session id for this PR, when it is still live. Its host is on the related entry. */
  chosen?: string;
  /** Worktrees for this PR with no live agent. The first one is where the next dispatch goes. */
  idle?: WorktreeView[];
}

/** The prefs the web reads. The host fields are absent from servers older than hosts. */
export type OrcaPrefsView = Pick<OrcaPrefs, 'enabled' | 'repos'> & Partial<Pick<OrcaPrefs, 'defaultHost' | 'hosts' | 'profiles'>>;

/** `GET /api/orca/sessions`. `available` is false when Orca or its CLI is missing or unreachable. */
export interface OrcaSessionsResponse {
  available: boolean;
  at: number;
  prefs: OrcaPrefsView;
  byPr: Record<string, PrSessions>;
  /** Live sessions whose worktree Orca links to the issue, by issue id. */
  byIssue: Record<string, SessionView[]>;
}

export type SendStatus = 'sent' | 'unconfirmed' | 'not-writable' | 'blocked' | 'unreachable';

/** What proved a send: Orca's own turn start, the message in the terminal's output, or an idle agent starting work. */
export type ConfirmedBy = 'orca' | 'echo' | 'state';

/** The delivery fields of Orca's send receipt. Never includes the message or terminal output. */
export interface Receipt {
  provider?: string;
  stages?: string[];
  observation?: string;
}

export interface SendResult {
  status: SendStatus;
  /** Set when Orca offered an id for one retry of an ambiguous send, and for Check again. */
  requestId?: string;
  confirmedBy?: ConfirmedBy;
  receipt?: Receipt;
}

/** Result of an automatic notification, read from `GET /api/orca/notice/:id`. */
export type NoticeResult =
  | { status: 'pending' }
  | { status: 'none' }
  | { status: 'notified'; name: string; word: string; confirmed: boolean }
  | { status: 'several'; count: number; word: string }
  | { status: 'exited'; name: string; word: string }
  | { status: 'failed'; name: string; word: string; code: string };

/** Longest message the dialog and the send route accept. */
export const SEND_MAX = 600;
