import { describe, expect, it } from 'vitest';
import { mostRoom, parseClauthStatus, startProfile, usageAge } from '../shared/clauth';
import { applyPrefsPatch, DEFAULT_ORCA_PREFS, launchKey, parseOrcaPrefs, prefsPatchBody, withLaunched } from '../shared/orca-prefs';
import { ClauthReader } from '../server/clauth';
import { dispatchProfile, rememberProfile } from '../server/clauth-dispatch';
import { clauthCommand, clauthTerminalArgs, dispatchArgs, dispatchBody } from '../server/orca-dispatch';
import { OrcaPrefsStore } from '../server/orca-prefs';
import { withProfiles } from '../server/orca-routes';
import type { SessionCandidate, WorktreeCandidate } from '../shared/orca-sessions';

const NOW = Date.parse('2026-12-17T12:00:00Z');

const status = {
  schema: 2,
  active_profile: 'work',
  profiles: [
    {
      name: 'work',
      active: true,
      auth_status: 'ok',
      tier: 'Team',
      email: 'someone@example.com',
      fetched_at: '2026-12-17T11:57:00Z',
      windows: [
        { label: '5h', utilization_pct: 7.4, resets_at: '2026-12-17T14:20:00Z' },
        { label: '7d', utilization_pct: 54, resets_at: null },
        { label: '7d fable', utilization_pct: 80 },
      ],
    },
    { name: 'side', active: false, auth_status: 'ok', tier: 'Max', fetched_at: '2026-12-17T11:57:00Z', windows: [{ label: '5h', utilization_pct: 12 }, { label: '7d', utilization_pct: 20 }] },
    { name: 'spare', active: false, auth_status: 'expired', tier: 'Pro', windows: [] },
    { name: '-rm -rf', active: false, auth_status: 'ok', windows: [] },
  ],
};

const reader = (out: string | Error, candidates = ['/bin/sh']) =>
  new ClauthReader({
    candidates,
    now: () => NOW,
    exec: async () => {
      if (out instanceof Error) throw out;
      return out;
    },
  });

describe('clauth profile listing', () => {
  it('keeps names, plan, sign-in state and the 5h and 7d windows, and nothing else', () => {
    const profiles = parseClauthStatus(status);
    expect(profiles.map((p) => p.name)).toEqual(['work', 'side', 'spare']);
    expect(profiles[0]).toEqual({
      name: 'work',
      plan: 'Team',
      isDefault: true,
      signedIn: true,
      fiveHour: 7,
      sevenDay: 54,
      fiveHourResets: '2026-12-17T14:20:00Z',
      fetchedAt: Date.parse('2026-12-17T11:57:00Z'),
    });
    expect(JSON.stringify(profiles)).not.toContain('example.com');
    expect(profiles[2]?.signedIn).toBe(false);
  });

  it('reads the profiles on the hub through clauth status --json', async () => {
    const res = await reader(JSON.stringify(status)).profiles('local');
    expect(res.available).toBe(true);
    expect(res.profiles).toHaveLength(3);
  });

  it('marks the profile with the most headroom, and none when usage is unknown', () => {
    const profiles = parseClauthStatus(status);
    expect(mostRoom(profiles)).toBe('side');
    expect(usageAge(profiles, NOW)).toBe('fresh');
    expect(usageAge(profiles, NOW + 40 * 60_000)).toBe('stale');
    expect(usageAge(profiles, NOW + 2 * 3_600_000)).toBe('unknown');
  });

  it('starts on the saved pick, else the clauth default, and says when the saved pick is signed out', () => {
    const profiles = parseClauthStatus(status);
    expect(startProfile(profiles, 'side')).toEqual({ name: 'side' });
    expect(startProfile(profiles, undefined)).toEqual({ name: 'work' });
    expect(startProfile(profiles, 'spare')).toEqual({ name: 'work', savedOut: 'spare' });
  });
});

describe('no clauth on the host', () => {
  it('answers unavailable when clauth is not installed, so the picker hides', async () => {
    const res = await reader('{}', ['/nonexistent/clauth']).profiles('local');
    expect(res).toEqual({ host: 'local', available: false, profiles: [] });
  });

  it('answers unavailable for a remote host, which Nod has no shell on', async () => {
    const res = await reader(JSON.stringify(status)).profiles('laptop');
    expect(res.available).toBe(false);
  });

  it('reports a failed read as an error, separate from no clauth', async () => {
    const res = await reader(new Error('boom')).profiles('local');
    expect(res).toMatchObject({ available: true, profiles: [], error: 'Could not read clauth' });
  });

  it('launches as today when the request names no profile and the repo has no saved pick', async () => {
    const r = reader('{}', ['/nonexistent/clauth']);
    expect(await dispatchProfile(r, DEFAULT_ORCA_PREFS, { repo: 'acme-co/api' }, 'local')).toEqual({ ok: true });
    expect(await dispatchProfile(r, DEFAULT_ORCA_PREFS, { repo: 'acme-co/api', profile: null }, 'local')).toEqual({ ok: true });
    const res = await dispatchProfile(r, DEFAULT_ORCA_PREFS, { repo: 'acme-co/api', profile: 'work' }, 'local');
    expect(res.ok).toBe(false);
  });

  it('keeps the worktree create arguments unchanged without a profile', () => {
    const body = dispatchBody.parse({ repo: 'acme-co/api', number: 4, agent: 'claude', name: 'issue-4', prompt: 'Fix it' });
    expect(dispatchArgs('r1', body)).toContain('--agent');
  });
});

