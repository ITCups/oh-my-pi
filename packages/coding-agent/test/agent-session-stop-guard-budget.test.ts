import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as path from "node:path";
import { type } from "@oh-my-pi/omptype";
import { Agent, type AgentTool } from "@oh-my-pi/pi-agent-core";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { ExtensionRuntime, loadExtensionFromFactory } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/loader";
import { ExtensionRunner } from "@oh-my-pi/pi-coding-agent/extensibility/extensions/runner";
import { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import { convertToLlm, USER_INTERRUPT_LABEL } from "@oh-my-pi/pi-coding-agent/session/messages";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { EventBus } from "@oh-my-pi/pi-coding-agent/utils/event-bus";
import { TempDir } from "@oh-my-pi/pi-utils";

describe("AgentSession stop guard budgets", () => {
	let dir: TempDir;
	let auth: AuthStorage;
	let session: AgentSession | undefined;

	beforeEach(async () => {
		dir = TempDir.createSync("@pi-stop-budget-");
		auth = await AuthStorage.create(path.join(dir.path(), "auth.db"));
		auth.keys.setRuntime("openai", "test-key");
	});
	afterEach(async () => {
		await session?.dispose();
		session = undefined;
		auth.close();
		dir.removeSync();
	});

	async function harness(options: {
		stop: () =>
			| { decision?: "block" | "pause"; reason?: string }
			| undefined
			| Promise<{ decision?: "block" | "pause"; reason?: string } | undefined>;
		blockFirst?: boolean;
		todo?: boolean;
		beforeStart?: () => Promise<void> | undefined;
		beforeEnd?: () => Promise<void> | undefined;
		firstCallStarted?: () => void;
	}) {
		const model = getBundledModel("openai", "gpt-5")!;
		let calls = 0;
		const mock = createMockModel({
			handler: () => {
				if (++calls === 1 && options.firstCallStarted) {
					options.firstCallStarted();
					return { content: ["Interrupted"], delayMs: 60_000 };
				}
				return { content: ["Work remains."] };
			},
		});
		const todo: AgentTool = {
			name: "todo",
			label: "todo",
			description: "todo",
			parameters: type({}),
			execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
		};
		const tools = options.todo ? [todo] : [];
		const agent = new Agent({
			getApiKey: () => "test-key",
			initialState: { model, systemPrompt: ["Test"], tools },
			streamFn: mock.stream,
			convertToLlm,
		});
		const settings = Settings.isolated({
			"compaction.enabled": false,
			"retry.enabled": false,
			"todo.enabled": true,
			"todo.reminders": true,
			"todo.remindersMax": 2,
		});
		const manager = SessionManager.inMemory();
		const registry = new ModelRegistry(auth, path.join(dir.path(), "models.yml"));
		const runtime = new ExtensionRuntime();
		const extensionSettles: Array<boolean | undefined> = [];
		const acknowledged = Promise.withResolvers<void>();
		const extension = await loadExtensionFromFactory(
			pi => {
				if (options.beforeStart) pi.on("before_agent_start", () => options.beforeStart?.());
				if (options.beforeEnd) pi.on("agent_end", () => options.beforeEnd?.());
				pi.on("agent_end", event => {
					extensionSettles.push(event.stopGuardsSettled);
					if (event.stopGuardsSettled) acknowledged.resolve();
				});
				if (options.blockFirst) pi.on("session_stop", () => ({ decision: "block", reason: "Other guard" }));
				pi.on("session_stop", () => options.stop());
			},
			dir.path(),
			new EventBus(),
			runtime,
			"stop-budget",
		);
		const extensionRunner = new ExtensionRunner([extension], runtime, dir.path(), manager, registry);
		session = new AgentSession({
			agent,
			sessionManager: manager,
			settings,
			modelRegistry: registry,
			extensionRunner,
			toolRegistry: new Map(tools.map(tool => [tool.name, tool])),
		});
		if (options.todo) session.setTodoPhases([{ name: "Work", tasks: [{ content: "Finish", status: "pending" }] }]);
		const reminders: number[] = [];
		const publicSettles: Array<boolean | undefined> = [];
		const notices: string[] = [];
		session.subscribe(event => {
			if (event.type === "todo_reminder") reminders.push(event.attempt);
			if (event.type === "agent_end") publicSettles.push(event.stopGuardsSettled);
			if (event.type === "notice") notices.push(event.message);
		});
		return { session, mock, reminders, notices, extensionSettles, publicSettles, acknowledged };
	}

	it("caps hard blocks and rearms only on user input", async () => {
		const h = await harness({ stop: () => ({ decision: "block", reason: "Not complete" }) });
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(9);
		expect(h.notices.some(text => text.includes("continuation limit"))).toBe(true);
		expect(h.publicSettles).not.toContain(true);
		expect(h.extensionSettles).not.toContain(true);
		await h.session.prompt("Resume");
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(18);
	});

	it("keeps the block budget when intervening stop passes request no continuation", async () => {
		let stops = 0;
		const h = await harness({
			stop: () => (++stops % 2 === 1 ? { decision: "block", reason: "Incomplete" } : undefined),
		});
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		for (let i = 0; i < 8; i++) {
			await h.session.prompt("automatic wake", { synthetic: true });
			await h.session.waitForIdle();
		}
		expect(h.mock.calls).toHaveLength(17);
		expect(h.notices.some(text => text.includes("continuation limit"))).toBe(true);
		await h.session.prompt("automatic wake", { synthetic: true });
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(17);
	});

	it("preserves the todo budget across a hidden stop continuation", async () => {
		let stops = 0;
		const h = await harness({
			todo: true,
			stop: () => (++stops === 2 ? { decision: "block", reason: "Review" } : undefined),
		});
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(3);
		expect(h.reminders).toEqual([1]);
		expect(h.session.getTodoPhases()[0]?.tasks[0]?.status).toBe("pending");
		expect(h.publicSettles).not.toContain(true);
		expect(h.extensionSettles).not.toContain(true);
		await h.session.prompt("Continue work");
		await h.session.waitForIdle();
		expect(h.reminders).toEqual([1, 1]);
	});

	it("lets a later infrastructure pause dominate a block and pending todos", async () => {
		const h = await harness({
			todo: true,
			blockFirst: true,
			stop: () => ({ decision: "pause", reason: "Registration unavailable" }),
		});
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(1);
		expect(h.reminders).toEqual([]);
		expect(h.notices).toContain("Registration unavailable");
		expect(h.session.getTodoPhases()[0]?.tasks[0]?.status).toBe("pending");
		expect(h.publicSettles).not.toContain(true);
		expect(h.extensionSettles).not.toContain(true);
	});

	it("does not continue after the owner aborts a pending stop hook", async () => {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<{ decision: "block"; reason: string }>();
		const h = await harness({
			stop: () => {
				entered.resolve();
				return release.promise;
			},
		});

		const prompt = h.session.prompt("Start");
		await entered.promise;
		const abort = h.session.abort();
		release.resolve({ decision: "block", reason: "Stale" });
		await abort;
		await prompt;
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(1);
		expect(h.publicSettles).not.toContain(true);
		expect(h.extensionSettles).not.toContain(true);
	});

	it("acknowledges an ordinary guarded settle to extensions and public subscribers", async () => {
		const h = await harness({ stop: () => undefined });
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		await h.acknowledged.promise;
		expect(h.publicSettles).toContain(true);
		expect(h.extensionSettles).toContain(true);
	});
	it("keeps a pause across synthetic prompts and rearms on genuine input", async () => {
		let paused = true;
		const h = await harness({
			todo: true,
			stop: () => (paused ? { decision: "pause", reason: "Unavailable" } : undefined),
		});
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		paused = false;
		await h.session.prompt("automatic wake", { synthetic: true });
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(1);
		await h.session.prompt("Resume");
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(3);
		expect(h.reminders).toEqual([1]);
	});

	it.each(["steer", "followUp"] as const)("rearms a paused session on admitted owner %s", async mode => {
		let paused = true;
		const h = await harness({ stop: () => (paused ? { decision: "pause", reason: "Unavailable" } : undefined) });
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		paused = false;
		await h.session.followUp("agent wake", undefined, { synthetic: true });
		await h.session.followUp("agent attributed", undefined, { attribution: "agent" });
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(1);
		await h.session[mode]("Owner resumes");
		await h.session.waitForIdle();
		expect(h.mock.calls.length).toBeGreaterThan(1);
	});

	it("does not rearm the stop budget for a rejected busy prompt", async () => {
		let stops = 0;
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<{ decision: "block"; reason: string }>();
		const h = await harness({
			stop: () => {
				if (++stops === 9) {
					entered.resolve();
					return release.promise;
				}
				return { decision: "block", reason: "Incomplete" };
			},
		});
		const initial = h.session.prompt("Start");
		await entered.promise;
		await expect(h.session.prompt("Rejected while busy")).rejects.toThrow();
		release.resolve({ decision: "block", reason: "Incomplete" });
		await initial;
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(9);
		expect(h.notices.some(text => text.includes("continuation limit"))).toBe(true);
	});

	it("rearms the budget for a steer admitted during the running turn", async () => {
		let stops = 0;
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<{ decision: "block"; reason: string }>();
		const h = await harness({
			stop: () => {
				if (++stops === 9) {
					entered.resolve();
					return release.promise;
				}
				return { decision: "block", reason: "Incomplete" };
			},
		});
		const initial = h.session.prompt("Start");
		await entered.promise;
		await h.session.steer("Owner changes direction");
		release.resolve({ decision: "block", reason: "Incomplete" });
		await initial;
		await h.session.waitForIdle();
		expect(h.mock.calls.length).toBeGreaterThan(9);
	});

	it("does not apply a stale pause after owner input is admitted during a stop hook", async () => {
		let stops = 0;
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<{ decision: "pause"; reason: string }>();
		const h = await harness({
			stop: () => {
				if (++stops !== 1) return undefined;
				entered.resolve();
				return release.promise;
			},
		});
		const initial = h.session.prompt("Start");
		await entered.promise;
		await h.session.followUp("Owner resumes");
		release.resolve({ decision: "pause", reason: "Stale pause" });
		await initial;
		await h.session.waitForIdle();
		expect(h.mock.calls.length).toBeGreaterThan(1);
		expect(h.notices).not.toContain("Stale pause");
	});

	it("does not rearm for an owner prompt dropped during pre-dispatch setup", async () => {
		let stops = 0;
		let hold = false;
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const h = await harness({
			stop: () => (++stops === 9 ? undefined : { decision: "block", reason: "Incomplete" }),
			beforeStart: () => {
				if (!hold) return undefined;
				entered.resolve();
				return release.promise;
			},
		});
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(9);
		hold = true;
		const dropped = h.session.prompt("Dropped owner input");
		await entered.promise;
		const aborted = h.session.abort();
		release.resolve();
		await aborted;
		await dropped;
		hold = false;
		await h.session.prompt("automatic wake", { synthetic: true });
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(10);
		expect(h.notices.some(text => text.includes("continuation limit"))).toBe(true);
	});

	it("invalidates a delayed extension settlement after newer owner input", async () => {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let first = true;
		const h = await harness({
			stop: () => undefined,
			beforeEnd: () => {
				if (!first) return undefined;
				first = false;
				entered.resolve();
				return release.promise;
			},
		});
		try {
			const initial = h.session.prompt("Start");
			await entered.promise;
			await h.session.followUp("Owner changes direction");
			release.resolve();
			await initial;
			await h.session.waitForIdle();
			await h.acknowledged.promise;
			expect(h.extensionSettles[0]).toBeUndefined();
			expect(h.extensionSettles).toContain(true);
		} finally {
			release.resolve();
		}
	}, 5000);

	it("keeps agent asides and synthetic wakes parked after owner Stop", async () => {
		const h = await harness({ stop: () => undefined });
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		await h.session.abort({ reason: USER_INTERRUPT_LABEL });
		await h.session.sendCustomMessage(
			{ customType: "agent-aside", content: "Background message", display: false, attribution: "agent" },
			{ deliverAs: "aside" },
		);
		await h.session.followUp("Synthetic wake", undefined, { synthetic: true });
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(1);
		await h.session.followUp("Owner resumes");
		await h.session.waitForIdle();
		expect(h.mock.calls.length).toBeGreaterThan(1);
	}, 5000);

	it("does not rearm a stopped session when forced delivery has no owner input", async () => {
		const h = await harness({ stop: () => undefined });
		await h.session.prompt("Start");
		await h.session.waitForIdle();
		await h.session.abort({ reason: USER_INTERRUPT_LABEL });
		await h.session.followUp("Synthetic wake", undefined, { synthetic: true });
		await h.session.abort({ reason: USER_INTERRUPT_LABEL, deliverQueuedMessages: true });
		await h.session.prompt("Another synthetic wake", { synthetic: true });
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(1);
	});

	it("keeps Stop armed when a manual resume fails before claiming the agent", async () => {
		const started = Promise.withResolvers<void>();
		const h = await harness({ stop: () => undefined, firstCallStarted: () => started.resolve() });
		const initial = h.session.prompt("Start");
		await started.promise;
		await h.session.abort({ reason: USER_INTERRUPT_LABEL });
		await initial;
		const continuation = spyOn(h.session.agent, "continue").mockImplementation(() =>
			Promise.reject(new Error("not admitted")),
		);
		try {
			await h.session.resume();
			await h.session.waitForIdle();
		} finally {
			continuation.mockRestore();
		}
		await h.session.prompt("Synthetic wake", { synthetic: true });
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(1);
	});

	it("admits an owner aside during a pending stop decision", async () => {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<{ decision: "pause"; reason: string }>();
		let first = true;
		const h = await harness({
			stop: () => {
				if (!first) return undefined;
				first = false;
				entered.resolve();
				return release.promise;
			},
		});
		try {
			const initial = h.session.prompt("Start");
			await entered.promise;
			await h.session.sendUserMessage("Owner aside", { deliverAs: "aside" });
			release.resolve({ decision: "pause", reason: "Stale pause" });
			await initial;
			await h.session.waitForIdle();
			expect(h.mock.calls.length).toBeGreaterThan(1);
			expect(h.notices).not.toContain("Stale pause");
		} finally {
			release.resolve({ decision: "pause", reason: "Cleanup" });
		}
	}, 5000);

	it("resume interrupts and sends an admitted queued follow-up", async () => {
		const started = Promise.withResolvers<void>();
		const h = await harness({ stop: () => undefined, firstCallStarted: () => started.resolve() });
		const initial = h.session.prompt("Start");
		await started.promise;
		await h.session.followUp("Owner follow-up");
		await h.session.resume();
		await initial;
		await h.session.waitForIdle();
		expect(h.mock.calls).toHaveLength(2);
		expect(JSON.stringify(h.mock.calls[1]?.context.messages)).toContain("Owner follow-up");
	}, 5000);
});
