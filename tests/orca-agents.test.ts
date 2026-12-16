import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentList, botChoices, parseInstalledAgents, promptHandoffSubject, promptHandoffText, resolveAgent } from '../shared/orca-agents';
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
    expect(await o.installedAgents('laptop')).toEqual({ ok: false, host: 'laptop', message: 'Orca did not return its agent list. The log has the reason.' });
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
    const ok = botChoices({ ok: true, bots: [{ name: 'Fixer', agent: 'claude', paused: false, specialty: 'Triage.' }] });
    expect(ok.options.map((o) => [o.label, o.target])).toEqual([['Fixer', { kind: 'orca', name: 'Fixer' }]]);
    expect(botChoices({ ok: false, message: 'Orca is not reachable.' })).toEqual({ options: [], note: 'Bots unavailable: Orca is not reachable.' });
  });

  it('leaves out bots on paired computers, and says so when no bot is left', () => {
    const remote = { name: 'Lint', agent: 'claude', paused: false, specialty: '', client: { id: 'c-1', name: 'workstation' } };
    const none = { options: [], note: 'Orca has no bots on this computer.' };
    expect(botChoices({ ok: true, bots: [remote] })).toEqual(none);
    expect(botChoices({ ok: true, bots: [] })).toEqual(none);
  });

  it('says when every bot is paused, and passes on a route that Orca refuses', () => {
    const fixer = { name: 'Fixer', agent: 'claude', paused: false, specialty: '' };
    expect(botChoices({ ok: true, bots: [{ ...fixer, paused: true }] }).note).toBe('Every Orca bot is paused.');
    const refused = botChoices({ ok: true, bots: [fixer], handoffProblem: 'Orca is refusing messages from Nod.' });
    expect(refused.options).toHaveLength(1);
    expect(refused.note).toBe('Orca is refusing messages from Nod.');
  });
});

describe('issue handoff text', () => {
  it('keeps the prompt and adds the issue link only when an edit removed it', () => {
    const h = { repo: 'acme-co/acme-api', number: 42, title: 'Fix export', prompt: 'Work on it.' };
    expect(promptHandoffSubject('issue', h)).toBe('Issue acme-co/acme-api#42: "Fix export"');
    expect(promptHandoffText('issue', h)).toBe('Work on it.\n\nIssue: https://github.com/acme-co/acme-api/issues/42');
    const linked = { ...h, prompt: 'See https://github.com/acme-co/acme-api/issues/42' };
    expect(promptHandoffText('issue', linked)).toBe(linked.prompt);
  });

  it('names and links a pull request', () => {
    const h = { repo: 'acme-co/acme-api', number: 42, title: 'Bump a package', prompt: 'Fix it.' };
    expect(promptHandoffSubject('pr', h)).toBe('PR acme-co/acme-api#42: "Bump a package"');
    expect(promptHandoffText('pr', h)).toBe('Fix it.\n\nPR: https://github.com/acme-co/acme-api/pull/42');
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
    expect(sent.subject).toBe('Issue acme-co/acme-api#412: "Fix export"');
    expect(await readFile(sent.bodyFile, 'utf8')).toBe('Triage it.\n\nIssue: https://github.com/acme-co/acme-api/issues/412\n');
  });

  const handoff = { repo: 'acme-co/acme-api', number: 412, title: 'Fix export', bot: 'Keeper', prompt: 'Triage it.' };
  const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

  it('refuses a paused bot and a bot on a paired computer with a plain reason', async () => {
    const s = await setup();
    const paused = await s.post('issue-handoff', { ...handoff, bot: 'Scout' });
    expect(paused.status).toBe(502);
    expect(await errorOf(paused)).toBe('Scout is paused. Unpause it in Orca, or pick another bot.');
    const remote = await s.post('issue-handoff', { ...handoff, clientId: 'client-fixture-1' });
    expect(await errorOf(remote)).toBe('Nod can only hand off to bots on this computer. Pick another bot.');
    expect(s.orca.fake!.botSends).toHaveLength(0);
  });

  it('mails a PR prompt to the bot with the PR subject and link', async () => {
    const s = await setup();
    expect((await s.post('pr-handoff', { ...handoff, title: 'Bump a package', prompt: 'Fix the checks.' })).status).toBe(200);
    const sent = s.orca.fake!.botSends[0]!;
    expect(sent.to).toBe('bot:Keeper');
    expect(sent.subject).toBe('PR acme-co/acme-api#412: "Bump a package"');
    expect(await readFile(sent.bodyFile, 'utf8')).toBe('Fix the checks.\n\nPR: https://github.com/acme-co/acme-api/pull/412\n');
  });

  it.each(['issue-handoff', 'pr-handoff'])('%s sends as Nod and reuses the request id on a retry, with the whole prompt both times', async (route) => {
    dir = await mkdtemp(join(tmpdir(), 'nod-agents-'));
    const sends: string[][] = [];
    const bodies: string[] = [];
    let fail = true;
    const exec: OrcaExec = async (_bin, args) => {
      if (args[0] !== 'orchestration') return '';
      sends.push(args);
      bodies.push(await readFile(args[args.indexOf('--body-file') + 1]!, 'utf8'));
      if (fail) throw new Error('error: no_active_sender_terminal: Could not determine the calling terminal.');
      return '{"ok":true}';
    };
    const orca = new Orca({ exec, candidates: ['orca-ide'], log: () => undefined });
    const app = createApp({ provider: new FixtureProvider(), port: PORT, token: TOKEN, orca, dispatchDir: dir });
    const headers = { 'content-type': 'application/json', host: `127.0.0.1:${PORT}`, origin: ORIGIN, 'x-nod-token': TOKEN };
    const send = (h: object) => app.request(`${ORIGIN}/api/orca/${route}`, { method: 'POST', headers, body: JSON.stringify(h) });
    const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

    const refused = await send(handoff);
    expect(refused.status).toBe(502);
    expect(await errorOf(refused)).toBe('Orca is refusing messages from Nod. Update Nod, then retry.');
    fail = false;
    expect((await send(handoff)).status).toBe(200);
    expect((await send({ ...handoff, prompt: 'Something else.' })).status).toBe(200);

    expect(sends.map((a) => value(a, '--from'))).toEqual(['nod', 'nod', 'nod']);
    const [first, retry, other] = sends.map((a) => value(a, '--retry-request'));
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(retry).toBe(first);
    expect(other).not.toBe(first);
    expect(bodies[1]).toBe(bodies[0]);
  });

  it('rejects a handoff with a bad bot name', async () => {
    const s = await setup();
    expect((await s.post('issue-handoff', { repo: 'acme-co/acme-api', number: 412, title: '', bot: '--help', prompt: 'x' })).status).toBe(400);
  });
});
