// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { IssueSummary } from '../shared/issue-types';
import { IssueRow } from '../web/phone/PhoneList';
import { DensityContext, type Density } from '../web/density';
import { PHONE_CHIPS_MAX, splitChips } from '../web/row-format';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const label = (n: number) => ({ name: `label-${n}`, color: 'd73a4a' });

const issue = (count: number): IssueSummary => ({
  id: 'I_1',
  repo: 'acme-web',
  number: 7,
  title: 'Synthetic issue',
  author: 'build-bot',
  createdAt: '2026-11-06T00:00:00Z',
  updatedAt: '2026-11-06T00:00:00Z',
  url: 'https://example.test/issues/7',
  state: 'open',
  labels: Array.from({ length: count }, (_, i) => label(i + 1)),
  assignees: [],
  commentCount: 2,
  seen: 'seen',
});

let root: Root | undefined;
let host: HTMLElement | undefined;

function render(i: IssueSummary, density: Density = 'comfortable', showStatus = false): HTMLElement {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      createElement(DensityContext.Provider, { value: density }, createElement(IssueRow, { issue: i, showStatus, onOpen: () => {} })),
    ),
  );
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

describe('phone issue row labels', () => {
  it('limits phone chips by density and counts the rest', () => {
    expect(PHONE_CHIPS_MAX).toEqual({ comfortable: 2, compact: 1 });
    const labels = Array.from({ length: 5 }, (_, i) => label(i + 1));
    expect(splitChips(labels, PHONE_CHIPS_MAX.comfortable)).toMatchObject({ extra: 3 });
    expect(splitChips(labels, PHONE_CHIPS_MAX.compact)).toMatchObject({ extra: 4 });
  });

  // Layout A rows are 2 lines (r2-spec 4.1): the first label rides in the meta line, with no chips.
  it('puts the first label in the meta line and draws no chips', () => {
    const el = render(issue(3));
    expect(el.querySelector('.ph-lrow-chips')).toBeNull();
    expect(el.querySelector('.ph-lrow2-meta')?.textContent).toContain('· label-1 ·');
  });

  it('leaves the label out of the meta line when there is none', () => {
    const el = render(issue(0));
    expect(el.querySelector('.ph-lrow2-meta')?.textContent).not.toContain('label');
  });

  it('reads every label in the row label', () => {
    const el = render(issue(3));
    expect(el.querySelector('.ph-lrow')?.getAttribute('aria-label')).toContain('labels label-1, label-2, label-3');
  });

  it('shows no status when no project is configured', () => {
    const el = render(issue(1));
    expect(el.querySelector('.ph-lrow2-state')).toBeNull();
  });

  it('shows the project status with its glyph when the project resolved', () => {
    const el = render({ ...issue(1), status: 'In progress' }, 'comfortable', true);
    expect(el.querySelector('.ph-lrow2-state')?.textContent).toBe('◐ In progress');
  });
});
