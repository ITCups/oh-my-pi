import { expect, test } from "bun:test";
import { NativeDialogBroker, type DialogAnswer, type HostBinding } from "../src/local-control/dialogs";

const binding: HostBinding = { machine: "host", sessionId: "session", generation: "generation" };
const select = { kind: "select" as const, title: "Approval", options: ["Allow once", "Allow for session", "Deny"] };

function deferred() {
	return Promise.withResolvers<DialogAnswer | undefined>();
}

test("remote choice wins, aborts local UI, and only identical replies replay", async () => {
	const broker = new NativeDialogBroker(binding),
		local = deferred();
	let uiSignal: AbortSignal | undefined;
	const result = broker.race(select, signal => {
		uiSignal = signal;
		return local.promise;
	});
	const [dialog] = broker.snapshot();
	expect(dialog.spec).toEqual(select);
	expect(broker.resolve({ ...binding, generation: "old" }, dialog.id, "Allow once").status).toBe("rejected");
	expect(broker.resolve(binding, dialog.id, "approve").status).toBe("rejected");
	expect(broker.resolve(binding, dialog.id, "Allow once").status).toBe("accepted");
	expect(uiSignal?.aborted).toBe(true);
	expect(await result).toBe("Allow once");
	local.resolve("Deny");
	expect(broker.resolve(binding, dialog.id, "Allow once").status).toBe("replayed");
	expect(broker.resolve(binding, dialog.id, "Allow for session").status).toBe("rejected");
	expect(broker.snapshot()).toEqual([]);
});

test("local settlement wins and remote response is stale", async () => {
	const broker = new NativeDialogBroker(binding),
		local = deferred();
	const result = broker.race(select, () => local.promise);
	const id = broker.snapshot()[0].id;
	local.resolve("Deny");
	expect(await result).toBe("Deny");
	expect(broker.resolve(binding, id, "Deny").status).toBe("rejected");
});

test("confirmation and input enforce answer types and length", async () => {
	const broker = new NativeDialogBroker(binding);
	const confirmation = broker.race(
		{ kind: "confirm", title: "Confirm", message: "Proceed?" },
		() => deferred().promise,
	);
	const confirmId = broker.snapshot()[0].id;
	expect(broker.resolve(binding, confirmId, "true").status).toBe("rejected");
	expect(broker.resolve(binding, confirmId, false).status).toBe("accepted");
	expect(await confirmation).toBe(false);
	const input = broker.race({ kind: "input", title: "Text", maxLength: 3 }, () => deferred().promise);
	const inputId = broker.snapshot()[0].id;
	expect(broker.resolve(binding, inputId, true).status).toBe("rejected");
	expect(broker.resolve(binding, inputId, "four").status).toBe("rejected");
	expect(broker.resolve(binding, inputId, "abc").status).toBe("accepted");
	expect(await input).toBe("abc");
});

test("cancellation and close retire pending work and abort local UI", async () => {
	const broker = new NativeDialogBroker(binding),
		cancel = new AbortController();
	const signals: AbortSignal[] = [];
	const local = (signal: AbortSignal) => {
		signals.push(signal);
		return deferred().promise;
	};
	const first = broker.race(select, local, cancel.signal);
	const firstId = broker.snapshot()[0].id;
	const second = broker.race(select, local);
	cancel.abort();
	expect(await first).toBeUndefined();
	expect(signals[0].aborted).toBe(true);
	expect(broker.resolve(binding, firstId, "Deny").status).toBe("rejected");
	broker.close();
	expect(await second).toBeUndefined();
	expect(signals[1].aborted).toBe(true);
	expect(broker.snapshot()).toEqual([]);
	expect(await broker.race(select, local)).toBeUndefined();
	expect(signals).toHaveLength(2);
});

test("snapshots and binding cannot mutate offered choices or routing", async () => {
	const original = { ...binding };
	const broker = new NativeDialogBroker(original);
	const options = ["Deny"];
	const result = broker.race({ kind: "select", title: "Approval", options }, () => deferred().promise);
	original.generation = "changed";
	options.push("Allow");
	const snapshot = broker.snapshot();
	snapshot[0].binding.generation = "changed";
	if (snapshot[0].spec.kind === "select") snapshot[0].spec.options.push("Allow");
	expect(broker.resolve(binding, snapshot[0].id, "Allow").status).toBe("rejected");
	expect(broker.resolve(binding, snapshot[0].id, "Deny").status).toBe("accepted");
	expect(await result).toBe("Deny");
});

test("subscribers observe consistent state and may settle reentrantly", async () => {
	const broker = new NativeDialogBroker(binding);
	const observed: number[] = [];
	const unsubscribe = broker.subscribe(pending => {
		observed.push(pending.length);
		expect(broker.snapshot().length).toBe(pending.length);
		if (pending.length) expect(broker.resolve(binding, pending[0].id, "Deny").status).toBe("accepted");
	});
	let started = false;
	const result = broker.race(select, () => {
		started = true;
		return deferred().promise;
	});
	expect(await result).toBe("Deny");
	expect(started).toBe(false);
	expect(observed).toEqual([1, 0]);
	unsubscribe();
});

