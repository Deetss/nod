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
    { name: 'Moose', agent: 'claude', paused: false, specialty: 'Triage.' },
    { name: 'Maggie', agent: 'claude', paused: true, specialty: 'Design review.' },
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
  await act(async () =>
    root?.render(
      createElement(
        OrcaSessionsContext.Provider,
        { value },
        createElement(DispatchDialog, {
          issue,
          agents: ['claude', 'codex', 'gemini', 'opencode'],
          busy: false,
          error: undefined,
          onConfirm,
          onCancel: vi.fn(),
          ...(opts.handoff === false ? {} : { onHandoff }),
        }),
      ),
    ),
  );
  return { onConfirm, onHandoff };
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
      ['Moose', false],
      ['Maggie (paused)', true],
    ]);
    for (const id of ['#dp-agent', '#dp-name', '#dp-base']) expect(document.body.querySelector(id)).toBeNull();
    expect(document.body.textContent).not.toContain('Effort');
    expect(primary().textContent).toContain('Hand to Moose');
  });

  it('swaps to the bot prompt, which names no worktree, and hands it to the bot', async () => {
    const { onConfirm, onHandoff } = await mount();
    expect(textarea().value).toContain("this worktree's branch");
    act(() => modeButton('Orca bot').click());
    expect(textarea().value).not.toContain('worktree');
    expect(textarea().value).toContain('Decide where the work belongs');
    act(() => primary().click());
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onHandoff).toHaveBeenCalledWith({ bot: 'Moose', prompt: expect.stringContaining(issue.url) as string });
  });

  it('keeps an edited prompt when the mode changes', async () => {
    await mount();
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(textarea(), 'My own words');
      textarea().dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => modeButton('Orca bot').click());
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
