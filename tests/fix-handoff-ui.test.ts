// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PromptHandoff } from '../shared/orca-agents';
import type { CheckItem, PrDetail } from '../shared/types';
import { FixDialogs } from '../web/FixDialogs';
import { ALL_FAILING, useFixChecks } from '../web/useFixChecks';

const mocks = vi.hoisted(() => ({ handoff: vi.fn<(h: PromptHandoff) => Promise<{ ok: true }>>() }));
vi.mock('../web/api', () => ({
  api: {
    orcaModels: () => new Promise(() => undefined),
    orcaAgents: () => new Promise(() => undefined),
    orcaBots: () =>
      Promise.resolve({
        ok: true,
        bots: [
          { name: 'Fixer', agent: 'claude', paused: false, specialty: '' },
          { name: 'Lint', agent: 'claude', paused: false, specialty: '', client: { id: 'c-1', name: 'workstation' } },
        ],
      }),
    orcaPrHandoff: mocks.handoff,
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const REFUSED = 'Orca is refusing messages from Nod. Update Nod, then retry.';
const check = (name: string): CheckItem => ({ name, status: 'fail', duration: '1m', url: 'https://github.com/acme-co/acme-web/actions/runs/1/job/2' });
const detailOf = (checks: CheckItem[]): PrDetail =>
  ({
    summary: { id: 'PR_42', repo: 'acme-co/acme-web', number: 42, title: 'Bump a package' },
    headRef: 'deps/bump',
    checks,
  }) as unknown as PrDetail;

let root: Root | undefined;
let el: HTMLElement | undefined;
beforeEach(() => {
  window.localStorage.clear();
  mocks.handoff.mockReset();
});
afterEach(() => {
  act(() => root?.unmount());
  el?.remove();
});

const query = <T extends Element>(css: string): T | null => document.body.querySelector<T>(css);
const prompt = (): string => query<HTMLTextAreaElement>('#dp-prompt')?.value ?? '';
const press = (): Promise<void> => act(async () => query<HTMLButtonElement>('.dispatch-dialog .btn-primary')?.click());

/** Opens Fix failing, Dispatch with Orca, Orca bot. `sync` is a later read of the same PR. */
async function openBotMode() {
  const notify = vi.fn();
  let latest: ReturnType<typeof useFixChecks> | undefined;
  function App({ detail }: { detail: PrDetail }) {
    latest = useFixChecks({ detail, limited: false, orca: { available: true, agents: ['claude'] }, notify, onDone: () => undefined });
    return createElement(FixDialogs, { fix: latest.dialogs });
  }
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  const sync = (checks: CheckItem[]) => act(async () => root?.render(createElement(App, { detail: detailOf(checks) })));
  await sync([check('specs')]);
  act(() => latest?.controls?.openMenu(ALL_FAILING));
  await act(async () => latest?.controls?.pick('dispatch'));
  act(() => [...document.body.querySelectorAll<HTMLButtonElement>('.dp-mode button')].find((b) => b.textContent === 'Orca bot')?.click());
  return { notify, sync, status: () => latest?.controls?.status };
}

describe('Fix failing handed to an Orca bot', () => {
  it('lists bots on this computer and sends the PR prompt', async () => {
    mocks.handoff.mockResolvedValue({ ok: true });
    const s = await openBotMode();
    expect([...query<HTMLSelectElement>('#dp-bot')!.options].map((o) => o.textContent)).toEqual(['Fixer']);
    const text = prompt();
    expect(text).toContain('- "specs": https://github.com/acme-co/acme-web/actions/runs/1/job/2');
    expect(text).toContain('Head branch: "deps/bump"');
    expect(text).not.toContain('worktree');
    await press();
    expect(mocks.handoff).toHaveBeenCalledWith({ repo: 'acme-co/acme-web', number: 42, title: 'Bump a package', bot: 'Fixer', prompt: text });
    expect(s.notify).toHaveBeenCalledWith(true, expect.stringMatching(/^Handed .*#42 to Fixer$/));
    expect(s.status()).toEqual({ ok: true, text: 'Handed to Fixer' });
    expect(query('.dispatch-dialog')).toBeNull();
  });

  it('keeps the dialog and prompt when Orca refuses, and retries with the same text after a sync', async () => {
    mocks.handoff.mockRejectedValueOnce(new Error(REFUSED)).mockResolvedValueOnce({ ok: true });
    const s = await openBotMode();
    const text = prompt();
    await press();
    expect(query('[role="alert"]')?.textContent).toBe(REFUSED);
    await s.sync([check('specs'), check('lint')]);
    expect(prompt()).toBe(text);
    await press();
    const [first, second] = mocks.handoff.mock.calls;
    expect(second).toEqual(first);
  });

  it('shows a failure on the PR only after the dialog closes, naming the Fix failing button', async () => {
    mocks.handoff.mockRejectedValueOnce(new Error(REFUSED));
    const s = await openBotMode();
    await press();
    expect(s.status()).toBeUndefined();
    act(() => [...document.body.querySelectorAll<HTMLButtonElement>('.dispatch-dialog button')].find((b) => b.textContent?.startsWith('Cancel'))?.click());
    expect(query('.dispatch-dialog')).toBeNull();
    expect(s.status()).toEqual({ ok: false, text: 'Fix request failed. Try again from Fix failing' });
  });
});
