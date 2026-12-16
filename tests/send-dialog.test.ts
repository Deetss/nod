// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrefillOption } from '../shared/orca-message';
import type { SessionView } from '../shared/orca-sessions';
import { SendDialog } from '../web/orca/SendDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COPIED = 'Includes text copied from the review.';
const COUNTS = 'Counts and links only. No comment or PR body text.';
const FINDING = '[nod] Fix this finding: "Remove it."';
const OPTIONS: PrefillOption[] = [
  { chip: 'review', label: 'Review comment', text: '[nod] review' },
  { chip: 'ci', label: 'CI failed', text: '[nod] ci' },
  { chip: 'conflicts', label: 'Conflicts', text: '[nod] conflicts' },
  { chip: 'blank', label: 'Blank', text: '[nod] ' },
];
const SESSION: SessionView = { id: 's1', host: 'local', name: 'fix-365', state: 'working', branch: 'fix', via: 'pr', reason: 'Linked' } as SessionView;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = '';
});

function open(initialText?: string, options = OPTIONS) {
  const host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(SendDialog, { session: SESSION, options, initialText, busy: false, onSend: vi.fn(), onCancel: vi.fn() })));
}

const area = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;
const hint = () => document.querySelector('.orca-counter .muted')?.textContent;
const pick = (label: string) =>
  act(() => [...document.querySelectorAll<HTMLButtonElement>('.act-chip')].find((b) => b.textContent === label)!.click());
const type = (text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area(), text);
    area().dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('what the Send dialog says about its text', () => {
  it('names the copied review text when opened from a finding, and after an edit', () => {
    open(FINDING);
    expect(hint()).toBe(COPIED);
    type(`${FINDING} please`);
    expect(area().value).toBe(`${FINDING} please`);
    expect(hint()).toBe(COPIED);
  });

  it.each(OPTIONS.map((o) => o.label))('drops the claim once %s replaces the text, and typing does not bring it back', (label) => {
    open(FINDING);
    type(`${FINDING} please`);
    pick(label);
    expect(hint()).toBe(COUNTS);
    type('my own words');
    expect(hint()).toBe(COUNTS);
  });

  it('keeps the claim when a chip that is off is pressed, since the text stays', () => {
    open(FINDING, [{ chip: 'ci', label: 'CI failed', why: 'CI is not failing.' }]);
    pick('CI failed');
    expect(area().value).toBe(FINDING);
    expect(hint()).toBe(COPIED);
  });

  it('never claims review text when opened with no finding', () => {
    open();
    expect(hint()).toBe(COUNTS);
    type('my own words');
    expect(hint()).toBe(COUNTS);
  });

  it('is taller only when opened from a finding', () => {
    open(FINDING);
    expect(area().classList.contains('is-tall')).toBe(true);
    act(() => root?.unmount());
    open();
    expect(area().classList.contains('is-tall')).toBe(false);
  });
});
