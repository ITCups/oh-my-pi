import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";

let session: AgentSession | undefined;
let auth: AuthStorage | undefined;
afterEach(async () => {
	await session?.dispose();
	auth?.close();
	session = undefined;
	auth = undefined;
});

test("idle extensions observe every native user wait through settlement and rejection", async () => {
	// Select the same source SDK as runtime acceptance, rather than loading a second package graph.
	const source = process.env.OMP_TEST_SOURCE_ROOT ?? fileURLToPath(new URL("../../..", import.meta.url));
	const codingAgent = join(source, "packages/coding-agent/src");
	const { Agent } = await import(join(source, "packages/agent/src/index.ts"));
	const { buildModel } = await import(join(source, "packages/catalog/src/build.ts"));
	const { ModelRegistry } = await import(join(codingAgent, "config/model-registry.ts"));
	const { Settings } = await import(join(codingAgent, "config/settings.ts"));
	const { ExtensionRuntime } = await import(join(codingAgent, "extensibility/extensions/loader.ts"));
	const { ExtensionRunner } = await import(join(codingAgent, "extensibility/extensions/runner.ts"));
	const { initializeExtensions } = await import(join(codingAgent, "modes/runtime-init.ts"));
	const { AgentSession: NativeAgentSession } = await import(join(codingAgent, "session/agent-session.ts"));
	const { AuthStorage: NativeAuthStorage, SqliteAuthCredentialStore } = await import(join(codingAgent, "session/auth-storage.ts"));
	const { SessionManager } = await import(join(codingAgent, "session/session-manager.ts"));
	const credentials: AuthStorage = new NativeAuthStorage(new SqliteAuthCredentialStore(new Database(":memory:")));
	auth = credentials;
	const registry = new ModelRegistry(credentials);
	const manager = SessionManager.inMemory();
	const runner = new ExtensionRunner([], new ExtensionRuntime(), process.cwd(), manager, registry);
	const model = buildModel({
		id: "local-test", name: "local-test", api: "openai-completions", provider: "openai",
		baseUrl: "http://127.0.0.1:9/v1", reasoning: false, input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 128,
	});
	const agent = new Agent({ initialState: { model, tools: [] } });
	const target: AgentSession = new NativeAgentSession({
		agent,
		sessionManager: manager,
		modelRegistry: registry,
		settings: Settings.isolated({ "compaction.enabled": false, "todo.enabled": false }),
		extensionRunner: runner,
	});
	session = target;
	const context = runner.createContext();
	expect(context.hasPendingUserInteraction?.()).toBeUndefined();
	await initializeExtensions(target, {
		reportSendError: (_action, error) => { throw error; },
		reportRuntimeError: error => { throw error; },
	});
	expect(context.isIdle()).toBe(true);
	expect(context.hasPendingUserInteraction?.()).toBe(false);
	const first = Promise.withResolvers<void>();
	const second = Promise.withResolvers<void>();
	const outer = target.waitForUser(() => first.promise);
	const inner = target.waitForUser(() => second.promise);
	const failure = new Error("dialog cancelled");
	const outcome = inner.catch(error => error);
	try {
		expect(context.isIdle()).toBe(true);
		expect(context.hasPendingUserInteraction?.()).toBe(true);
		first.resolve();
		await outer;
		expect(context.hasPendingUserInteraction?.()).toBe(true);
		second.reject(failure);
		expect(await outcome).toBe(failure);
		expect(context.hasPendingUserInteraction?.()).toBe(false);
	} finally {
		first.resolve();
		second.resolve();
		await Promise.allSettled([outer, inner]);
	}
});
