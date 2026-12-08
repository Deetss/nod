import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentList, botChoices, issueHandoffSubject, issueHandoffText, parseInstalledAgents, resolveAgent } from '../shared/orca-agents';
import { createApp } from '../server/app';
import { FixtureProvider } from '../server/fixture-provider';
import { Orca, dispatchFailure, type OrcaExec } from '../server/orca';

const PORT = 4477;
const TOKEN = 'test-token';
const ORIGIN = `http://127.0.0.1:${PORT}`;

const INSTALLED = JSON.stringify({
  ok: true,
  result: {
    agents: [
      { id: 'claude', name: 'Claude', default: true },
      { id: 'antigravity', name: 'Antigravity', default: false },
      { id: 'Bad Id', name: 'Nope', default: false },
      { id: 'pi' },
    ],
  },
});

describe('parseInstalledAgents', () => {
  it('reads ids, names and the default, and drops malformed ids', () => {
    expect(parseInstalledAgents(INSTALLED)).toEqual([
      { id: 'claude', name: 'Claude', default: true },
      { id: 'antigravity', name: 'Antigravity', default: false },
      { id: 'pi', name: 'pi', default: false },
    ]);
  });

  it('throws on output that is not an agent list', () => {
    expect(() => parseInstalledAgents('{"result":{}}')).toThrow(SyntaxError);
    expect(() => parseInstalledAgents('not json')).toThrow();
  });
});

describe('resolveAgent', () => {
  it('keeps a known id and maps the legacy gemini id to antigravity', () => {
    expect(resolveAgent('claude', ['claude', 'antigravity'])).toBe('claude');
    expect(resolveAgent('gemini', ['claude', 'antigravity'])).toBe('antigravity');
  });

  it('refuses an id the host does not have', () => {
    expect(resolveAgent('gemini', ['claude'])).toBeUndefined();
    expect(resolveAgent('aider', ['claude'])).toBeUndefined();
  });
});

describe('Orca.installedAgents', () => {
  function orca(exec: OrcaExec, now = () => 0) {
    // A bare candidate is probed with `--help`, which the exec answers like any other call.
    return new Orca({ exec, candidates: ['orca-ide'], now, log: () => undefined });
  }

  it('asks the chosen host and keeps a good answer for a minute', async () => {
    const calls: string[][] = [];
    let t = 0;
    const o = orca(async (_bin, args) => {
      if (args[0] === 'agent') calls.push(args);
      return INSTALLED;
    }, () => t);
    const first = await o.installedAgents('laptop');
    expect(first).toMatchObject({ ok: true, host: 'laptop' });
    expect(calls[0]).toEqual(['agent', 'installed', '--json', '--environment', 'laptop']);
    await o.installedAgents('laptop');
    expect(calls).toHaveLength(1);
    t = 61_000;
    await o.installedAgents('laptop');
    expect(calls).toHaveLength(2);
  });

  it('reports a failure without throwing, and dispatch falls back to the Settings list', async () => {
    const o = orca(async (_bin, args) => {
      if (args[0] === '--help') return '';
      throw new Error('Orca environment laptop is not reachable');
    });
    expect(await o.installedAgents('laptop')).toEqual({ ok: false, host: 'laptop', message: 'Orca environment laptop is not reachable' });
    expect(await o.agentFor('codex', 'laptop')).toEqual({ ok: true, agent: 'codex' });
  });
});

describe('dispatchFailure', () => {
  it("turns Orca's unknown agent error into a next step", () => {
    expect(dispatchFailure('Unknown TUI agent "gemini"', 'gemini', 'local')).toBe(
      'Orca on local cannot start "gemini". Pick an agent Orca lists there, then dispatch again.',
    );
    expect(dispatchFailure('fatal: bad ref', 'claude', 'local')).toBe('Dispatch failed: fatal: bad ref');
  });
});

describe('agentList', () => {
  it("offers Orca's agents with their names and default", () => {
    const list = agentList({ ok: true, host: 'local', agents: [{ id: 'claude', name: 'Claude', default: false }, { id: 'codex', name: 'Codex', default: true }] }, ['gemini']);
    expect(list.ids).toEqual(['claude', 'codex']);
    expect(list.labels.get('codex')).toBe('Codex');
    expect(list.preferred).toBe('codex');
    expect(list.note).toBeUndefined();
  });

  it('falls back to the Settings list with a note when Orca cannot say', () => {
    const list = agentList({ ok: false, host: 'laptop', message: 'Orca is not reachable.' }, ['claude', 'codex']);
    expect(list.ids).toEqual(['claude', 'codex']);
    expect(list.note).toBe('Could not read agents from Orca on laptop: Orca is not reachable. Showing the list from Settings.');
  });

  it('shows the Settings list without a note while the read is in flight', () => {
    expect(agentList(undefined, ['claude'])).toMatchObject({ ids: ['claude'] });
    expect(agentList(undefined, ['claude']).note).toBeUndefined();
  });
});

