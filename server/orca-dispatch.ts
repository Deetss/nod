import { z } from 'zod';
import { effortLevel, modelId } from '../shared/agent-models';
import { profileName } from '../shared/clauth';
import { agentId } from '../shared/orca-agents';
import { hostName } from '../shared/orca-hosts';
import { DEFAULT_SETTINGS } from '../shared/settings';
import { REPO_RE } from './provider';

/**
 * The dispatch request schema. `agents` limits the agent to those ids; without it any well-formed id
 * passes and the route checks it against the agents Orca detects on the host.
 */
export const dispatchBodyFor = (agents?: readonly string[]) => z.object({
  repo: z.string().regex(REPO_RE),
  number: z.number().int().positive(),
  agent: agentId.refine((a) => !agents || agents.includes(a), 'Unknown agent'),
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,60}$/),
  baseBranch: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/)
    .refine((v) => !v.includes('..') && !v.endsWith('/'), 'Invalid branch name')
    .optional(),
  // A leading dash could be read as a CLI flag.
  prompt: z.string().min(1).max(12000).refine((v) => !v.trimStart().startsWith('-'), 'Prompt must not start with a dash'),
  /** PR mode: `number` is a PR and `baseBranch` is its head ref. */
  pr: z.boolean().optional(),
  /** The Orca host to create the worktree on. Absent: the repo's host, the default host, then `local`. */
  host: hostName.optional(),
  /** `''` is the harness default. Absent (a phone dispatch) means the model last chosen for the agent. */
  model: z.union([z.literal(''), modelId]).optional(),
  effort: effortLevel.optional(),
  /** PR mode: create a new worktree even when one already exists for the PR. */
  newWorktree: z.boolean().optional(),
  /**
   * The clauth profile to launch under, in an Orca terminal. `null` launches as before and clears the
   * repo's saved pick. Absent (a phone dispatch) means the repo's saved pick, when it is still usable.
   */
  profile: profileName.nullable().optional(),
})
  .refine((b) => !b.pr || b.baseBranch !== undefined, { message: 'PR mode needs the head branch', path: ['baseBranch'] })
  .refine((b) => !b.effort || !!b.model, { message: 'Effort needs a model', path: ['effort'] });

/** The schema with the default agent list. */
export const dispatchBody = dispatchBodyFor(DEFAULT_SETTINGS.orcaAgents);
export type DispatchBody = z.infer<typeof dispatchBody>;

export interface Dispatched {
  worktree: string;
  path?: string;
  /** Orca's id for the worktree, when the CLI reports it. */
  worktreeId?: string;
}

export type DispatchResult = ({ ok: true } & Dispatched) | { ok: false; message: string };

const WRAP_UP_MARK = '## When you finish (Nod)';

/**
 * Closes every dispatched prompt, so a finished session files itself instead of lingering in
 * Orca's sidebar. Only a session with a real question stays unread.
 */
export const WRAP_UP = [
  WRAP_UP_MARK,
  'Leave this workspace tidy so it does not wait on the user for nothing.',
  '- If nothing needs the user: save a session log and compact if your harness can (Claude Code: /compress), then run',
  '  `orca-ide worktree set --worktree current --workspace-status <status> --read --comment "<one-line outcome>"`',
  '  with status `in-review` when a PR now waits for review, otherwise `completed`. Then stop.',
  '- If something needs the user: run `orca-ide worktree set --worktree current --unread --comment "<the decision or blocker>"`,',
  '  end your reply with that one question, and wait.',
  '- Never remove the worktree or close terminals. The user does that.',
].join('\n');

/** The prompt with the wrap-up appended once. A prompt that already carries it, as on a retry, is left alone. */
export const withWrapUp = (prompt: string): string =>
  prompt.includes(WRAP_UP_MARK) ? prompt : `${prompt.trimEnd()}\n\n${WRAP_UP}`;

