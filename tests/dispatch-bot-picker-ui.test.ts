// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentsResponse } from '../shared/orca-agents';
import type { BotsResponse } from '../shared/orca-bots';
import type { HostStatus } from '../shared/orca-hosts';
import { DispatchDialog } from '../web/issues/IssueDialogs';
import { OrcaSessionsContext } from '../web/orca/OrcaContext';

const mocks = vi.hoisted(() => ({
  agents: vi.fn<(host: string) => Promise<AgentsResponse>>(),
  bots: vi.fn<() => Promise<BotsResponse>>(),
}));
vi.mock('../web/api', () => ({
  api: {
    orcaModels: () => new Promise(() => undefined),
    orcaAgents: (host: string) => mocks.agents(host),
    orcaBots: () => mocks.bots(),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOSTS: HostStatus[] = [
  { name: 'local', online: true, lastSeen: null },
  { name: 'laptop', online: true, lastSeen: null },
];
const BY_HOST: Record<string, AgentsResponse> = {
  local: { ok: true, host: 'local', agents: [{ id: 'claude', name: 'Claude', default: true }, { id: 'antigravity', name: 'Antigravity', default: false }] },
  laptop: { ok: true, host: 'laptop', agents: [{ id: 'codex', name: 'Codex', default: true }] },
};
const BOTS: BotsResponse = {
  ok: true,
  bots: [
    { name: 'Fixer', agent: 'claude', paused: false, specialty: 'Triage.' },
    { name: 'Scout', agent: 'claude', paused: true, specialty: 'Design review.' },
  ],
};

let root: Root | undefined;
let el: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  el?.remove();
});
beforeEach(() => {
  mocks.agents.mockReset().mockImplementation((host) => Promise.resolve(BY_HOST[host]!));
  mocks.bots.mockReset().mockResolvedValue(BOTS);
});

const issue = { repo: 'acme-co/acme-api', number: 42, title: 'Fix the export', url: 'https://github.com/acme-co/acme-api/issues/42' };

async function mount(opts: { host?: string; handoff?: boolean } = {}) {
  const onConfirm = vi.fn();
  const onHandoff = vi.fn();
  const value = {
    available: true,
    byPr: {},
    byIssue: {},
    hosts: HOSTS,
    hostPrefs: opts.host ? { defaultHost: opts.host } : {},
    setRepoHost: vi.fn(),
  };
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  const render = (state: { busy: boolean; error?: string }) =>
    act(async () =>
      root?.render(
        createElement(
          OrcaSessionsContext.Provider,
          { value },
          createElement(DispatchDialog, {
            issue,
            agents: ['claude', 'codex', 'gemini', 'opencode'],
            busy: state.busy,
            error: state.error,
            onConfirm,
            onCancel: vi.fn(),
            ...(opts.handoff === false ? {} : { onHandoff }),
          }),
        ),
      ),
    );
  await render({ busy: false });
  return { onConfirm, onHandoff, render };
}

const select = (): HTMLSelectElement => document.body.querySelector('#dp-agent') as HTMLSelectElement;
const optionTexts = (): string[] => [...select().options].map((o) => o.textContent ?? '');
const primary = (): HTMLButtonElement => document.body.querySelector('.btn-primary') as HTMLButtonElement;
const choose = (value: string): void =>
  act(() => {
    select().value = value;
    select().dispatchEvent(new Event('change', { bubbles: true }));
  });

describe('Dispatch with Orca: agents from the host', () => {
  it("offers the agents Orca detects on the chosen host, not the Settings list", async () => {
    await mount();
    expect(mocks.agents).toHaveBeenCalledWith('local');
    expect(optionTexts().slice(0, 2)).toEqual(['Claude', 'Antigravity']);
    expect(optionTexts()).not.toContain('gemini');
  });

  it('reads the list for another host and moves to its default agent', async () => {
    const { onConfirm } = await mount({ host: 'laptop' });
    expect(mocks.agents).toHaveBeenCalledWith('laptop');
    expect(select().value).toBe('codex');
    act(() => primary().click());
    expect(onConfirm.mock.calls[0]?.[0]).toMatchObject({ agent: 'codex', host: 'laptop' });
  });

  it('falls back to the Settings list with a note when Orca cannot list agents', async () => {
    mocks.agents.mockResolvedValue({ ok: false, host: 'local', message: 'Orca is not reachable.' });
    await mount();
    expect(optionTexts()).toContain('gemini');
    expect(document.body.textContent).toContain('Could not read agents from Orca on local: Orca is not reachable. Showing the list from Settings.');
  });
});

describe('Dispatch with Orca: hand to a bot', () => {
  beforeEach(() => window.localStorage.clear());

  const modeButton = (label: string): HTMLButtonElement =>
    [...document.body.querySelectorAll<HTMLButtonElement>('.dp-mode button')].find((b) => b.textContent === label)!;
  const botSelect = (): HTMLSelectElement | null => document.body.querySelector('#dp-bot');
  const textarea = (): HTMLTextAreaElement => document.body.querySelector('#dp-prompt') as HTMLTextAreaElement;

  it('keeps bots out of the Agent list and offers them behind New worker | Orca bot', async () => {
    await mount();
    expect(optionTexts()).toEqual(['Claude', 'Antigravity']);
    expect(modeButton('New worker').getAttribute('aria-pressed')).toBe('true');
    expect(botSelect()).toBeNull();
  });

  it('shows a Bot select with paused bots disabled, and hides the worker fields', async () => {
    await mount();
    act(() => modeButton('Orca bot').click());
    expect([...botSelect()!.options].map((o) => [o.textContent, o.disabled])).toEqual([
      ['Fixer', false],
      ['Scout (paused)', true],
    ]);
    for (const id of ['#dp-agent', '#dp-name', '#dp-base']) expect(document.body.querySelector(id)).toBeNull();
    expect(document.body.textContent).not.toContain('Effort');
    expect(primary().textContent).toContain('Hand to Fixer');
  });

  it('swaps to the bot prompt, which names no worktree, and hands it to the bot', async () => {
    const { onConfirm, onHandoff } = await mount();
    expect(textarea().value).toContain("this worktree's branch");
    act(() => modeButton('Orca bot').click());
    expect(textarea().value).not.toContain('worktree');
    expect(textarea().value).toContain('Decide where the work belongs');
    act(() => primary().click());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onHandoff).toHaveBeenCalledWith({ bot: 'Fixer', prompt: expect.stringContaining(issue.url) as string });
  });

  const type = (text: string): void =>
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(textarea(), text);
      textarea().dispatchEvent(new Event('input', { bubbles: true }));
    });

  it('keeps the typed prompt and the bot after a refusal, and sends the same thing on retry', async () => {
    const { onHandoff, render } = await mount();
    act(() => modeButton('Orca bot').click());
    type('My own words');
    act(() => primary().click());
    await render({ busy: true });
    expect(primary().disabled).toBe(true);
    await render({ busy: false, error: 'Orca is refusing messages from Nod. Update Nod, then retry.' });
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('Orca is refusing messages from Nod. Update Nod, then retry.');
    expect(textarea().value).toBe('My own words');
    act(() => primary().click());
    expect(onHandoff.mock.calls).toEqual([[{ bot: 'Fixer', prompt: 'My own words' }], [{ bot: 'Fixer', prompt: 'My own words' }]]);
  });

  it('says a known refusal once: as a note before a send, as the error after it', async () => {
    const refused = 'Orca is refusing messages from Nod. Update Nod, then retry.';
    mocks.bots.mockResolvedValue({ ...BOTS, handoffProblem: refused });
    const { render } = await mount();
    act(() => modeButton('Orca bot').click());
    const times = (): number => (document.body.textContent ?? '').split(refused).length - 1;
    expect(times()).toBe(1);
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
    await render({ busy: false, error: refused });
    expect(times()).toBe(1);
    expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(refused);
  });

  it('says what the bot decides and that the issue stays as it is', async () => {
    await mount();
    act(() => modeButton('Orca bot').click());
    expect(document.body.textContent).toContain(
      'Fixer gets this prompt in its Chat. It picks the worktree, agent and model. Nod leaves the issue status and assignees as they are.',
    );
  });

  it('disables Orca bot with a note when no bot on this computer can take it', async () => {
    const lint = { name: 'Lint', agent: 'claude', paused: false, specialty: '', client: { id: 'c-1', name: 'workstation' } };
    mocks.bots.mockResolvedValue({ ok: true, bots: [lint] });
    await mount();
    expect(modeButton('Orca bot').disabled).toBe(true);
    expect(document.body.textContent).toContain('Orca has no bots on this computer.');
  });

  it('keeps an edited prompt when the mode changes', async () => {
    await mount();
    type('My own words');
    act(() => modeButton('Orca bot').click());
    expect(textarea().value).toBe('My own words');
    act(() => modeButton('New worker').click());
    expect(textarea().value).toBe('My own words');
  });

  it('remembers the last mode for the next dialog', async () => {
    await mount();
    act(() => modeButton('Orca bot').click());
    act(() => root?.unmount());
    el?.remove();
    await mount();
    expect(botSelect()).not.toBeNull();
    expect(modeButton('Orca bot').getAttribute('aria-pressed')).toBe('true');
  });

  it('goes back to the raw agent path on New worker', async () => {
    const { onConfirm, onHandoff } = await mount();
    act(() => modeButton('Orca bot').click());
    act(() => modeButton('New worker').click());
    choose('claude');
    act(() => primary().click());
    expect(onHandoff).not.toHaveBeenCalled();
    expect(onConfirm.mock.calls[0]?.[0]).toMatchObject({ agent: 'claude' });
  });

  it('disables Orca bot with a note when Orca cannot list its bots', async () => {
    mocks.bots.mockResolvedValue({ ok: false, message: 'Orca is not reachable. Start Orca, or check that orca-ide is installed.' });
    await mount();
    expect(modeButton('Orca bot').disabled).toBe(true);
    expect(document.body.textContent).toContain('Bots unavailable: Orca is not reachable.');
    expect(optionTexts()).toEqual(['Claude', 'Antigravity']);
  });

  it('shows no switch where the caller takes no handoff', async () => {
    await mount({ handoff: false });
    expect(mocks.bots).not.toHaveBeenCalled();
    expect(document.body.querySelector('.dp-mode')).toBeNull();
  });
});
