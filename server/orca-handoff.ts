import { randomUUID } from 'node:crypto';
import { OrcaUnavailable, timedOut } from './orca-exec';

/**
 * The name Nod sends under. Orca takes a program's own name here, and refuses a send that names no
 * one. It matches no terminal or chat, so Nod never acts as one, and Orca refuses replies to it.
 */
export const NOD_SENDER = 'nod';

/** No bot has this name, so a send to it tests the route and reaches no one. */
const PROBE_BOT = 'nod-route-check';

const REFUSING = 'Orca is refusing messages from Nod. Update Nod, then retry.';

/** `orca-ide orchestration send` arguments for a handoff to one local bot. Every value is its own entry. */
export function botSendArgs(name: string, subject: string, bodyFile: string, requestId: string): string[] {
  return [
    'orchestration',
    'send',
    '--from',
    NOD_SENDER,
    '--to',
    `bot:${name}`,
    '--type',
    'handoff',
    '--subject',
    subject,
    '--body-file',
    bodyFile,
    '--retry-request',
    requestId,
    '--json',
  ];
}

export const probeArgs = (): string[] => [
  'orchestration',
  'send',
  '--from',
  NOD_SENDER,
  '--to',
  `bot:${PROBE_BOT}`,
  '--type',
  'handoff',
  '--subject',
  'Route check',
  '--body',
  'Route check',
  '--json',
];

const textOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const orcaDown = (text: string): boolean => /runtime_unavailable|not running|not connected/i.test(text);
const DOWN = 'Orca is not reachable. Start Orca, or check that orca-ide is installed.';

/** Why the bot list failed, worded for the person who clicked. */
export function botListFailure(e: unknown): string {
  if (e instanceof OrcaUnavailable || orcaDown(textOf(e))) return DOWN;
  if (timedOut(e)) return 'Orca did not answer in time.';
  return 'Orca did not return its bot list. The log has the reason.';
}

/** Why a host's agent list failed, worded for the person who clicked. */
export function agentListFailure(e: unknown): string {
  if (e instanceof OrcaUnavailable || orcaDown(textOf(e))) return DOWN;
  if (timedOut(e)) return 'Orca did not answer in time.';
  return 'Orca did not return its agent list. The log has the reason.';
}

/** Orca cannot say whether an earlier send with this id landed, and never will. */
export const outcomeLost = (e: unknown): boolean => /operation_unknown/.test(textOf(e));

/** Why a handoff to `name` failed, worded for the person who clicked. */
export function handoffFailure(e: unknown, name: string): string {
  const text = textOf(e);
  if (e instanceof OrcaUnavailable) return DOWN;
  if (timedOut(e) || /runtime_timeout/.test(text)) return 'Not confirmed: Orca did not answer in time. Retry is safe and will not send twice.';
  if (outcomeLost(e)) return `Not confirmed: ${name} may already have it. Check its chat in Orca before you retry.`;
  if (orcaDown(text)) return DOWN;
  if (/no_active_sender_terminal/.test(text)) return REFUSING;
  if (/no bot named|bot_not_found/i.test(text)) return `Orca has no bot named ${name}. Pick another bot.`;
  if (/is paused|bot_paused/i.test(text)) return `${name} is paused. Unpause it in Orca, or pick another bot.`;
  if (/bots are off|bots_disabled/i.test(text)) return 'Bots are off in Orca. Turn them on, then retry.';
  return 'Orca did not take the message. Retry, or check the Nod log for the reason.';
}

/**
 * Reads the answer to `probeArgs`. A refusal that names the probe bot got past the sender check, so
 * the route works. Orca being down or slow says nothing about the route.
 */
export function probeProblem(e: unknown): string | undefined {
  const text = textOf(e);
  if (e instanceof OrcaUnavailable || timedOut(e) || /runtime_timeout/.test(text) || orcaDown(text)) return undefined;
  return text.includes(PROBE_BOT) ? undefined : REFUSING;
}

/** Long enough to cover a retry after a lost response; after it, the same findings are a new handoff. */
const SENT_MS = 10 * 60_000;
const UNSENT_MS = 24 * 60 * 60_000;

/**
 * One request id per message. Orca replays the first result for a repeated id, so a retry of the same
 * message never reaches the bot twice.
 */
export class HandoffIds {
  private readonly ids = new Map<string, { id: string; until: number }>();

  constructor(private readonly now: () => number) {}

  take(key: string): string {
    for (const [k, v] of this.ids) if (v.until <= this.now()) this.ids.delete(k);
    const id = this.ids.get(key)?.id ?? randomUUID();
    this.ids.set(key, { id, until: this.now() + UNSENT_MS });
    return id;
  }

  sent(key: string): void {
    const cur = this.ids.get(key);
    if (cur) this.ids.set(key, { ...cur, until: this.now() + SENT_MS });
  }

  drop(key: string): void {
    this.ids.delete(key);
  }
}