/** `--model` and `--effort`, or nothing for the harness default. Orca rejects `--effort` without `--model`. */
function modelArgs(b: DispatchBody): string[] {
  if (!b.model) return [];
  return ['--model', b.model, ...(b.effort ? ['--effort', b.effort] : [])];
}

/** The agent, prompt and model for `worktree create`. A profile dispatch starts no agent there: its terminal does. */
function agentArgs(b: DispatchBody): string[] {
  return b.profile ? [] : ['--agent', b.agent, '--prompt', withWrapUp(b.prompt), ...modelArgs(b)];
}

const SAFE_PATH = /^[A-Za-z0-9._/-]+$/;

/**
 * The shell line an Orca terminal runs to start claude under a clauth profile. The prompt is read
 * from a file so issue text never becomes shell syntax; the profile and model are validated names.
 */
export function clauthCommand(profile: string, promptFile: string, model?: string): string {
  if (!profileName.safeParse(profile).success) throw new Error('Bad profile name');
  if (!SAFE_PATH.test(promptFile)) throw new Error('Bad prompt path');
  if (model && !/^[A-Za-z0-9._:/[\]-]+$/.test(model)) throw new Error('Bad model id');
  const modelPart = model ? ` --model '${model}'` : '';
  return `clauth start ${profile}${modelPart} "$(cat '${promptFile}')"`;
}

/** `orca-ide terminal create` arguments for a profile launch in a worktree. */
export function clauthTerminalArgs(worktreeId: string, profile: string, command: string): string[] {
  return ['terminal', 'create', '--worktree', `id:${worktreeId}`, '--title', `clauth ${profile}`, '--command', command, '--json'];
}

/** `orca-ide worktree create` arguments. Every value is its own array entry. The prompt gets the wrap-up. */
export function dispatchArgs(repoId: string, b: DispatchBody): string[] {
  // PR mode starts on the PR head; `--issue` is never passed with `--pr`. The
  // head ref usually exists only on the remote, and git cannot base a worktree
  // on a bare remote-only name, so the base is `origin/<headRef>`.
  if (b.pr) {
    return [
      'worktree',
      'create',
      '--repo',
      `id:${repoId}`,
      '--name',
      b.name,
      '--pr',
      String(b.number),
      '--base-branch',
      `origin/${b.baseBranch ?? ''}`,
      ...agentArgs(b),
      '--no-parent',
      '--json',
    ];
  }
  const args = [
    'worktree',
    'create',
    '--repo',
    `id:${repoId}`,
    '--name',
    b.name,
    '--issue',
    String(b.number),
    ...agentArgs(b),
  ];
  if (b.baseBranch) args.push('--base-branch', b.baseBranch);
  args.push('--no-parent', '--json');
  return args;
}

/** `orca-ide agent launch` arguments: a new agent in an existing worktree, with the same prompt and model. */
export function launchArgs(worktreeId: string, b: DispatchBody): string[] {
  return ['agent', 'launch', '--agent', b.agent, '--worktree', `id:${worktreeId}`, '--prompt', withWrapUp(b.prompt), ...modelArgs(b), '--json'];
}

/** Pulls the worktree name, path and id out of the CLI's JSON; falls back to the requested name. */
export function parseCreated(stdout: string, fallback: string): Dispatched {
  try {
    const parsed = JSON.parse(stdout) as { result?: unknown };
    const result = (parsed.result ?? parsed) as Record<string, unknown>;
    const wt = (typeof result.worktree === 'object' && result.worktree !== null ? result.worktree : result) as Record<
      string,
      unknown
    >;
    const worktree = [wt.displayName, wt.name, wt.branch].find((v): v is string => typeof v === 'string' && v !== '');
    const path = typeof wt.path === 'string' ? wt.path : undefined;
    const worktreeId = [wt.worktreeId, wt.id].find((v): v is string => typeof v === 'string' && v !== '');
    return { worktree: worktree ?? fallback, ...(path ? { path } : {}), ...(worktreeId ? { worktreeId } : {}) };
  } catch {
    return { worktree: fallback };
  }
}
