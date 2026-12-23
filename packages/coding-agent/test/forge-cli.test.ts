import { expect, it } from "bun:test";
import { type ForgeCliSpec, runForgeCli } from "@oh-my-pi/pi-coding-agent/utils/forge-cli";

const spec: ForgeCliSpec = {
	bin: process.execPath,
	displayName: "fixture forge",
	installMessage: "fixture runtime unavailable",
	env: { ...process.env },
	timeoutMs: 10_000,
};
const captureBytes = 8 * 1024 * 1024;

function write(expression: string, check = true) {
	return runForgeCli(spec, process.cwd(), ["-e", `process.stdout.write(${expression})`], undefined, check);
}

it("reports truncated stdout even when the forge exits successfully", async () => {
	const result = await write(`"x".repeat(${captureBytes}) + "OMITTED_AFTER_CAP"`, false);
	expect(result).toMatchObject({ exitCode: 0, stdoutTruncated: true });
	expect(result.stdout).not.toContain("OMITTED_AFTER_CAP");
	expect(result.stdout).toContain("subprocess output truncated after 8 MiB");
	expect(Buffer.byteLength(result.stdout)).toBeLessThan(captureBytes + 1024);
});

it("keeps stdout at the exact cap and does not interpret literal marker text as truncation", async () => {
	const exact = await write(`"x".repeat(${captureBytes})`);
	expect(exact.stdoutTruncated).not.toBe(true);
	expect(Buffer.byteLength(exact.stdout)).toBe(captureBytes);
	const marker = `[${spec.bin} subprocess output truncated after 8 MiB]`;
	const literal = await write(JSON.stringify(marker));
	expect(literal.stdoutTruncated).not.toBe(true);
	expect(literal.stdout).toBe(marker);
});

it("runs Windows forge commands off the caller loop without changing results and failures", async () => {
	const source = new URL("../src/utils/forge-cli.ts", import.meta.url).href;
	const fixture = `
		import assert from "node:assert/strict";
		import { watch } from "node:fs";
		import { mkdtemp, readFile, rm } from "node:fs/promises";
		import { tmpdir } from "node:os";
		import { join } from "node:path";
		import { runForgeCli } from ${JSON.stringify(source)};
		Object.defineProperty(process, "platform", { value: "win32" });
		Bun.spawn = () => { throw new Error("Forge command started on the caller thread"); };
		const spec = {
			bin: process.execPath, displayName: "fixture forge", installMessage: "fixture runtime unavailable",
			env: { ...process.env, FORGE_FIXTURE: "  value  " }, timeoutMs: 2000,
		};
		const run = (spec, script, signal) => runForgeCli(spec, process.cwd(), ["-e", script], signal, true);
		const result = await run(spec, 'process.stdout.write(process.env.FORGE_FIXTURE); process.stderr.write("err"); process.exit(3)');
		assert.deepEqual(result, { stdout: "value", stderr: "err", stdoutTruncated: false, exitCode: 3 });
		await assert.rejects(run({ ...spec, bin: "missing-omp-forge-22ead56" }, ""),
			{ name: "ToolError", message: spec.installMessage });
		// The deadline is real because the worker and child have independent clocks.
		await assert.rejects(run({ ...spec, timeoutMs: 150 }, "await Bun.sleep(6000)"),
			{ name: "ToolError", message: /fixture forge command timed out/ });
		const temp = await mkdtemp(join(tmpdir(), "omp-forge-abort-"));
		const marker = join(temp, "started");
		const started = Promise.withResolvers();
		const watcher = watch(temp, (_event, file) => {
			if (file === "started") started.resolve();
		});
		try {
			const controller = new AbortController();
			const aborted = run({ ...spec, timeoutMs: 10000 },
				"const file = " + JSON.stringify(marker) + "; const fs = require('node:fs');" +
				"fs.writeFileSync(file + '.tmp', String(process.pid)); fs.renameSync(file + '.tmp', file); await Bun.sleep(6000)",
				controller.signal);
			// Wait for the child, not for a scheduling delay. The watchdog also
			// catches a worker or child left alive after the caller was cancelled.
			await Promise.race([started.promise, aborted]);
			const pid = await readFile(marker, "utf8");
			controller.abort();
			await assert.rejects(aborted, { name: "ToolAbortError" });
			console.log(pid);
		} finally {
			watcher.close();
			await rm(temp, { recursive: true, force: true });
		}
	`;
	const child = Bun.spawn([process.execPath, "-e", fixture], {
		stdout: "pipe",
		stderr: "pipe",
		windowsHide: true,
		signal: AbortSignal.timeout(4500),
	});
	const [exitCode, stdout, stderr] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
	const pid = Number(stdout.trim());
	expect(pid).toBeGreaterThan(0);
	expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
});
