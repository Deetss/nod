import { describe, expect, it, vi } from 'vitest';
import type { GithubClient } from '../server/github-client';
import { GithubProvider } from '../server/github-provider';
import { IssueCache } from '../server/issue-cache';
import type { IssueService as IssueSvc } from '../server/issue-service';
import { ISSUE_INBOX_QUERY, MENTION_QUERY } from '../server/issue-queries';
import { PrCache } from '../server/pr-cache';
import { INBOX_QUERY, TEAMS_QUERY } from '../server/queries';
import { SeenStore } from '../server/seen';

const NO_PAGE = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] as unknown[] };
const rate = { limit: 5000, cost: 1, remaining: 4999, resetAt: '2026-11-08T13:00:00Z' };
const viewer = { login: 'me', id: 'U1' };
const NO_FILES = { mode: 'all' as const, range: '', baseGone: false, files: [], commitsInRange: 0 };

const rawPr = {
  id: 'PR_42',
  number: 42,
  title: 'Add rate-limit headers',
  url: 'u',
  isDraft: false,
  state: 'OPEN',
  closedAt: null,
  createdAt: '2026-11-08T10:00:00Z',
  updatedAt: '2026-11-08T10:00:00Z',
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  headRefOid: 'h'.padEnd(40, '0'),
  repository: { name: 'acme-web' },
  author: { login: 'me' },
  reviewDecision: null,
  reviewRequests: { nodes: [] },
  approvals: { totalCount: 0 },
  anyReviews: { totalCount: 0 },
  commitCount: { totalCount: 1 },
  lastCommit: { nodes: [] },
  autoMergeRequest: null,
};

/** A provider whose inbox lists one PR, with `diff` stubbed so warming makes no requests. */
function setup() {
  const client = {
    hasToken: true,
    lastRate: undefined,
    graphqlRate: rate,
    rest: async () => ({}),
    graphql: async (query: string) => {
      if (query === INBOX_QUERY) return { viewer, rateLimit: rate, search: { ...NO_PAGE, nodes: [rawPr] } };
      if (query === ISSUE_INBOX_QUERY || query === MENTION_QUERY) return { viewer, rateLimit: rate, search: NO_PAGE };
      if (query === TEAMS_QUERY) return { organization: { teams: { nodes: [] } } };
      return { organization: null };
    },
  } as unknown as GithubClient;
  const provider = new GithubProvider(client, new SeenStore(null), async () => '', new PrCache(), () => {}, Date.now, new IssueCache());
  const diff = vi.spyOn(provider, 'diff').mockResolvedValue(NO_FILES);
  return { provider, diff };
}

describe('inbox prefetch', () => {
  it('reads detail and files for each listed PR after the first poll', async () => {
    const { provider, diff } = setup();
    await provider.poll('full');
    await provider.whenWarm();
    expect(diff).toHaveBeenCalledWith({ repo: 'acme-web', number: 42 }, 'all');
  });

  it('does not warm again when a poll changes nothing', async () => {
    const { provider, diff } = setup();
    await provider.poll('full');
    await provider.whenWarm();
    await provider.poll('full');
    await provider.whenWarm();
    expect(diff).toHaveBeenCalledTimes(1);
  });

  it('then reads detail for the assigned and untriaged open issues', async () => {
    const { provider } = setup();
    const svc = (provider as unknown as { issueSvc: IssueSvc }).issueSvc;
    const issue = (id: string, over: object) => ({
      id,
      repo: 'acme-web',
      number: Number(id),
      state: 'open',
      labels: [],
      assignees: [],
      updatedAt: '2026-11-08T10:00:00Z',
      ...over,
    });
    const listed = {
      '1': issue('1', { assignees: ['me'], labels: [{ name: 'bug' }] }),
      '2': issue('2', {}),
      '3': issue('3', { assignees: ['someone'], labels: [{ name: 'bug' }] }),
      '4': issue('4', { state: 'closed', assignees: ['me'] }),
    };
    vi.spyOn(svc, 'warmRefs').mockImplementation(function (this: IssueSvc, viewer: string) {
      const real = Object.getPrototypeOf(svc).warmRefs as IssueSvc['warmRefs'];
      return real.call({ state: { issues: listed } } as unknown as IssueSvc, viewer);
    });
    const detail = vi.spyOn(svc, 'detail').mockResolvedValue({} as never);
    await provider.poll('full');
    await provider.whenWarm();
    expect(detail.mock.calls.map((c) => c[0].number).sort()).toEqual([1, 2]);
  });

  it('starts a cold diff files request before the detail query answers', async () => {
    const { provider, diff } = setup();
    await provider.poll('full');
    await provider.whenWarm();
    diff.mockRestore();
    const order: string[] = [];
    let answer: () => void = () => {};
    vi.spyOn(provider as unknown as { loadDetail: () => Promise<void> }, 'loadDetail').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          order.push('detail start');
          answer = () => {
            order.push('detail end');
            resolve();
          };
        }),
    );
    const client = (provider as unknown as { client: Record<string, unknown> }).client;
    client.restConditional = async (path: string) => {
      order.push(path.endsWith('/pulls/42/files?per_page=100') ? 'files start' : path);
      return { body: [] };
    };
    const pending = provider.diff({ repo: 'acme-web', number: 42 }, 'all');
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toContain('files start');
    expect(order).not.toContain('detail end');
    answer();
    expect((await pending).files).toEqual([]);
  });

  it('serves the first Closed page from a 5 minute cache until the lists change', async () => {
    let clock = Date.parse('2026-11-08T12:00:00Z');
    const { provider } = setup();
    (provider as unknown as { now: () => number }).now = () => clock;
    const client = (provider as unknown as { client: Record<string, unknown> }).client;
    let reads = 0;
    client.graphql = async () => {
      reads += 1;
      return { search: NO_PAGE };
    };
    await provider.closed('prs', 30, undefined);
    await provider.closed('prs', 30, undefined);
    expect(reads).toBe(1);
    await provider.closed('prs', 30, 'cursor');
    expect(reads).toBe(2);
    clock += 5 * 60_000;
    await provider.closed('prs', 30, undefined);
    expect(reads).toBe(3);
    (provider as unknown as { rev: number }).rev += 1;
    await provider.closed('prs', 30, undefined);
    expect(reads).toBe(4);
  });

  it('skips warming when the budget is low', async () => {
    const { provider, diff } = setup();
    vi.spyOn(provider, 'budget').mockReturnValue({ ...rate, remaining: 100 });
    await provider.poll('full');
    await provider.whenWarm();
    expect(diff).not.toHaveBeenCalled();
  });
});
