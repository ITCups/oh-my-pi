import {describe, expect, test} from "bun:test";
import {NativeIdleController} from "../src/local-control/idle-controller";
import {ManualNativeIdleTiming} from "./fixtures/native-idle-timing";

const day = 24 * 60 * 60 * 1000;
function consumer() {
  const timing = new ManualNativeIdleTiming();
  const idle = new NativeIdleController(timing);
  let eligible = true;
  let stopped = 0;
  idle.start(() => eligible);
  timing.advance(30000);
  return {timing, idle, busy: () => {eligible = false;}, stop: () => {stopped++; return true;}, stopped: () => stopped};
}

describe("native idle controller consumer lifecycle", () => {
  test("publishing due never stops the consumer; only the current epoch admits once", () => {
    const c = consumer();
    c.timing.advance(day - 30000);
    expect(c.idle.state().due).toBe(false);
    c.timing.advance(30000);
    expect(c.idle.state().due).toBe(true);
    expect(c.stopped()).toBe(0);
    const epoch = c.idle.state().epoch;
    expect(c.idle.admit(epoch, c.stop)).toBe(true);
    expect(c.idle.admit(epoch, c.stop)).toBe(false);
    expect(c.stopped()).toBe(1);
    expect(c.timing.pending).toBe(0);
  });
  test("input between due publication and Stop rejects the stale receipt", () => {
    const c = consumer();
    c.timing.advance(day);
    const epoch = c.idle.state().epoch;
    c.idle.activity();
    expect(c.idle.admit(epoch, c.stop)).toBe(false);
    expect(c.stopped()).toBe(0);
    c.timing.advance(day);
    expect(c.idle.state().due).toBe(false);
  });
  test("busy evidence discovered on admission rejects without invoking the broker", () => {
    const c = consumer();
    c.timing.advance(day);
    const epoch = c.idle.state().epoch;
    c.busy();
    expect(c.idle.admit(epoch, c.stop)).toBe(false);
    expect(c.stopped()).toBe(0);
    expect(c.idle.state().elapsed).toBe(0);
  });
  test("activity discovered during the synchronous eligibility check invalidates the epoch", () => {
    const c = consumer();
    let changed = false;
    c.idle.start(() => {if (changed) c.idle.activity(); return true;});
    c.timing.advance(day + 30000);
    const epoch = c.idle.state().epoch;
    changed = true;
    expect(c.idle.admit(epoch, c.stop)).toBe(false);
    expect(c.stopped()).toBe(0);
  });
  test("broker CAS refusal discards the proof and requires a fresh full interval", () => {
    const c = consumer();
    c.timing.advance(day);
    const epoch = c.idle.state().epoch;
    expect(c.idle.admit(epoch, () => false)).toBe(false);
    expect(c.idle.admit(epoch, c.stop)).toBe(false);
    c.timing.advance(day);
    expect(c.idle.state().due).toBe(false);
    c.timing.advance(30000);
    expect(c.idle.admit(c.idle.state().epoch, c.stop)).toBe(true);
  });
  test("replacement and release fence already queued callbacks and stale epochs", () => {
    const c = consumer();
    c.timing.advance(day);
    const epoch = c.idle.state().epoch;
    const oldCallback = c.timing.callback();
    c.idle.start(() => true);
    oldCallback();
    expect(c.idle.admit(epoch, c.stop)).toBe(false);
    c.timing.advance(day);
    expect(c.idle.state().due).toBe(false);
    const callback = c.timing.callback();
    c.idle.dispose();
    callback();
    expect(c.idle.state().eligible).toBe(false);
    expect(c.timing.pending).toBe(0);
    expect(c.stopped()).toBe(0);
  });
  test("failed evidence and clock discontinuities cannot preserve a due receipt", () => {
    const c = consumer();
    c.timing.advance(day);
    c.timing.jump(45001);
    expect(c.idle.admit(c.idle.state().epoch, c.stop)).toBe(false);
    c.idle.start(() => {throw new Error("observation unavailable");});
    c.timing.advance(30000);
    expect(c.idle.state().eligible).toBe(false);
    expect(c.stopped()).toBe(0);
    c.idle.dispose();
  });
  test("release inside an evidence callback cannot republish proof for a dead owner", () => {
    const c = consumer();
    c.idle.start(() => {c.idle.dispose(); return true;});
    c.timing.advance(30000);
    expect(c.idle.state().eligible).toBe(false);
    expect(c.idle.admit(c.idle.state().epoch, c.stop)).toBe(false);
    expect(c.timing.pending).toBe(0);
    expect(c.stopped()).toBe(0);
  });
  test("independent hosts do not share clocks, epochs, cancellation or admission", () => {
    const a = consumer(), b = consumer();
    a.timing.advance(day);
    expect(a.idle.admit(a.idle.state().epoch, a.stop)).toBe(true);
    expect(b.idle.state().due).toBe(false);
    expect(b.timing.pending).toBe(1);
    b.timing.advance(day);
    expect(b.idle.admit(b.idle.state().epoch, b.stop)).toBe(true);
  });
});
