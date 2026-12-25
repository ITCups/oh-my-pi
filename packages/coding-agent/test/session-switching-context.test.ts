import * as compactionModule from "@oh-my-pi/pi-agent-core/compaction";
import { FileSessionStorage } from "../src/session/session-storage";
import { describe, expect, test, vi } from "bun:test";
import { type } from "@oh-my-pi/omptype";
import { Agent, type AgentTool } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage, Context } from "@oh-my-pi/pi-ai";
import { AssistantMessageEventStream } from "@oh-my-pi/pi-ai/utils/event-stream";
import { TempDir } from "@oh-my-pi/pi-utils";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { ModelRegistry } from "../src/config/model-registry";
import { cfgModelRoles } from "../src/config/model-settings";
import { Settings } from "../src/config/settings";
import { cfgDefaultThinkingLevel } from "../src/session/settings";
import { AgentSession } from "../src/session/agent-session";
import { AuthStorage } from "../src/session/auth-storage";
import { SessionManager } from "../src/session/session-manager";
import { createTaskFamily, sealTaskFamily } from "../src/task/family-budget";
import { SessionStatsTracker } from "../src/session/session-stats";

const model = buildModel({
	id: "cursor-test",
	name: "Cursor",
	provider: "cursor",
	api: "cursor-agent",
	baseUrl: "https://example.invalid",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8192,
	maxTokens: 2048,
});
const tool: AgentTool = {
	name: "fixture_tool",
	label: "Fixture",
	description: "Fixture tool",
	parameters: type({}) as unknown as AgentTool["parameters"],
	execute: async () => ({ content: [], details: {} }),
};
const message: AssistantMessage = {
	role: "assistant",
	content: [{ type: "text", text: "ok" }],
	api: "mock",
	provider: "mock",
	model: "mock",
	usage: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "stop",
	timestamp: 1,
};

