// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { ciOf, type RawContext } from '../server/github-map';
import {
  approvalsNeeded,
  ciFromChecks,
  mergeBlocker,
  reviewAccess,
  settleCi,
  type BypassInput,
  type ReviewAccess,
} from '../shared/pr-actions';
import type { CheckItem } from '../shared/types';
import { AdminMergeBtn } from '../web/DetailPane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const check = (name: string, status: CheckItem['status']): Pick<CheckItem, 'name' | 'status'> => ({ name, status });

const run = (name: string, conclusion: string): RawContext => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion });

/** The shape of a PR whose CI workflow ran twice: the first run was cancelled, the rerun passed. */
const SUPERSEDED: RawContext[] = [
  run('build', 'CANCELLED'),
  run('lint', 'CANCELLED'),
  run('build', 'SUCCESS'),
  run('lint', 'SUCCESS'),
  run('capture', 'SKIPPED'),
];

describe('settling the CI rollup', () => {
  it('drops a cancelled run that a same-named run superseded', () => {
    expect(ciFromChecks([check('build', 'cancelled'), check('build', 'pass')])).toBe('pass');
  });

  it('keeps a cancelled run with no sibling as a failure', () => {
    expect(ciFromChecks([check('build', 'cancelled'), check('lint', 'pass')])).toBe('fail');
  });

  it('keeps a real failure even when a rerun passed', () => {
    expect(ciFromChecks([check('test', 'fail'), check('test', 'pass')])).toBe('fail');
  });

  it('reads a superseded run beside a running rerun as running', () => {
    expect(ciFromChecks([check('build', 'cancelled'), check('build', 'running')])).toBe('running');
  });

  it('only re-reads a failing rollup', () => {
    expect(settleCi('running', [check('build', 'pass')], false)).toBe('running');
    expect(settleCi('none', [], false)).toBe('none');
  });

  it('trusts the rollup when the check list was cut off', () => {
    expect(settleCi('fail', [check('build', 'cancelled'), check('build', 'pass')], true)).toBe('fail');
  });

  it('turns a FAILURE rollup green when only superseded runs were cancelled', () => {
    expect(ciOf({ state: 'FAILURE', contexts: { nodes: SUPERSEDED } })).toBe('pass');
  });

  it('keeps a FAILURE rollup when the next page of checks is unknown', () => {
    expect(ciOf({ state: 'FAILURE', contexts: { pageInfo: { hasNextPage: true }, nodes: SUPERSEDED } })).toBe('fail');
  });
});

const OWN: BypassInput = {
  author: 'acme-dev',
  viewer: 'acme-dev',
  ci: 'pass',
  isDraft: false,
  state: 'OPEN',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'BLOCKED',
  reviewDecision: 'REVIEW_REQUIRED',
  unresolvedThreads: 0,
  threadsComplete: true,
  rulesetBypass: true,
  approvals: 0,
  requiredApprovals: 1,
};

describe('the merge blocker', () => {
  it.each<[string, Partial<BypassInput>, string | undefined]>([
    ['conflicts', { mergeable: 'CONFLICTING', ci: 'fail' }, 'conflicts'],
    ['failing checks', { ci: 'fail' }, 'checks failing'],
    ['running checks', { ci: 'running' }, 'waiting for checks'],
    ['no checks', { ci: 'none' }, 'waiting for checks'],
    ['nothing', {}, undefined],
  ])('names %s', (_name, change, blocker) => {
    expect(mergeBlocker({ ...OWN, ...change })?.blocker).toBe(blocker);
  });

  it('counts the approvals still needed, at least one', () => {
    expect(approvalsNeeded({ approvals: 0, requiredApprovals: 2 })).toBe(2);
    expect(approvalsNeeded({ approvals: 1, requiredApprovals: 2 })).toBe(1);
    expect(approvalsNeeded({})).toBe(1);
  });
});

describe('Admin merge enable and disable', () => {
  it('offers Merge (bypass) on an own PR blocked only by review, with bypass rights', () => {
    const a = reviewAccess({ ...OWN, ci: ciOf({ state: 'FAILURE', contexts: { nodes: SUPERSEDED } }) });
    expect(a.bypass).toBe(true);
    expect(a.admin).toBe('hidden');
  });

  it('disables Admin merge as no bypass rights when no ruleset lets the viewer skip review', () => {
    const a = reviewAccess({ ...OWN, rulesetBypass: false, viewerCanMergeAsAdmin: false });
    expect(a.admin).toBe('denied');
    expect(a.blocker).toBe('no bypass rights');
    expect(a.blockerTitle).toContain('Needs 1 approval');
  });

  it('enables Admin merge for a repo admin when the ruleset gives no bypass', () => {
    const a = reviewAccess({ ...OWN, rulesetBypass: false, viewerCanMergeAsAdmin: true });
    expect(a.admin).toBe('ready');
    expect(a.blocker).toBeUndefined();
  });

  it('disables Admin merge on conflicts', () => {
    const a = reviewAccess({ ...OWN, mergeable: 'CONFLICTING', viewerCanMergeAsAdmin: true });
    expect(a.admin).toBe('waiting');
    expect(a.blocker).toBe('conflicts');
  });

  it('disables Admin merge while checks fail', () => {
    const a = reviewAccess({ ...OWN, ci: 'fail', viewerCanMergeAsAdmin: true });
    expect(a.admin).toBe('waiting');
    expect(a.blocker).toBe('checks failing');
  });

  it('hides Admin merge without rights while checks still run', () => {
    expect(reviewAccess({ ...OWN, ci: 'running', viewerCanMergeAsAdmin: false }).admin).toBe('hidden');
  });

  it('hides Admin merge on someone else’s PR', () => {
    expect(reviewAccess({ ...OWN, author: 'build-bot', rulesetBypass: false }).admin).toBe('hidden');
  });
});

describe('the Admin merge button', () => {
  let root: Root | undefined;
  let host: HTMLElement | undefined;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
  });

  function button(access: ReviewAccess): HTMLButtonElement | null {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    act(() => root?.render(createElement(AdminMergeBtn, { disabled: false, access, onAction: () => {} })));
    return host.querySelector('button');
  }

  it('names the blocker and stays disabled', () => {
    const b = button(reviewAccess({ ...OWN, ci: 'fail', viewerCanMergeAsAdmin: true }));
    expect(b?.textContent).toContain('Admin merge: checks failing');
    expect(b?.disabled).toBe(true);
  });

  it('says so when the viewer has no bypass rights', () => {
    const b = button(reviewAccess({ ...OWN, rulesetBypass: false }));
    expect(b?.textContent).toContain('Admin merge: no bypass rights');
    expect(b?.title).toContain('Needs 1 approval');
    expect(b?.disabled).toBe(true);
  });

  it('enables when ready', () => {
    const b = button(reviewAccess({ ...OWN, rulesetBypass: false, viewerCanMergeAsAdmin: true }));
    expect(b?.textContent).toContain('Admin merge');
    expect(b?.disabled).toBe(false);
  });
});
