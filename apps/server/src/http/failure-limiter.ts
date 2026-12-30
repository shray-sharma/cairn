/**
 * Counts failed attempts in a sliding window. Once `max` failures are seen,
 * every attempt is refused until the oldest failure leaves the window.
 * Global, not per-IP: there is one user, and all traffic arrives via Tailscale.
 */
export class FailureLimiter {
  private failures: number[] = [];
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  isBlocked(now: Date): boolean {
    this.prune(now);
    return this.failures.length >= this.max;
  }

  recordFailure(now: Date): void {
    this.prune(now);
    this.failures.push(now.getTime());
  }

  private prune(now: Date) {
    const cutoff = now.getTime() - this.windowMs;
    this.failures = this.failures.filter((t) => t > cutoff);
  }
}
