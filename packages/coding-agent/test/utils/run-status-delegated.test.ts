import { afterEach, describe, expect, it } from "bun:test";
import {
	isDelegatedHoldActive,
	setDelegatedHold,
	setRunStatus,
} from "../../src/utils/run-status";

afterEach(() => {
	setDelegatedHold(false);
	setRunStatus({ state: "idle" });
});

describe("run-status delegated hold", () => {
	it("toggles delegated hold cleanly while suppressing done until released", () => {
		expect(isDelegatedHoldActive()).toBe(false);
		setDelegatedHold(true, "2 active children");
		expect(isDelegatedHoldActive()).toBe(true);
		setRunStatus({ state: "done" });
		// Still held until delegated work settles
		expect(isDelegatedHoldActive()).toBe(true);
		setDelegatedHold(false);
		expect(isDelegatedHoldActive()).toBe(false);
	});
});
