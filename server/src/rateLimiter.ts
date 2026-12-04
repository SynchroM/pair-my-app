export interface IpRateLimiterOptions {
  maxAttempts: number;
  windowMs: number;
  cooldownMs: number;
  now?: () => number;
  maxEntries?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

interface RateLimitEntry {
  count: number;
  windowStartedAt: number;
  cooldownUntil: number | undefined;
}

const DEFAULT_MAX_ENTRIES = 10_000;

export class IpRateLimiter {
  private readonly entries = new Map<string, RateLimitEntry>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(options: IpRateLimiterOptions) {
    if (!Number.isInteger(options.maxAttempts) || options.maxAttempts < 1) {
      throw new Error(`Invalid maxAttempts: ${options.maxAttempts}`);
    }
    this.maxAttempts = options.maxAttempts;
    this.windowMs = options.windowMs;
    this.cooldownMs = options.cooldownMs;
    this.now = options.now ?? Date.now;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  }

  checkAndConsume(key: string): RateLimitDecision {
    const currentTime = this.now();
    const existing = this.entries.get(key);

    if (existing?.cooldownUntil !== undefined) {
      if (currentTime < existing.cooldownUntil) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((existing.cooldownUntil - currentTime) / 1000)),
        };
      }
      this.entries.delete(key);
    }

    const active = this.entries.get(key);
    if (!active || currentTime - active.windowStartedAt >= this.windowMs) {
      this.pruneIfNeeded(currentTime);
      this.entries.set(key, {
        count: 1,
        windowStartedAt: currentTime,
        cooldownUntil: this.maxAttempts <= 1 ? currentTime + this.cooldownMs : undefined,
      });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    active.count += 1;
    if (active.count >= this.maxAttempts) {
      active.cooldownUntil = currentTime + this.cooldownMs;
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }

  private pruneIfNeeded(currentTime: number): void {
    if (this.entries.size < this.maxEntries) {
      return;
    }

    for (const [key, entry] of this.entries.entries()) {
      const expired =
        entry.cooldownUntil !== undefined
          ? currentTime >= entry.cooldownUntil
          : currentTime - entry.windowStartedAt >= this.windowMs;
      if (expired) {
        this.entries.delete(key);
      }
    }

    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.entries.delete(oldestKey);
    }
  }
}
