import {ContinuousIdle} from "./idle-policy";

/** Internal composition only; observation freshness always uses the real host boot clock. */
export interface NativeIdleTiming {
  now(): number;
  every(milliseconds: number, callback: () => void): () => void;
}

export function nativeIdleInterval(milliseconds: number, callback: () => void): () => void {
  const timer = setInterval(callback, milliseconds);
  timer.unref();
  return () => clearInterval(timer);
}

/** Owns one consumer's elapsed proof, timer lifetime and epoch-bound admission. */
export class NativeIdleController {
  readonly #clock = new ContinuousIdle();
  #epoch = 0;
  #lifetime = 0;
  #cancel: (() => void) | undefined;
  #eligible: (() => boolean) | undefined;
  #state = {eligible: false, elapsed: 0, due: false, epoch: 0, reason: "unknown"};

  constructor(private readonly timing: NativeIdleTiming) {}

  state() {return {...this.#state};}

  activity(): void {
    this.#clock.reset();
    this.#state = {eligible: false, elapsed: 0, due: false, epoch: ++this.#epoch,
      reason: "activity_since_last_observation"};
  }

  start(eligible: () => boolean): void {
    this.dispose();
    this.#eligible = eligible;
    const lifetime = this.#lifetime;
    // Publish only. The transport must fence queued input and request this epoch.
    this.#cancel = this.timing.every(30000, () => {
      if (lifetime === this.#lifetime) this.#sample();
    });
  }

  #sample(): boolean {
    const eligible = this.#eligible;
    if (!eligible) return false;
    const lifetime = this.#lifetime;
    try {
      const ready = eligible();
      if (lifetime !== this.#lifetime) return false;
      const sample = this.#clock.sample(ready, this.timing.now());
      if (!ready || sample.elapsed < this.#state.elapsed) this.#epoch++;
      this.#state = {...sample, epoch: this.#epoch,
        reason: ready ? "proven_idle_unattended" : "busy_attended_or_unknown"};
      return this.#state.due;
    } catch {
      this.activity();
      return false;
    }
  }

  /** Recheck immediately, then let the native broker atomically fence attachment activity. */
  admit(epoch: number, commit: () => boolean): boolean {
    if (epoch !== this.#epoch || !this.#sample() || epoch !== this.#epoch) return false;
    if (!commit()) {
      this.activity();
      return false;
    }
    this.dispose();
    return true;
  }

  dispose(): void {
    this.#lifetime++;
    this.#eligible = undefined;
    const cancel = this.#cancel;
    this.#cancel = undefined;
    cancel?.();
    this.activity();
  }
}
