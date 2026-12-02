import { expect, it } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ExtensionRunner } from "@oh-my-pi/pi-coding-agent/extensibility/extensions";
import { EvalRunner, type EvalRunnerHost } from "@oh-my-pi/pi-coding-agent/session/eval-runner";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { sessionProcessRoots } from "@oh-my-pi/pi-coding-agent/utils/session-processes";

it("binds user Python to its original native session before an asynchronous hook settles", async () => {
	const first = SessionManager.inMemory(process.cwd());
	const second = SessionManager.inMemory(process.cwd());
	const firstId = first.getSessionId();
	const secondId = second.getSessionId();
	const hookEntered = Promise.withResolvers<void>();
	const releaseHook = Promise.withResolvers<void>();
	let blockHook = true;
	const extension = {
		hasHandlers: () => blockHook,
		emitUserPython: async () => {
			hookEntered.resolve();
			await releaseHook.promise;
			return undefined;
		},
	} as unknown as ExtensionRunner;
	const host = {
		sessionManager: first,
		settings: Settings.isolated({ "python.kernelMode": "session" }),
		extensionRunner: () => extension,
		isStreaming: () => false,
		appendSessionMessage: () => {},
	} as unknown as EvalRunnerHost;
	const runner = new EvalRunner(host, { kernelOwnerId: crypto.randomUUID() });
	try {
		const running = runner.executePython('import os\noriginal_value = 41\nprint("runtime", os.getpid())');
		await hookEntered.promise;
		host.sessionManager = second;
		blockHook = false;
		releaseHook.resolve();
		const result = await running;
		expect(result.exitCode).toBe(0);
		const pid = Number(/runtime (\d+)/.exec(result.output)?.[1]);
		expect(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid).toBe(true);
		expect(sessionProcessRoots(firstId).some(root => root.pid === pid && root.source === "python_eval")).toBe(true);
		expect(sessionProcessRoots(secondId).some(root => root.pid === pid)).toBe(false);
		const other = await runner.executePython('print("original_value" in globals())');
		expect(other.exitCode).toBe(0);
		expect(other.output.trim()).toBe("False");
		host.sessionManager = first;
		const retained = await runner.executePython("print(original_value + 1)");
		expect(retained.exitCode).toBe(0);
		expect(retained.output.trim()).toBe("42");
	} finally {
		releaseHook.resolve();
		await runner.disposeKernels();
	}
}, 15_000);