describe("held session inference boundary", () => {
	test("preserves Cursor-specific prepared tools when no switch is requested", async () => {
		const auth = await AuthStorage.create(":memory:");
		let request: Context | undefined;
		const agent = new Agent({
			initialState: { model, systemPrompt: ["system"], tools: [] },
			getCursorTools: () => [tool],
			streamFn: (_model, context) => {
				request = context;
				const stream = new AssistantMessageEventStream();
				queueMicrotask(() => stream.push({ type: "done", reason: "stop", message }));
				return stream;
			},
		});
		const session = new AgentSession({
			agent,
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated({ "compaction.enabled": false }),
			modelRegistry: new ModelRegistry(auth),
		});
		try {
			await agent.prompt("hello");
			expect(request?.tools?.map(entry => entry.name)).toContain("fixture_tool");
		} finally {
			await session.dispose();
			auth.close();
		}
	});

	test("same-value owner intent between the held boundary and capture stops the request", async () => {
		const auth = await AuthStorage.create(":memory:");
		const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
		const session = new AgentSession({
			agent,
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated({}),
			modelRegistry: new ModelRegistry(auth),
		});
		try {
			await agent.inferenceBoundary?.(
				{ systemPrompt: ["system"], tools: [], messages: [] },
				new AbortController().signal,
			);
			session.setThinkingLevel(session.configuredThinkingLevel());
			await expect(agent.onRequestAttempt?.("attempt", model, undefined)).rejects.toThrow(
				"Selection changed after the held boundary",
			);
		} finally {
			await session.dispose();
			auth.close();
		}
	});
	test("owner reselection during asynchronous family admission invalidates capture", async () => {
		const auth = await AuthStorage.create(":memory:");
		const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
		const session = new AgentSession({
			agent,
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated({}),
			modelRegistry: new ModelRegistry(auth),
		});
		const family = createTaskFamily(session.sessionId);
		const release = Promise.withResolvers<void>();
		session.taskFamily = {
			...family,
			request: async id => {
				await release.promise;
				await family.request(id);
			},
		};
		try {
			await agent.inferenceBoundary?.(
				{ systemPrompt: ["system"], tools: [], messages: [] },
				new AbortController().signal,
			);
			const admission = agent.onRequestAttempt?.("delayed", model, undefined);
			session.setThinkingLevel(session.configuredThinkingLevel());
			release.resolve();
			await expect(admission).rejects.toThrow("Selection changed after the held boundary");
		} finally {
			await family.shutdown();
			await session.dispose();
			auth.close();
		}
	});

	test("links the actual persisted assistant entry to its native selection and response ID", async () => {
		const dir = TempDir.createSync("native-request-link-");
		const auth = await AuthStorage.create(":memory:");
		const manager = SessionManager.create(dir.path(), dir.join("sessions"));
		const agent = new Agent({
			initialState: { model, systemPrompt: ["system"], tools: [] },
			streamFn: () => {
				const stream = new AssistantMessageEventStream();
				queueMicrotask(() =>
					stream.push({
						type: "done",
						reason: "stop",
						message: { ...message, provider: model.provider, model: model.id, responseId: "response-1" },
					}),
				);
				return stream;
			},
		});
		const session = new AgentSession({
			agent,
			sessionManager: manager,
			settings: Settings.isolated({ "compaction.enabled": false }),
			modelRegistry: new ModelRegistry(auth),
		});
		try {
			await agent.prompt("hello");
			await session.settleInFlightMessagePersistence();
			manager.appendMessageToBranch({ role: "user", content: "off-branch", timestamp: 2 }, null);
			session.sessionSwitching!.persistState("fixture", { enabled: true });
			const allEntries = manager.getEntries();
			for (const [index, entry] of allEntries.entries()) {
				if (
					entry.type === "custom" &&
					["session_request_selection", "session_request_usage", "session_switching_state"].includes(
						entry.customType,
					)
				) {
					expect(entry.data).toMatchObject({ journalRevision: index });
				}
			}
			expect(session.sessionSwitching!.readState("fixture")).toEqual({ enabled: true });
			const entries = manager.getBranchView();
			const link = entries.find(entry => entry.type === "custom" && entry.customType === "session_request_usage");
			expect(link?.type).toBe("custom");
			if (!link || link.type !== "custom") throw new Error("Missing request link");
			const data = link.data as { attemptId: string; usageEntryId: string; requestId: string; selectionId: string };
			expect(data.requestId).toBe("response-1");
			expect(data.selectionId).toBeTruthy();
			const persisted = entries.find(entry => entry.id === data.usageEntryId);
			expect(persisted?.type).toBe("message");
			if (!persisted || persisted.type !== "message") throw new Error("Missing assistant entry");
			expect(persisted.message).toMatchObject({ role: "assistant", nativeRequestAttemptId: data.attemptId });
		} finally {
			await session.dispose();
			auth.close();
			dir.removeSync();
		}
	});
	test("does not link a response whose model differs from the selected request", async () => {
		const dir = TempDir.createSync("native-request-mismatch-");
		const auth = await AuthStorage.create(":memory:");
		const manager = SessionManager.create(dir.path(), dir.join("sessions"));
		const agent = new Agent({
			initialState: { model, systemPrompt: ["system"], tools: [] },
			streamFn: () => {
				const stream = new AssistantMessageEventStream();
				queueMicrotask(() =>
					stream.push({
						type: "done",
						reason: "stop",
						message: { ...message, provider: "other", model: "other", responseId: "other-response" },
					}),
				);
				return stream;
			},
		});
		const session = new AgentSession({
			agent,
			sessionManager: manager,
			settings: Settings.isolated({ "compaction.enabled": false }),
			modelRegistry: new ModelRegistry(auth),
		});
		try {
			await agent.prompt("hello");
			await session.settleInFlightMessagePersistence();
			expect(
				manager
					.getBranchView()
					.some(entry => entry.type === "custom" && entry.customType === "session_request_usage"),
			).toBe(false);
		} finally {
			await session.dispose();
			auth.close();
			dir.removeSync();
		}
	});
	test("child inference journals its exact persisted assistant entry without a switching facade", async () => {
		const dir = TempDir.createSync("native-child-link-");
		const auth = await AuthStorage.create(":memory:");
		const manager = SessionManager.create(dir.path(), dir.join("sessions"));
		const agent = new Agent({
			initialState: { model, systemPrompt: ["system"], tools: [] },
			streamFn: () => {
				const stream = new AssistantMessageEventStream();
				queueMicrotask(() =>
					stream.push({
						type: "done",
						reason: "stop",
						message: { ...message, provider: model.provider, model: model.id, responseId: "child-response" },
					}),
				);
				return stream;
			},
		});
		const session = new AgentSession({
			agent,
			agentKind: "sub",
			sessionManager: manager,
			settings: Settings.isolated({ "compaction.enabled": false }),
			modelRegistry: new ModelRegistry(auth),
		});
		const root = createTaskFamily("child-root");
		await root.acquire("spawn", "main", "task");
		session.taskFamily = await root.attach("spawn", session.sessionId, "main");
		try {
			await agent.prompt("hello");
			await session.settleInFlightMessagePersistence();
			expect(session.sessionSwitching).toBeUndefined();
			const entries = manager.getEntries();
			const link = entries.find(entry => entry.type === "custom" && entry.customType === "session_request_usage");
			if (!link || link.type !== "custom") throw new Error("Missing child request link");
			const data = link.data as { attemptId: string; usageEntryId: string; requestId: string; selection: unknown };
			const selection = entries.find(
				entry => entry.type === "custom" && entry.customType === "session_request_selection",
			);
			if (!selection || selection.type !== "custom") throw new Error("Missing child request selection");
			if (!selection.data || typeof selection.data !== "object" || !("snapshot" in selection.data))
				throw new Error("Missing selection snapshot");
			expect(selection.data.snapshot).toEqual(data.selection);
			expect(data.requestId).toBe("child-response");
			expect(entries.find(entry => entry.id === data.usageEntryId)).toMatchObject({
				type: "message",
				message: { nativeRequestAttemptId: data.attemptId },
			});
		} finally {
			await root.shutdown();
			await session.dispose();
			auth.close();
			dir.removeSync();
		}
	});

	test("finite root seal records membership and prevents a later request", async () => {
		const dir = TempDir.createSync("native-family-seal-");
		const auth = await AuthStorage.create(":memory:");
		const manager = SessionManager.create(dir.path(), dir.join("sessions"));
		const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
		const session = new AgentSession({
			agent,
			sessionManager: manager,
			settings: Settings.isolated({}),
			modelRegistry: new ModelRegistry(auth),
		});
		const family = createTaskFamily(session.sessionId);
		session.taskFamily = family;
		try {
			await family.request("first");
			const closure = await session.sealTaskFamilyObservation();
			expect(closure.requests).toEqual([{ attemptId: "first", sessionId: session.sessionId }]);
			const record = manager
				.getBranchView()
				.find(entry => entry.type === "custom" && entry.customType === "session_family_closure");
			expect(record?.type).toBe("custom");
			if (!record || record.type !== "custom") throw new Error("Missing family closure");
			expect(record.data).toMatchObject({
				rootSessionId: session.sessionId,
				timestamp: expect.any(Number),
				journalRevision: expect.any(Number),
			});
			await expect(agent.onRequestAttempt?.("continued", model, undefined)).rejects.toThrow("lineage_unavailable");
		} finally {
			await family.shutdown();
			await session.dispose();
			auth.close();
			dir.removeSync();
		}
	});
	test("a live root request cannot be sealed as a finished observation", async () => {
		const dir = TempDir.createSync("native-family-live-");
		const auth = await AuthStorage.create(":memory:");
		const manager = SessionManager.create(dir.path(), dir.join("sessions"));
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const agent = new Agent({
			initialState: { model, systemPrompt: ["system"], tools: [] },
			streamFn: () => {
				const stream = new AssistantMessageEventStream();
				started.resolve();
				void release.promise.then(() =>
					stream.push({
						type: "done",
						reason: "stop",
						message: { ...message, provider: model.provider, model: model.id },
					}),
				);
				return stream;
			},
		});
		const session = new AgentSession({
			agent,
			sessionManager: manager,
			settings: Settings.isolated({ "compaction.enabled": false }),
			modelRegistry: new ModelRegistry(auth),
		});
		const family = createTaskFamily(session.sessionId);
		session.taskFamily = family;
		try {
			const running = agent.prompt("hello");
			await started.promise;
			await expect(session.sealTaskFamilyObservation()).rejects.toThrow("family_not_settled");
			release.resolve();
			await running;
		} finally {
			release.resolve();
			await family.shutdown();
			await session.dispose();
			auth.close();
			dir.removeSync();
		}
	});
	test("side inference in flight prevents sealing and post-seal side inference cannot dispatch", async () => {
		const dir = TempDir.createSync("native-side-fence-");
		const auth = await AuthStorage.create(":memory:");
		const make = () => {
			const manager = SessionManager.create(dir.path(), dir.join("sessions"));
			const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
			const started = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			let calls = 0;
			const session = new AgentSession({
				agent,
				sessionManager: manager,
				settings: Settings.isolated({ "compaction.enabled": false }),
				modelRegistry: new ModelRegistry(auth),
				sideStreamFn: () => {
					calls++;
					const stream = new AssistantMessageEventStream();
					started.resolve();
					void release.promise.then(() =>
						stream.push({
							type: "done",
							reason: "stop",
							message: { ...message, provider: model.provider, model: model.id },
						}),
					);
					return stream;
				},
			});
			const family = createTaskFamily(session.sessionId);
			session.taskFamily = family;
			return { session, family, started, release, calls: () => calls };
		};
		const active = make();
		const sealed = make();
		try {
			const running = active.session.runEphemeralTurn({ promptText: "side" });
			await active.started.promise;
			await expect(active.session.sealTaskFamilyObservation()).rejects.toThrow("family_not_settled");
			active.release.resolve();
			await running;
			await sealed.session.sealTaskFamilyObservation();
			await expect(sealed.session.runEphemeralTurn({ promptText: "late side" })).rejects.toThrow(
				"lineage_unavailable",
			);
			expect(sealed.calls()).toBe(0);
		} finally {
			active.release.resolve();
			sealed.release.resolve();
			await active.family.shutdown();
			await sealed.family.shutdown();
			await active.session.dispose();
			await sealed.session.dispose();
			auth.close();
			dir.removeSync();
		}
	});

	test("native target projection recounts expanded replay history", async () => {
		const auth = await AuthStorage.create(":memory:");
		const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
		const manager = SessionManager.inMemory();
		const settings = Settings.isolated({});
		const tracker = new SessionStatsTracker({
			agent,
			sessionManager: manager,
			modelRegistry: new ModelRegistry(auth),
			model: () => model,
			session: { model, systemPrompt: ["system"], settings },
		});
		try {
			const small = tracker.estimateProjectedContext(model, {
				systemPrompt: ["system"],
				tools: [],
				messages: [{ role: "user", content: "short", timestamp: 1 }],
			});
			const expanded = tracker.estimateProjectedContext(model, {
				systemPrompt: ["system"],
				tools: [],
				messages: [{ role: "user", content: "expanded historical replay ".repeat(1000), timestamp: 1 }],
			});
			expect(expanded).toBeGreaterThan(small);
		} finally {
			await manager.close();
			auth.close();
		}
	});
	test("same-value owner intent wins over delayed extension credential lookup", async () => {
		const auth = await AuthStorage.create(":memory:");
		const registry = new ModelRegistry(auth);
		const credential = Promise.withResolvers<string | undefined>();
		const original = registry.getApiKey.bind(registry);
		registry.getApiKey = () => credential.promise;
		const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
		const session = new AgentSession({
			agent,
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated({}),
			modelRegistry: registry,
		});
		try {
			const pending = session.setModelFromExtension(model);
			session.setThinkingLevel(session.configuredThinkingLevel());
			credential.resolve("key");
			await expect(pending).rejects.toThrow("Selection superseded");
			expect(session.model?.id).toBe(model.id);
		} finally {
			registry.getApiKey = original;
			await session.dispose();
			auth.close();
		}
	});
	test("selection changes during asynchronous context preparation stop dispatch", async () => {
		const auth = await AuthStorage.create(":memory:");
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let requests = 0;
		const agent = new Agent({
			initialState: { model, systemPrompt: ["system"], tools: [] },
			transformContext: async messages => {
				entered.resolve();
				await release.promise;
				return messages;
			},
			streamFn: () => {
				requests++;
				throw new Error("must not dispatch");
			},
		});
		const session = new AgentSession({
			agent,
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated({ "compaction.enabled": false }),
			modelRegistry: new ModelRegistry(auth),
		});
		try {
			const turn = agent.prompt("hello");
			await entered.promise;
			session.setThinkingLevel(session.configuredThinkingLevel());
			release.resolve();
			await turn;
			expect(requests).toBe(0);
			const response = agent.state.messages.findLast(entry => entry.role === "assistant");
			expect(response?.role === "assistant" ? response.errorMessage : "").toContain("Selection changed");
		} finally {
			release.resolve();
			await session.dispose();
			auth.close();
		}
	});
	test("dispose awaits asynchronous native cleanup", async () => {
		const auth = await AuthStorage.create(":memory:");
		const session = new AgentSession({
			agent: new Agent({ initialState: { model } }),
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated({}),
			modelRegistry: new ModelRegistry(auth),
		});
		const release = Promise.withResolvers<void>();
		let finished = false;
		session.addDisposer(async () => {
			await release.promise;
			finished = true;
		});
		const disposal = session.dispose();
		expect(finished).toBe(false);
		release.resolve();
		await disposal;
		expect(finished).toBe(true);
		auth.close();
	});

	test("deferred stores cannot claim a synchronously durable switching receipt", async () => {
		class DeferredStore extends FileSessionStorage {
			readonly defersSyncPublish = true;
		}
		const dir = TempDir.createSync("deferred-switch-evidence-");
		const auth = await AuthStorage.create(":memory:");
		const manager = SessionManager.create(dir.path(), dir.join("sessions"), new DeferredStore());
		const agent = new Agent({ initialState: { model } });
		const session = new AgentSession({
			agent,
			sessionManager: manager,
			settings: Settings.isolated({}),
			modelRegistry: new ModelRegistry(auth),
		});
		try {
			expect(() => session.sessionSwitching!.persistState("policy", {})).toThrow("synchronously durable");
			expect(
				manager
					.getEntries()
					.some(entry => entry.type === "custom" && entry.customType === "session_switching_state"),
			).toBe(false);
		} finally {
			await session.dispose();
			auth.close();
			dir.removeSync();
		}
	});

	test("a child without durable request evidence prevents root observation sealing", async () => {
		const auth = await AuthStorage.create(":memory:");
		const family = createTaskFamily("durable-root");
		await family.acquire("spawn", "main", "task");
		const manager = SessionManager.inMemory();
		const childFamily = await family.attach("spawn", manager.getSessionId(), "main");
		const agent = new Agent({ initialState: { model } });
		const session = new AgentSession({
			agent,
			sessionManager: manager,
			settings: Settings.isolated({}),
			modelRegistry: new ModelRegistry(auth),
			agentKind: "sub",
		});
		session.taskFamily = childFamily;
		try {
			await agent.onRequestAttempt?.("uncaptured", model, undefined);
			await family.childSettled("spawn", "Child", "completed");
			await family.finish("spawn", "completed");
			expect(() => sealTaskFamily(family)).toThrow("family_not_settled");
		} finally {
			await family.shutdown();
			await session.dispose();
			auth.close();
		}
	});

	test("failed held compaction neither changes models nor retries another compaction candidate", async () => {
		const dir = TempDir.createSync("held-compaction-exact-");
		const auth = await AuthStorage.create(":memory:");
		auth.keys.setRuntime(model.provider, "test-key");
		const registry = new ModelRegistry(auth);
		const target = { ...model, id: "smaller-target" };
		vi.spyOn(registry, "getAvailable").mockReturnValue([model, target]);
		const compact = vi.spyOn(compactionModule, "compact").mockRejectedValue(new Error("compaction transport failed"));
		const manager = SessionManager.create(dir.path(), dir.join("sessions"));
		for (let index = 0; index < 3; index++) {
			manager.appendMessage({ role: "user", content: "previous turn ".repeat(100), timestamp: index });
			manager.appendMessage({
				...message,
				provider: model.provider,
				model: model.id,
				content: [{ type: "text", text: "previous answer ".repeat(100) }],
			});
		}
		const agent = new Agent({
			initialState: { model, systemPrompt: ["system"], messages: manager.buildSessionContext().messages },
			streamFn: () => {
				const stream = new AssistantMessageEventStream();
				queueMicrotask(() =>
					stream.push({
						type: "done",
						reason: "stop",
						message: { ...message, provider: model.provider, model: model.id },
					}),
				);
				return stream;
			},
		});
		const session = new AgentSession({
			agent,
			sessionManager: manager,
			modelRegistry: registry,
			settings: Settings.isolated({
				"compaction.enabled": false,
				"compaction.methodOrder": ["soft"],
				"compaction.keepRecentTokens": 1,
			}),
		});
		const receipts: string[] = [];
		session.sessionSwitching!.onReceipt(receipt => {
			receipts.push(receipt.status);
		});
		session.sessionSwitching!.onBoundary(async snapshot => {
			await session.sessionSwitching!.queue({
				id: "compact-exact",
				expected: snapshot,
				target: { provider: target.provider, model: target.id, effort: null },
				maxContextFraction: 0.00001,
				compact: { instructions: "retain the work" },
			});
		});
		try {
			await agent.prompt("continue");
			expect(compact).toHaveBeenCalledTimes(1);
			expect(compact.mock.calls[0]?.[1].id).toBe(model.id);
			expect(session.model?.id).toBe(model.id);
			expect(receipts).toContain("compaction_failed");
			expect(receipts.at(-1)).toBe("failed");
		} finally {
			await session.dispose();
			auth.close();
			dir.removeSync();
			vi.restoreAllMocks();
		}
	});

	test.each(["unchanged", "message", "system", "tools"] as const)(
		"queued switches use actual prepared context, not boundary entry (%s)",
		async change => {
			const dir = TempDir.createSync("switch-context-witness-");
			const auth = await AuthStorage.create(":memory:");
			auth.keys.setRuntime(model.provider, "test-key");
			const registry = new ModelRegistry(auth);
			vi.spyOn(registry, "getAvailable").mockReturnValue([model]);
			const manager = SessionManager.create(dir.path(), dir.join("sessions"));
			const original = { role: "user", content: "original", timestamp: 1 } as const;
			const agent = new Agent({
				initialState: { model, systemPrompt: ["system"], tools: [], messages: [original] },
			});
			const session = new AgentSession({
				agent,
				sessionManager: manager,
				modelRegistry: registry,
				settings: Settings.isolated({ "compaction.enabled": false }),
			});
			const switching = session.sessionSwitching!;
			const receipts: string[] = [];
			switching.onReceipt(receipt => {
				receipts.push(receipt.status);
			});
			try {
				const snapshot = switching.snapshot();
				await switching.queue({
					id: "outside-boundary",
					expected: snapshot,
					target: { provider: model.provider, model: model.id, effort: null },
					maxContextFraction: 1,
				});
				expect(receipts).toEqual(["queued"]);
				await agent.inferenceBoundary?.({
					systemPrompt: change === "system" ? ["changed"] : ["system"],
					tools: change === "tools" ? [tool] : [],
					messages: change === "message" ? [{ ...original, content: "replaced" }] : [original],
				});
				expect(receipts.at(-1)).toBe(change === "unchanged" ? "noop" : "rejected");
				if (change === "unchanged") expect(switching.snapshot().contextRevision).toBe(snapshot.contextRevision);
			} finally {
				await session.dispose();
				auth.close();
				dir.removeSync();
				vi.restoreAllMocks();
			}
		},
	);

	test("a fresh logical session can seal after the previous session used untracked side inference", async () => {
		const dir = TempDir.createSync("new-session-observation-");
		const auth = await AuthStorage.create(":memory:");
		const manager = SessionManager.create(dir.path(), dir.join("sessions"));
		const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
		const session = new AgentSession({
			agent,
			sessionManager: manager,
			modelRegistry: new ModelRegistry(auth),
			settings: Settings.isolated({ "compaction.enabled": false }),
			sideStreamFn: () => {
				const stream = new AssistantMessageEventStream();
				queueMicrotask(() =>
					stream.push({
						type: "done",
						reason: "stop",
						message: { ...message, provider: model.provider, model: model.id },
					}),
				);
				return stream;
			},
		});
		const families = [createTaskFamily(session.sessionId)];
		session.taskFamily = families[0];
		session.registerSessionChangeCallback(() => {
			const next = createTaskFamily(session.sessionId);
			families.push(next);
			session.taskFamily = next;
		});
		try {
			await session.runEphemeralTurn({ promptText: "old side request" });
			await expect(session.sealTaskFamilyObservation()).rejects.toThrow("family_not_settled");
			expect(await session.newSession()).toBe(true);
			const closure = await session.sealTaskFamilyObservation();
			expect(closure.rootSessionId).toBe(session.sessionId);
			expect(closure.rootSessionId).not.toBe(families[0].rootSessionId);
			expect(closure.requests).toEqual([]);
			await expect(session.runEphemeralTurn({ promptText: "post-seal side request" })).rejects.toThrow(
				"lineage_unavailable",
			);
		} finally {
			await Promise.all(families.map(family => family.shutdown()));
			await session.dispose();
			auth.close();
			dir.removeSync();
		}
	});

	test("automatic session switching in one session does not change model or effort in a parallel session", async () => {
		const dir = TempDir.createSync("parallel-switch-isolation-");
		const auth = await AuthStorage.create(":memory:");
		auth.keys.setRuntime("cursor", "test-key");
		const settings = Settings.isolated({ "compaction.enabled": false });
		const registry = new ModelRegistry(auth);
		const modelA = buildModel({
			id: "model-base",
			name: "Base",
			provider: "cursor",
			api: "cursor-agent",
			baseUrl: "https://example.invalid",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 16384,
			maxTokens: 2048,
		});
		const modelB = buildModel({
			id: "model-target",
			name: "Target",
			provider: "cursor",
			api: "cursor-agent",
			baseUrl: "https://example.invalid",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 16384,
			maxTokens: 2048,
		});
		vi.spyOn(registry, "getAvailable").mockReturnValue([modelA, modelB]);
		const agentA = new Agent({ initialState: { model: modelA, systemPrompt: ["system"], tools: [] } });
		const agentB = new Agent({ initialState: { model: modelA, systemPrompt: ["system"], tools: [] } });
		const sessionA = new AgentSession({
			agent: agentA,
			sessionManager: SessionManager.create(dir.path(), dir.join("sessions-a")),
			settings,
			modelRegistry: registry,
		});
		const sessionB = new AgentSession({
			agent: agentB,
			sessionManager: SessionManager.create(dir.path(), dir.join("sessions-b")),
			settings,
			modelRegistry: registry,
		});
		try {
			const switchingA = sessionA.sessionSwitching!;
			const switchingB = sessionB.sessionSwitching!;
			const snapA = switchingA.snapshot();
			const snapB = switchingB.snapshot();
			const initialDefaultThinking = cfgDefaultThinkingLevel.get(settings);
			const initialModelRoles = structuredClone(cfgModelRoles.get(settings));
			expect(snapA.model).toBe("model-base");
			expect(snapB.model).toBe("model-base");

			const receiptsA: string[] = [];
			const receiptsB: string[] = [];
			switchingA.onReceipt(receipt => receiptsA.push(receipt.status));
			switchingB.onReceipt(receipt => receiptsB.push(receipt.status));
			switchingA.onBoundary(async current => {
				await switchingA.queue({
					id: "sw-parallel-1",
					expected: current,
					target: { provider: modelB.provider, model: modelB.id, effort: "low" },
					maxContextFraction: 1,
				});
			});

			await agentA.inferenceBoundary?.({ systemPrompt: ["system"], tools: [], messages: [] });
			expect(receiptsA).toContain("applied");
			expect(receiptsB).toEqual([]);
			expect(sessionA.model?.id).toBe("model-target");
			expect(switchingA.snapshot().model).toBe("model-target");
			expect(switchingA.snapshot().configuredEffort).toBe("low");
			expect(sessionB.model?.id).toBe("model-base");
			expect(switchingB.snapshot().model).toBe("model-base");
			expect(switchingB.snapshot().configuredEffort).toBe(snapB.configuredEffort);
			expect(cfgDefaultThinkingLevel.get(settings)).toBe(initialDefaultThinking);
			expect(cfgModelRoles.get(settings)).toEqual(initialModelRoles);
			expect(sessionB.thinkingLevel).toBeUndefined();
		} finally {
			await sessionA.dispose();
			await sessionB.dispose();
			auth.close();
			dir.removeSync();
			vi.restoreAllMocks();
		}
	});
});