describe('profile launch', () => {
  it('creates the worktree without an agent and starts clauth in a terminal reading the prompt from a file', () => {
    const body = dispatchBody.parse({ repo: 'acme-co/api', number: 4, agent: 'claude', name: 'issue-4', prompt: 'Fix it', profile: 'work' });
    const args = dispatchArgs('r1', body);
    expect(args).not.toContain('--agent');
    expect(args).not.toContain('--prompt');
    const cmd = clauthCommand('work', '/home/u/.local/state/nod/dispatch/brief-1.md', 'claude-opus-5-5');
    expect(cmd).toBe(`clauth start work --model 'claude-opus-5-5' "$(cat '/home/u/.local/state/nod/dispatch/brief-1.md')"`);
    expect(clauthTerminalArgs('wt-1', 'work', cmd)).toEqual(['terminal', 'create', '--worktree', 'id:wt-1', '--title', 'clauth work', '--command', cmd, '--json']);
  });

  it('refuses names and paths that could break out of the shell line', () => {
    expect(() => clauthCommand('work;rm', '/tmp/a')).toThrow();
    expect(() => clauthCommand('work', "/tmp/a'b")).toThrow();
    expect(dispatchBody.safeParse({ repo: 'acme-co/api', number: 4, agent: 'claude', name: 'issue-4', prompt: 'x', profile: '$(id)' }).success).toBe(false);
  });
});

describe('stored profile preference', () => {
  it('saves a pick per repo and clears it', () => {
    const set = applyPrefsPatch(DEFAULT_ORCA_PREFS, prefsPatchBody.parse({ repo: 'acme-co/api', profile: 'side' }));
    expect(set.profiles).toEqual({ 'acme-co/api': 'side' });
    expect(applyPrefsPatch(set, prefsPatchBody.parse({ repo: 'acme-co/api', profile: null })).profiles).toEqual({});
  });

  it('reads a file saved before profiles existed', () => {
    expect(parseOrcaPrefs({ enabled: true }).profiles).toEqual({});
  });

  it('uses the saved pick for a dispatch that names none, while it is signed in', async () => {
    const prefs = { ...DEFAULT_ORCA_PREFS, profiles: { 'acme-co/api': 'side' } };
    const r = reader(JSON.stringify(status));
    expect(await dispatchProfile(r, prefs, { repo: 'Acme-Co/API' }, 'local')).toEqual({ ok: true, name: 'side' });
    const out = { ...DEFAULT_ORCA_PREFS, profiles: { 'acme-co/api': 'spare' } };
    expect(await dispatchProfile(r, out, { repo: 'acme-co/api' }, 'local')).toEqual({ ok: true });
  });

  it('remembers the pick and the worktree it launched, and clears the pick on a null dispatch', () => {
    const store = OrcaPrefsStore.memory();
    rememberProfile(store, { repo: 'acme-co/api', profile: 'side' }, 'side', 'local', 'wt-1');
    expect(store.get().profiles['acme-co/api']).toBe('side');
    expect(store.get().launched[launchKey('local', 'wt-1')]).toBe('side');
    rememberProfile(store, { repo: 'acme-co/api', profile: null }, undefined, 'local', 'wt-2');
    expect(store.get().profiles['acme-co/api']).toBeUndefined();
  });

  it('caps the launched record', () => {
    let prefs = DEFAULT_ORCA_PREFS;
    for (let i = 0; i < 510; i++) prefs = withLaunched(prefs, 'local', `wt-${i}`, 'work');
    expect(Object.keys(prefs.launched)).toHaveLength(500);
    expect(prefs.launched[launchKey('local', 'wt-0')]).toBeUndefined();
  });
});

describe('sessions under a profile', () => {
  const wt: WorktreeCandidate = { host: 'local', worktreeId: 'wt-1', name: 'issue-4', repo: 'api', branch: 'issue-4', linkedPrs: [], linkedIssues: [{ number: 4 }], live: true };
  const agent: SessionCandidate = { id: 'wt-1|pane', host: 'local', worktreeId: 'wt-1', name: 'issue-4', state: 'working', repo: 'api', branch: 'issue-4', linkedPrs: [], linkedIssues: [{ number: 4 }], live: true };

  it('tags an agent session with its profile', () => {
    expect(withProfiles([agent], [wt], { 'local|wt-1': 'work' })[0]).toMatchObject({ profile: 'work', state: 'working' });
  });

  it('shows a profile launch Orca does not list as an agent as in terminal', () => {
    const [s] = withProfiles([], [wt], { 'local|wt-1': 'work' });
    expect(s).toMatchObject({ state: 'terminal', profile: 'work', worktreeId: 'wt-1' });
  });

  it('leaves sessions alone without a launch record', () => {
    expect(withProfiles([agent], [wt], {})).toEqual([agent]);
  });
});