describe('botChoices', () => {
  it('lists each bot as a handoff target, and says why when Orca cannot', () => {
    const ok = botChoices({ ok: true, bots: [{ name: 'Moose', agent: 'claude', paused: false, specialty: 'Triage.' }] });
    expect(ok.options.map((o) => [o.label, o.target])).toEqual([['Moose', { kind: 'orca', name: 'Moose' }]]);
    expect(botChoices({ ok: false, message: 'Orca is not reachable.' })).toEqual({ options: [], note: 'Bots unavailable: Orca is not reachable.' });
  });
});

describe('issue handoff text', () => {
  it('keeps the prompt and adds the issue link only when an edit removed it', () => {
    const h = { repo: 'acme-co/acme-api', number: 42, title: 'Fix export', prompt: 'Work on it.' };
    expect(issueHandoffSubject(h)).toBe('Issue acme-co/acme-api#42: Fix export');
    expect(issueHandoffText(h)).toBe('Work on it.\n\nIssue: https://github.com/acme-co/acme-api/issues/42');
    const linked = { ...h, prompt: 'See https://github.com/acme-co/acme-api/issues/42' };
    expect(issueHandoffText(linked)).toBe(linked.prompt);
  });
});

describe('agent and handoff routes', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function setup() {
    dir = await mkdtemp(join(tmpdir(), 'nod-agents-'));
    const logs: string[] = [];
    const orca = new Orca({ fixtures: true, log: (l) => logs.push(l) });
    const app = createApp({ provider: new FixtureProvider(), port: PORT, token: TOKEN, orca, dispatchDir: dir });
    const headers = { 'content-type': 'application/json', host: `127.0.0.1:${PORT}`, origin: ORIGIN, 'x-nod-token': TOKEN };
    const post = (path: string, body: object) => app.request(`${ORIGIN}/api/orca/${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    const agents = async (host: string) => (await app.request(`${ORIGIN}/api/orca/agents?host=${host}`, { headers: { host: `127.0.0.1:${PORT}` } })).json();
    return { orca, logs, post, agents };
  }

  it('lists the agents Orca detects on each host', async () => {
    const s = await setup();
    expect(((await s.agents('local')) as { agents: { id: string }[] }).agents.map((a) => a.id)).toEqual(['claude', 'codex', 'antigravity', 'opencode']);
    expect(((await s.agents('laptop')) as { agents: { id: string }[] }).agents.map((a) => a.id)).toEqual(['claude', 'codex']);
  });

  const dispatch = { repo: 'acme-co/acme-api', number: 412, name: 'issue-412', prompt: 'Work on it' };

  it('dispatches a legacy gemini choice as antigravity', async () => {
    const s = await setup();
    expect((await s.post('dispatch', { ...dispatch, agent: 'gemini' })).status).toBe(200);
    expect(s.logs.join('\n')).toContain('"--agent","antigravity"');
  });

  it('refuses an agent the host lacks with a clear message, before calling Orca', async () => {
    const s = await setup();
    const res = await s.post('dispatch', { ...dispatch, agent: 'aider' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('Orca on local has no agent "aider". It can start: claude, codex, antigravity, opencode.');
    expect(s.logs.some((l) => l.includes('worktree'))).toBe(false);
  });

  it("mails an issue's prompt to the bot as a handoff with the issue link", async () => {
    const s = await setup();
    const res = await s.post('issue-handoff', { repo: 'acme-co/acme-api', number: 412, title: 'Fix export', bot: 'Keeper', prompt: 'Triage it.' });
    expect(res.status).toBe(200);
    const sent = s.orca.fake!.botSends[0]!;
    expect(sent.to).toBe('bot:Keeper');
    expect(sent.args).toContain('handoff');
    expect(sent.subject).toBe('Issue acme-co/acme-api#412: Fix export');
    expect(await readFile(sent.bodyFile, 'utf8')).toBe('Triage it.\n\nIssue: https://github.com/acme-co/acme-api/issues/412\n');
  });

  it('rejects a handoff with a bad bot name', async () => {
    const s = await setup();
    expect((await s.post('issue-handoff', { repo: 'acme-co/acme-api', number: 412, title: '', bot: '--help', prompt: 'x' })).status).toBe(400);
  });
});
