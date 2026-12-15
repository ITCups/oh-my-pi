import { expect, it, spyOn } from "bun:test";
import { TouchSession } from "@oh-my-pi/pi-natives";
import { withTimeout } from "@oh-my-pi/pi-utils";
import { createCommitPrelude } from "../../src/commit/selective/prelude-definition";
import { Settings } from "../../src/config/settings";
import * as touchClient from "../../src/daemon/touch-client";
import { callSessionTool } from "../../src/eval/js/tool-bridge";
import { openCellTouchLog } from "../../src/eval/touch-log";
import type { ToolSession } from "../../src/tools";

it("returns a named timeout from a stalled commit draft without starting it when sync finishes late", async () => {
	const unblock = Promise.withResolvers<void>();
	let started = false;
	const session: ToolSession = {
		cwd: process.cwd(),
		hasUI: false,
		getSessionFile: () => null,
		getSessionSpawns: () => null,
		getArtifactsDir: () => {
			started = true;
			return null;
		},
		settings: Settings.isolated({ "commit.enabled": true }),
		getEvalPreludes: () => [commit],
	};
	const commit = createCommitPrelude(session);
	const call = callSessionTool(
		"__prelude__",
		{ name: "commit", parameters: { action: "draft" } },
		{
			session,
			cellTimeoutMs: 40,
			touchLog: {
				sock: "unused",
				id: "unused",
				beforeWrite: () => {
					throw new Error("Unexpected write");
				},
				sync: () => unblock.promise,
				record: async () => {},
			},
		},
	);
	try {
		// Exercise the real eval deadline, with a separate guard so the red case can unwind.
		const failure = await withTimeout(call.catch(String), 1000, "Draft still waiting");
		expect(failure).toContain("commit.draft() got no answer within its 40ms budget");
	} finally {
		unblock.resolve();
	}
	await unblock.promise;
	expect(started).toBe(false);
});

it("releases eval completion even if an earlier touch flush cannot finish", async () => {
	const stalled = Promise.withResolvers<never[]>();
	const closed = Promise.withResolvers<void>();
	const route = spyOn(touchClient, "openDaemonTouch").mockResolvedValue({ sock: "none", id: "cell", close() {} });
	const native = spyOn(TouchSession, "open").mockReturnValue({
		flush: () => stalled.promise,
		close: async () => {
			closed.resolve();
			return [];
		},
	} as unknown as TouchSession);
	try {
		const log = (await openCellTouchLog(undefined, () => {}, "test"))!;
		const flush = log.sync();
		// The production timer must release the caller before the stalled native flush resolves.
		await withTimeout(log.record(), 3000, "Eval finalization is still blocked");
		stalled.resolve([]);
		await flush;
		await closed.promise;
	} finally {
		stalled.resolve([]);
		native.mockRestore();
		route.mockRestore();
	}
}, 4000);
