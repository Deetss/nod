import { execFile } from 'node:child_process';

const RAW_ERROR_MAX = 4000;

/** Runs a binary with an argument array and no shell. Resolves stdout. */
export type OrcaExec = (bin: string, args: string[], timeoutMs: number) => Promise<string>;

/**
 * The environment without Orca's own variables. Nod started from an Orca terminal inherits that
 * terminal's identity, and a command run with it would act as that terminal.
 */
const withoutOrca = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('ORCA_')));

export const execBinary: OrcaExec = (bin, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: withoutOrca(process.env) }, (err, stdout, stderr) => {
      if (err) {
        const text = (stderr || stdout || err.message).trim().slice(0, RAW_ERROR_MAX);
        return reject(Object.assign(new Error(text), { timedOut: err.killed === true }));
      }
      resolve(stdout);
    });
  });

/** The CLI is not installed or Orca is not running. */
export class OrcaUnavailable extends Error {
  constructor() {
    super('Orca is not available');
  }
}

/** True when `execBinary` killed the command at its timeout, so the outcome is unknown. */
export const timedOut = (e: unknown): boolean => (e as { timedOut?: boolean } | undefined)?.timedOut === true;
