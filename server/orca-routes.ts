import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { DISPATCH_ALL_MAX } from '../shared/findings';
import { LOCAL_HOST, hostName, type HostPrefs, type HostStatus } from '../shared/orca-hosts';
import { matchSessions, matchWorktrees, relatedToIssue, type Matched, type MatchedWorktree } from '../shared/orca-match';
import { prepareSend } from '../shared/orca-message';
import { launchKey, patchHost, prefRepo, prefsPatchBody, type OrcaPrefs } from '../shared/orca-prefs';
import {
  SEND_MAX,
  type OrcaPrefsView,
  type OrcaSessionsResponse,
  type PrSessions,
  type SessionCandidate,
  type SessionView,
  type WorktreeCandidate,
  type WorktreeView,
} from '../shared/orca-sessions';
import type { ClauthReader } from './clauth';
import { botHandoffBody, handoffSubject, handoffText } from '../shared/orca-bots';
import { promptHandoffBody, promptHandoffSubject, promptHandoffText, type HandoffKind } from '../shared/orca-agents';
import { writeBrief, writeBriefFile } from './dispatch-brief';
import type { Orca } from './orca';
import type { OrcaNotifier } from './notify-orca';
import { pickHost, type HostPick } from './orca-hosts';
import type { OrcaPrefsStore } from './orca-prefs';
import { PendingChecks } from './orca-confirm';
import { checkAgain, openInOrca, sendToSession } from './orca-send';
import type { OrcaSessions } from './orca-sessions';
import type { Provider } from './provider';

export interface OrcaRouteDeps {
  orca: Orca;
  sessions: OrcaSessions;
  prefs: OrcaPrefsStore;
  notifier: OrcaNotifier;
  provider: Provider;
  clauth: ClauthReader;
  /** Where long sends are written. Defaults to the state folder. */
  dispatchDir?: string;
}

const sessionId = z.string().min(1).max(600);
const requestId = z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/);

const sendBody = z.object({ sessionId, host: hostName.optional(), text: z.string().max(DISPATCH_ALL_MAX), requestId: requestId.optional() });
const chooseBody = z.object({ prId: z.string().min(1).max(200), sessionId: sessionId.nullable(), host: hostName.optional() });
const openBody = z.object({ sessionId, host: hostName.optional() });
const confirmBody = z.object({ sessionId, host: hostName.optional(), requestId });

const NOTICE_WAIT_MS = 6_000;
/** How long a send waits for the terminal to show an unconfirmed message, and how long Check again looks. */
const CONFIRM_MS = 4_000;
const RECHECK_MS = 1_500;

const view = (m: Matched): SessionView => ({
  id: m.session.id,
  host: m.session.host,
  name: m.session.name,
  state: m.session.state,
  branch: m.session.branch,
  via: m.via,
  reason: m.reason,
  ...(m.session.profile ? { profile: m.session.profile } : {}),
  ...(m.session.lastOutputAt ? { lastOutputAt: m.session.lastOutputAt } : {}),
});

const idleView = (m: MatchedWorktree): WorktreeView => ({
  worktreeId: m.worktree.worktreeId,
  host: m.worktree.host,
  name: m.worktree.name,
  branch: m.worktree.branch,
  via: m.via,
  reason: m.reason,
  ...(m.worktree.lastOutputAt ? { lastOutputAt: m.worktree.lastOutputAt } : {}),
});

/** The prefs the web reads: automatic messages and the host choices, never the chosen sessions. */
const prefsView = (p: OrcaPrefs): OrcaPrefsView => ({
  enabled: p.enabled,
  repos: p.repos,
  hosts: p.hosts,
  profiles: p.profiles,
  ...(p.defaultHost ? { defaultHost: p.defaultHost } : {}),
});

/**
 * Tags each session with the clauth profile Nod launched its worktree under. A profile launch whose
 * worktree has no agent row (Orca did not detect claude in the terminal) becomes a `terminal` session,
 * so the issue still shows who runs it; Nod cannot send to it.
 */
export function withProfiles(
  sessions: readonly SessionCandidate[],
  worktrees: readonly WorktreeCandidate[],
  launched: Readonly<Record<string, string>>,
): SessionCandidate[] {
  const out = sessions.map((s) => {
    const profile = launched[launchKey(s.host, s.worktreeId)];
    return profile ? { ...s, profile } : s;
  });
  const withAgent = new Set(sessions.map((s) => launchKey(s.host, s.worktreeId)));
  for (const w of worktrees) {
    const key = launchKey(w.host, w.worktreeId);
    const profile = launched[key];
    if (!profile || withAgent.has(key)) continue;
    out.push({
      id: `${w.worktreeId}|clauth`,
      host: w.host,
      worktreeId: w.worktreeId,
      name: w.name,
      state: 'terminal',
      ...(w.repo ? { repo: w.repo } : {}),
      branch: w.branch,
      linkedPrs: w.linkedPrs,
      linkedIssues: w.linkedIssues,
      profile,
      live: true,
      ...(w.lastOutputAt ? { lastOutputAt: w.lastOutputAt } : {}),
    });
  }
  return out;
}

