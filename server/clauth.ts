import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseClauthStatus, type ClauthProfile, type ClauthProfilesResponse } from '../shared/clauth';
import { LOCAL_HOST } from '../shared/orca-hosts';

const run = promisify(execFile);
const READ_TIMEOUT_MS = 5_000;
const CACHE_MS = 30_000;

export type ClauthExec = (bin: string, args: string[], timeoutMs: number) => Promise<string>;

const defaultExec: ClauthExec = async (bin, args, timeoutMs) =>
  (await run(bin, args, { timeout: timeoutMs, maxBuffer: 1 << 20 })).stdout;

/** Synthetic profiles for fixture mode. `NOD_CLAUTH_FIXTURE` picks a state for screenshots. */
export function fixtureProfiles(kind: string | undefined, now: number): ClauthProfilesResponse {
  const at = now - 3 * 60_000;
  const work: ClauthProfile = { name: 'work', plan: 'Team', isDefault: true, signedIn: true, fiveHour: 7, sevenDay: 54, fetchedAt: at };
  const side: ClauthProfile = { name: 'side', plan: 'Max', isDefault: false, signedIn: true, fiveHour: 12, sevenDay: 20, fetchedAt: at };
  const spare: ClauthProfile = { name: 'spare', plan: 'Pro', isDefault: false, signedIn: false };
  const base = { host: LOCAL_HOST, available: true };
  switch (kind) {
    case 'none':
      return { host: LOCAL_HOST, available: false, profiles: [] };
    case 'error':
      return { ...base, profiles: [], error: 'Could not read clauth' };
    case 'one':
      return { ...base, profiles: [work] };
    case 'stale':
      return { ...base, profiles: [work, side].map((p) => ({ ...p, fetchedAt: now - 40 * 60_000 })) };
    case 'unknown':
      return { ...base, profiles: [work, side].map((p) => ({ ...p, fetchedAt: now - 3 * 3_600_000 })) };
    case 'signedout':
      return { ...base, profiles: [work, side, spare].map((p) => ({ ...p, signedIn: false })) };
    case 'full':
      return {
        ...base,
        profiles: [{ ...work, fiveHour: 100, fiveHourResets: new Date(now + 2 * 3_600_000).toISOString() }, side, spare],
      };
    default:
      return { ...base, profiles: [work, side, spare] };
  }
}

interface ReaderOptions {
  fixtures?: boolean;
  fixtureKind?: string;
  exec?: ClauthExec;
  /** Candidate paths for the clauth binary; the first that exists wins. */
  candidates?: string[];
  now?: () => number;
}

/**
 * Reads clauth profiles with their usage. Only the hub's own machine is read: a remote Orca host has
 * no shell Nod can reach, so it answers as having no clauth and Dispatch works as before.
 */
export class ClauthReader {
  private readonly exec: ClauthExec;
  private readonly candidates: string[];
  private readonly now: () => number;
  private cached?: { at: number; value: ClauthProfilesResponse };

  constructor(private readonly opts: ReaderOptions = {}) {
    this.exec = opts.exec ?? defaultExec;
    this.candidates = opts.candidates ?? [join(homedir(), '.cargo', 'bin', 'clauth'), join(homedir(), '.local', 'bin', 'clauth')];
    this.now = opts.now ?? Date.now;
  }

  async profiles(host: string): Promise<ClauthProfilesResponse> {
    if (this.opts.fixtures) return host === LOCAL_HOST ? fixtureProfiles(this.opts.fixtureKind, this.now()) : none(host);
    if (host !== LOCAL_HOST) return none(host);
    if (this.cached && this.now() - this.cached.at < CACHE_MS) return this.cached.value;
    const value = await this.read();
    // A failed read is not cached, so Retry reads again.
    this.cached = value.error ? undefined : { at: this.now(), value };
    return value;
  }

  /** The named profile when it is listed and signed in on the host. */
  async usable(host: string, name: string): Promise<boolean> {
    const res = await this.profiles(host);
    return res.available && res.profiles.some((p) => p.name === name && p.signedIn);
  }

  private async read(): Promise<ClauthProfilesResponse> {
    const bin = await this.binary();
    if (!bin) return none(LOCAL_HOST);
    try {
      const out = await this.exec(bin, ['status', '--json'], READ_TIMEOUT_MS);
      return { host: LOCAL_HOST, available: true, profiles: parseClauthStatus(JSON.parse(out) as unknown) };
    } catch {
      return { host: LOCAL_HOST, available: true, profiles: [], error: 'Could not read clauth' };
    }
  }

  private async binary(): Promise<string | undefined> {
    for (const c of this.candidates) {
      try {
        await access(c);
        return c;
      } catch {
        // try the next one
      }
    }
    return undefined;
  }
}

const none = (host: string): ClauthProfilesResponse => ({ host, available: false, profiles: [] });
