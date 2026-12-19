// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { CheckItem, PrDetail, PrSummary, RateInfo } from '../shared/types';
import { blockers, defaultTab, headerPills } from '../web/pr-workspace';
import { rowStatus } from '../web/PrRow';
import { healthOf } from '../web/StatusMenu';

const check = (name: string, status: CheckItem['status']): CheckItem => ({ name, status, duration: '' });

const summary = { id: 'P1', repo: 'acme/api', number: 310, ci: 'pass', isDraft: false } as unknown as PrSummary;
const detail = (extra: Partial<PrDetail> = {}): PrDetail =>
  ({
    summary,
    checks: [check('build', 'pass')],
    thread: [],
    files: [],
    isOpen: true,
    mergeable: 'MERGEABLE',
    baseRef: 'staging',
    ...extra,
  }) as unknown as PrDetail;

describe('Before merge', () => {
  it('lists nothing for a clean open PR, so the section does not show', () => {
    expect(blockers(detail())).toEqual([]);
  });

  it('lists conflicts, failing checks and open threads, worst first, each with a glyph', () => {
    const thread = [
      { kind: 'thread', resolved: false },
      { kind: 'thread', resolved: true },
    ];
    const rows = blockers(
      detail({ mergeable: 'CONFLICTING', checks: [check('rspec', 'fail'), check('lint', 'fail')], thread } as Partial<PrDetail>),
    );
    expect(rows.map((r) => [r.glyph, r.label])).toEqual([
      ['✕', 'Conflicts with staging'],
      ['✕', '2 checks fail: rspec, lint'],
      ['!', '1 review thread open'],
    ]);
  });

  it('lists nothing for a merged PR', () => {
    expect(blockers(detail({ isOpen: false, mergeable: 'CONFLICTING' }))).toEqual([]);
  });
});

describe('header pills', () => {
  it('shows conflicts and the check count from the detail', () => {
    const pills = headerPills(summary, detail({ mergeable: 'CONFLICTING', checks: [check('a', 'pass'), check('b', 'fail')] }));
    expect(pills.map((p) => `${p.glyph} ${p.label}`)).toEqual(['✕ Conflicts', '✕ Checks 1/2']);
  });

  it('shows only the conflict from the list row while the detail loads, never a Checks pass', () => {
    expect(headerPills({ ...summary, conflicting: true, ci: 'pass' }, undefined).map((p) => p.label)).toEqual(['Conflicts']);
    expect(headerPills({ ...summary, ci: 'pass' }, undefined)).toEqual([]);
  });
});

describe('default tab', () => {
  it('opens Files while a file is unviewed, otherwise Overview', () => {
    const file = (viewed: boolean) => ({ path: 'a', additions: 1, deletions: 0, viewed, changedSinceReview: false });
    expect(defaultTab({ files: [file(true), file(false)] })).toBe('files');
    expect(defaultTab({ files: [file(true)] })).toBe('overview');
  });
});

describe('row status', () => {
  it('puts a conflict over CI and never uses colour alone', () => {
    expect(rowStatus({ ci: 'pass', conflicting: true })).toMatchObject({ glyph: '!', label: 'Conflict' });
    expect(rowStatus({ ci: 'fail' })).toMatchObject({ glyph: '✕', label: 'CI' });
    expect(rowStatus({ ci: 'running' })).toMatchObject({ glyph: '⟳', label: 'CI' });
    expect(rowStatus({ ci: 'none' })).toBeUndefined();
  });
});

describe('health pill', () => {
  const rate = (remaining: number): RateInfo => ({ limit: 5000, remaining, resetAt: '2026-12-18T12:00:00Z' });
  const ok = { refreshing: false, rate: rate(4800), connections: undefined, localMode: false };

  it('stays All good while healthy', () => {
    expect(healthOf(ok)).toMatchObject({ glyph: '✓', label: 'All good' });
  });

  it('reads Syncing only for a user refresh', () => {
    expect(healthOf({ ...ok, refreshing: true })).toMatchObject({ glyph: '⟳', label: 'Syncing' });
  });

  it('warns under 20% of the API budget', () => {
    expect(healthOf({ ...ok, rate: rate(900) })).toMatchObject({ glyph: '!', label: 'API 18%' });
  });

  it('warns while the hub is down', () => {
    expect(healthOf({ ...ok, localMode: true })).toMatchObject({ glyph: '!', tone: 'attention' });
  });
});
