import { describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { Agent, type AgentTool, type AgentToolContext } from "@oh-my-pi/pi-agent-core";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { type } from "@oh-my-pi/omptype";
import { Settings } from "../src/config/settings";
import { ModelRegistry } from "../src/config/model-registry";
import { ExtensionRunner } from "../src/extensibility/extensions/runner";
import { AgentSession } from "../src/session/agent-session";
import { AuthStorage } from "../src/session/auth-storage";
import { SessionManager } from "../src/session/session-manager";
import { createAgentSession } from "../src/sdk";
import { initializeExtensions } from "../src/modes/runtime-init";
import { assertCompletionSnapshot } from "../src/task/completion-snapshot";
import { assertPerCallModelApproved, PerCallModelError } from "../src/task/model-approval";
import { cfgTaskMaxEffort } from "../src/task/settings";

describe("native completion v2", () => {
	test("verifies complete snapshot contents and rejects drift and links", async () => {
		const dir = await fs.mkdtemp(path.join(os.tmpdir(), "completion-v2-"));
		const snapshotPath = path.join(dir, "snapshot"),
			project = path.join(snapshotPath, "project");
		const id = "a".repeat(64),
			content = "uncommitted source";
		try {
			await fs.mkdir(project, { recursive: true });
			await fs.writeFile(path.join(snapshotPath, ".snapshot-lease"), id, { mode: 0o400 });
			await fs.writeFile(path.join(project, "new.ts"), content, { mode: 0o400 });
			await fs.chmod(project, 0o500);
			await fs.chmod(snapshotPath, 0o500);
			const snapshot = {
				id,
				path: snapshotPath,
				cwd: project,
				roots: [{ key: "project", path: project }],
				inputs: [{ key: "project/new.ts", digest: createHash("sha256").update(content).digest("hex") }],
			};
			await assertCompletionSnapshot(snapshot);
			await expect(assertCompletionSnapshot({ ...snapshot, cwd: dir })).rejects.toThrow();
			await expect(assertCompletionSnapshot({ ...snapshot, inputs: [] })).rejects.toThrow();
			await fs.chmod(project, 0o700);
			await fs.unlink(path.join(project, "new.ts"));
			await fs.symlink(path.join(dir, "outside"), path.join(project, "new.ts"));
			await fs.chmod(project, 0o500);
			await expect(assertCompletionSnapshot(snapshot)).rejects.toThrow();
		} finally {
			await fs.chmod(snapshotPath, 0o700).catch(() => {});
			await fs.chmod(project, 0o700).catch(() => {});
			await fs.rm(dir, { recursive: true, force: true });
		}
	});
	test("checks each scope mutation and only signals after a committed todo", async () => {
		const auth = await AuthStorage.create(":memory:");
		const manager = SessionManager.inMemory();
		const settings = Settings.isolated({ "compaction.enabled": false });
		const registry = new ModelRegistry(auth, undefined, { cacheDbPath: ":memory:" });
		const runner = new ExtensionRunner([], {}, process.cwd(), manager, registry, undefined, settings);
		const session = new AgentSession({
			agent: new Agent({ initialState: { systemPrompt: [], tools: [] } }),
			sessionManager: manager,
			settings,
			modelRegistry: registry,
			extensionRunner: runner,
		});
		const active = [
			{
				name: "work",
				tasks: [
					{ content: "first", status: "pending" as const },
					{ content: "second", status: "pending" as const },
				],
			},
		];
		const partial = [
			{
				name: "work",
				tasks: [
					{ content: "first", status: "completed" as const },
					{ content: "second", status: "pending" as const },
				],
			},
		];
		const commits: unknown[] = [];
		const finished = [
			{
				name: "work",
				tasks: [
					{ content: "first", status: "completed" as const },
					{ content: "second", status: "completed" as const },
				],
			},
		];
		try {
			session.setTodoPhases(active);
			session.setTodoPhases(finished);
			expect(session.getTodoPhases()).toEqual(finished);
			session.setTodoPhases(active);
			const api = runner.createContext().completionValidation!;
			const stopped = new AbortController();
			stopped.abort(new Error("owner stop"));
			await expect(api.dispatch("review", "test/model:low", stopped.signal)).rejects.toThrow("owner stop");
			expect(api.version).toBe(2);
			api.setGate(
				() => false,
				undefined,
				(before, after) => commits.push([before, after]),
			);
			expect(() => session.setTodoPhases(partial)).toThrow("completion-validation-required");
			expect(commits).toEqual([]);
			expect(session.getTodoPhases()).toEqual(active);
			api.setGate(
				() => true,
				undefined,
				(before, after) => commits.push([before, after, session.getTodoPhases()]),
			);
			session.commitTodoPhases(partial);
			expect(commits).toEqual([[active, partial, partial]]);
		} finally {
			await session.dispose();
			await manager.close();
			auth.close();
		}
	});
	test("accepts canonical Kimi high effort without weakening provider or ceiling checks", async () => {
		const auth = await AuthStorage.create(":memory:");
		const manager = SessionManager.inMemory();
		const settings = Settings.isolated({ "compaction.enabled": false, "task.perCallModel": "on" });
		const registry = new ModelRegistry(auth, undefined, { cacheDbPath: ":memory:" });
		const kimi = createMockModel({ provider: "kimi-code", id: "k3.1-pro" }).model;
		const { session } = await createAgentSession({
			cwd: process.cwd(),
			agentDir: process.cwd(),
			sessionManager: manager,
			authStorage: auth,
			modelRegistry: registry,
			settings,
			model: kimi,
			disableExtensionDiscovery: true,
			skills: [],
			promptTemplates: [],
			slashCommands: [],
			enableMCP: false,
			enableLsp: false,
			skipPythonPreflight: true,
		});
		try {
			const runner = session.extensionRunner!;
			await initializeExtensions(session, { reportSendError: () => {}, reportRuntimeError: () => {} });
			const taskTool: AgentTool = {
				name: "task",
				label: "Task",
				description: "Unreachable dispatch fixture",
				parameters: type({}),
				execute: async () => {
					throw new Error("Task execution must not start without a trusted role");
				},
			};
			runner.setNativeToolResolver(name =>
				name === "task"
					? {
							tool: taskTool,
							// Execution is unreachable: only preflight runs before the missing trusted-role error.
							makeContext: () => ({}) as unknown as AgentToolContext,
						}
					: undefined,
			);
			const api = runner.createContext().completionValidation!;
			expect(runner.createContext().model?.provider).toBe("kimi-code");
			// No trusted role is installed: reaching this boundary proves the canonical selector passed parsing.
			await expect(api.dispatch("review", "kimi-code/k3.1-pro:high")).rejects.toThrow(
				"Trusted completion validator role unavailable",
			);
			await expect(api.dispatch("review", "openai-codex/gpt-6.1-terra:high")).rejects.toThrow(
				"same-provider selector",
			);
			cfgTaskMaxEffort.override(settings, "medium");
			await expect(api.dispatch("review", "kimi-code/k3.1-pro:high")).rejects.toThrow(
				"effort exceeds native ceiling",
			);
		} finally {
			await session.dispose();
			await manager.close();
			auth.close();
		}
	});
	test("admits exact active llama-cpp parent model for completion validation despite cloud allowlist", () => {
		const settings = Settings.isolated({
			"task.perCallModel": "on",
			"task.perCallModelAllow": ["openai-codex/gpt-6.1-terra"],
		});
		const qwen = {
			provider: "llama-cpp",
			id: "/d/models/Qwen3.8-27B-UD-Q4_K_M.gguf",
			name: "Qwen3.8",
			api: "openai-completions",
			baseUrl: "http://localhost:31200/v1",
			reasoning: true,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 32768,
			maxTokens: 4096,
		} as any;
		const otherLocal = { ...qwen, id: "/d/models/Other.gguf" } as any;
		const registry = {
			getAll: () => [qwen, otherLocal],
			getAvailable: () => [qwen, otherLocal],
		};
		const parentIdentity = `${qwen.provider}/${qwen.id}`;
		expect(() =>
			assertPerCallModelApproved(
				qwen,
				{ settings, agentName: "completion_validator", parentModelPattern: parentIdentity },
				registry,
			),
		).toThrow(PerCallModelError);
		expect(() =>
			assertPerCallModelApproved(
				qwen,
				{
					settings,
					agentName: "completion_validator",
					parentModelPattern: parentIdentity,
					allowExactParentIdentity: parentIdentity,
				},
				registry,
			),
		).not.toThrow();
		expect(() =>
			assertPerCallModelApproved(
				otherLocal,
				{
					settings,
					agentName: "completion_validator",
					parentModelPattern: parentIdentity,
					allowExactParentIdentity: parentIdentity,
				},
				registry,
			),
		).toThrow(PerCallModelError);
	});
});