test("local cancellation and failure do not leave a pending dialog", async () => {
	const broker = new NativeDialogBroker(binding);
	expect(await broker.race(select, async () => undefined)).toBeUndefined();
	await expect(broker.race(select, async () => "not offered")).rejects.toThrow("Invalid local dialog answer");
	await expect(
		broker.race(select, async () => {
			throw new Error("UI failed");
		}),
	).rejects.toThrow("UI failed");
	expect(broker.snapshot()).toEqual([]);
});

test("old remote receipts are bounded", async () => {
	const broker = new NativeDialogBroker(binding);
	let oldest = "",
		newest = "";
	for (let i = 0; i < 257; i++) {
		const result = broker.race(select, () => deferred().promise);
		const id = broker.snapshot()[0].id;
		if (i === 0) oldest = id;
		newest = id;
		expect(broker.resolve(binding, id, "Deny").status).toBe("accepted");
		expect(await result).toBe("Deny");
	}
	expect(broker.resolve(binding, oldest, "Deny").status).toBe("rejected");
	expect(broker.resolve(binding, newest, "Deny").status).toBe("replayed");
});

test("structured ask validates each canonical question and normalizes the winning response", async () => {
	const broker = new NativeDialogBroker(binding),
		local = deferred();
	const spec = {
		kind: "ask" as const,
		questions: [
			{ id: "one", question: "Choose one", options: [{ label: "A" }, { label: "B" }] },
			{
				id: "many",
				question: "Choose many",
				options: [{ label: "X", description: "detail" }, { label: "Y" }],
				multi: true,
			},
		],
	};
	const result = broker.race(spec, () => local.promise);
	const id = broker.snapshot()[0].id;
	const answer = (results: Array<{ id: string; selectedOptions: string[]; customInput?: string }>) => ({
		kind: "submit" as const,
		results,
	});
	expect(broker.resolve(binding, id, answer([{ id: "one", selectedOptions: ["A"] }])).status).toBe("rejected");
	expect(
		broker.resolve(
			binding,
			id,
			answer([
				{ id: "one", selectedOptions: [] },
				{ id: "one", selectedOptions: [] },
			]),
		).status,
	).toBe("rejected");
	expect(
		broker.resolve(
			binding,
			id,
			answer([
				{ id: "one", selectedOptions: ["A", "B"] },
				{ id: "many", selectedOptions: [] },
			]),
		).status,
	).toBe("rejected");
	expect(
		broker.resolve(
			binding,
			id,
			answer([
				{ id: "one", selectedOptions: ["A"] },
				{ id: "many", selectedOptions: ["X", "X"] },
			]),
		).status,
	).toBe("rejected");
	expect(
		broker.resolve(
			binding,
			id,
			answer([
				{ id: "one", selectedOptions: ["A"] },
				{ id: "many", selectedOptions: ["Z"] },
			]),
		).status,
	).toBe("rejected");
	expect(
		broker.resolve(
			binding,
			id,
			answer([
				{ id: "one", selectedOptions: ["A"], customInput: "x".repeat(4097) },
				{ id: "many", selectedOptions: [] },
			]),
		).status,
	).toBe("rejected");
	const submitted = answer([
		{ id: "many", selectedOptions: [] },
		{ id: "one", selectedOptions: ["A"], customInput: "x".repeat(4096) },
	]);
	expect(broker.resolve(binding, id, submitted).status).toBe("accepted");
	const normalized = await result;
	expect(normalized).toEqual(
		answer([
			{ id: "one", selectedOptions: ["A"], customInput: "x".repeat(4096) },
			{ id: "many", selectedOptions: [] },
		]),
	);
	expect(broker.resolve(binding, id, submitted).status).toBe("replayed");
	expect(broker.resolve(binding, id, { kind: "chat" }).status).toBe("rejected");
	local.resolve({ kind: "chat" });
});

test("structured ask accepts chat and local extra metadata is not forwarded", async () => {
	const broker = new NativeDialogBroker(binding);
	const spec = { kind: "ask" as const, questions: [{ id: "q", question: "Question", options: [{ label: "yes" }] }] };
	const local = broker.race(spec, async () => ({
		kind: "submit" as const,
		results: [{ id: "q", selectedOptions: ["yes"], question: "untrusted" }],
	}));
	expect(await local).toEqual({ kind: "submit", results: [{ id: "q", selectedOptions: ["yes"] }] });
	const remote = broker.race(spec, () => deferred().promise);
	const id = broker.snapshot()[0].id;
	expect(broker.resolve(binding, id, { kind: "chat" }).status).toBe("accepted");
	expect(await remote).toEqual({ kind: "chat" });
	expect(broker.resolve(binding, id, { kind: "chat" }).status).toBe("replayed");
});

test("winner provenance remains remote when local completion is between microtasks", async () => {
	const broker = new NativeDialogBroker(binding);
	const gate = deferred();
	const result = broker.raceWithWinner(select, async () => {
		const answer = await gate.promise;
		queueMicrotask(() => broker.resolve(binding, broker.snapshot()[0].id, "Allow once"));
		return answer;
	});
	gate.resolve("Deny");
	expect(await result).toEqual({ source: "remote", answer: "Allow once" });
});
