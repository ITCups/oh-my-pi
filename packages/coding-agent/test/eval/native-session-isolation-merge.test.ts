import { afterEach, expect, it } from "bun:test";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { disposeAllVmContexts } from "@oh-my-pi/pi-coding-agent/eval/js/context-manager";
import { executeJs } from "@oh-my-pi/pi-coding-agent/eval/js/executor";
import { disposeAllKernelSessions, executePython } from "@oh-my-pi/pi-coding-agent/eval/py/executor";
import { executeBash, releaseShellSessions } from "@oh-my-pi/pi-coding-agent/exec/bash-executor";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools";
import { sessionProcessRoots } from "@oh-my-pi/pi-coding-agent/utils/session-processes";

const shellOwners = new Set<string>();

afterEach(async () => {
	for (const owner of shellOwners) releaseShellSessions(owner);
	shellOwners.clear();
	await Promise.all([disposeAllVmContexts(), disposeAllKernelSessions()]);
});

for (const language of ["js", "py"] as const) {
	it(`${language}: identical reuse labels isolate sibling state, resets, and native process claims`, async () => {
		const label = `merge-owner-isolation-${crypto.randomUUID()}`;
		const sessions: ToolSession[] = [0, 1].map(index => ({
			cwd: process.cwd(),
			hasUI: false,
			settings: Settings.isolated({ "async.enabled": false }),
			getSessionId: () => `${label}-${index}`,
			getSessionFile: () => null,
			getSessionSpawns: () => null,
		}));
		const run = (index: number, code: string, reset = false) =>
			language === "js"
				? executeJs(code, { sessionId: label, session: sessions[index], reset, timeoutMs: 5000 })
				: executePython(code, {
						sessionId: label,
						toolSession: sessions[index],
						kernelMode: "session",
						reset,
						timeoutMs: 5000,
					});
		const first = await run(
			0,
			language === "js"
				? 'var mergeOwnerValue = 41; print("runtime", process.pid);'
				: 'import os\nmerge_owner_value = 41\nprint("runtime", os.getpid())',
		);
		expect(first.exitCode).toBe(0);
		const pid = Number(/runtime (\d+)/.exec(first.output)?.[1]);
		expect(Number.isSafeInteger(pid)).toBe(true);
		const sibling = await run(
			1,
			language === "js"
				? "print(typeof mergeOwnerValue); var mergeOwnerValue = 7;"
				: 'print("merge_owner_value" in globals())\nmerge_owner_value = 7',
		);
		expect(sibling.exitCode).toBe(0);
		expect(sibling.output.trim()).toBe(language === "js" ? "undefined" : "False");
		await run(1, language === "js" ? "var mergeOwnerValue = 9;" : "merge_owner_value = 9", true);
		const retained = await run(0, language === "js" ? "print(mergeOwnerValue + 1);" : "print(merge_owner_value + 1)");
		expect(retained.exitCode).toBe(0);
		expect(retained.output.trim()).toBe("42");
		const ownRoots = sessionProcessRoots(`${label}-0`);
		const siblingRoots = sessionProcessRoots(`${label}-1`);
		// Bun's in-process Worker fallback has no native subprocess to claim.
		if (pid !== process.pid) {
			expect(
				ownRoots.some(
					root => root.pid === pid && root.source === (language === "js" ? "javascript_eval" : "python_eval"),
				),
			).toBe(true);
		}
		expect(siblingRoots.some(root => root.pid === pid)).toBe(false);
		expect(ownRoots.some(root => root.pid === process.pid)).toBe(false);
	}, 15_000);

	it(`${language}: preparation and delayed sh retain the cell's original native owner`, async () => {
		const label = `merge-owner-transition-${crypto.randomUUID()}`;
		const ownerA = `${label}-a`;
		const ownerB = `${label}-b`;
		shellOwners.add(ownerA);
		shellOwners.add(ownerB);
		let owner = ownerA;
		const session: ToolSession = {
			cwd: process.cwd(),
			hasUI: false,
			settings: Settings.isolated({ "async.enabled": false }),
			getSessionId: () => owner,
			getSessionFile: () => null,
			getSessionSpawns: () => null,
		};
		const run = (code: string, onChunk?: (chunk: string) => void) =>
			language === "js"
				? executeJs(code, { sessionId: label, session, timeoutMs: 5000, onChunk })
				: executePython(code, {
						sessionId: label,
						toolSession: session,
						kernelMode: "session",
						timeoutMs: 5000,
						onChunk,
					});
		const preparing = run(language === "js" ? "var capturedOwnerValue = 41;" : "captured_owner_value = 41");
		owner = ownerB;
		expect((await preparing).exitCode).toBe(0);
		owner = ownerA;
		const retained = await run(language === "js" ? "print(capturedOwnerValue);" : "print(captured_owner_value)");
		expect(retained.output.trim()).toBe("41");
		expect(
			(await run(language === "js" ? 'await sh("CAPTURED_OWNER_VALUE=41");' : 'sh("CAPTURED_OWNER_VALUE=41")'))
				.exitCode,
		).toBe(0);
		const gate = Bun.serve({
			port: 0,
			fetch() {
				owner = ownerB;
				return new Response("switched");
			},
		});
		let delayed;
		try {
			const url = JSON.stringify(gate.url.href);
			delayed = await run(
				language === "js"
					? `await fetch(${url}); print(await sh('printf "%s" "$CAPTURED_OWNER_VALUE"'));`
					: `import urllib.request\nurllib.request.urlopen(${url}).read()\nprint(sh('printf "%s" "$CAPTURED_OWNER_VALUE"'))`,
			);
		} finally {
			await gate.stop(true);
		}
		expect(owner).toBe(ownerB);
		expect(delayed.exitCode).toBe(0);
		expect(delayed.output).toContain("41");
		const sibling = await run(
			language === "js"
				? 'print(typeof capturedOwnerValue); print(await sh(\'printf "[%s]" "$CAPTURED_OWNER_VALUE"\'));'
				: 'print("captured_owner_value" in globals())\nprint(sh(\'printf "[%s]" "$CAPTURED_OWNER_VALUE"\'))',
		);
		expect(sibling.exitCode).toBe(0);
		expect(sibling.output.trim()).toBe(language === "js" ? "undefined\n[]" : "False\n[]");
	}, 15_000);
}

