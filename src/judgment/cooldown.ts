import { waitForRetry } from './retry.ts';

export type JevTiming = { now?: () => number; sleep?: (ms: number, signal: AbortSignal) => Promise<void> };
export type JevWait = { retryAt: string; probing: boolean };
export type JevGateEvent = { type: 'state'; wait: JevWait | null }
  | { type: 'throttle'; round: number; wait: JevWait }
  | { type: 'answered' };

type Receipt = { httpStatus: number | null; retryAfterMs: number | null; answered: boolean; cancelled: boolean };

export class JevCooldown {
  private deadline: number | null = null;
  private probing = false;
  private round = 0;
  private fallbackStep = 0;
  private fallback: number | null = null;
  private listeners = new Set<(event: JevGateEvent) => void>();
  readonly now: () => number;
  private readonly sleep: NonNullable<JevTiming['sleep']>;

  constructor(timing: JevTiming = {}) {
    this.now = timing.now ?? Date.now;
    this.sleep = timing.sleep ?? waitForRetry;
  }

  state(): JevWait | null {
    return this.deadline === null ? null : { retryAt: new Date(this.deadline).toISOString(), probing: this.probing };
  }

  subscribe(listener: (event: JevGateEvent) => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(event: JevGateEvent) { for (const listener of this.listeners) listener(event); }

  blocked(): JevWait | null {
    return this.probing || (this.deadline !== null && this.deadline > this.now()) ? this.state() : null;
  }

  admit(): JevWait | ((receipt: Receipt) => JevWait | null) {
    const blocked = this.blocked();
    if (blocked) return blocked;
    const probe = this.deadline !== null;
    if (probe) {
      this.probing = true;
      this.emit({ type: 'state', wait: this.state() });
    }
    return ({ httpStatus, retryAfterMs, answered, cancelled }) => {
      const previous = this.deadline;
      if (probe) this.probing = false;
      const now = this.now();
      const throttle = httpStatus === 429 && (previous === null || probe);
      if (httpStatus === 429) {
        if (throttle) { this.round++; this.fallback = null; }
        const provided = retryAfterMs === null ? NaN : Math.max(1000, retryAfterMs);
        const delay = Number.isFinite(new Date(now + provided).getTime()) ? provided
          : (this.fallback ??= [2000, 4000, 8000, 16_000, 30_000][this.fallbackStep++] ?? 60_000);
        this.deadline = Math.max(this.deadline ?? 0, now + delay);
      } else if (probe && !cancelled && (this.deadline ?? 0) <= now) {
        this.deadline = null;
        this.round = 0;
        this.fallbackStep = 0;
        this.fallback = null;
      }
      const wait = this.state();
      if (this.deadline !== previous || probe) this.emit({ type: 'state', wait });
      if (throttle) this.emit({ type: 'throttle', round: this.round, wait: wait! });
      if (answered) this.emit({ type: 'answered' });
      return wait;
    };
  }

  async wait(signal: AbortSignal, onWait?: (wait: JevWait) => void) {
    while (!signal.aborted && this.deadline !== null) {
      const deadline = this.deadline;
      const delay = deadline - this.now();
      if (!this.probing && delay <= 0) return;
      onWait?.(this.state()!);
      if (signal.aborted) return;
      const timer = new AbortController();
      let wake!: () => void;
      const changed = new Promise<void>(resolve => { wake = resolve; });
      const unsubscribe = this.subscribe(event => { if (event.type === 'state') wake(); });
      const abortSleep = () => { wake(); timer.abort(); };
      signal.addEventListener('abort', abortSleep, { once: true });
      let slept = false;
      try {
        if (this.probing) await changed;
        else {
          const sleep = this.sleep(delay, timer.signal).then(() => { slept = true; }, () => {});
          await Promise.race([changed, sleep]);
        }
      } finally {
        unsubscribe();
        signal.removeEventListener('abort', abortSleep);
        timer.abort();
      }
      if (signal.aborted) return;
      if (this.probing || this.deadline !== deadline || !slept) continue;
      if (this.now() < deadline) {
        this.deadline = this.now();
        this.emit({ type: 'state', wait: this.state() });
      }
      return;
    }
  }
}
