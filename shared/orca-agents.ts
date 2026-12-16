import { z } from 'zod';
import { botName, targetOptions, type BotsResponse, type TargetOption } from './orca-bots';
import { quoteInline } from './quoted-text';

/** One agent CLI Orca can start on a host, from `orca-ide agent installed --json`. */
export interface DetectedAgent {
  id: string;
  name: string;
  /** The user's default agent in Orca. */
  default: boolean;
}

/** `GET /api/orca/agents?host=`: the agents Orca can start there, or why it could not say. */
export type AgentsResponse = { ok: true; host: string; agents: DetectedAgent[] } | { ok: false; host: string; message: string };

export const agentId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,30}$/);

/** Ids from older Settings lists, mapped to the id Orca uses now. */
export const LEGACY_AGENTS: Readonly<Record<string, string>> = { gemini: 'antigravity' };

/** Reads `orca-ide agent installed --json`. Throws when the output is not that JSON. */
export function parseInstalledAgents(stdout: string): DetectedAgent[] {
  const json = JSON.parse(stdout) as { result?: { agents?: unknown } };
  const list = json.result?.agents;
  if (!Array.isArray(list)) throw new SyntaxError('Orca returned no agent list');
  return list.flatMap((raw): DetectedAgent[] => {
    const a = (raw ?? {}) as Record<string, unknown>;
    const id = agentId.safeParse(a.id);
    if (!id.success) return [];
    const name = typeof a.name === 'string' && a.name.trim() ? a.name.trim().slice(0, 40) : id.data;
    return [{ id: id.data, name, default: a.default === true }];
  });
}

/** The id Orca knows for `requested` among `known`: itself, or its current id when it is a legacy one. */
export function resolveAgent(requested: string, known: readonly string[]): string | undefined {
  if (known.includes(requested)) return requested;
  const mapped = LEGACY_AGENTS[requested];
  return mapped && known.includes(mapped) ? mapped : undefined;
}

/** Why a dispatch's agent cannot start on `host`, naming the ones that can. */
export const unknownAgentMessage = (agent: string, host: string, known: readonly string[]): string =>
  `Orca on ${host} has no agent "${agent}".${known.length ? ` It can start: ${known.join(', ')}.` : ''}`;

export interface AgentList {
  /** Agent ids in the order the select shows them. */
  ids: string[];
  /** The select's text per id: Orca's name for a detected agent. */
  labels: ReadonlyMap<string, string>;
  /** Orca's default agent on the host, when it reports one. */
  preferred?: string;
  /** Set when Orca could not list its agents and the Settings list shows instead. */
  note?: string;
}

/** The agents to offer on a host: what Orca detects there, or the Settings list with a note when it cannot say. */
export function agentList(res: AgentsResponse | undefined, saved: readonly string[]): AgentList {
  if (res?.ok && res.agents.length > 0) {
    const preferred = res.agents.find((a) => a.default)?.id;
    return {
      ids: res.agents.map((a) => a.id),
      labels: new Map(res.agents.map((a) => [a.id, a.name])),
      ...(preferred ? { preferred } : {}),
    };
  }
  const ids = [...new Set(saved)];
  const why = res === undefined ? undefined : res.ok ? `Orca on ${res.host} lists no agents.` : `Could not read agents from Orca on ${res.host}: ${res.message}`;
  return { ids, labels: new Map(ids.map((id) => [id, id])), ...(why ? { note: `${why} Showing the list from Settings.` } : {}) };
}

export interface BotChoices {
  options: TargetOption[];
  /** Why no bot can be picked, or why a handoff would be refused, for a short note under the mode switch. */
  note?: string;
}

/**
 * The bots an issue can be handed to. They are the ones Hand to offers a finding, so a paired
 * computer's bots are left out here too.
 */
export function botChoices(res: BotsResponse | undefined): BotChoices {
  if (!res) return { options: [] };
  if (!res.ok) return { options: [], note: `Bots unavailable: ${res.message}` };
  const options = targetOptions(res, '', false, '');
  const note =
    options.length === 0 ? 'Orca has no bots on this computer.' : options.every((o) => o.paused) ? 'Every Orca bot is paused.' : res.handoffProblem;
  return { options, ...(note ? { note } : {}) };
}

/** What a handed prompt is about. It sets the subject and the link. */
export type HandoffKind = 'issue' | 'pr';

/** The request body of `POST /api/orca/issue-handoff` and `pr-handoff`: one prompt, mailed to one bot. */
export const promptHandoffBody = z.object({
  repo: z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/),
  number: z.number().int().positive(),
  title: z.string().max(300),
  bot: botName,
  clientId: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/).optional(),
  prompt: z.string().min(1).max(12000),
});
export type PromptHandoff = z.infer<typeof promptHandoffBody>;

const WORD: Record<HandoffKind, string> = { issue: 'Issue', pr: 'PR' };
const PAGE: Record<HandoffKind, string> = { issue: 'issues', pr: 'pull' };
const SUBJECT_TITLE_MAX = 100;

/** `Issue acme/api#12: "Fix the export"`. The title is quoted, since other people wrote it. */
export const promptHandoffSubject = (kind: HandoffKind, h: Pick<PromptHandoff, 'repo' | 'number' | 'title'>): string =>
  `${WORD[kind]} ${h.repo}#${h.number}${h.title.trim() ? `: ${quoteInline(h.title, SUBJECT_TITLE_MAX)}` : ''}`;

/** The prompt as the dialog shows it, with the issue or PR link added when an edit removed it. */
export function promptHandoffText(kind: HandoffKind, h: Pick<PromptHandoff, 'repo' | 'number' | 'prompt'>): string {
  const url = `https://github.com/${h.repo}/${PAGE[kind]}/${h.number}`;
  const prompt = h.prompt.trim();
  return prompt.includes(url) ? prompt : `${prompt}\n\n${WORD[kind]}: ${url}`;
}
