export interface LimitDecision {
  ok: boolean;
  retryAfter: number;
  reason?: string;
}

/**
 * Two sliding windows per client — a burst window and an hourly ceiling — plus
 * a process-wide ceiling on concurrent model calls. The local planner is not
 * rate-limited: it costs nothing and always answers.
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  private inFlight = 0;

  constructor(
    private readonly perMinute = 6,
    private readonly perHour = 40,
    private readonly maxConcurrent = 2,
  ) {}

  take(key: string, now = Date.now()): LimitDecision {
    const recent = (this.hits.get(key) ?? []).filter((stamp) => now - stamp < 60 * 60_000);
    const lastMinute = recent.filter((stamp) => now - stamp < 60_000);
    if (lastMinute.length >= this.perMinute) {
      return { ok: false, retryAfter: Math.ceil((60_000 - (now - lastMinute[0])) / 1000), reason: "burst limit" };
    }
    if (recent.length >= this.perHour) {
      return { ok: false, retryAfter: Math.ceil((60 * 60_000 - (now - recent[0])) / 1000), reason: "hourly limit" };
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 2000) this.sweep(now);
    return { ok: true, retryAfter: 0 };
  }

  /** Model calls only; returns false when the concurrent ceiling is reached. */
  acquireSlot(): boolean {
    if (this.inFlight >= this.maxConcurrent) return false;
    this.inFlight += 1;
    return true;
  }

  releaseSlot(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  private sweep(now: number): void {
    for (const [key, stamps] of this.hits) {
      if (stamps.every((stamp) => now - stamp >= 60 * 60_000)) this.hits.delete(key);
    }
  }
}

export const plannerLimiter = new RateLimiter();
