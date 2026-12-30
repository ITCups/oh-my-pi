import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import type { AgentToolContext } from "@oh-my-pi/pi-agent-core";
import { Effort, type ImageContent } from "@oh-my-pi/pi-ai";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { Settings } from "../src/config/settings";
import type { HostBinding, NativeDialogBroker } from "../src/local-control/dialogs";
import {
	bindNativeControlSession,
	installNativeDialogs,
	nativeControlApiVersion,
	nativePendingModelSwitch,
	releaseNativeDialogs,
	requestNativeStop,
	setNativeModel,
} from "../src/local-control/runtime-api";
import { InteractiveMode } from "../src/modes/interactive-mode";
import { cfgCompactionEnabled } from "../src/session/context-settings";
import type { ToolSession } from "../src/tools";
import { AskTool } from "../src/tools/ask";
import { useModeHarness } from "./helpers/tcodingagen19";
import { until } from "./helpers/tcodingagen21";

const IMAGE: ImageContent = { type: "image", data: "aW1hZ2U=", mimeType: "image/png" };

// Real broker -> interactive controller -> AskTool, with no paid inference or external requests.
describe("native session workspace parity", () => {
	const h = useModeHarness({
		startTerminal: true,
		setup: ({ authStorage }) => authStorage.keys.setRuntime("anthropic", "test-key"),
	});
	let broker: NativeDialogBroker;
	let binding: HostBinding;
	let hostRoot: string | undefined;

	beforeEach(async () => {
		hostRoot = process.env.ATLAS_HOST_ROOT;
		delete process.env.ATLAS_HOST_ROOT;
		expect(h.mode).toBeInstanceOf(InteractiveMode);
		vi.spyOn(h.mode.shell, "native").mockReturnValue(true);
		vi.spyOn(h.modelRegistry, "refreshSelectedModelMetadata").mockImplementation(async model => model);
		await h.mode.initHooksAndCustomTools();
		binding = { machine: "host", sessionId: h.session.sessionManager.getSessionId(), generation: "parity" };
		broker = installNativeDialogs(binding);
	});

	afterEach(() => {
		if (broker) releaseNativeDialogs(broker);
		if (hostRoot !== undefined) process.env.ATLAS_HOST_ROOT = hostRoot;
	});

	it("reads idle, queued and flushed model selection without changing the stream", async () => {
		const target = h.modelRegistry.find("anthropic", "claude-opus-4-5")!;
		vi.spyOn(h.modelRegistry, "getAvailable").mockReturnValue([h.model, target]);
		let streaming = true;
		Object.defineProperty(h.session, "isStreaming", { configurable: true, get: () => streaming });
		expect(nativeControlApiVersion).toBe(1);
		expect(nativePendingModelSwitch()).toBeNull();
		await setNativeModel(binding, `${target.provider}/${target.id}:high`, { immediate: false });
		expect(h.session.model?.id).toBe(h.model.id);
		expect(nativePendingModelSwitch(binding)).toEqual({
			model: `anthropic/${target.id}`,
			thinkingLevel: Effort.High,
		});
		const snapshot = h.mode.getPendingModelSwitch()!;
		snapshot.model = "changed by reader";
		expect(nativePendingModelSwitch()?.model).toBe(`anthropic/${target.id}`);
		expect(() => nativePendingModelSwitch({ ...binding, generation: "stale" })).toThrow(
			"Stale native session binding",
		);
		await expect(setNativeModel(binding, "missing-provider/missing-model")).rejects.toThrow("no available model");
		expect(nativePendingModelSwitch()?.model).toBe(`anthropic/${target.id}`);
		streaming = false;
		await h.mode.flushPendingModelSwitch();
		expect(h.session.model?.id).toBe(target.id);
		expect(h.session.configuredThinkingLevel()).toBe(Effort.High);
		expect(nativePendingModelSwitch(binding)).toBeNull();
		releaseNativeDialogs(broker);
		expect(nativePendingModelSwitch()).toBeNull();
	});

	it("real abort skips the obsolete selection and resumes queued work only on the immediate model", async () => {
		const queued = h.modelRegistry.find("anthropic", "claude-opus-4-5")!;
		const immediate = h.modelRegistry.find("anthropic", "claude-haiku-4-5")!;
		vi.spyOn(h.modelRegistry, "getAvailable").mockReturnValue([h.model, queued, immediate]);
		cfgCompactionEnabled.set(h.session.settings, false);
		const started = Promise.withResolvers<void>();
		const usedModels: string[] = [];
		const transitions: string[] = [];
		const mock = createMockModel({
			handler: () => ({ content: ["done"], delayMs: usedModels.length === 1 ? 60_000 : 0 }),
		});
		h.session.agent.streamFn = (model, context, options) => {
			usedModels.push(model.id);
			started.resolve();
			return mock.stream(model, context, options);
		};
		const unsubscribe = h.session.subscribe(event => {
			if (event.type === "model_changed") transitions.push(h.session.model!.id);
		});
		h.mode.eventController.subscribeToAgent();
		const running = h.session.prompt("running");
		try {
			await started.promise;
			await setNativeModel(binding, `anthropic/${queued.id}`, { immediate: false });
			h.session.agent.followUp({ role: "user", content: "queued", timestamp: Date.now() });
			await setNativeModel(binding, `anthropic/${immediate.id}`, { immediate: true });
			await running;
			await until(() => usedModels.length >= 2, "queued turn did not resume");
			await h.session.waitForIdle();
			expect(usedModels).toEqual([h.model.id, immediate.id]);
			expect(transitions).toEqual([immediate.id]);
			expect(nativePendingModelSwitch()).toBeNull();
		} finally {
			unsubscribe();
			await h.session.abort();
			await running;
		}
	});

	it.each(["stop", "rebind"] as const)("rejects an immediate request after %s during abort", async action => {
		const target = h.modelRegistry.find("anthropic", "claude-opus-4-5")!;
		vi.spyOn(h.modelRegistry, "getAvailable").mockReturnValue([h.model, target]);
		const aborted = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const originalAbort = h.session.abort.bind(h.session);
		const abort = vi.spyOn(h.session, "abort").mockImplementation(async options => {
			await originalAbort(options);
			aborted.resolve();
			await resume.promise;
		});
		const replacement = vi.fn(async () => {});
		const request = setNativeModel(binding, `anthropic/${target.id}`, { immediate: true });
		try {
			await aborted.promise;
			if (action === "stop") requestNativeStop(binding);
			else
				bindNativeControlSession(h.session, async () => {}, {
					applyAgentModelChange: replacement,
					getPendingModelSwitch: () => null,
					clearPendingModelSwitch: () => {},
				});
			resume.resolve();
			await expect(request).rejects.toThrow("Stale native session binding");
			expect(replacement).not.toHaveBeenCalled();
			expect(h.session.model?.id).toBe(h.model.id);
		} finally {
			resume.resolve();
			abort.mockRestore();
		}
	});

	it.each(["sessionId", "transcriptEpoch"] as const)("never applies a selection from an old %s", async identity => {
		const target = h.modelRegistry.find("anthropic", "claude-opus-4-5")!;
		vi.spyOn(h.modelRegistry, "getAvailable").mockReturnValue([h.model, target]);
		let streaming = true;
		Object.defineProperty(h.session, "isStreaming", { configurable: true, get: () => streaming });
		await setNativeModel(binding, `anthropic/${target.id}`, { immediate: false });
		streaming = false;
		const originalEpoch = h.session.transcriptEpoch;
		const sessionId =
			identity === "sessionId"
				? vi.spyOn(h.session.sessionManager, "getSessionId").mockReturnValue("new-transcript")
				: undefined;
		if (identity === "transcriptEpoch") {
			Object.defineProperty(h.session, "transcriptEpoch", { configurable: true, get: () => originalEpoch + 1 });
		}
		try {
			expect(h.mode.getPendingModelSwitch()).toBeNull();
			await h.mode.flushPendingModelSwitch();
			expect(h.session.model?.id).toBe(h.model.id);
		} finally {
			sessionId?.mockRestore();
			Reflect.deleteProperty(h.session, "transcriptEpoch");
			Reflect.deleteProperty(h.session, "isStreaming");
		}
	});

	it("applies an idle native switch without creating a pending selection", async () => {
		const target = h.modelRegistry.find("anthropic", "claude-opus-4-5")!;
		vi.spyOn(h.modelRegistry, "getAvailable").mockReturnValue([h.model, target]);
		await setNativeModel(binding, `anthropic/${target.id}`, { immediate: false });
		expect(h.session.model?.id).toBe(target.id);
		expect(nativePendingModelSwitch()).toBeNull();
	});

	it("delivers multi-megabyte remote field and note images without rewriting option values", async () => {
		const tool = new AskTool({
			hasUI: false,
			settings: Settings.isolated({ "ask.timeout": 0, "ask.notify": "off", "speech.enabled": false }),
		} as unknown as ToolSession);
		const context = { hasUI: true, ui: h.mode.getToolUIContext(), abort: vi.fn() } as unknown as AgentToolContext;
		const html = `<form>
			<fieldset><legend>Database</legend>
			<label><input type="radio" name="db" value="sqlite">SQLite</label>
			<label><input type="radio" name="db" value="postgres">Postgres</label></fieldset>
			<fieldset><legend>Features</legend>
			<label><input type="checkbox" name="features" value="literal [Image #1]">Literal marker</label>
			<label><input type="checkbox" name="features" value="ci">CI</label></fieldset>
			<label>Screenshot <textarea name="screenshot"></textarea></label>
		</form>`;
		const large: ImageContent = { ...IMAGE, data: Buffer.alloc(2 * 1024 * 1024 + 1).toString("base64") };
		const execution = tool.execute("remote-images", { html }, undefined, undefined, context);
		const [pending] = broker.snapshot();
		expect(pending.spec.kind).toBe("html_form");
		expect(
			broker.resolve(binding, pending.id, {
				kind: "form_submit",
				data: { db: "sqlite", features: ["literal [Image #1]", "ci"], screenshot: "screen [Image #1]" },
				resolvedImages: { db: [IMAGE], features: [IMAGE], screenshot: [large] },
				notes: [{ name: "db", option: "SQLite", text: "note without markers", images: [large] }],
			}).status,
		).toBe("accepted");
		const result = await execution;
		expect(result.content.filter(block => block.type === "image")).toEqual([large, IMAGE, IMAGE, large]);
		const summary = result.content[0];
		expect(summary.type).toBe("text");
		if (summary.type !== "text") throw new Error("Missing ask text summary");
		expect(summary.text).toContain('"db": "sqlite"');
		expect(summary.text).toContain('"literal [Image #1]"');
		expect(summary.text).toContain('"screenshot": "screen [Image #4]"');
		expect(summary.text).toContain('{"field":"db","note":"SQLite","images":[1]}');
		expect(summary.text).toContain('{"field":"screenshot","images":[4]}');
		expect(result.details?.notes).toMatchObject([{ name: "db", text: "note without markers" }]);
	});
});
