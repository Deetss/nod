import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultTarget, handoffSubject, handoffText, parseBotList, targetOptions, type BotHandoff, type OrcaBot } from '../shared/orca-bots';
import { createApp } from '../server/app';
import { FixtureProvider } from '../server/fixture-provider';
import { Orca, botSendArgs, type OrcaExec } from '../server/orca';

const PORT = 4477;
const TOKEN = 'test-token';
const ORIGIN = `http://127.0.0.1:${PORT}`;

const LIST = JSON.stringify({
  ok: true,
  result: {
    bots: [
      { name: 'Fixer', agent: 'claude', paused: false, specialty: 'Routes code fixes.' },
      { name: 'Scout', agent: 'claude', paused: true, specialty: 'Researches.' },
      { name: 'bad name!', agent: 'claude', paused: false, specialty: '' },
    ],
    unreachable: [],
    clients: [
      { name: 'workstation', onClient: 'c-1', bots: [{ name: 'Lint', agent: 'codex', paused: false, specialty: 'Lints.' }] },
      { name: 'empty', onClient: 'c-2', bots: [] },
    ],
  },
});

const fixer: OrcaBot = { name: 'Fixer', agent: 'claude', paused: false, specialty: '' };
const scout: OrcaBot = { name: 'Scout', agent: 'claude', paused: true, specialty: '' };
const lint: OrcaBot = { name: 'Lint', agent: 'codex', paused: false, specialty: '', client: { id: 'c-1', name: 'workstation' } };

const HANDOFF: BotHandoff = {
  repo: 'acme-co/orders-api',
  number: 365,
  bot: 'Fixer',
  findings: [
    { path: 'db/migrate/add.rb', line: 12, severity: 'blocker', text: 'Delete the old migration.', url: 'https://github.com/acme-co/orders-api/pull/365#r1' },
    { path: 'README.md', severity: 'major', text: 'Line one.\nLine two.' },
  ],
};

describe('bot discovery', () => {
  it('reads this computer’s bots then each paired computer’s, dropping invalid names', () => {
    expect(parseBotList(LIST)).toEqual([
      { name: 'Fixer', agent: 'claude', paused: false, specialty: 'Routes code fixes.' },
      { name: 'Scout', agent: 'claude', paused: true, specialty: 'Researches.' },
      { name: 'Lint', agent: 'codex', paused: false, specialty: 'Lints.', client: { id: 'c-1', name: 'workstation' } },
    ]);
  });

  it('throws on output that is not a bot list', () => {
    expect(() => parseBotList('not json')).toThrow();
    expect(() => parseBotList('{"ok":true}')).toThrow('Orca returned no bot list');
  });

  it('starts on the named bot, case-insensitive, when Orca lists it', () => {
    expect(defaultTarget([fixer, scout], 'scout', true)).toEqual({ kind: 'orca', name: 'Scout' });
  });

  it('falls back to the first unpaused local bot, then the comment bot, then none', () => {
    expect(defaultTarget([scout, lint, fixer], 'Gone', true)).toEqual({ kind: 'orca', name: 'Fixer' });
    expect(defaultTarget([scout, lint], '', true)).toEqual({ kind: 'comment' });
    expect(defaultTarget([], '', false)).toBeUndefined();
  });

  it('offers every Orca bot, then the comment bot when it is on', () => {
    const opts = targetOptions({ ok: true, bots: [fixer, lint] }, 'Helper', true, '/helper');
    expect(opts.map((o) => o.label)).toEqual(['Fixer', 'Lint on workstation', 'Helper (PR comment)']);
    expect(opts[1]?.target).toEqual({ kind: 'orca', name: 'Lint', clientId: 'c-1' });
    expect(targetOptions({ ok: false, message: 'down' }, 'Helper', false, '/helper')).toEqual([]);
  });
});

