import { z } from 'zod';

/** A clauth profile name. Safe to place in a shell command: no spaces, quotes or leading dash. */
export const profileName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

/** One clauth profile, as the Dispatch picker shows it. Usage is percent used, 0 to 100. */
export interface ClauthProfile {
  name: string;
  plan?: string;
  /** clauth's active profile, the account `claude` uses without clauth. */
  isDefault: boolean;
  signedIn: boolean;
  fiveHour?: number;
  sevenDay?: number;
  /** When the 5h window resets, ISO time. */
  fiveHourResets?: string;
  sevenDayResets?: string;
  /** When clauth last read this profile's usage, ms. */
  fetchedAt?: number;
}

export interface ClauthProfilesResponse {
  host: string;
  /** False when clauth is not installed on the host, or the host cannot be read: the picker hides. */
  available: boolean;
  profiles: ClauthProfile[];
  /** clauth is installed but its status could not be read. */
  error?: string;
  /** The repo's saved pick, when the request named a repo that has one. */
  saved?: string;
}

const window = z.object({
  label: z.string(),
  utilization_pct: z.number().nullish(),
  resets_at: z.string().nullish(),
});

const statusSchema = z.object({
  profiles: z.array(
    z.object({
      name: z.string(),
      active: z.boolean().optional(),
      auth_status: z.string().nullish(),
      tier: z.string().nullish(),
      fetched_at: z.string().nullish(),
      windows: z.array(window).nullish(),
    }),
  ),
});

const pct = (v: number | null | undefined): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : undefined;

/**
 * Reduces `clauth status --json` to the picker's profiles. Only names, plan, sign-in state and
 * usage are kept; account emails and tokens are never read. Profiles with unsafe names are dropped.
 */
export function parseClauthStatus(raw: unknown): ClauthProfile[] {
  const parsed = statusSchema.safeParse(raw);
  if (!parsed.success) throw new Error('Unexpected clauth status');
  const out: ClauthProfile[] = [];
  for (const p of parsed.data.profiles) {
    if (!profileName.safeParse(p.name).success) continue;
    const w = (label: string) => p.windows?.find((x) => x.label === label);
    const five = w('5h');
    const seven = w('7d');
    const fetched = p.fetched_at ? Date.parse(p.fetched_at) : NaN;
    const fiveHour = pct(five?.utilization_pct);
    const sevenDay = pct(seven?.utilization_pct);
    out.push({
      name: p.name,
      ...(p.tier ? { plan: p.tier } : {}),
      isDefault: p.active === true,
      signedIn: (p.auth_status ?? 'ok') === 'ok',
      ...(fiveHour !== undefined ? { fiveHour } : {}),
      ...(sevenDay !== undefined ? { sevenDay } : {}),
      ...(five?.resets_at ? { fiveHourResets: five.resets_at } : {}),
      ...(seven?.resets_at ? { sevenDayResets: seven.resets_at } : {}),
      ...(Number.isFinite(fetched) ? { fetchedAt: fetched } : {}),
    });
  }
  return out;
}

/** Usage older than this is muted with its age shown. */
export const STALE_MS = 10 * 60_000;
/** Usage older than this is not shown at all. */
export const UNKNOWN_MS = 60 * 60_000;
/** At or above this percent a window reads as nearly spent. */
export const HIGH_PCT = 90;

export type UsageAge = 'fresh' | 'stale' | 'unknown';

/** How far to trust the usage numbers, from the oldest fetch among the profiles. */
export function usageAge(profiles: readonly ClauthProfile[], now: number): UsageAge {
  const times = profiles.filter((p) => p.signedIn).map((p) => p.fetchedAt);
  if (times.length === 0 || times.some((t) => t === undefined)) return 'unknown';
  const age = now - Math.min(...(times as number[]));
  return age > UNKNOWN_MS ? 'unknown' : age > STALE_MS ? 'stale' : 'fresh';
}

/** The higher of the two windows, or undefined when clauth has no usage for the profile. */
export const usedPct = (p: ClauthProfile): number | undefined =>
  p.fiveHour === undefined && p.sevenDay === undefined ? undefined : Math.max(p.fiveHour ?? 0, p.sevenDay ?? 0);

/** The signed-in profile with the most headroom, when usage is known and at least two can be picked. */
export function mostRoom(profiles: readonly ClauthProfile[]): string | undefined {
  const usable = profiles.filter((p) => p.signedIn && usedPct(p) !== undefined);
  if (usable.length < 2) return undefined;
  return [...usable].sort((a, b) => (usedPct(a) ?? 0) - (usedPct(b) ?? 0))[0]?.name;
}

/**
 * The profile a dialog starts on: the repo's saved pick when it is signed in, else clauth's default,
 * else the first signed-in profile. `savedOut` names a saved pick that is signed out.
 */
export function startProfile(
  profiles: readonly ClauthProfile[],
  saved: string | undefined,
): { name: string | undefined; savedOut?: string } {
  const ok = profiles.filter((p) => p.signedIn);
  const pick = saved ? profiles.find((p) => p.name === saved) : undefined;
  if (pick?.signedIn) return { name: pick.name };
  const fallback = ok.find((p) => p.isDefault)?.name ?? ok[0]?.name;
  return pick ? { name: fallback, savedOut: pick.name } : { name: fallback };
}
