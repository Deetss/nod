import type { OrcaPrefs } from '../shared/orca-prefs';
import type { ClauthReader } from './clauth';
import type { OrcaPrefsStore } from './orca-prefs';

interface ProfileRequest {
  repo: string;
  profile?: string | null;
}

export type ProfilePick = { ok: true; name?: string } | { ok: false; error: string };

/**
 * The clauth profile a dispatch launches under. A named profile must be signed in on the host.
 * `null` launches as before. Absent (a phone dispatch) uses the repo's saved pick when it is still
 * usable, else launches as before.
 */
export async function dispatchProfile(clauth: ClauthReader, prefs: OrcaPrefs, req: ProfileRequest, host: string): Promise<ProfilePick> {
  if (req.profile === null) return { ok: true };
  if (req.profile !== undefined) {
    return (await clauth.usable(host, req.profile))
      ? { ok: true, name: req.profile }
      : { ok: false, error: `clauth profile ${req.profile} is not signed in on ${host}` };
  }
  const saved = prefs.profiles[req.repo.toLowerCase()];
  return saved && (await clauth.usable(host, saved)) ? { ok: true, name: saved } : { ok: true };
}

/** Saves the repo's pick (a `null` request clears it) and records the profile the worktree runs under. */
export function rememberProfile(
  store: OrcaPrefsStore,
  req: ProfileRequest,
  name: string | undefined,
  host: string,
  worktreeId: string | undefined,
): void {
  const repo = req.repo.toLowerCase();
  if (req.profile === null && store.get().profiles[repo]) store.patch({ repo, profile: null });
  if (typeof req.profile === 'string') store.patch({ repo, profile: req.profile });
  if (name && worktreeId) store.rememberLaunch(host, worktreeId, name);
}
