/** Monotonic, process-local proof. Gaps, busy evidence and unknowns reset the full interval. */
export class ContinuousIdle {
  private since: number | undefined;
  private previous: number | undefined;
  constructor(private readonly threshold = 24 * 60 * 60 * 1000, private readonly maxGap = 45000) {}
  reset(): void { this.since = undefined; this.previous = undefined; }
  sample(eligible: boolean, now: number) {
    if (!Number.isFinite(now) || now < 0) throw new Error("Invalid monotonic sample");
    if (!eligible || this.previous === undefined || now < this.previous || now - this.previous > this.maxGap) this.since = undefined;
    this.previous = now;
    if (eligible) this.since ??= now;
    const elapsed = this.since === undefined ? 0 : now - this.since;
    return {eligible, elapsed, due: eligible && elapsed >= this.threshold};
  }
}
