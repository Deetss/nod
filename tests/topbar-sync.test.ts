// @vitest-environment jsdom
import { act, createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncedLabel, Topbar } from '../web/Topbar';
import { parseSyncNotice, syncAction } from '../web/useInbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLElement | undefined;

type Flags = { refreshing: boolean; syncing: boolean; refreshDisabled?: boolean };

function render(f: Flags, onRefresh = () => {}): HTMLElement {
  if (!host) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => {
    root?.render(
      createElement(Topbar, {
        view: 'prs',
        onView: () => {},
        prUnseen: 0,
        issueUnseen: 0,
        activityUnseen: 0,
        items: [],
        syncedAt: Date.now() - 5000,
        rate: undefined,
        refreshDisabled: f.refreshDisabled ?? false,
        refreshing: f.refreshing,
        syncing: f.syncing,
        theme: 'dark',
        searchRef: createRef<HTMLInputElement>(),
        narrow: false,
        onRefresh,
        onToggleTheme: () => {},
        onPick: () => {},
        notify: { settings: {} as never, onChange: () => {}, density: 'comfortable', onDensity: () => {} },
        pairOpen: false,
        onPairPhone: () => {},
        connections: {
          view: { data: undefined, busy: false, check: () => Promise.resolve(), reload: () => {} },
          onPair: () => {},
          onGithub: () => {},
          keys: false,
        },
      } as never),
    );
  });
  return host;
}

const pill = (h: HTMLElement) => h.querySelector('.status-pill') as HTMLButtonElement;
const openPop = (h: HTMLElement) => act(() => pill(h).click());
const refreshLink = (h: HTMLElement) =>
  [...h.querySelectorAll<HTMLButtonElement>('.status-link')].find((b) => b.textContent === 'Refresh') as HTMLButtonElement;
const age = (h: HTMLElement) => h.querySelector('.status-sec .status-row > span')?.textContent;
const status = (h: HTMLElement) => h.querySelector('.top-right > [role="status"]')?.textContent;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"devices":[]}', { status: 200 })));
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  vi.unstubAllGlobals();
});

describe('Topbar sync feedback', () => {
  it('reads All good at rest, with the age and Refresh in the popover', () => {
    const h = render({ refreshing: false, syncing: false });
    expect(pill(h).textContent).toContain('All good');
    openPop(h);
    expect(age(h)).toMatch(/^Synced/);
    expect(refreshLink(h).disabled).toBe(false);
  });

  it('reads Syncing while a user refresh runs, and its Refresh is off', () => {
    const onRefresh = vi.fn();
    const h = render({ refreshing: true, syncing: false }, onRefresh);
    expect(pill(h).textContent).toContain('Syncing');
    expect(pill(h).className).toContain('is-busy');
    openPop(h);
    expect(age(h)).toBe('Syncing...');
    const b = refreshLink(h);
    expect(b.getAttribute('aria-busy')).toBe('true');
    act(() => b.click());
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('stays All good through a background sync', () => {
    const h = render({ refreshing: false, syncing: true });
    expect(pill(h).textContent).toContain('All good');
    openPop(h);
    expect(age(h)).toBe('Synced just now');
  });

  it('announces Syncing then Synced for a user refresh only', () => {
    const h = render({ refreshing: false, syncing: true });
    expect(status(h)).toBe('');
    render({ refreshing: true, syncing: true });
    expect(status(h)).toBe('Syncing');
    render({ refreshing: false, syncing: false });
    expect(status(h)).toBe('Synced');
  });
});

describe('syncedLabel', () => {
  it('reads in whole minutes, to match the 30 s tick', () => {
    expect(syncedLabel(0, 14_000)).toBe('Synced just now');
    expect(syncedLabel(0, 3 * 60_000)).toBe('Synced 3m ago');
  });
});

describe('sync notices', () => {
  it('refetches the list only when rev moves', () => {
    const quiet = parseSyncNotice(JSON.stringify({ prs: 2, issues: 2, rev: 7 }));
    expect(syncAction(quiet, 7)).toBe('age');
    expect(syncAction(parseSyncNotice(JSON.stringify({ prs: 2, issues: 2, rev: 8 })), 7)).toBe('refetch');
    expect(syncAction(parseSyncNotice(JSON.stringify({ prs: 2, issues: 2, rev: 8, syncing: true })), 7)).toBe('none');
  });

  it('refetches on every end notice from a server without rev', () => {
    expect(syncAction(parseSyncNotice(JSON.stringify({ prs: 2, issues: 2 })), 7)).toBe('refetch');
    expect(syncAction(parseSyncNotice('not json'), 7)).toBe('refetch');
  });
});
