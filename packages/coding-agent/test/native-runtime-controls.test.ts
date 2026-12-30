import { expect, test } from "bun:test";
import { Effort } from "@oh-my-pi/pi-ai";
import {
	bindNativeControlSession,
	cancelNativeTurn,
	compactNativeSession,
	installNativeDialogs,
	nativePendingModelSwitch,
	queueNativeInput,
	releaseNativeDialogs,
	setNativeModel,
	setNativeThinkingLevel,
	steerNativeInput,
	type NativePromptSession,
} from "../src/local-control/runtime-api";
import type { AgentModelChange } from "../src/session/agent-session-handle";

const binding = { machine: "host", sessionId: "session", generation: "generation" };

test("native controls admit commands and steering, cancel only the turn, and apply session controls", async () => {
	const prompts: Array<{ text: string; behavior: string; commands: boolean; templates: boolean }> = [];
	const changes: AgentModelChange[] = [];
	let aborted = false;
	let compacted: string | undefined;
	let stopped = false;
	const session: NativePromptSession = {
		sessionManager: { getSessionId: () => binding.sessionId },
		async prompt(text, options) {
			prompts.push({
				text,
				behavior: options.streamingBehavior,
				commands: options.runCommands,
				templates: options.expandPromptTemplates,
			});
			options.onPromptAdmitted();
			return true;
		},
		async abort() {
			aborted = true;
		},
		async compact(instructions) {
			compacted = instructions;
		},
		async applyAgentModelChange(change) {
			changes.push(change);
		},
		getAvailableEffortSelectors: () => [Effort.High],
	};
	const hostRoot = process.env.ATLAS_HOST_ROOT;
	delete process.env.ATLAS_HOST_ROOT;
	bindNativeControlSession(session, async () => {
		stopped = true;
	});
	const broker = installNativeDialogs(binding);
	try {
		expect(nativePendingModelSwitch(binding)).toBeNull();
		await queueNativeInput(binding, "/command");
		await steerNativeInput(binding, "redirect");
		await queueNativeInput(binding, "literal", { allowCommands: false });
		const pending = broker.race(
			{ kind: "confirm", title: "Confirm", message: "Continue?" },
			() => Promise.withResolvers<never>().promise,
		);
		await cancelNativeTurn(binding);
		expect(await pending).toBeUndefined();
		expect(aborted).toBe(true);
		expect(stopped).toBe(false);
		await queueNativeInput(binding, "after cancellation");
		await compactNativeSession(binding, "focus");
		await setNativeModel(binding, "provider/model");
		await setNativeThinkingLevel(binding, Effort.High);
		await expect(setNativeThinkingLevel(binding, Effort.Low)).rejects.toThrow("Unsupported thinking level");
		await expect(queueNativeInput({ ...binding, generation: "old" }, "stale")).rejects.toThrow(
			"Stale native session binding",
		);
		expect(prompts).toEqual([
			{ text: "/command", behavior: "followUp", commands: true, templates: true },
			{ text: "redirect", behavior: "steer", commands: true, templates: true },
			{ text: "literal", behavior: "followUp", commands: false, templates: true },
			{ text: "after cancellation", behavior: "followUp", commands: true, templates: true },
		]);
		expect(compacted).toBe("focus");
		expect(changes).toEqual([{ kind: "native", patterns: ["provider/model"] }, { effort: Effort.High }]);
	} finally {
		releaseNativeDialogs(broker);
		if (hostRoot !== undefined) process.env.ATLAS_HOST_ROOT = hostRoot;
	}
});
