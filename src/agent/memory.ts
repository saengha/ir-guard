import type { PlanTurn } from "./types.ts";

/**
 * Short-lived per-visitor memory: what was asked, what the guard decided, and
 * which rules fired. It is bounded in both directions — six turns and a
 * thirty-minute TTL — so the prompt can carry context without growing, and a
 * visitor who leaves takes their trace with them.
 */
export class SessionMemory {
  private readonly store = new Map<string, { turns: PlanTurn[]; seenAt: number }>();

  constructor(
    private readonly ttlMs = 30 * 60_000,
    private readonly maxTurns = 6,
  ) {}

  turns(sessionId?: string, now = Date.now()): PlanTurn[] {
    if (!sessionId) return [];
    const entry = this.store.get(sessionId);
    if (!entry) return [];
    if (now - entry.seenAt > this.ttlMs) {
      this.store.delete(sessionId);
      return [];
    }
    return entry.turns;
  }

  record(sessionId: string | undefined, turn: PlanTurn, now = Date.now()): void {
    if (!sessionId) return;
    this.sweep(now);
    const entry = this.store.get(sessionId) ?? { turns: [], seenAt: now };
    entry.turns.push(turn);
    if (entry.turns.length > this.maxTurns) entry.turns.splice(0, entry.turns.length - this.maxTurns);
    entry.seenAt = now;
    this.store.set(sessionId, entry);
  }

  size(): number {
    return this.store.size;
  }

  private sweep(now: number): void {
    if (this.store.size < 500) return;
    for (const [key, entry] of this.store) if (now - entry.seenAt > this.ttlMs) this.store.delete(key);
  }
}

export const sessionMemory = new SessionMemory();
