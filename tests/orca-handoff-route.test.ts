import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Orca, execBinary, type OrcaExec } from '../server/orca';

const SENDER_REFUSAL = 'error: no_active_sender_terminal: Could not determine the calling terminal for this orchestration command.';
const NO_PROBE_BOT = 'error: runtime_error: There is no bot named nod-route-check on this computer.';
const REFUSING = 'Orca is refusing messages from Nod. Update Nod, then try again.';

/** Refuses as the real CLI does: first an unnamed sender, then an unknown bot. */
const CLI = `#!/bin/sh
printf '%s\\n' "$@" >> "$0.args"
env | grep '^ORCA_' >> "$0.env"
[ "$1" = "--help" ] && exit 0
case " $* " in *" --from "*) ;; *) echo '${SENDER_REFUSAL}' >&2; exit 1 ;; esac
case " $* " in *" bot:Fixer "*) echo '{"ok":true,"result":{"message":{"id":"msg_1"}}}'; exit 0 ;; esac
echo '${NO_PROBE_BOT}' >&2
exit 1
`;

describe('the send path with a real process', () => {
  let dir: string;
  let bin: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nod-route-'));
    bin = join(dir, 'orca-ide');
    await writeFile(bin, CLI);
    await chmod(bin, 0o755);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it('hands off with no Orca variables in the environment', async () => {
    for (const k of Object.keys(process.env)) if (k.startsWith('ORCA_')) vi.stubEnv(k, undefined);
    const orca = new Orca({ candidates: [bin], log: () => undefined });
    expect(await orca.sendToBot({ name: 'Fixer' }, 'S', 'text', '/f.md')).toEqual({ ok: true });
    expect(await readFile(`${bin}.args`, 'utf8')).toContain('--from\nnod\n');
  });

  it('never passes on the identity of the Orca terminal Nod was started from', async () => {
    vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_other');
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'someone-else');
    vi.stubEnv('ORCA_PANE_KEY', 'pane-other');
    await execBinary(bin, ['--help'], 5_000);
    expect(await readFile(`${bin}.env`, 'utf8')).toBe('');
  });

  it('checks the route without addressing a real bot', async () => {
    const orca = new Orca({ candidates: [bin], log: () => undefined });
    expect(await orca.handoffProblem()).toBeUndefined();
    expect(await readFile(`${bin}.args`, 'utf8')).toContain('bot:nod-route-check');
  });
});

describe('handoff failures', () => {
  const setup = (answer: () => Promise<string>) => {
    const calls: string[][] = [];
    const logs: string[] = [];
    let now = 0;
    const exec: OrcaExec = async (_bin, args) => {
      if (args[0] === '--help') return '';
      calls.push(args);
      return answer();
    };
    const orca = new Orca({ exec, candidates: ['orca-ide'], log: (l) => logs.push(l), now: () => now });
    const send = (text = 'body') => orca.sendToBot({ name: 'Fixer' }, 'S', text, '/f.md');
    const ids = () => calls.map((a) => a[a.indexOf('--retry-request') + 1]);
    const advance = (ms: number) => {
      now += ms;
    };
    return { orca, calls, logs, send, ids, advance };
  };
  const failing = (text: string) => setup(() => Promise.reject(new Error(text)));

  it('keeps the raw error in the log and shows a plain one', async () => {
    const s = failing(SENDER_REFUSAL);
    expect(await s.send()).toEqual({ ok: false, message: REFUSING });
    expect(s.logs.join()).toContain('no_active_sender_terminal');
  });

  it('names a bot that is gone or paused', async () => {
    expect(await failing('error: runtime_error: There is no bot named Fixer on this computer').send()).toEqual({
      ok: false,
      message: 'Orca has no bot named Fixer. Pick another bot.',
    });
    expect(await failing('error: runtime_error: Fixer is paused, so do the work yourself').send()).toEqual({
      ok: false,
      message: 'Fixer is paused. Unpause it in Orca, or pick another bot.',
    });
  });

  it('reuses the request id after a timeout, so Orca replays instead of sending twice', async () => {
    const s = setup(() => Promise.reject(Object.assign(new Error('Command failed: orca-ide'), { timedOut: true })));
    expect(await s.send()).toEqual({
      ok: false,
      message: 'Not confirmed: Orca did not answer in time. Retry is safe and will not send twice.',
    });
    await s.send();
    await s.send('other text');
    const [a, b, c] = s.ids();
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });

  it('reuses the id when only the response was lost, then treats a later handoff as new', async () => {
    const s = setup(async () => '{"ok":true}');
    await s.send();
    await s.send();
    s.advance(11 * 60_000);
    await s.send();
    const [a, b, c] = s.ids();
    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });

  it('says to check the bot when Orca cannot tell whether it arrived', async () => {
    const s = failing('error: operation_unknown: Mutation may have been accepted before restart.');
    expect(await s.send()).toEqual({
      ok: false,
      message: 'Not confirmed: Fixer may already have it. Check its chat in Orca before you retry.',
    });
  });

  it('refuses a bot on a paired computer before calling Orca', async () => {
    const s = setup(async () => '{}');
    expect(await s.orca.sendToBot({ name: 'Lint', clientId: 'c-1' }, 'S', 'body', '/f.md')).toEqual({
      ok: false,
      message: 'Nod can only hand off to bots on this computer. Pick another bot.',
    });
    expect(s.calls).toHaveLength(0);
  });
});

describe('the route check', () => {
  const setup = (error: () => Error) => {
    let sends = 0;
    let now = 0;
    const exec: OrcaExec = async (_bin, args) => {
      if (args[0] === '--help') return '';
      if (args[0] === 'bot') return '{"result":{"bots":[]}}';
      sends += 1;
      throw error();
    };
    const orca = new Orca({ exec, candidates: ['orca-ide'], log: () => undefined, now: () => now });
    const advance = (ms: number) => {
      now += ms;
    };
    return { orca, sends: () => sends, advance };
  };

  it('reports a refusal with the bot list, and looks again after a minute', async () => {
    const s = setup(() => new Error(SENDER_REFUSAL));
    expect(await s.orca.bots()).toEqual({ ok: true, bots: [], handoffProblem: REFUSING });
    await s.orca.bots();
    expect(s.sends()).toBe(1);
    s.advance(61_000);
    await s.orca.bots();
    expect(s.sends()).toBe(2);
  });

  it('keeps a good answer for ten minutes, so an Orca update is noticed soon after', async () => {
    const s = setup(() => new Error(NO_PROBE_BOT));
    expect(await s.orca.bots()).toEqual({ ok: true, bots: [] });
    s.advance(9 * 60_000);
    await s.orca.bots();
    expect(s.sends()).toBe(1);
    s.advance(2 * 60_000);
    await s.orca.bots();
    expect(s.sends()).toBe(2);
  });

  it('does not call a timeout a broken route', async () => {
    const s = setup(() => Object.assign(new Error('slow'), { timedOut: true }));
    expect(await s.orca.handoffProblem()).toBeUndefined();
  });
});