/** Related and possible sessions on every online host for every open PR that has any. One shared snapshot serves all rows. */
export async function sessionsResponse(deps: OrcaRouteDeps, state: string | undefined): Promise<OrcaSessionsResponse> {
  const snap = await deps.sessions.snapshot();
  const prefs = deps.prefs.get();
  const sessions = withProfiles(snap.sessions, snap.worktrees, prefs.launched);
  const out: OrcaSessionsResponse = {
    available: snap.available,
    at: snap.at,
    prefs: prefsView(prefs),
    byPr: {},
    byIssue: {},
  };
  if (!snap.available) return out;
  const inbox = await deps.provider.inbox(state, 'none');
  const byPr: Record<string, PrSessions> = {};
  for (const pr of inbox.prs) {
    const chosen = prefs.chosen[pr.id];
    const target = { repo: pr.repo, number: pr.number, headRef: pr.headRef, closes: pr.closes };
    const m = matchSessions(target, sessions, chosen);
    const idle = matchWorktrees(target, snap.worktrees, chosen).filter((w) => !w.worktree.live);
    if (m.related.length === 0 && m.possible.length === 0 && idle.length === 0) continue;
    const picked = m.related.find((r) => r.via === 'chosen');
    byPr[pr.id] = {
      related: m.related.map(view),
      possible: m.possible.map(view),
      ...(picked ? { chosen: picked.session.id } : {}),
      ...(idle.length > 0 ? { idle: idle.map(idleView) } : {}),
    };
  }
  return { ...out, byPr, byIssue: await issueSessions(deps, state, sessions) };
}

/** Sessions Orca links to each open issue. An issue lookup that fails leaves the PR sessions intact. */
async function issueSessions(
  deps: OrcaRouteDeps,
  state: string | undefined,
  sessions: readonly SessionCandidate[],
): Promise<Record<string, SessionView[]>> {
  try {
    const { issues } = await deps.provider.issues(state);
    const byIssue: Record<string, SessionView[]> = {};
    for (const issue of issues) {
      const related = relatedToIssue(issue.repo, issue.number, sessions);
      if (related.length > 0) byIssue[issue.id] = related.map(view);
    }
    return byIssue;
  } catch {
    return {};
  }
}

/** The live host list, for `GET /api/orca/hosts` and for checking a write's host. */
export async function hostList(sessions: OrcaSessions): Promise<HostStatus[]> {
  return (await sessions.snapshot()).hosts;
}

/** Picks and checks the host a write acts on. See `pickHost` for the order. */
export async function resolveHost(
  sessions: OrcaSessions,
  prefs: OrcaPrefsStore,
  requested: string | undefined,
  repo?: string,
): Promise<HostPick> {
  return pickHost(requested, await hostList(sessions), prefs.get(), repo);
}

const refuse = (c: Context, pick: Extract<HostPick, { ok: false }>) => c.json({ error: pick.error }, pick.status);

