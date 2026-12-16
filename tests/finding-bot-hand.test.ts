// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_FINDING_THREADS, FIXTURE_REVIEWER } from '../server/fixture-findings';
import { dispatchAllOf, groupThreads } from '../shared/findings';
import type { BotsResponse } from '../shared/orca-bots';
import type { PrDetail } from '../shared/types';
import { setOrgSettings } from '../web/org-settings';
import { useFindings, type FindingControls } from '../web/useFindings';
import { TEST_SETTINGS } from './bot-settings';

const mocks = vi.hoisted(() => ({
  bots: { ok: true, bots: [] } as BotsResponse,
  handoff: vi.fn(),
  reply: vi.fn(),
}));
vi.mock('../web/api', () => ({
  api: {
    orcaBots: () => Promise.resolve(mocks.bots),
    orcaBotHandoff: (h: unknown) => mocks.handoff(h),
    replyToThread: (...a: unknown[]) => mocks.reply(...a),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REPO = 'acme-co/orders-api';
const [blocker, major] = dispatchAllOf(groupThreads(FIXTURE_FINDING_THREADS, FIXTURE_REVIEWER));
const detail = { summary: { id: 'pr-365', repo: REPO, number: 365 }, isOpen: true, headRef: 'feature/365', thread: FIXTURE_FINDING_THREADS } as unknown as PrDetail;
const LISTED: BotsResponse = {
  ok: true,
  bots: [
    { name: 'Fixer', agent: 'claude', paused: false, specialty: 'Code fixes.' },
    { name: 'Keeper', agent: 'codex', paused: false, specialty: 'Reviews.' },
  ],
};

describe('Hand to an Orca bot', () => {
  let root: Root | undefined;
  let host: HTMLElement | undefined;
  beforeEach(() => {
    mocks.bots = LISTED;
    mocks.handoff.mockReset().mockResolvedValue({ ok: true });
    mocks.reply.mockReset().mockResolvedValue({ ok: true });
    setOrgSettings({ ...TEST_SETTINGS, reviewer: FIXTURE_REVIEWER, orcaBot: 'Keeper' });
  });
  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
  });

  async function mount(withOrca = true) {
    const notify = vi.fn();
    let c: FindingControls | undefined;
    const sender = withOrca ? ({ send: () => true, offer: {}, sendAll: vi.fn(), pick: () => undefined } as never) : undefined;
    function Harness() {
      c = useFindings({ detail, limited: false, sender, notify, onDone: () => undefined });
      return null;
    }
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root?.render(createElement(Harness)));
    return { get: () => c!, notify };
  }

  it('starts on the default bot from Settings and lists the comment bot last', async () => {
    const h = await mount();
    expect(h.get().defaultTarget?.label).toBe('Keeper');
    expect(h.get().targets.map((t) => t.label)).toEqual(['Fixer', 'Keeper', 'Bot (PR comment)']);
  });

  it('sends one card to the bot picked on it, with the finding’s place, text and link', async () => {
    const h = await mount();
    act(() => h.get().pickTarget(blocker!.thread.id, 'orca::Fixer'));
    await act(async () => h.get().hand(blocker!));
    expect(mocks.reply).not.toHaveBeenCalled();
    expect(mocks.handoff).toHaveBeenCalledWith({
      repo: REPO,
      number: 365,
      bot: 'Fixer',
      findings: [{ path: blocker!.thread.path, line: 12, severity: 'blocker', text: blocker!.text, url: blocker!.thread.comments[0]!.url }],
    });
    expect(h.get().cell(blocker!.thread.id).hand).toMatchObject({ s: 'done', note: 'Fixer' });
    expect(h.notify).toHaveBeenCalledWith(true, expect.stringContaining('to Fixer'));
  });

  it('sends Hand all as one handoff carrying every ticked finding', async () => {
    const h = await mount();
    act(() => h.get().openBulk());
    expect(h.get().bulk?.target?.label).toBe('Keeper');
    await act(async () => h.get().confirmBulk());
    expect(mocks.handoff).toHaveBeenCalledTimes(1);
    expect(mocks.handoff.mock.calls[0]![0]).toMatchObject({ bot: 'Keeper', findings: [{ severity: 'blocker' }, { severity: 'major' }] });
    expect(h.get().cell(major!.thread.id).hand).toMatchObject({ s: 'done', note: 'Keeper' });
  });

  it('still posts the comment command when the comment bot is picked', async () => {
    const h = await mount();
    act(() => h.get().pickTarget(major!.thread.id, 'comment'));
    await act(async () => h.get().hand(major!));
    expect(mocks.handoff).not.toHaveBeenCalled();
    expect(mocks.reply).toHaveBeenCalledTimes(1);
  });

  it('writes Orca’s reason on the card when the send fails', async () => {
    mocks.handoff.mockRejectedValue(new Error('bot Keeper not found'));
    const h = await mount();
    await act(async () => h.get().hand(blocker!));
    expect(h.get().cell(blocker!.thread.id).hand).toMatchObject({ s: 'failed', message: 'Not handed to Keeper: bot Keeper not found' });
  });

  it('keeps the findings after a failed Hand all, and Retry on one card sends the same batch to the same bot', async () => {
    mocks.handoff.mockRejectedValueOnce(new Error('Not confirmed: Orca did not answer in time.'));
    const h = await mount();
    act(() => h.get().openBulk());
    act(() => h.get().pickBulkTarget('orca::Fixer'));
    await act(async () => h.get().confirmBulk());
    expect(h.get().cell(major!.thread.id).hand).toMatchObject({ s: 'failed', message: 'Not confirmed: Orca did not answer in time.' });
    await act(async () => h.get().hand(major!));
    expect(mocks.handoff).toHaveBeenCalledTimes(2);
    expect(mocks.handoff.mock.calls[1]).toEqual(mocks.handoff.mock.calls[0]);
    for (const f of [blocker!, major!]) expect(h.get().cell(f.thread.id).hand).toMatchObject({ s: 'done', note: 'Fixer' });
    expect(h.notify).toHaveBeenLastCalledWith(true, 'Handed 2 findings to Fixer');
  });

  it('warns as soon as the PR opens when Orca would refuse a handoff', async () => {
    mocks.bots = { ...LISTED, handoffProblem: 'Orca is refusing messages from Nod.' };
    const h = await mount();
    expect(h.notify).toHaveBeenCalledWith(false, 'Orca is refusing messages from Nod.');
    expect(h.get().botsError).toBe('Orca is refusing messages from Nod.');
    expect(h.get().defaultTarget?.label).toBe('Keeper');
  });

  it('shows the warning once while the problem lasts, and again if it comes back', async () => {
    const broken: BotsResponse = { ...LISTED, handoffProblem: 'Orca is refusing this one.' };
    const open = async (bots: BotsResponse) => {
      mocks.bots = bots;
      const h = await mount();
      act(() => root?.unmount());
      return h.notify.mock.calls.length;
    };
    expect(await open(broken)).toBe(1);
    expect(await open(broken)).toBe(0);
    expect(await open({ ok: false, message: 'Orca did not answer in time.' })).toBe(0);
    expect(await open(broken)).toBe(0);
    expect(await open(LISTED)).toBe(0);
    expect(await open(broken)).toBe(1);
  });

  it('says Orca is unreachable instead of doing nothing when no bot can be listed', async () => {
    mocks.bots = { ok: false, message: 'Orca is not reachable.' };
    setOrgSettings({ ...TEST_SETTINGS, bot: { ...TEST_SETTINGS.bot, enabled: false }, reviewer: FIXTURE_REVIEWER });
    const h = await mount();
    expect(h.get().botOn).toBe(true);
    expect(h.get().botsError).toBe('Orca is not reachable.');
    act(() => h.get().hand(blocker!));
    expect(h.get().cell(blocker!.thread.id).hand).toEqual({ s: 'failed', message: 'No bot to hand to: Orca is not reachable.' });
  });

  it('hides Hand to bot when Orca is absent and no comment bot is set', async () => {
    mocks.bots = { ok: false, message: 'Orca is not reachable.' };
    setOrgSettings({ ...TEST_SETTINGS, bot: { ...TEST_SETTINGS.bot, enabled: false }, reviewer: FIXTURE_REVIEWER });
    expect((await mount(false)).get().botOn).toBe(false);
  });
});