it("bash: native ownership survives a colliding label's release and scopes async shell seeding", async () => {
	const ownerA = `merge-shell-a-${crypto.randomUUID()}`;
	const ownerB = `merge-shell-b-${crypto.randomUUID()}`;
	shellOwners.add(ownerA);
	shellOwners.add(ownerB);
	// The label deliberately equals the other native owner: it is not authorization.
	const run = (owner: string, command: string, sessionKey = ownerB, seedSessionKey?: string) =>
		executeBash(command, {
			cwd: process.cwd(),
			sessionKey,
			processOwnerSessionId: owner,
			seedSessionKey,
			minimize: false,
			timeout: 1000,
		});
	await run(ownerA, "MERGE_OWNER_VALUE=41");
	const sibling = await run(ownerB, 'printf "[%s]" "$MERGE_OWNER_VALUE"; MERGE_OWNER_VALUE=7');
	expect(sibling.output).toBe("[]");
	releaseShellSessions(ownerB);
	const retained = await run(ownerA, 'printf "%s" "$MERGE_OWNER_VALUE"');
	expect(retained.output).toBe("41");
	const seeded = await run(
		ownerA,
		'printf "%s" "$MERGE_OWNER_VALUE"; MERGE_OWNER_VALUE=99',
		`${ownerB}:async:child`,
		ownerB,
	);
	expect(seeded.output).toBe("41");
	const afterFork = await run(ownerA, 'printf "%s" "$MERGE_OWNER_VALUE"');
	expect(afterFork.output).toBe("41");
});