/** Registers the read routes on `app` and the write routes on `mutating`, which carries the mutation guard. */
export function registerOrcaRoutes(app: Hono, mutating: Hono, deps: OrcaRouteDeps): void {
  const state = (q: string | undefined) => q;
  const pending = new PendingChecks();
  const host = (requested: string | undefined) => resolveHost(deps.sessions, deps.prefs, requested);

  app.get('/api/orca/sessions', async (c) => c.json(await sessionsResponse(deps, state(c.req.query('state')))));

  app.get('/api/orca/hosts', async (c) => c.json(await hostList(deps.sessions)));

  // The clauth profiles on a host, for the Dispatch picker. A host without clauth answers available: false.
  app.get('/api/orca/profiles', async (c) => {
    const host = hostName.safeParse(c.req.query('host') ?? LOCAL_HOST);
    const repo = prefRepo.safeParse((c.req.query('repo') ?? '').toLowerCase());
    if (!host.success) return c.json({ error: 'Bad host' }, 400);
    const res = await deps.clauth.profiles(host.data);
    const saved = repo.success ? deps.prefs.get().profiles[repo.data] : undefined;
    return c.json(saved && res.available ? { ...res, saved } : res);
  });

  // Settings > Hub reads the saved host choices; writes go through POST /api/orca/prefs.
  app.get('/api/orca/host-prefs', (c) => {
    const { defaultHost, hosts } = deps.prefs.get();
    const body: HostPrefs = { defaultHost: defaultHost ?? null, hosts };
    return c.json(body);
  });

  app.get('/api/orca/notice/:id', async (c) => {
    const res = await deps.notifier.result(c.req.param('id'), NOTICE_WAIT_MS);
    return c.json(res ?? { status: 'none' });
  });

  // Fixture mode only: what the in-memory Orca received, for checking without a real session.
  app.get('/api/orca/fixture-sends', (c) =>
    deps.orca.fake
      ? c.json(deps.orca.fake.sends.map((s) => ({ host: s.host, handle: s.handle, text: s.text })))
      : c.json({ error: 'Not found' }, 404),
  );

  app.get('/api/orca/bots', async (c) => c.json(await deps.orca.bots()));

  app.get('/api/orca/agents', async (c) => {
    const requested = hostName.safeParse(c.req.query('host') ?? LOCAL_HOST);
    if (!requested.success) return c.json({ error: 'Bad request' }, 400);
    return c.json(await deps.orca.installedAgents(requested.data));
  });

  // An issue or PR handed to a bot: its Chat gets the dialog's prompt as a file, and the bot picks where to work.
  const handPrompt = (kind: HandoffKind) => async (c: Context) => {
    const parsed = promptHandoffBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Bad request' }, 400);
    const h = parsed.data;
    const text = promptHandoffText(kind, h);
    const file = await writeBriefFile(text, deps.dispatchDir);
    const res = await deps.orca.sendToBot({ name: h.bot, ...(h.clientId ? { clientId: h.clientId } : {}) }, promptHandoffSubject(kind, h), text, file);
    return res.ok ? c.json(res) : c.json({ error: res.message }, 502);
  };
  mutating.post('/orca/issue-handoff', handPrompt('issue'));
  mutating.post('/orca/pr-handoff', handPrompt('pr'));

  // The handoff body goes as a file, so a long finding is never cut to fit a command line.
  mutating.post('/orca/bot-handoff', async (c) => {
    const parsed = botHandoffBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Bad request' }, 400);
    const h = parsed.data;
    const text = handoffText(h);
    const file = await writeBriefFile(text, deps.dispatchDir);
    const res = await deps.orca.sendToBot({ name: h.bot, ...(h.clientId ? { clientId: h.clientId } : {}) }, handoffSubject(h), text, file);
    return res.ok ? c.json(res) : c.json({ error: res.message }, 502);
  });

  mutating.post('/orca/send', async (c) => {
    const parsed = sendBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Bad request' }, 400);
    const pick = await host(parsed.data.host);
    if (!pick.ok) return refuse(c, pick);
    // A multi-line or long prompt (Dispatch all) goes to the session as a file; one short line is typed.
    // The file is on this machine, so only a local session can read it.
    const raw = parsed.data.text;
    const long = raw.trim() !== '' && (raw.includes('\n') || raw.length > SEND_MAX);
    if (long && pick.host !== LOCAL_HOST) {
      return c.json({ error: `Long prompts go only to sessions on this machine. Dispatch to a new worktree on ${pick.host} instead.` }, 400);
    }
    const text = prepareSend(long ? await writeBrief(raw, deps.dispatchDir) : raw);
    if (text === undefined) return c.json({ error: 'The message is empty' }, 400);
    const res = await sendToSession(deps.orca, deps.sessions, pick.host, parsed.data.sessionId, text, {
      ...(parsed.data.requestId ? { retryRequestId: parsed.data.requestId } : {}),
      confirmMs: CONFIRM_MS,
      pending,
    });
    return c.json(res);
  });

  mutating.post('/orca/confirm', async (c) => {
    const parsed = confirmBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Bad request' }, 400);
    const pick = await host(parsed.data.host);
    if (!pick.ok) return refuse(c, pick);
    const res = await checkAgain(deps.orca, deps.sessions, pending, pick.host, parsed.data.sessionId, parsed.data.requestId, RECHECK_MS);
    return res ? c.json(res) : c.json({ error: 'That send is too old to check. Open the session in Orca.' }, 404);
  });

  mutating.post('/orca/choose', async (c) => {
    const parsed = chooseBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Bad request' }, 400);
    const { prId, sessionId: id } = parsed.data;
    if (id === null) {
      deps.prefs.choose(prId, null);
      return c.json({ ok: true });
    }
    const pick = await host(parsed.data.host);
    if (!pick.ok) return refuse(c, pick);
    const live = (await deps.sessions.snapshot()).sessions.find((s) => s.host === pick.host && s.id === id && s.live);
    if (!live) return c.json({ error: 'That session is not running' }, 404);
    deps.prefs.choose(prId, { host: live.host, worktreeId: live.worktreeId, sessionId: live.id });
    return c.json({ ok: true });
  });

  mutating.post('/orca/prefs', async (c) => {
    const parsed = prefsPatchBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Bad request' }, 400);
    const named = patchHost(parsed.data);
    if (named && !(await hostList(deps.sessions)).some((h) => h.name === named)) {
      return c.json({ error: `Unknown Orca host: ${named}` }, 400);
    }
    const next = deps.prefs.patch(parsed.data);
    return c.json(prefsView(next));
  });

  mutating.post('/orca/open', async (c) => {
    const parsed = openBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Bad request' }, 400);
    const pick = await host(parsed.data.host);
    if (!pick.ok) return refuse(c, pick);
    const ok = await openInOrca(deps.orca, deps.sessions, pick.host, parsed.data.sessionId);
    return ok ? c.json({ ok }) : c.json({ error: 'Could not open that session in Orca' }, 502);
  });
}
