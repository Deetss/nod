import { contentsPath, REDIRECT_HOSTS, sniffImageType, type FetchedImage, type ImageTarget } from '../shared/image-url';
import { githubErrorText } from '../shared/pr-actions';
import { parseScopes } from '../shared/connection';
import type { RateInfo } from '../shared/types';
import { consoleSink, formatCall, operationName, type LogSink } from './request-log';

export type ApiErrorKind = 'ratelimit' | 'http' | 'network';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly kind: ApiErrorKind,
    readonly status?: number,
    readonly resetAt?: string,
    /** GraphQL operation or REST path, for the error's Details. */
    readonly operation?: string,
    /** Seconds from GitHub's Retry-After header, when present. */
    readonly retryAfterSec?: number,
    /** True when GitHub reported primary quota remaining === 0. */
    readonly quotaExhausted?: boolean,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type FetchLike = typeof fetch;

interface GraphqlResponse<T> {
  data?: T & { rateLimit?: RateInfo };
  errors?: { type?: string; message: string }[];
}

/** A REST body with the ETag GitHub sent for it. */
export interface Stored<T> {
  etag?: string;
  body: T;
}

const API = 'https://api.github.com';
const RETRY_STATUSES = new Set([502, 503, 504]);
const RETRY_DELAY_MS = 1000;
/** Per-request timeout for GitHub API reads and writes so a hung socket cannot stall sync. */
export const REQUEST_TIMEOUT_MS = 30_000;
const UPLOADS = 'https://uploads.github.com';
const UPLOAD_TIMEOUT_MS = 60_000;

export function parseRetryAfterSec(raw: string | null, now: number = Date.now()): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const sec = Number(trimmed);
    return sec > 0 ? sec : undefined;
  }
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  const sec = Math.ceil((at - now) / 1000);
  return sec > 0 ? sec : undefined;
}

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 15_000;
const IMAGE_MAX_HOPS = 4;

