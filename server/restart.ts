import { RESTART_EXIT_CODE, type RestartMode } from '../shared/settings-save';
import type { LogSink } from './request-log';

/** What the settings route calls after a successful write. `run` must not block the response. */
export interface Restarter {
  mode: Exclude<RestartMode, 'none'>;
  run(): void;
}

/** Lets the response reach the browser before the process goes away. */
const FLUSH_MS = 250;

/**
 * The plain server (`pnpm start`, `pnpm serve`) has no supervisor of its own, so it logs one line
 * and exits with `RESTART_EXIT_CODE`, a failure status. `scripts/nod.service` (`Restart=on-failure`)
 * brings it back; without a supervisor the user starts it again.
 */
export function exitRestarter(
  log: LogSink = console.log,
  exit: (code: number) => void = (code) => process.exit(code),
): Restarter {
  return {
    mode: 'exit',
    run: () => {
      log(`[settings] saved. Nod is stopping (exit code ${RESTART_EXIT_CODE}); start it again to apply.`);
      setTimeout(() => exit(RESTART_EXIT_CODE), FLUSH_MS).unref();
    },
  };
}

/** How long the relaunch waits for this instance to exit before starting the next one anyway. */
const RELAUNCH_WAIT_TENTHS = 300;

/**
 * Starts the AppImage file again once `pid` exits. The binary on the mount goes away on quit and
 * may be older than the file, so it runs the file itself. `app.relaunch` cannot: its helper sets
 * no_new_privs, so the setuid `fusermount` fails and the new AppImage exits before it opens.
 * Waiting for the exit keeps the new instance from losing the single-instance lock to this one.
 */
export function appImageRelaunch(appImage: string, argv: readonly string[], pid: number): { command: string; args: string[] } {
  const script = `i=0; while kill -0 "$0" 2>/dev/null && [ $i -lt ${RELAUNCH_WAIT_TENTHS} ]; do sleep 0.1; i=$((i+1)); done; exec "$@"`;
  return { command: '/bin/sh', args: ['-c', script, String(pid), appImage, ...argv.slice(1)] };
}

/**
 * The service under systemd: quit, and `Restart=always` starts it again. Relaunching itself as
 * well would start a second copy outside the unit, which takes the port and leaves the unit
 * failing on EADDRINUSE until that copy dies.
 */
export function supervisedRestarter(quit: () => void): Restarter {
  return { mode: 'relaunch', run: () => setTimeout(quit, FLUSH_MS).unref() };
}

/** systemd sets `INVOCATION_ID` for every process a unit starts. */
export const underSystemd = (env: NodeJS.ProcessEnv = process.env): boolean => (env.INVOCATION_ID ?? '') !== '';

/** The Electron app: relaunch the same command line, then quit this instance. */
export function relaunchRestarter(relaunch: () => void, quit: () => void): Restarter {
  return {
    mode: 'relaunch',
    run: () => {
      relaunch();
      setTimeout(quit, FLUSH_MS).unref();
    },
  };
}
