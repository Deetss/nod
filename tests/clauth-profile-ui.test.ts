// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClauthProfilesResponse } from '../shared/clauth';
import type { HostStatus } from '../shared/orca-hosts';
import { DispatchDialog } from '../web/issues/IssueDialogs';
import { OrcaSessionsContext } from '../web/orca/OrcaContext';

const mocks = vi.hoisted(() => ({ profiles: vi.fn<(host: string, repo: string) => Promise<ClauthProfilesResponse>>() }));
vi.mock('../web/api', () => ({
  api: {
    orcaModels: () => new Promise(() => undefined),
    orcaAgents: () => Promise.resolve({ ok: true, host: 'local', agents: [{ id: 'claude', name: 'Claude', default: true }] }),
    orcaBots: () => Promise.resolve({ ok: true, bots: [{ name: 'Fixer', agent: 'claude', paused: false, specialty: 'Triage.' }] }),
    orcaProfiles: (host: string, repo: string) => mocks.profiles(host, repo),
  },
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOSTS: HostStatus[] = [{ name: 'local', online: true, lastSeen: null }];
const now = Date.now();
const THREE: ClauthProfilesResponse = {
  host: 'local',
  available: true,
  profiles: [
    { name: 'work', plan: 'Team', isDefault: true, signedIn: true, fiveHour: 7, sevenDay: 54, fetchedAt: now },
    { name: 'side', plan: 'Max', isDefault: false, signedIn: true, fiveHour: 12, sevenDay: 20, fetchedAt: now },
    { name: 'spare', plan: 'Pro', isDefault: false, signedIn: false },
  ],
};

let root: Root | undefined;
let el: HTMLElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  el?.remove();
  localStorage.clear();
});
beforeEach(() => {
  mocks.profiles.mockReset().mockResolvedValue(THREE);
});

const issue = { repo: 'acme-co/acme-api', number: 42, title: 'Fix the export', url: 'https://github.com/acme-co/acme-api/issues/42' };

async function mount() {
  const onConfirm = vi.fn();
  const value = { available: true, byPr: {}, byIssue: {}, hosts: HOSTS, hostPrefs: {}, setRepoHost: vi.fn() };
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  await act(async () =>
    root?.render(
      createElement(
        OrcaSessionsContext.Provider,
        { value },
        createElement(DispatchDialog, { issue, agents: ['claude'], busy: false, error: undefined, onConfirm, onCancel: vi.fn(), onHandoff: vi.fn() }),
      ),
    ),
  );
  await act(async () => Promise.resolve());
  return { onConfirm };
}

const button = (): HTMLButtonElement | null => document.body.querySelector('.profile-button');
const primary = (): HTMLButtonElement => document.body.querySelector('.btn-primary') as HTMLButtonElement;
const modeButton = (label: string): HTMLButtonElement =>
  [...document.body.querySelectorAll<HTMLButtonElement>('.dp-mode button')].find((b) => b.textContent === label)!;

describe('Dispatch: clauth profile picker', () => {
  it('lists the host profiles for a new worker and dispatches under the pick', async () => {
    const { onConfirm } = await mount();
    expect(mocks.profiles).toHaveBeenCalledWith('local', 'acme-co/acme-api');
    expect(button()?.textContent).toContain('work');
    act(() => button()?.click());
    const rows = [...document.body.querySelectorAll('.profile-row')].map((r) => r.textContent ?? '');
    expect(rows[0]).toContain('clauth default');
    expect(rows[1]).toContain('most room');
    expect(rows[2]).toContain('signed out. Run clauth login spare to use it.');
    act(() => (document.body.querySelectorAll<HTMLElement>('.profile-row')[1] as HTMLElement).click());
    act(() => primary().click());
    expect(onConfirm.mock.calls[0]?.[0]).toMatchObject({ profile: 'side' });
  });

  it('starts on the repo saved pick', async () => {
    mocks.profiles.mockResolvedValue({ ...THREE, saved: 'side' });
    await mount();
    expect(button()?.textContent).toContain('side');
  });

  it('hides the picker in Orca bot mode, because the bot owns its account', async () => {
    await mount();
    expect(button()).not.toBeNull();
    act(() => modeButton('Orca bot').click());
    expect(button()).toBeNull();
    expect(document.body.textContent).not.toContain('Profile');
  });

  it('hides the picker and sends no profile when the host has no clauth', async () => {
    mocks.profiles.mockResolvedValue({ host: 'local', available: false, profiles: [] });
    const { onConfirm } = await mount();
    expect(button()).toBeNull();
    act(() => primary().click());
    expect(onConfirm.mock.calls[0]?.[0]).not.toHaveProperty('profile');
  });

  it('disables Dispatch when every profile is signed out', async () => {
    mocks.profiles.mockResolvedValue({ ...THREE, profiles: THREE.profiles.map((p) => ({ ...p, signedIn: false })) });
    await mount();
    expect(document.body.textContent).toContain('No profile is signed in');
    expect(primary().disabled).toBe(true);
    expect(primary().querySelector('.kbd, kbd')).toBeNull();
  });

  it('shows a failed clauth read as a warning and dispatches under the host default', async () => {
    mocks.profiles.mockResolvedValue({ host: 'local', available: true, profiles: [], error: 'Could not read clauth' });
    const { onConfirm } = await mount();
    expect(document.body.textContent).toContain('Could not read clauth on This machine.');
    act(() => primary().click());
    expect(onConfirm.mock.calls[0]?.[0]).toMatchObject({ profile: null });
  });
});