/** Reads a body up to the image size cap, stopping the download once it is passed. */
async function readCapped(res: Response): Promise<Uint8Array> {
  const tooLarge = () => new ApiError('Image is too large', 'http', 413);
  if (Number(res.headers.get('content-length')) > IMAGE_MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > IMAGE_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** Thin GitHub client. The token stays inside this object. */
export class GithubClient {
  /** Newest rate numbers from any call. */
  lastRate: RateInfo | undefined;
  /** Newest numbers from a GraphQL query, the pool the top bar shows. */
  graphqlRate: RateInfo | undefined;

  /**
   * The newest `X-OAuth-Scopes` list. Undefined before any response, and when GitHub sends no
   * header (fine-grained and app tokens).
   */
  scopes: string[] | undefined;

  /** Calls in flight, so identical concurrent reads share one request. */
  private readonly flights = new Map<string, Promise<unknown>>();

  /** An empty token means none: the client exists, but nothing should call GitHub. */
  constructor(
    private token: string,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly log: LogSink = consoleSink,
    private readonly timeoutMs: number = REQUEST_TIMEOUT_MS,
  ) {}

  get hasToken(): boolean {
    return this.token !== '';
  }

  isToken(token: string): boolean {
    return token === this.token;
  }

  /** Requests already in flight finish on the old token. */
  setToken(token: string): void {
    if (token === this.token) return;
    this.token = token;
    this.scopes = undefined;
  }

  /** `GET /user`: the login. The response header updates `scopes`. */
  async whoami(): Promise<string> {
    const user = await this.rest<{ login: string }>('/user');
    return user.login;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'nod',
    };
  }

  private noteRate(res: Response): void {
    const remaining = res.headers.get('x-ratelimit-remaining');
    const limit = res.headers.get('x-ratelimit-limit');
    const reset = res.headers.get('x-ratelimit-reset');
    if (remaining === null || limit === null || reset === null) return;
    this.lastRate = {
      limit: Number(limit),
      remaining: Number(remaining),
      resetAt: new Date(Number(reset) * 1000).toISOString(),
    };
  }

  /** Bounds one request plus its body read, forwarding any caller abort signal. */
  private async timed<T>(
    parent: AbortSignal | null | undefined,
    operation: string | undefined,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.timeoutMs <= 0 && !parent) return fn(new AbortController().signal);
    const controller = new AbortController();
    const onParent = () => controller.abort(parent?.reason);
    if (parent) {
      if (parent.aborted) controller.abort(parent.reason);
      else parent.addEventListener('abort', onParent, { once: true });
    }
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    const aborted = new Promise<never>((_, reject) => {
      const fail = () =>
        reject(
          new ApiError(
            timedOut ? 'GitHub request timed out' : 'Request aborted',
            'network',
            undefined,
            undefined,
            operation,
          ),
        );
      if (controller.signal.aborted) fail();
      else controller.signal.addEventListener('abort', fail, { once: true });
    });
    if (this.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, this.timeoutMs);
      timer.unref();
    }
    const run = fn(controller.signal);
    void run.catch(() => undefined);
    try {
      return await Promise.race([run, aborted]);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (timedOut) throw new ApiError('GitHub request timed out', 'network', undefined, undefined, operation);
      throw new ApiError(e instanceof Error ? e.message : 'Network error', 'network', undefined, undefined, operation);
    } finally {
      if (timer) clearTimeout(timer);
      parent?.removeEventListener('abort', onParent);
    }
  }

  private async send(path: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${API}${path}`, {
        ...init,
        headers: { ...this.headers(), ...init.headers },
      });
    } catch (e) {
      throw new ApiError(e instanceof Error ? e.message : 'Network error', 'network');
    }
    this.noteRate(res);
    // A 5xx from GitHub's edge carries no scope header, so it says nothing about the token.
    if (res.status < 500) this.scopes = parseScopes(res.headers.get('x-oauth-scopes'));
    const exhausted = res.headers.get('x-ratelimit-remaining') === '0';
    const limited = res.status === 429 || (res.status === 403 && exhausted);
    if (limited) {
      const retryAfter = parseRetryAfterSec(res.headers.get('retry-after'));
      throw new ApiError(
        'GitHub rate limit reached',
        'ratelimit',
        res.status,
        exhausted ? this.lastRate?.resetAt : undefined,
        undefined,
        retryAfter,
        exhausted,
      );
    }
    return res;
  }

  /** Concurrent callers with the same key share one promise. */
  private once<T>(key: string, run: () => Promise<T>): Promise<T> {
    const live = this.flights.get(key);
    if (live) return live as Promise<T>;
    const p = run().finally(() => this.flights.delete(key));
    this.flights.set(key, p);
    return p;
  }

  /**
   * `label` tells apart calls that share one query, such as a full and a delta sync.
   * Identical concurrent queries share one request; mutations never do.
   */
  graphql<T>(query: string, variables: Record<string, unknown>, label?: string): Promise<T> {
    if (/^\s*mutation\b/.test(query)) return this.runGraphql<T>(query, variables, label);
    return this.once(`gql|${query}|${JSON.stringify(variables)}`, () =>
      this.runGraphql<T>(query, variables, label),
    );
  }

  private async runGraphql<T>(
    query: string,
    variables: Record<string, unknown>,
    label?: string,
  ): Promise<T> {
    const name = label ?? operationName(query);
    const attempt = () =>
      this.timed(undefined, name, async (signal) => {
        const res = await this.send('/graphql', {
          method: 'POST',
          body: JSON.stringify({ query, variables }),
          signal,
        });
        if (!res.ok) return { res, json: undefined as GraphqlResponse<T> | undefined };
        return { res, json: (await res.json()) as GraphqlResponse<T> };
      });
    let { res, json } = await attempt();
    // A large search can time out at GitHub's edge. Reads retry once; mutations never do.
    if (RETRY_STATUSES.has(res.status) && !/^\s*mutation\b/.test(query)) {
      this.log(`[gh] ${name} ${res.status}, retrying`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      ({ res, json } = await attempt());
    }
    if (!res.ok) throw new ApiError(`GitHub API error ${res.status}`, 'http', res.status, undefined, name);
    const first = json?.errors?.[0];
    if (first) {
      if (first.type === 'RATE_LIMITED') {
        const remaining = json?.data?.rateLimit?.remaining ?? this.graphqlRate?.remaining ?? this.lastRate?.remaining;
        const exhausted = remaining === 0;
        const resetAt = exhausted
          ? (json?.data?.rateLimit?.resetAt ?? this.graphqlRate?.resetAt ?? this.lastRate?.resetAt)
          : undefined;
        const retryAfter = parseRetryAfterSec(res.headers.get('retry-after'));
        throw new ApiError('GitHub rate limit reached', 'ratelimit', 200, resetAt, name, retryAfter, exhausted);
      }
      throw new ApiError(first.message, 'http', 200, undefined, name);
    }
    if (!json?.data) throw new ApiError('Empty GraphQL response', 'http', 200, undefined, name);
    const rate = json.data.rateLimit;
    if (rate) this.graphqlRate = rate;
    this.log(formatCall({ method: 'POST', target: name, cost: rate?.cost ?? 1, cache: 'miss' }));
    return json.data;
  }

  async rest<T>(path: string, init: RequestInit = {}): Promise<T> {
    return this.timed(init.signal, path, async (signal) => {
      const res = await this.send(path, { ...init, signal });
      const method = init.method ?? 'GET';
      if (!res.ok) {
        throw new ApiError(githubErrorText(res.status, await res.text().catch(() => '')), 'http', res.status, undefined, path);
      }
      this.log(formatCall({ method, target: path, cost: 1, cache: 'miss' }));
      // Some writes (the re-run endpoints) answer with an empty body.
      const text = await res.text();
      return (text === '' ? undefined : JSON.parse(text)) as T;
    });
  }

  /** GitHub's rendered HTML for `text`. The response is text, not JSON, so it is not parsed. */
  async markdown(text: string, repo: string): Promise<string> {
    return this.timed(undefined, '/markdown', async (signal) => {
      const res = await this.send('/markdown', {
        method: 'POST',
        body: JSON.stringify({ text, mode: 'gfm', context: repo }),
        signal,
      });
      if (!res.ok) {
        throw new ApiError(githubErrorText(res.status, await res.text().catch(() => '')), 'http', res.status);
      }
      this.log(formatCall({ method: 'POST', target: '/markdown', cost: 1, cache: 'miss' }));
      return res.text();
    });
  }

  /** Re-runs the failed jobs of a workflow run, or every job when `mode` is `all`. */
  rerunRun(owner: string, repo: string, runId: number, mode: 'failed' | 'all'): Promise<void> {
    const suffix = mode === 'failed' ? '/rerun-failed-jobs' : '/rerun';
    return this.rest<void>(`/repos/${owner}/${repo}/actions/runs/${runId}${suffix}`, { method: 'POST' });
  }

  /**
   * GET with If-None-Match when `prev` carries an ETag. A 304 costs no rate limit,
   * so the stored body is reused.
   */
  restConditional<T, R = T>(
    path: string,
    prev?: Stored<T>,
    pick: (raw: R) => T = (raw) => raw as unknown as T,
  ): Promise<Stored<T>> {
    return this.once(`get|${path}|${prev?.etag ?? ''}`, () => this.runConditional(path, prev, pick));
  }

  private async runConditional<T, R>(
    path: string,
    prev: Stored<T> | undefined,
    pick: (raw: R) => T,
  ): Promise<Stored<T>> {
    return this.timed(undefined, path, async (signal) => {
      const headers: Record<string, string> = prev?.etag ? { 'If-None-Match': prev.etag } : {};
      const res = await this.send(path, { headers, signal });
      if (res.status === 304 && prev) {
        this.log(formatCall({ method: 'GET', target: path, cost: 0, cache: 'hit' }));
        return prev;
      }
      if (!res.ok) throw new ApiError(`GitHub API error ${res.status}`, 'http', res.status);
      this.log(formatCall({ method: 'GET', target: path, cost: 1, cache: 'miss' }));
      const etag = res.headers.get('etag') ?? undefined;
      return { etag, body: pick((await res.json()) as R) };
    });
  }

  /**
   * Uploads a comment image and returns its `github.com/user-attachments/assets/<id>` URL.
   * This is the endpoint `gh pr edit --attach` uses; GitHub does not document it. It needs
   * write access to the repo and answers 404 without it.
   */
  async uploadAsset(repositoryId: number, name: string, contentType: string, bytes: Uint8Array): Promise<string> {
    const q = new URLSearchParams({ name, content_type: contentType, repository_id: String(repositoryId) });
    const target = '/user-attachments/assets';
    let res: Response;
    try {
      res = await this.fetchImpl(`${UPLOADS}${target}?${q}`, {
        method: 'POST',
        headers: { ...this.headers(), 'Content-Type': 'application/octet-stream' },
        body: bytes as Uint8Array<ArrayBuffer>,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
    } catch {
      throw new ApiError('Image upload failed: GitHub did not answer', 'network');
    }
    this.log(formatCall({ method: 'POST', target, cost: 1, cache: 'miss' }));
    if (res.status === 404) throw new ApiError('Uploading images needs write access to this repository', 'http', 404);
    if (res.status === 429) throw new ApiError('GitHub rate limit reached', 'ratelimit', 429);
    if (!res.ok) throw new ApiError(githubErrorText(res.status, await res.text().catch(() => '')), 'http', res.status);
    const url = ((await res.json().catch(() => ({}))) as { url?: unknown }).url;
    if (typeof url !== 'string' || !url.startsWith('https://')) throw new ApiError('GitHub returned no image URL', 'http', 502);
    return url;
  }

  /**
   * Fetches an allowed image. Repo files go through the contents API with the token. Hosted
   * URLs carry their own signature and are fetched without it. An attachment URL gets the
   * token on its first hop only, and redirects may only land on GitHub image hosts.
   */
  async image(target: ImageTarget): Promise<FetchedImage> {
    const signal = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
    let res: Response;
    try {
      res =
        target.kind === 'contents'
          ? await this.send(contentsPath(target), {
              headers: { Accept: 'application/vnd.github.raw+json' },
              signal,
            })
          : await this.follow(target.url, target.kind === 'attachment', signal);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError('Image fetch failed', 'network');
    }
    if (!res.ok) throw new ApiError(`Image not available (${res.status})`, 'http', res.status);
    const bytes = await readCapped(res);
    const contentType = sniffImageType(bytes);
    if (!contentType) throw new ApiError('Not a supported image', 'http', 415);
    return { bytes, contentType };
  }

  private async follow(url: string, withToken: boolean, signal: AbortSignal): Promise<Response> {
    let next = url;
    for (let hop = 0; hop < IMAGE_MAX_HOPS; hop++) {
      const headers: Record<string, string> = { 'User-Agent': 'nod', Accept: 'image/*' };
      if (withToken && hop === 0) headers.Authorization = `Bearer ${this.token}`;
      const res = await this.fetchImpl(next, { headers, redirect: 'manual', signal });
      if (res.status < 300 || res.status >= 400) return res;
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => undefined);
      const to = loc ? new URL(loc, next) : undefined;
      if (!to || to.protocol !== 'https:' || to.username || to.password || !REDIRECT_HOSTS.has(to.hostname)) {
        throw new ApiError('Image redirect refused', 'http', 400);
      }
      next = to.href;
    }
    throw new ApiError('Too many image redirects', 'http', 400);
  }
}
