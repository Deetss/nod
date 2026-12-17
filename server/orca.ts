import { access, constants } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { LOCAL_HOST } from '../shared/orca-hosts';
import { repoName } from '../shared/repo-name';
import { parseBotList, type BotsResponse } from '../shared/orca-bots';
import { parseInstalledAgents, resolveAgent, unknownAgentMessage, type AgentsResponse } from '../shared/orca-agents';
import { DEFAULT_SETTINGS, type Settings } from '../shared/settings';
import { writeBriefFile } from './dispatch-brief';
import { clauthCommand, clauthTerminalArgs, dispatchArgs, launchArgs, parseCreated, withWrapUp, type DispatchBody, type DispatchResult } from './orca-dispatch';
import { execBinary, OrcaUnavailable, timedOut, type OrcaExec } from './orca-exec';
import { OrcaFake } from './orca-fake';
import { agentListFailure, botListFailure, botSendArgs, HandoffIds, handoffFailure, outcomeLost, probeArgs, probeProblem } from './orca-handoff';

export { execBinary, OrcaUnavailable, timedOut, type OrcaExec };

const DETECT_TTL_MS = 60_000;
const REPO_TTL_MS = 10 * 60_000;
const SPAWN_TIMEOUT_MS = 60_000;
const ERROR_MAX = 300;
const DISPATCH_TIMEOUT = 'Not confirmed: Orca did not answer in time. Check Orca for a new session before you retry.';

export interface OrcaStatus {
  available: boolean;
  agents: string[];
}

/** The argument array for one host. `local` is this hub's own Orca and takes no flag. */
export const hostArgs = (args: readonly string[], host: string): string[] =>
  host === LOCAL_HOST ? [...args] : [...args, '--environment', host];

/**
 * A short failure message from CLI output. The CLI reports failures as JSON
 * (`{ error: { message } }`) or plain text; git's `fatal:` line is the useful
 * part when present, else the first two lines.
 */
export function cliErrorMessage(raw: string): string {
  let text = raw;
  try {
    const m = (JSON.parse(raw) as { error?: { message?: unknown } }).error?.message;
    if (typeof m === 'string') text = m;
  } catch {
    // Plain text.
  }
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const fatal = lines.find((l) => /^(fatal|error):/i.test(l));
  const picked = fatal ?? lines.slice(0, 2).join(' ');
  return picked.slice(0, ERROR_MAX) || 'Unknown error';
}

/**
 * The repo name from a GitHub origin URL (ssh or https), or undefined when the
 * remote is not in one of the given orgs. With no orgs any owner matches, so a personal
 * setup maps its own repos. Compared case-insensitively.
 */
