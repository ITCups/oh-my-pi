import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { describe, expect, test } from "bun:test";
import { Agent } from "@oh-my-pi/pi-agent-core";
import {
	createTaskFamily,
	registerTaskFamilyAgent,
	releaseTaskFamiliesForWorker,
	sealTaskFamily,
	type TaskFamilyEvent,
	type TaskNestedBenefit,
} from "../../src/task/family-budget";

const benefit: TaskNestedBenefit = {
	comparator: "inline",
	expected_comparator_tokens: 10000,
	avoided_comparator_tokens: 9000,
	nested_prefill: 1000,
	dispatch: 100,
	result_transfer: 100,
	integration: 100,
};

describe("native root-family admission", () => {
	test("an unrelated worker exit does not poison a root observation", async () => {
		const root = createTaskFamily("unrelated-loss", undefined, true);
		await releaseTaskFamiliesForWorker("w998");
		expect(sealTaskFamily(root).sessionIds).toEqual(["unrelated-loss"]);
		await root.shutdown();
	});

	test("untracked inference prevents closure and is fenced after sealing", async () => {
		const used = createTaskFamily("untracked", undefined, true);
		await used.untrackedRequest();
		expect(() => sealTaskFamily(used)).toThrow("family_not_settled");
		await used.shutdown();
		const sealed = createTaskFamily("untracked-after", undefined, true);
		sealTaskFamily(sealed);
		await expect(sealed.untrackedRequest()).rejects.toThrow("lineage_unavailable");
		await sealed.shutdown();
	});

	test("finite seal requires actual descendant settlement and fences later admissions", async () => {
		const root = createTaskFamily("sealed-root", undefined, true);
		await root.request("root-request");
		await root.acquire("spawn", "main", "task");
		const child = await root.attach("spawn", "child", "main");
		await child.request("child-request");
		await root.complete("spawn", "agent", "completed");
		await root.finish("spawn", "completed");
		expect(() => sealTaskFamily(root)).toThrow("family_not_settled");
		await root.childSettled("spawn", "agent", "completed");
		const closure = sealTaskFamily(root);
		expect(closure).toMatchObject({
			rootSessionId: "sealed-root",
			sessionIds: ["sealed-root", "child"],
			requests: [
				{ attemptId: "root-request", sessionId: "sealed-root" },
				{ attemptId: "child-request", sessionId: "child" },
			],
		});
		await expect(root.request("continued")).rejects.toThrow("lineage_unavailable");
		expect((await root.acquire("late", "main", "task")).denial).toContain("family_shutdown");
		await expect(child.request("resumed")).rejects.toThrow("lineage_unavailable");
		await root.shutdown();
	});

	test("worker loss does not establish finite closure", async () => {
		const root = createTaskFamily("lost-observation", undefined, true);
		await root.acquire("spawn", "w901", "task");
		await root.attach("spawn", "child", "w901");
		await releaseTaskFamiliesForWorker("w901");
		expect(() => sealTaskFamily(root)).toThrow("family_not_settled");
		await root.shutdown();
	});

	test("native request admission rejects replay and retired child contexts", async () => {
		const root = createTaskFamily("request-root", undefined, true);
		await root.request("root-request");
		await root.acquire("child-spawn", "main", "task");
		const child = await root.attach("child-spawn", "child-session", "main");
		await child.request("child-request");
		await expect(root.request("child-request")).rejects.toThrow("attempt_replay");
		await child.shutdown();
		await expect(child.request("late")).rejects.toThrow("lineage_unavailable");
		await root.shutdown();
		await expect(root.request("after-shutdown")).rejects.toThrow("lineage_unavailable");
	});

	test("native session attachment establishes depth; a fifth family slot never waits", async () => {
		const root = createTaskFamily("root", undefined, true);
		const first = await root.acquire("a", "main", "task");
		expect(first.identity).toMatchObject({
			rootSessionId: "root",
			parentSessionId: "root",
			depth: 1,
			reservationId: "a",
		});
		const child = await root.attach("a", "native-child-session", "w1");
		const grandchild = await child.acquire("b", "w1", "task", benefit);
		expect(grandchild.identity).toMatchObject({ parentSessionId: "native-child-session", depth: 2 });
		await root.acquire("c", "main", "task");
		await root.acquire("d", "main", "task");
		const fifth = await child.acquire("e", "w1", "task", benefit);
		expect(fifth.denial).toContain("family_concurrency");
		expect(fifth.identity.reservationId).toBeNull();
		const leaf = await child.attach("b", "native-grandchild-session", "w1");
		expect((await leaf.acquire("f", "w1", "task", benefit)).denial).toContain("family_depth");
		await root.shutdown();
	});

	test("release, cancellation, failed start and shutdown finalize only their own attempts", async () => {
		const terminals: string[] = [];
		const root = createTaskFamily(
			"cleanup",
			async event => {
				if (event.type === "subagent_spawn_terminal") terminals.push(`${event.identity.attemptId}:${event.status}`);
			},
			true,
		);
		await root.acquire("cancelled", "main", "task");
		await root.acquire("failed", "main", "task");
		await root.finish("cancelled", "cancelled");
		await root.finish("cancelled", "completed");
		await root.finish("failed", "failed", "failed before started");
		expect((await root.acquire("cancelled", "main", "task")).denial).toContain("attempt_terminal");
		await root.acquire("shutdown", "main", "task");
		await root.shutdown();
		await root.finish("shutdown", "completed");
		expect(terminals).toEqual(["cancelled:cancelled", "failed:failed", "shutdown:aborted"]);
		expect((await root.acquire("late", "main", "task")).denial).toContain("family_shutdown");
	});

	test("worker loss releases worker-owned reservations across branches, not other workers", async () => {
		const root = createTaskFamily("workers", undefined, true);
		await root.acquire("a", "main", "task");
		const child = await root.attach("a", "child", "w1");
		await child.acquire("b", "w1", "task", benefit);
		await root.acquire("c", "w2", "task");
		await root.acquire("d", "w2", "task");
		await releaseTaskFamiliesForWorker("w1");
		expect((await child.acquire("late", "w1", "task", benefit)).denial).toContain("lineage_unavailable");
		expect((await root.acquire("e", "main", "task")).denial).toBeUndefined();
		expect((await root.acquire("f", "main", "task")).denial).toBeUndefined();
		expect((await root.acquire("g", "main", "task")).denial).toContain("family_concurrency");
		await root.shutdown();
	});

	test("caller loss keeps an attached live descendant counted until its own settlement", async () => {
		const terminals: string[] = [];
		const root = createTaskFamily(
			"caller-loss",
			async event => {
				if (event.type === "subagent_spawn_terminal") terminals.push(event.identity.attemptId);
			},
			true,
		);
		await root.acquire("lost", "w21", "task");
		await root.attach("lost", "child", "w22");
		await root.started("lost", "child-agent", "child");
		for (const id of ["one", "two", "three"]) await root.acquire(id, "w23", "task");
		await releaseTaskFamiliesForWorker("w21");
		expect(terminals).toEqual([]);
		expect((await root.acquire("overflow", "main", "task")).denial).toContain("family_concurrency");
		await root.childSettled("lost", "child-agent", "completed");
		await root.childSettled("lost", "child-agent", "completed");
		expect(terminals).toEqual(["lost"]);
		expect((await root.acquire("replacement", "main", "task")).denial).toBeUndefined();
		expect((await root.acquire("late", "w21", "task")).denial).toContain("worker_unavailable");
		await root.shutdown();
	});

	test("caller loss rejects a late attachment or start without releasing an attached live worker", async () => {
		const root = createTaskFamily("late-start", undefined, true);
		await root.acquire("pending", "w31", "task");
		await root.acquire("attaching", "w31", "task");
		await root.attach("attaching", "child", "w32");
		await releaseTaskFamiliesForWorker("w31");
		await expect(root.attach("pending", "late", "w32")).rejects.toThrow("attempt_terminal");
		await expect(root.started("attaching", "child", "child")).rejects.toThrow("worker_unavailable");
		await root.childSettled("attaching", "child", "aborted");
		await root.shutdown();
	});

	test("caller loss after child settlement releases that reservation even if its return is lost", async () => {
		const root = createTaskFamily("settled-before-loss", undefined, true);
		await root.acquire("child", "w41", "task");
		await root.attach("child", "running", "w42");
		await root.started("child", "worker", "running");
		await root.childSettled("child", "worker", "completed");
		for (const id of ["a", "b", "c"]) await root.acquire(id, "main", "task");
		await releaseTaskFamiliesForWorker("w41");
		expect((await root.acquire("replacement", "main", "task")).denial).toBeUndefined();
		expect((await root.acquire("overflow", "main", "task")).denial).toContain("family_concurrency");
		await root.shutdown();
	});

	test("terminal events retain the original nested benefit even on denial", async () => {
		const events: TaskFamilyEvent[] = [];
		const root = createTaskFamily(
			"terminal-benefit",
			async event => {
				events.push(event);
			},
			true,
		);
		await root.acquire("parent", "main", "task");
		const child = await root.attach("parent", "child", "main");
		const invalid = { ...benefit, avoided_comparator_tokens: 0 };
		await child.acquire("denied", "main", "task", invalid);
		await child.finish("denied", "denied");
		expect(events.find(event => event.type === "subagent_spawn_terminal")).toMatchObject({
			identity: { attemptId: "denied", reservationId: null },
			nestedBenefit: invalid,
		});
		await root.shutdown();
	});

	test("disposing while remote turn admission is pending releases the late reservation", async () => {
		const root = createTaskFamily("dispose-race", undefined, true);
		await root.acquire("initial", "main", "task");
		const child = await root.attach("initial", "child", "main");
		await root.finish("initial", "completed");
		const entered = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const delayed = {
			...child,
			enterTurn: async (...args: Parameters<typeof child.enterTurn>) => {
				const result = await child.enterTurn(...args);
				entered.resolve();
				await resume.promise;
				return result;
			},
		};
		let hook: ((signal?: AbortSignal) => Promise<void>) | undefined;
		const agent = {
			addBeforeModelCallHook: (callback: (signal?: AbortSignal) => Promise<void>) => {
				hook = callback;
				return () => {};
			},
			subscribe: () => () => {},
		} as unknown as Agent;
		const dispose = registerTaskFamilyAgent(agent, delayed, "task", "child-agent");
		const running = hook?.();
		if (!running) throw new Error("activity hook was not registered");
		const outcome = running.catch(error => error);
		await entered.promise;
		const disposing = dispose();
		resume.resolve();
		await disposing;
		expect(await outcome).toBeInstanceOf(Error);
		for (const id of ["a", "b", "c", "d"]) {
			expect((await root.acquire(id, "main", "task")).denial).toBeUndefined();
		}
		expect((await root.acquire("overflow", "main", "task")).denial).toContain("family_concurrency");
		await root.shutdown();
	});

	test("parked native lineage revives once and rejects stale contexts and unknown sessions", async () => {
		const root = createTaskFamily("revive-root", undefined, true);
		await root.acquire("spawn", "main", "task");
		const old = await root.attach("spawn", "child-session", "main");
		await root.finish("spawn", "completed");
		await old.shutdown();
		await expect(root.revive("unknown", "main")).rejects.toThrow("lineage_unavailable");
		const revived = await root.revive("child-session", "main");
		await expect(root.revive("child-session", "main")).rejects.toThrow("lineage_unavailable");
		await old.shutdown();
		await expect(old.enterTurn("stale", "main", "task", "child")).rejects.toThrow("lineage_unavailable");
		const activity = await revived.enterTurn("turn", "main", "task", "child");
		expect(activity.denial).toBeUndefined();
		expect(activity.identity).toMatchObject({
			rootSessionId: "revive-root",
			parentSessionId: "revive-root",
			depth: 1,
		});
		await revived.finish("turn", "completed");
		await root.shutdown();
	});

	test("nested estimates enforce finite numbers and strict fixed-margin boundary", async () => {
		const root = createTaskFamily("benefit", undefined, true);
		await root.acquire("a", "main", "task");
		const child = await root.attach("a", "child", "main");
		expect((await child.acquire("missing", "main", "task")).denial).toContain("nested_benefit");
		for (const [id, estimate] of [
			["nan", { ...benefit, dispatch: Number.NaN }],
			["negative", { ...benefit, integration: -1 }],
			["inconsistent", { ...benefit, avoided_comparator_tokens: 10001 }],
			["boundary", { ...benefit, avoided_comparator_tokens: 2300 }],
		] as const)
			expect((await child.acquire(id, "main", "task", estimate)).denial).toContain("nested_benefit");
		expect(
			(await child.acquire("over", "main", "task", { ...benefit, avoided_comparator_tokens: 2301 })).denial,
		).toBeUndefined();
		await root.shutdown();
	});

	test("opt-out preserves ordinary delegation without imposing a family ceiling", async () => {
		const root = createTaskFamily("unrestricted");
		for (let index = 0; index < 8; index++)
			expect((await root.acquire(String(index), "main", "task")).denial).toBeUndefined();
		await root.shutdown();
	});
	test("a real resumed loop settles its own activity before finite closure", async () => {
		const root = createTaskFamily("follow-up-closure", undefined, true);
		await root.acquire("spawn", "main", "task");
		const child = await root.attach("spawn", "child", "main");
		await root.childSettled("spawn", "Child", "completed");
		await root.finish("spawn", "completed");
		const mock = createMockModel({ handler: () => ({ content: ["settled"] }) });
		const agent = new Agent({ initialState: { model: mock }, streamFn: mock.stream, getApiKey: () => "test-key" });
		const retire = registerTaskFamilyAgent(agent, child, "task", "Child");
		try {
			await agent.prompt("continue");
			await retire();
			expect(sealTaskFamily(root).sessionIds).toEqual(["follow-up-closure", "child"]);
		} finally {
			await retire();
			await root.shutdown();
		}
	});
});
