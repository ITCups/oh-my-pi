import { describe, expect, test } from "bun:test";
import { ContinuousIdle } from "../src/local-control/idle-policy";

const day = 24 * 60 * 60 * 1000;
function uninterrupted(clock: ContinuousIdle, start: number, duration: number) {
  let state = clock.sample(true, start);
  for (let offset = 30000; offset <= duration; offset += 30000) state = clock.sample(true, start + offset);
  return state;
}
describe("unattended cleanup proof", () => {
  test("requires the entire 24-hour interval, not elapsed process lifetime", () => {
    const clock = new ContinuousIdle();
    expect(uninterrupted(clock, 100000, day - 30000).due).toBe(false);
    expect(clock.sample(true, 100000 + day).due).toBe(true);
  });
  test("busy, attached or unknown evidence resets all accumulated time", () => {
    const clock = new ContinuousIdle();
    uninterrupted(clock, 0, day - 30000);
    clock.sample(false, day);
    expect(uninterrupted(clock, day + 30000, day - 30000).due).toBe(false);
    expect(clock.sample(true, 2 * day + 30000).due).toBe(true);
  });
  test("suspend, missed observations and backward clocks cannot count as idle", () => {
    const clock = new ContinuousIdle();
    uninterrupted(clock, 0, day - 30000);
    expect(clock.sample(true, day + 60000).due).toBe(false);
    expect(clock.sample(true, 0).due).toBe(false);
  });
  test("synchronous activity discards a nearly complete idle interval", () => {
    const clock = new ContinuousIdle();
    uninterrupted(clock, 0, day - 30000);
    clock.reset();
    expect(clock.sample(true, day).elapsed).toBe(0);
    expect(uninterrupted(clock, day, day - 30000).due).toBe(false);
  });
});