export function repoFromRemote(url: string, orgs: readonly string[] = DEFAULT_SETTINGS.orgs): string | undefined {
  const alt = orgs.length ? orgs.map((o) => o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') : '[A-Za-z0-9-]+';
  const m = new RegExp(`github\\.com[:/](?:${alt})/([A-Za-z0-9._-]+?)(?:\\.git)?/?$`, 'i').exec(url.trim());
  return m?.[1]?.toLowerCase();
}

interface RepoEntry {
  id?: unknown;
  path?: unknown;
  gitRemoteIdentity?: { remoteUrl?: unknown };
}

export interface OrcaOptions {
  exec?: OrcaExec;
  /** Candidate binary locations, checked in order. */
  candidates?: string[];
  now?: () => number;
  /** Fixture mode never spawns; `log` receives the argument array instead. */
  fixtures?: boolean;
  log?: (line: string) => void;
  /** Supplies the org and the agent list. */
  settings?: Settings;
  /** Fixture mode answers `cli` calls from this in-memory stand-in. */
  fake?: OrcaFake;
  /** Where profile launches write their prompt file. */
  dispatchDir?: string;
}

const BOT_TIMEOUT_MS = 15_000;
const ROUTE_OK_MS = 10 * 60_000;
const ROUTE_BAD_MS = 60_000;
const AGENTS_TIMEOUT_MS = 15_000;
const AGENTS_TTL_MS = 60_000;

/** A bot on this computer, or on the paired computer `clientId`. */
export interface BotAddress {
  name: string;
  clientId?: string;
}

/** A dispatch failure for the person who clicked. Orca's unknown-agent error says what to do instead. */
export function dispatchFailure(message: string, agent: string, host: string): string {
  if (/unknown (tui )?agent/i.test(message)) return `Orca on ${host} cannot start "${agent}". Pick an agent Orca lists there, then dispatch again.`;
  return `Dispatch failed: ${message}`;
}

/** Finds the `orca-ide` binary, maps issue repos to Orca repos per host, and starts worktrees. */
export class Orca {
  private readonly exec: OrcaExec;
  private readonly candidates: string[];
  private readonly now: () => number;
  private readonly fixtures: boolean;
  private readonly settings: Settings;
  private readonly log: (line: string) => void;
  /** Present in fixture mode only. */
  readonly fake: OrcaFake | undefined;
  private readonly dispatchDir: string | undefined;
  private bin: string | undefined;
  private detecting: Promise<string | undefined> | undefined;
  private checkedAt = -Infinity;
  private route: { until: number; problem: Promise<string | undefined> } | undefined;
  private readonly handoffs: HandoffIds;
  private readonly repos = new Map<string, { map: Map<string, string>; at: number }>();
  private readonly agentLists = new Map<string, { res: AgentsResponse; at: number }>();

  constructor(opts: OrcaOptions = {}) {
    this.exec = opts.exec ?? execBinary;
    this.candidates = opts.candidates ?? [join(homedir(), '.local', 'bin', 'orca-ide'), 'orca-ide'];
    this.now = opts.now ?? Date.now;
    this.handoffs = new HandoffIds(this.now);
    this.fixtures = opts.fixtures ?? false;
    this.dispatchDir = opts.dispatchDir;
    this.settings = opts.settings ?? DEFAULT_SETTINGS;
    this.log = opts.log ?? ((line) => console.log(line));
    this.fake = this.fixtures ? (opts.fake ?? new OrcaFake()) : undefined;
  }

  /**
   * Runs one `orca-ide` command on one host with an argument array. Every Orca call goes through
   * here. Fixture mode answers from memory and never spawns. Throws `OrcaUnavailable` when the CLI
   * is missing; other failures carry the CLI's own text.
   */
  async cli(args: string[], timeoutMs: number, host: string): Promise<string> {
    const full = hostArgs(args, host);
    if (this.fake) return this.fake.run(full);
    const bin = await this.resolve();
    if (!bin) throw new OrcaUnavailable();
    return this.exec(bin, full, timeoutMs);
  }

  /** Maps a host's Orca repo id to a lower-case GitHub repo name. Fixture ids carry the name after `fixture-`. */
  async repoNameOf(host: string): Promise<(repoId: string) => string | undefined> {
    if (this.fake) return (id) => (id.startsWith('fixture-') ? id.slice('fixture-'.length) : undefined);
    const byName = (await this.repoMap(host)) ?? new Map<string, string>();
    const byId = new Map([...byName].map(([name, id]) => [id, name]));
    return (id) => byId.get(id);
  }

  /** Detection runs at most once a minute. Electron launched from a launcher may have a short PATH. */
  async status(): Promise<OrcaStatus> {
    const agents = [...this.settings.orcaAgents];
    if (this.fixtures) return { available: true, agents };
    const bin = await this.resolve();
    return { available: bin !== undefined, agents: bin ? agents : [] };
  }

  /** A host's Orca repo id for a GitHub repo (`owner/name`, matched on its name), or undefined when that host does not know it. */
  async repoId(repo: string, host: string): Promise<string | undefined> {
    const name = repoName(repo).toLowerCase();
    if (this.fixtures) return `fixture-${name}`;
    return (await this.repoMap(host))?.get(name);
  }

  /** Lower-case names of the GitHub repos the hub's own Orca has; undefined in fixture mode, where every repo maps. */
  async mappedRepos(): Promise<string[] | undefined> {
    if (this.fixtures) return undefined;
    return [...((await this.repoMap(LOCAL_HOST))?.keys() ?? [])];
  }

  private async repoMap(host: string): Promise<Map<string, string> | undefined> {
    const bin = await this.resolve();
    if (!bin) return undefined;
    const cached = this.repos.get(host);
    if (cached && this.now() - cached.at <= REPO_TTL_MS) return cached.map;
    // A failed list keeps the last good map and is retried on the next call, not cached as empty.
    const fresh = await this.mapRepos(host);
    if (fresh) this.repos.set(host, { map: fresh, at: this.now() });
    return fresh ?? cached?.map;
  }

  async dispatch(b: DispatchBody, host: string): Promise<DispatchResult> {
    const id = await this.repoId(b.repo, host);
    if (!id) return { ok: false, message: host === LOCAL_HOST ? 'Repo not in Orca' : `Repo not in Orca on ${host}` };
    const args = dispatchArgs(id, b);
    if (this.fixtures) {
      this.log(`[fixture] orca-ide ${JSON.stringify(hostArgs(args, host))}`);
      return { ok: true, worktree: b.name };
    }
    try {
      const out = await this.cli(args, SPAWN_TIMEOUT_MS, host);
      const created = parseCreated(out, b.name);
      if (b.profile) {
        if (!created.worktreeId) return { ok: false, message: 'Orca created the worktree but did not say its id, so clauth was not started.' };
        await this.startClauth(b, b.profile, created.worktreeId, host);
      }
      return { ok: true, ...created };
    } catch (e) {
      if (e instanceof OrcaUnavailable) return { ok: false, message: e.message };
      this.logRaw('dispatch failed', e);
      if (timedOut(e)) return { ok: false, message: DISPATCH_TIMEOUT };
      const message = cliErrorMessage(e instanceof Error ? e.message : '');
      return { ok: false, message: dispatchFailure(message, b.agent, host) };
    }
  }

  /**
   * The agent CLIs Orca can start on `host`, from `orca-ide agent installed`. Never throws. A good
   * answer is kept for a minute; a failure is asked again on the next call.
   */
  async installedAgents(host: string): Promise<AgentsResponse> {
    const cached = this.agentLists.get(host);
    if (cached && this.now() - cached.at <= AGENTS_TTL_MS) return cached.res;
    try {
      const agents = parseInstalledAgents(await this.cli(['agent', 'installed', '--json'], AGENTS_TIMEOUT_MS, host));
      const res: AgentsResponse = { ok: true, host, agents };
      this.agentLists.set(host, { res, at: this.now() });
      return res;
    } catch (e) {
      this.logRaw(`agent list failed on ${host}`, e);
      return { ok: false, host, message: agentListFailure(e) };
    }
  }

  /**
   * The agent id to start on `host`: the requested one, or its current id when it is a legacy one.
   * Checked against what Orca detects there, or against Settings when Orca cannot say.
   */
  async agentFor(requested: string, host: string): Promise<{ ok: true; agent: string } | { ok: false; message: string }> {
    const detected = await this.installedAgents(host);
    const known = detected.ok ? detected.agents.map((a) => a.id) : this.settings.orcaAgents;
    const agent = resolveAgent(requested, known);
    return agent ? { ok: true, agent } : { ok: false, message: unknownAgentMessage(requested, host, known) };
  }

  /** This computer's Orca bots and its paired computers' bots, with any problem handing work to them. Never throws. */
  async bots(): Promise<BotsResponse> {
    const [list, handoffProblem] = await Promise.all([this.botList(), this.handoffProblem()]);
    return list.ok && handoffProblem ? { ...list, handoffProblem } : list;
  }

  private async botList(): Promise<BotsResponse> {
    try {
      return { ok: true, bots: parseBotList(await this.cli(['bot', 'list', '--json'], BOT_TIMEOUT_MS, LOCAL_HOST)) };
    } catch (e) {
      this.logRaw('bot list failed', e);
      return { ok: false, message: botListFailure(e) };
    }
  }

  /**
   * Why Orca would refuse a handoff, or undefined when the route works or Orca cannot say. Asked again
   * after ten minutes, so an Orca update that breaks the route shows before the next handoff.
   */
  handoffProblem(): Promise<string | undefined> {
    if (!this.route || this.now() >= this.route.until) {
      const route = { until: this.now() + ROUTE_OK_MS, problem: this.probeRoute() };
      this.route = route;
      void route.problem.then((problem) => {
        if (problem) route.until = this.now() + ROUTE_BAD_MS;
      });
    }
    return this.route.problem;
  }

  private async probeRoute(): Promise<string | undefined> {
    try {
      await this.cli(probeArgs(), BOT_TIMEOUT_MS, LOCAL_HOST);
      return undefined;
    } catch (e) {
      const problem = probeProblem(e);
      if (problem) this.logRaw('handoff route check failed', e);
      return problem;
    }
  }

  /** Mails one bot's Chat a handoff. `text` is the body, which Orca reads from `bodyFile`. Never throws. */
  async sendToBot(to: BotAddress, subject: string, text: string, bodyFile: string): Promise<{ ok: true } | { ok: false; message: string }> {
    // Orca carries mail to another computer only for an agent that can take the reply.
    if (to.clientId) return { ok: false, message: 'Nod can only hand off to bots on this computer. Pick another bot.' };
    const key = JSON.stringify([to.name, subject, text]);
    try {
      await this.cli(botSendArgs(to.name, subject, bodyFile, this.handoffs.take(key)), BOT_TIMEOUT_MS, LOCAL_HOST);
      this.handoffs.sent(key);
      return { ok: true };
    } catch (e) {
      if (outcomeLost(e)) this.handoffs.drop(key);
      this.logRaw(`bot handoff to ${to.name} failed`, e);
      return { ok: false, message: handoffFailure(e, to.name) };
    }
  }

  /** One log line with Orca's whole error. */
  private logRaw(what: string, e: unknown): void {
    this.log(`[orca] ${what}: ${JSON.stringify(e instanceof Error ? e.message : String(e))}`);
  }

  /** Starts an agent in an existing worktree on `host`. `name` is the worktree's name for the result. */
  async launch(b: DispatchBody, host: string, worktreeId: string, name: string): Promise<DispatchResult> {
    const args = launchArgs(worktreeId, b);
    if (this.fixtures) {
      this.log(`[fixture] orca-ide ${JSON.stringify(hostArgs(args, host))}`);
      return { ok: true, worktree: name, worktreeId };
    }
    try {
      if (b.profile) await this.startClauth(b, b.profile, worktreeId, host);
      else await this.cli(args, SPAWN_TIMEOUT_MS, host);
      return { ok: true, worktree: name, worktreeId };
    } catch (e) {
      if (e instanceof OrcaUnavailable) return { ok: false, message: e.message };
      this.logRaw('launch failed', e);
      if (timedOut(e)) return { ok: false, message: DISPATCH_TIMEOUT };
      const message = cliErrorMessage(e instanceof Error ? e.message : '');
      return { ok: false, message: dispatchFailure(message, b.agent, host) };
    }
  }

  /** Opens an Orca terminal in the worktree running `clauth start <profile>` with the prompt from a file. */
  private async startClauth(b: DispatchBody, profile: string, worktreeId: string, host: string): Promise<void> {
    const file = await writeBriefFile(withWrapUp(b.prompt), this.dispatchDir);
    await this.cli(clauthTerminalArgs(worktreeId, profile, clauthCommand(profile, file, b.model || undefined)), SPAWN_TIMEOUT_MS, host);
  }

  private async resolve(): Promise<string | undefined> {
    // Callers that arrive while a detection runs wait for it instead of reading an unset binary.
    if (this.detecting) return this.detecting;
    if (this.now() - this.checkedAt < DETECT_TTL_MS) return this.bin;
    this.checkedAt = this.now();
    this.detecting = this.detect()
      .then((bin) => {
        this.bin = bin;
        return bin;
      })
      .finally(() => {
        this.detecting = undefined;
      });
    return this.detecting;
  }

  private async detect(): Promise<string | undefined> {
    for (const c of this.candidates) {
      if (c.includes('/')) {
        try {
          await access(c, constants.X_OK);
          return c;
        } catch {
          continue;
        }
      }
      try {
        await this.exec(c, ['--help'], 10_000);
        return c;
      } catch {
        continue;
      }
    }
    return undefined;
  }

  /**
   * Undefined when `orca-ide repo list` fails. Orca reports each repo's remote; for a local repo
   * without one the origin is read with git. A remote host's paths are not on this disk.
   */
  private async mapRepos(host: string): Promise<Map<string, string> | undefined> {
    const map = new Map<string, string>();
    let list: RepoEntry[] = [];
    try {
      const parsed = JSON.parse(await this.cli(['repo', 'list', '--json'], 20_000, host)) as {
        result?: { repos?: RepoEntry[] };
      };
      list = parsed.result?.repos ?? [];
    } catch (e) {
      this.log(`[orca] repo list failed${host === LOCAL_HOST ? '' : ` on ${host}`}: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`);
      return undefined;
    }
    for (const r of list) {
      if (typeof r.id !== 'string') continue;
      const url = await this.remoteOf(r, host);
      const name = url ? repoFromRemote(url, this.settings.orgs) : undefined;
      if (name && !map.has(name)) map.set(name, r.id);
    }
    return map;
  }

  private async remoteOf(r: RepoEntry, host: string): Promise<string | undefined> {
    const reported = r.gitRemoteIdentity?.remoteUrl;
    if (typeof reported === 'string') return reported;
    if (host !== LOCAL_HOST || typeof r.path !== 'string') return undefined;
    try {
      return await this.exec('git', ['-C', r.path, 'remote', 'get-url', 'origin'], 10_000);
    } catch {
      return undefined;
    }
  }
}
