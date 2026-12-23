import { afterEach, describe, expect, it, vi } from "bun:test";
import * as ai from "@oh-my-pi/pi-ai";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { generateTaskLabel } from "@oh-my-pi/pi-coding-agent/task/label";
import { labelEchoesHandle } from "@oh-my-pi/pi-coding-agent/task/task-details";
import { logger } from "@oh-my-pi/pi-utils";

const model = getBundledModel("anthropic", "claude-sonnet-4-5")!;
const settings = Settings.isolated({ modelRoles: { tiny: `${model.provider}/${model.id}` } });
const registry = {
	getAvailable: (kind = "chat") => (kind === "all" ? [model] : []),
	getApiKey: async () => "test-key",
	resolver: vi.fn(() => async () => "test-key"),
} as never;
const titleReply = (text: string) => ({ stopReason: "stop", content: [{ type: "text", text }] }) as never;

afterEach(() => {
	vi.restoreAllMocks();
});

describe("task label generation", () => {
	it("settles when its executor cancellation signal aborts an in-flight title request", async () => {
		const controller = new AbortController();
		const started = Promise.withResolvers<void>();
		const response = Promise.withResolvers<ai.AssistantMessage>();
		let requestSignal: AbortSignal | undefined;
		vi.spyOn(ai, "completeSimple").mockImplementation((_model, _context, options) => {
			requestSignal = options?.signal;
			requestSignal?.addEventListener("abort", () => response.resolve(titleReply("")), { once: true });
			started.resolve();
			return response.promise;
		});

		const label = generateTaskLabel("Investigate shutdown", registry, settings, undefined, controller.signal);
		await started.promise;
		controller.abort();

		expect(requestSignal).toBe(controller.signal);
		expect(await label).toBeNull();
	});

	it.each([
		["<title>AuthLoader</title>", null],
		["<title>Sleep then reply done</title>", "Sleep then reply done"],
	])("rejects a generated label that only echoes the spawn handle (%s)", async (reply, expected) => {
		vi.spyOn(ai, "completeSimple").mockResolvedValue(titleReply(reply));
		expect(await generateTaskLabel("Sleep forty seconds then reply done", registry, settings, "AuthLoader")).toBe(
			expected,
		);
	});

	it("uses the existing assignment preview rather than guessing a title provider when smol is unavailable", async () => {
		const codex = getBundledModel("openai-codex", "gpt-6.3-astra")!;
		const active = `${codex.provider}/${codex.id}`;
		const settings = Settings.isolated({ modelRoles: { default: active, smol: "kimi-code/k3.1-pro" } });
		const roster = { getAvailable: () => [codex] } as never;
		const complete = vi.spyOn(ai, "completeSimple").mockResolvedValue(titleReply("<title>Unexpected</title>"));
		const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

		const label = await generateTaskLabel(
			"Inspect the resolver startup path",
			roster,
			settings,
			"Discovery",
			undefined,
			active,
			codex.provider,
		);

		expect(label).toBeNull();
		expect(complete).not.toHaveBeenCalled();
		expect(warn.mock.calls).toEqual([]);
	});

	it("treats a case-insensitive Name-N collision as an echoed handle", () => {
		expect(labelEchoesHandle("AuthLoader-3", "authloader")).toBe(true);
		expect(labelEchoesHandle("AuthLoader-3", "AuthLoader")).toBe(true);
		expect(labelEchoesHandle("AuthLoader", "authloader")).toBe(true);
		expect(labelEchoesHandle("AuthLoader-3", "Migrate users")).toBe(false);
	});
});
