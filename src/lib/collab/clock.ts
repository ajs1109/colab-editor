// Time and randomness are injected so that tests can replay a failure from its seed.

export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Lets promise chains started by a timer finish before the next timer runs. */
export async function flushMicrotasks() {
  for (let i = 0; i < 20; i++) await null;
}

/** A clock that only moves when told to. Timers due at the same time run in creation order. */
export class ManualClock implements Clock {
  private time = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now() {
    return this.time;
  }

  setTimeout(callback: () => void, ms: number) {
    const id = this.nextId++;
    this.timers.set(id, { at: this.time + Math.max(0, ms), callback });
    return id;
  }

  clearTimeout(handle: unknown) {
    this.timers.delete(handle as number);
  }

  get pendingTimers() {
    return this.timers.size;
  }

  async advance(ms: number) {
    const end = this.time + ms;
    await flushMicrotasks();
    for (;;) {
      let nextId = 0;
      let nextAt = Infinity;
      this.timers.forEach(({ at }, id) => {
        if (at < nextAt) {
          nextAt = at;
          nextId = id;
        }
      });
      if (nextAt > end) break;
      const { callback } = this.timers.get(nextId)!;
      this.timers.delete(nextId);
      this.time = nextAt;
      callback();
      await flushMicrotasks();
    }
    this.time = end;
  }
}

/** Seeded replacement for Math.random (mulberry32). */
export function seededRandom(seed: number): () => number {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
