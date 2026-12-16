// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Finding } from '../shared/findings';
import type { ThreadItem } from '../shared/fix-comments';
import { BulkDialog } from '../web/FindingParts';
import { targetOptions, type TargetOption } from '../shared/orca-bots';
import type { BulkRow } from '../web/useFindings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const thread = (n: number): ThreadItem =>
  ({
    kind: 'thread',
    at: '2026-11-15T09:00:00Z',
    id: `T${n}`,
    threadId: `PRRT_${n}`,
    path: `src/file_${n}.ts`,
    line: 10 + n,
    resolved: false,
    isOutdated: false,
    comments: [{ id: `C${n}`, author: 'review-bot', createdAt: '2026-11-15T09:00:00Z', bodyHtml: '<p>x</p>', body: 'Remove it.', url: `https://example.test/r${n}` }],
  }) as ThreadItem;
const row = (n: number, checked = true): BulkRow => ({ finding: { thread: thread(n), severity: 'blocker', text: 'Remove it.' } as Finding, checked });

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

const ORCA: TargetOption[] = targetOptions(
  { ok: true, bots: [{ name: 'Fixer', agent: 'claude', paused: false, specialty: 'Fixes code.' }, { name: 'Keeper', agent: 'codex', paused: false, specialty: '' }] },
  'Bot',
  true,
  '/bot',
);
const COMMENT = ORCA.find((o) => o.key === 'comment') as TargetOption;

function show(phone: boolean, opts: { target?: TargetOption; targets?: TargetOption[]; botsError?: string; onPick?: (k: string) => void } = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const host = document.createElement('div');
  if (phone) host.className = 'phone';
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(BulkDialog, {
        rows: [row(1), row(2, false)],
        busy: false,
        target: 'target' in opts ? opts.target : COMMENT,
        targets: opts.targets ?? ORCA,
        botsError: opts.botsError,
        onPick: opts.onPick ?? vi.fn(),
        phone,
        onToggle: vi.fn(),
        onCancel,
        onConfirm,
      })));
  return { host, onConfirm, onCancel };
}

const button = (text: RegExp): HTMLButtonElement =>
  [...document.querySelectorAll('button')].find((b) => text.test(b.textContent ?? '')) as HTMLButtonElement;

describe('Hand all confirm', () => {
  it('opens as an AppDialog on desktop with the primary focused', () => {
    show(false);
    expect(document.querySelector('.app-dialog.finding-bulk')).not.toBeNull();
    expect(document.activeElement).toBe(button(/Hand 1 to Bot/));
  });

  it('confirms from the primary and cancels from Cancel', () => {
    const { onConfirm, onCancel } = show(false);
    act(() => button(/Hand 1 to Bot/).click());
    act(() => button(/^Cancel/).click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('is a bottom sheet on the phone, mounted on the phone root', () => {
    const { host, onConfirm } = show(true);
    expect(document.querySelector('.app-dialog')).toBeNull();
    expect(host.querySelector('.ph-scrim .finding-bulk.is-phone')).not.toBeNull();
    expect(host.querySelectorAll('.finding-bulk-row')).toHaveLength(2);
    act(() => button(/Hand 1 to Bot/).click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('names the Orca bot and previews the place and text instead of the comment command', () => {
    show(false, { target: ORCA[0] });
    expect(button(/Hand 1 to Fixer/)).toBeDefined();
    expect(document.body.textContent).toContain('One handoff to Fixer in Orca');
    expect(document.querySelector('.finding-bulk-cmd')?.textContent).toBe('src/file_1.ts:11 Remove it.');
  });

  it('lists every bot in the To picker and reports a pick', () => {
    const onPick = vi.fn();
    show(false, { target: ORCA[0], onPick });
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Hand all to"]')!;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Fixer', 'Keeper', 'Bot (PR comment)']);
    act(() => {
      select.value = 'orca::Keeper';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onPick).toHaveBeenCalledWith('orca::Keeper');
  });

  it('says why Orca bots are missing and will not confirm without a bot', () => {
    const { onConfirm } = show(false, { target: undefined, targets: [], botsError: 'Orca is not reachable.' });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Orca bots unavailable: Orca is not reachable.');
    act(() => button(/Hand 1 to a bot/).click());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('does not call listed bots unavailable when Orca only refuses the handoff', () => {
    show(false, { target: ORCA[0], botsError: 'Orca is refusing messages from Nod.' });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Orca is refusing messages from Nod.');
  });
});
