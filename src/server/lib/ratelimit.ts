export class RateLimiter {
  private hits = new Map<string, { start: number; count: number }>();

  constructor(
    private windowMs: number,
    private max: number,
    private now: () => number,
  ) {}

  take(key: string): number {
    const t = this.now();
    const entry = this.hits.get(key);
    if (!entry || t - entry.start >= this.windowMs) {
      this.hits.set(key, { start: t, count: 1 });
      if (this.hits.size > 50_000) this.prune(t);
      return 0;
    }
    entry.count++;
    return entry.count > this.max ? entry.start + this.windowMs - t : 0;
  }

  private prune(t: number) {
    for (const [k, v] of this.hits) if (t - v.start >= this.windowMs) this.hits.delete(k);
  }
}