describe('Orca.bots', () => {
  const orcaWith = (exec: OrcaExec) => new Orca({ exec, candidates: ['orca-ide'], log: () => undefined });

  it('runs `orca-ide bot list --json` and parses it', async () => {
    const calls: string[][] = [];
    const orca = orcaWith(async (bin, args) => {
      calls.push([bin, ...args]);
      return args[0] === '--help' ? '' : LIST;
    });
    const res = await orca.bots();
    expect(res.ok && res.bots.map((b) => b.name)).toEqual(['Fixer', 'Scout', 'Lint']);
    expect(calls.at(-1)).toEqual(['orca-ide', 'bot', 'list', '--json']);
  });

  it('says Orca is not reachable when the CLI is missing, instead of an empty list', async () => {
    const res = await orcaWith(() => Promise.reject(new Error('ENOENT'))).bots();
    expect(res).toEqual({ ok: false, message: 'Orca is not reachable. Start Orca, or check that orca-ide is installed.' });
  });

  it('passes on the CLI’s own error', async () => {
    const orca = orcaWith(async (_bin, args) => {
      if (args[0] === '--help') return '';
      throw new Error(JSON.stringify({ error: { message: 'runtime not connected' } }));
    });
    expect(await orca.bots()).toEqual({ ok: false, message: 'runtime not connected' });
  });
});

describe('handoff message', () => {
  it('names the bot, the type and the body file, and a paired computer when there is one', () => {
    expect(botSendArgs({ name: 'Fixer' }, 'S', '/f.md')).toEqual(['orchestration', 'send', '--to', 'bot:Fixer', '--type', 'handoff', '--subject', 'S', '--body-file', '/f.md', '--json']);
    expect(botSendArgs({ name: 'Lint', clientId: 'c-1' }, 'S', '/f.md').slice(2, 6)).toEqual(['--to', 'bot:Lint', '--on-client', 'c-1']);
  });

  it('carries the repo, PR, each file:line, text and thread link', () => {
    expect(handoffSubject(HANDOFF)).toBe('Fix 2 review findings on acme-co/orders-api#365');
    const text = handoffText(HANDOFF);
    expect(text).toContain('PR: https://github.com/acme-co/orders-api/pull/365');
    expect(text).toContain('1. [Blocker] db/migrate/add.rb:12\n   Delete the old migration.\n   Thread: https://github.com/acme-co/orders-api/pull/365#r1');
    expect(text).toContain('2. [Major] README.md\n   Line one.\n   Line two.');
  });
});

describe('bot routes', () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function setup() {
    dir = await mkdtemp(join(tmpdir(), 'nod-bots-'));
    const orca = new Orca({ fixtures: true, log: () => undefined });
    const app = createApp({ provider: new FixtureProvider(), port: PORT, token: TOKEN, orca, dispatchDir: dir });
    const headers = { 'content-type': 'application/json', host: `127.0.0.1:${PORT}`, origin: ORIGIN, 'x-nod-token': TOKEN };
    const handoff = (body: object) => app.request(`${ORIGIN}/api/orca/bot-handoff`, { method: 'POST', headers, body: JSON.stringify(body) });
    const bots = () => app.request(`${ORIGIN}/api/orca/bots`, { headers: { host: `127.0.0.1:${PORT}` } });
    return { orca, handoff, bots };
  }

  it('lists the bots live from Orca', async () => {
    const s = await setup();
    const body = (await (await s.bots()).json()) as { ok: boolean; bots: OrcaBot[] };
    expect(body.ok).toBe(true);
    expect(body.bots.map((b) => b.name)).toEqual(['Fixer', 'Keeper', 'Scout', 'Lint']);
  });

  it('sends one handoff with the findings written to a body file', async () => {
    const s = await setup();
    const res = await s.handoff({ ...HANDOFF, clientId: 'client-fixture-1', bot: 'Lint' });
    expect(res.status).toBe(200);
    const sent = s.orca.fake!.botSends[0]!;
    expect(sent.to).toBe('bot:Lint');
    expect(sent.subject).toBe('Fix 2 review findings on acme-co/orders-api#365');
    expect(sent.args).toContain('--on-client');
    expect(sent.bodyFile.startsWith(dir!)).toBe(true);
    expect(await readFile(sent.bodyFile, 'utf8')).toContain('db/migrate/add.rb:12');
  });

  it('refuses a bad bot name or an empty finding list', async () => {
    const s = await setup();
    expect((await s.handoff({ ...HANDOFF, bot: '--to=x' })).status).toBe(400);
    expect((await s.handoff({ ...HANDOFF, findings: [] })).status).toBe(400);
    expect(s.orca.fake!.botSends).toHaveLength(0);
  });
});
