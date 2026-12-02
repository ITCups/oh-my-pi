import type {NativeIdleTiming} from "../../src/local-control/idle-controller";

/** Test-only elapsed time. Does not modify boot time, observation timestamps or global timers. */
export class ManualNativeIdleTiming implements NativeIdleTiming {
  #now = 0;
  #scheduled: {callback: () => void; period: number; next: number} | undefined;
  now = (): number => this.#now;
  every = (period: number, callback: () => void): (() => void) => {
    if (this.#scheduled) throw new Error("An idle timer is already scheduled");
    const scheduled = {callback, period, next: this.#now + period};
    this.#scheduled = scheduled;
    return () => {if (this.#scheduled === scheduled) this.#scheduled = undefined;};
  };
  get pending(): number {return this.#scheduled ? 1 : 0;}
  callback(): () => void {
    if (!this.#scheduled) throw new Error("No scheduled idle callback");
    return this.#scheduled.callback;
  }
  advance(milliseconds: number): void {
    if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > 2 * 86400000) {
      throw new Error("Advance must be bounded to two days");
    }
    const target = this.#now + milliseconds;
    while (this.#scheduled && this.#scheduled.next <= target) {
      const scheduled = this.#scheduled;
      this.#now = scheduled.next;
      scheduled.next += scheduled.period;
      scheduled.callback();
    }
    this.#now = target;
  }
  /** Deliberately skip observations to exercise the production gap rejection. */
  jump(milliseconds: number): void {
    this.#now += milliseconds;
    if (this.#scheduled) this.#scheduled.next = this.#now + this.#scheduled.period;
  }
}
