import type { PollResult, Provider } from './provider';
import { clampSyncDelay, MAX_SYNC_DELAY_MS, MIN_DELAY_MS, nextDelay, syncDelay } from './sync-delay';

const NUDGE_GAP_MS = 10_000;
/** Upper bound for one poll attempt so a hung provider cannot stall the loop past 2 minutes. */
export const POLL_TIMEOUT_MS = 90_000;
/** Chunk long waits so a system sleep/wake jump recovers within 30 s of waking. */
const TIMER_SLICE_MS = 30_000;
const MIN_RECOVERY_WAIT_MS = 1_000;

export interface SyncLoopOptions {
  now?: () => number;
  pollTimeoutMs?: number;
}

/**
 * The only timer that reaches GitHub. Clients read the provider's saved lists and
 * get change notices over `/api/events`, so the cost does not grow with the clients.
 * The wait steps up while nothing changes, resets when something does, and never exceeds 2 minutes.
 */
export class SyncLoop {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private polled = false;
  private ticking = false;
  private lastTickAt = 0;
  private nextAt = 0;
  private runId = 0;
  /** The current step, before the budget stretch. */
  private step: number = MIN_DELAY_MS;
  /** Polls that failed in a row. */
  failures = 0;
  private readonly now: () => number;
  private readonly pollTimeoutMs: number;

  constructor(
    private readonly provider: Pick<Provider, 'poll' | 'budget'>,
    private readonly log: (line: string) => void = console.error,
    opts: SyncLoopOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.pollTimeoutMs = Math.min(Math.max(1, opts.pollTimeoutMs ?? POLL_TIMEOUT_MS), MAX_SYNC_DELAY_MS);
  }

  private pollWithTimeout(): Promise<PollResult> {
    let timer: NodeJS.Timeout | undefined;
    const run = this.provider.poll('delta');
    // Swallow a late rejection if the timeout wins first.
    void run.catch(() => undefined);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`poll timed out after ${this.pollTimeoutMs}ms`)), this.pollTimeoutMs);
      timer.unref();
    });
    return Promise.race([run, timeout]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }

  /** One delta poll. The provider upgrades it to the hourly full sweep when due. A failed poll keeps the step. */
  async tick(): Promise<void> {
    this.ticking = true;
    this.lastTickAt = this.now();
    try {
      const { changed } = await this.pollWithTimeout();
      // The first poll only sets the baseline, so the first wait is the start step.
      this.step = this.polled ? nextDelay(this.step, changed) : MIN_DELAY_MS;
      this.polled = true;
      this.failures = 0;
    } catch (e) {
      this.failures += 1;
      this.log(`[sync] ${e instanceof Error ? e.message : 'poll failed'}`);
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Polls now because someone is looking, unless a poll ran in the last 10 s or is running.
   * The schedule restarts from the first step, so fresh attention gets fresh data.
   */
  nudge(): boolean {
    if (!this.running || this.ticking || this.now() - this.lastTickAt < NUDGE_GAP_MS) return false;
    this.clearTimer();
    this.runId += 1;
    this.step = MIN_DELAY_MS;
    void this.next(this.runId);
    return true;
  }

  private wait(): number {
    let base: number;
    try {
      const budget = this.provider.budget();
      base = syncDelay(this.step, budget?.remaining, budget?.limit);
    } catch {
      base = clampSyncDelay(this.step);
    }
    const elapsed = Math.max(0, this.now() - this.lastTickAt);
    const cap = Math.max(MIN_RECOVERY_WAIT_MS, MAX_SYNC_DELAY_MS - elapsed);
    return Math.min(base, cap);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(id: number, delayMs: number): void {
    this.nextAt = this.now() + delayMs;
    this.arm(id);
  }

  private arm(id: number): void {
    if (!this.running || id !== this.runId) return;
    this.clearTimer();
    const remaining = this.nextAt - this.now();
    if (remaining <= 0) {
      void this.next(id);
      return;
    }
    const slice = Math.min(remaining, TIMER_SLICE_MS);
    this.timer = setTimeout(() => {
      if (!this.running || id !== this.runId) return;
      if (this.now() >= this.nextAt) void this.next(id);
      else this.arm(id);
    }, slice);
    this.timer.unref();
  }

  private async next(id: number): Promise<void> {
    await this.tick();
    if (!this.running || id !== this.runId) return;
    this.schedule(id, this.wait());
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.runId += 1;
    void this.next(this.runId);
  }

  stop(): void {
    this.running = false;
    this.runId += 1;
    this.clearTimer();
  }
}
