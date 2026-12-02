import { expect, test } from "bun:test";
import { consumeOwnerInteraction, createOwnerActionDialog } from "../src/extensibility/extensions/owner-action";
import type { CompletionOwnerAction } from "../src/extensibility/extensions/types";
import { keyEvent } from "./helpers/input-harness";

const action: CompletionOwnerAction = {
	kind: "correction",
	scopeId: "scope",
	originalTaskId: "original",
	before: "old scope",
	after: "corrected scope",
	explanation: "The owner corrected the task.",
};

test("only an explicitly approved form submit issues single-use evidence for the exact action", () => {
	const settled: Array<object | undefined> = [];
	const model = createOwnerActionDialog(action, {}, evidence => settled.push(evidence));
	model.pick(0, 1);
	expect(settled).toEqual([]);
	model.submit();
	const evidence = settled[0];
	expect(evidence).toBeDefined();
	expect(consumeOwnerInteraction({}, action)).toBe(false);
	expect(consumeOwnerInteraction(JSON.parse(JSON.stringify(evidence)), action)).toBe(false);
	expect(consumeOwnerInteraction(evidence, { ...action })).toBe(false);
	expect(consumeOwnerInteraction(evidence, action)).toBe(true);
	expect(consumeOwnerInteraction(evidence, action)).toBe(false);
	model.submit();
	expect(settled).toHaveLength(1);
});

test("Enter on the highlighted approval only advances to Submit; a second Enter explicitly confirms", () => {
	const settled: Array<object | undefined> = [];
	const model = createOwnerActionDialog(action, {}, evidence => settled.push(evidence));
	model.key(keyEvent("down"));
	model.key(keyEvent("enter"));
	expect(model.data().decision).toBe("approve");
	expect(model.active()).toBe("submit");
	expect(settled).toEqual([]);
	model.key(keyEvent("enter"));
	expect(settled).toHaveLength(1);
	expect(consumeOwnerInteraction(settled[0], action)).toBe(true);
});

test("default submit, cancel and timeout never authorize an owner action", () => {
	for (const end of ["default", "cancel", "timeout"] as const) {
		const settled: Array<object | undefined> = [];
		const model = createOwnerActionDialog(action, {}, evidence => settled.push(evidence));
		if (end !== "default") model.pick(0, 1);
		if (end === "default") model.submit();
		else if (end === "cancel") model.cancel();
		else model.timeout();
		model.submit();
		expect(settled).toEqual([undefined]);
		expect(consumeOwnerInteraction(settled[0], action)).toBe(false);
	}
});
