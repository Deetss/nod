// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrDetail } from '../shared/types';
import { useOrca, type OrcaController } from '../web/orca/useOrca';

const handoff = vi.hoisted(() => vi.fn<(h: object) => Promise<{ ok: true }>>());
vi.mock('../web/api', () => ({
  api: {
    orcaSessions: vi.fn(() => new Promise(() => undefined)),
    orcaModels: vi.fn(() => new Promise(() => undefined)),
    orcaAgents: vi.fn(() => new Promise(() => undefined)),
    orcaBots: vi.fn(() => Promise.resolve({ ok: true, bots: [{ name: 'Fixer', agent: 'claude', paused: false, specialty: '' }] })),
    orcaPrHandoff: handoff,
    orcaDispatch: vi.fn(() => Promise.resolve({ ok: true, worktree: 'pr-7-finding' })),
  },
}));

vi.mock('../web/useRemote', () => ({
  useRemote: () => ({
    data: { available: true, at: 1, byPr: {}, byIssue: {}, prefs: { enabled: true, repos: {} } },
    reload: () => undefined,
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

const detail = { summary: { id: 'pr-1', repo: 'acme/app', number: 7, title: 'Add totals' }, headRef: 'feat/x' } as unknown as PrDetail;

function mount(): { ctl: () => OrcaController; el: HTMLElement } {
  let ctl: OrcaController | undefined;
  function Harness() {
    ctl = useOrca({
      detail,
      orca: undefined,
      active: true,
      rev: undefined,
      repoNames: [],
      toast: () => undefined,
      onDetails: () => undefined,
    });
    return createElement('div', null, ctl.overlays);
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(createElement(Harness)));
  // Primer renders dialogs in a portal on document.body, outside the host.
  return { ctl: () => ctl as OrcaController, el: document.body };
}

describe('finding dispatch with no linked session', () => {
  it('opens the new-worktree dialog prefilled with the finding', () => {
    const { ctl, el } = mount();
    let started = false;
    act(() => {
      started = ctl().findingSender?.send('Fix the coverage summary', 'pr-1|t1') ?? false;
    });

    expect(started).toBe(true);
    expect(el.querySelector('textarea')?.value).toBe('Fix the coverage summary');
    expect((el.querySelector('input[value="pr-7-finding"]') as HTMLInputElement | null)?.value).toBe('pr-7-finding');
  });

  it('hands the finding to a bot with the PR, link and head branch', async () => {
    window.localStorage.clear();
    handoff.mockResolvedValue({ ok: true });
    const { ctl, el } = mount();
    await act(async () => {
      ctl().findingSender?.send('Fix the coverage summary', 'pr-1|t1');
    });
    act(() => [...el.querySelectorAll<HTMLButtonElement>('.dp-mode button')].find((b) => b.textContent === 'Orca bot')?.click());
    const prompt = el.querySelector('textarea')?.value ?? '';
    expect(prompt).toContain('Fix the coverage summary');
    expect(prompt).toContain('PR: acme/app#7, https://github.com/acme/app/pull/7');
    expect(prompt).toContain('Head branch: "feat/x"');
    await act(async () => el.querySelector<HTMLButtonElement>('.dispatch-dialog .btn-primary')?.click());
    expect(handoff).toHaveBeenCalledWith({ repo: 'acme/app', number: 7, title: 'Add totals', bot: 'Fixer', prompt });
    expect(el.querySelector('.dispatch-dialog')).toBeNull();
  });
});
