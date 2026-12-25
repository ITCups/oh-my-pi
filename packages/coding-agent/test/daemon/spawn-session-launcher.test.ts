import { describe, expect, it } from "bun:test";
import { spawnDaemonWith } from "../../src/daemon/client";
import { DAEMON_WORKER_ARG } from "../../src/daemon/protocol";

const LOCAL_APP_DATA = "C:\\Users\\alice\\AppData\\Local";
const STATE_DIR = `${LOCAL_APP_DATA}\\session-launcher`;
const RECEIPT_PATH = `${STATE_DIR}\\launcher.json`;
const CLI_PATH = `${LOCAL_APP_DATA}\\ai-agents\\terminal\\session-launcher\\cli.py`;
const PYTHONW_EXE = "C:\\Python312\\pythonw.exe";
const PYTHON_EXE = "C:\\Python312\\python.exe";
const OMP_EXE = "C:\\Users\\alice\\.omp\\ai-agents\\runtime\\omp\\omp.exe";
const BUN_EXE = "C:\\Users\\alice\\.bun\\bin\\bun.exe";
const CLI_TS = "C:\\Users\\alice\\oh-my-pi\\packages\\coding-agent\\src\\cli.ts";
const DAEMON_CWD = "C:\\Users\\alice\\.omp\\daemon";

function makeReceipt(image = PYTHONW_EXE): string {
	return JSON.stringify({
		schema: 1,
		platform: "win32",
		endpoint: "\\\\.\\pipe\\session-launcher-abc",
		daemon: { pid: 4242, start: "123456", image },
		token: "secret-token",
		inJob: false,
	});
}

describe("spawnDaemonWith session-launcher integration", () => {
	it("uses omp-worker-daemon profile on Windows for compiled omp.exe and skips spawnBreakaway", () => {
		const existing = new Set([RECEIPT_PATH, CLI_PATH, PYTHONW_EXE, PYTHON_EXE]);
		const spawnSyncCalls: Array<{ cmd: string[]; opts: Record<string, unknown> }> = [];
		let breakawayCalls = 0;
		const env = { LOCALAPPDATA: LOCAL_APP_DATA, OMP_DAEMON_DIR: DAEMON_CWD };

		spawnDaemonWith({
			platform: "win32",
			spawnCmd: { cmd: [OMP_EXE, DAEMON_WORKER_ARG] },
			cwd: DAEMON_CWD,
			env,
			homedir: "C:\\Users\\alice",
			existsSync: p => existing.has(p),
			readFileSync: p => {
				expect(p).toBe(RECEIPT_PATH);
				return makeReceipt();
			},
			spawnSync: ((cmd: string[], opts: Record<string, unknown>) => {
				spawnSyncCalls.push({ cmd, opts });
				return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
			}) as unknown as typeof Bun.spawnSync,
			breakaway: (() => {
				breakawayCalls++;
			}) as unknown as typeof import("@oh-my-pi/pi-natives").spawnBreakaway,
		});

		expect(breakawayCalls).toBe(0);
		expect(spawnSyncCalls).toHaveLength(1);
		expect(spawnSyncCalls[0].cmd).toEqual([
			PYTHON_EXE,
			"-I",
			CLI_PATH,
			"spawn",
			"--state-dir",
			STATE_DIR,
			"--profile",
			"omp-worker-daemon",
			"--executable",
			OMP_EXE,
			"--subcommand",
			DAEMON_WORKER_ARG,
			"--cwd",
			DAEMON_CWD,
			"--inherit-env",
			"--timeout",
			"3",
			"--json",
		]);
		expect(spawnSyncCalls[0].opts.cwd).toBe(DAEMON_CWD);
		expect(spawnSyncCalls[0].opts.env).toBe(env);
		expect(spawnSyncCalls[0].opts.windowsHide).toBe(true);
		expect(spawnSyncCalls[0].opts.timeout).toBe(3_000);
	});

	it("passes --script on Windows when running via bun.exe + cli.ts", () => {
		const existing = new Set([RECEIPT_PATH, CLI_PATH, PYTHONW_EXE]);
		const spawnSyncCalls: Array<{ cmd: string[]; opts: Record<string, unknown> }> = [];
		let breakawayCalls = 0;

		spawnDaemonWith({
			platform: "win32",
			spawnCmd: { cmd: [BUN_EXE, CLI_TS, DAEMON_WORKER_ARG] },
			cwd: DAEMON_CWD,
			env: { LOCALAPPDATA: LOCAL_APP_DATA },
			homedir: "C:\\Users\\alice",
			existsSync: p => existing.has(p),
			readFileSync: () => makeReceipt(PYTHONW_EXE),
			spawnSync: ((cmd: string[], opts: Record<string, unknown>) => {
				spawnSyncCalls.push({ cmd, opts });
				return { exitCode: 0, stdout: new Uint8Array(), stderr: new Uint8Array() };
			}) as unknown as typeof Bun.spawnSync,
			breakaway: (() => {
				breakawayCalls++;
			}) as unknown as typeof import("@oh-my-pi/pi-natives").spawnBreakaway,
		});

		expect(breakawayCalls).toBe(0);
		expect(spawnSyncCalls).toHaveLength(1);
		// Sibling python.exe absent -> falls back to receipt pythonw.exe.
		expect(spawnSyncCalls[0].cmd[0]).toBe(PYTHONW_EXE);
		expect(spawnSyncCalls[0].cmd).toContain("--script");
		expect(spawnSyncCalls[0].cmd[spawnSyncCalls[0].cmd.indexOf("--script") + 1]).toBe(CLI_TS);
		expect(spawnSyncCalls[0].cmd[spawnSyncCalls[0].cmd.indexOf("--executable") + 1]).toBe(BUN_EXE);
	});

	it("falls back cleanly to spawnBreakaway when session-launcher receipt is absent", () => {
		let spawnSyncCalls = 0;
		const breakawayCalls: Array<Record<string, unknown>> = [];
		const env = { LOCALAPPDATA: LOCAL_APP_DATA };

		spawnDaemonWith({
			platform: "win32",
			spawnCmd: { cmd: [OMP_EXE, DAEMON_WORKER_ARG] },
			cwd: DAEMON_CWD,
			env,
			homedir: "C:\\Users\\alice",
			existsSync: () => false,
			spawnSync: (() => {
				spawnSyncCalls++;
				return { exitCode: 0 };
			}) as unknown as typeof Bun.spawnSync,
			breakaway: (opts => {
				breakawayCalls.push(opts as unknown as Record<string, unknown>);
			}) as unknown as typeof import("@oh-my-pi/pi-natives").spawnBreakaway,
		});

		expect(spawnSyncCalls).toBe(0);
		expect(breakawayCalls).toEqual([
			{
				application: OMP_EXE,
				args: [DAEMON_WORKER_ARG],
				env,
				cwd: DAEMON_CWD,
			},
		]);
	});

	it("falls back cleanly to spawnBreakaway when session-launcher spawn returns non-zero", () => {
		const existing = new Set([RECEIPT_PATH, CLI_PATH, PYTHONW_EXE, PYTHON_EXE]);
		const breakawayCalls: Array<Record<string, unknown>> = [];
		const env = { LOCALAPPDATA: LOCAL_APP_DATA };

		spawnDaemonWith({
			platform: "win32",
			spawnCmd: { cmd: [OMP_EXE, DAEMON_WORKER_ARG] },
			cwd: DAEMON_CWD,
			env,
			homedir: "C:\\Users\\alice",
			existsSync: p => existing.has(p),
			readFileSync: () => makeReceipt(),
			spawnSync: (() => ({
				exitCode: 1,
				stdout: new Uint8Array(),
				stderr: new TextEncoder().encode("allowlist_denied"),
			})) as unknown as typeof Bun.spawnSync,
			breakaway: (opts => {
				breakawayCalls.push(opts as unknown as Record<string, unknown>);
			}) as unknown as typeof import("@oh-my-pi/pi-natives").spawnBreakaway,
		});

		expect(breakawayCalls).toEqual([
			{
				application: OMP_EXE,
				args: [DAEMON_WORKER_ARG],
				env,
				cwd: DAEMON_CWD,
			},
		]);
	});

	it("falls back cleanly to spawnBreakaway when session-launcher invocation throws", () => {
		const existing = new Set([RECEIPT_PATH, CLI_PATH, PYTHONW_EXE, PYTHON_EXE]);
		const breakawayCalls: Array<Record<string, unknown>> = [];
		const env = { LOCALAPPDATA: LOCAL_APP_DATA };

		spawnDaemonWith({
			platform: "win32",
			spawnCmd: { cmd: [OMP_EXE, DAEMON_WORKER_ARG] },
			cwd: DAEMON_CWD,
			env,
			homedir: "C:\\Users\\alice",
			existsSync: p => existing.has(p),
			readFileSync: () => makeReceipt(),
			spawnSync: (() => {
				throw new Error("spawn EACCES");
			}) as unknown as typeof Bun.spawnSync,
			breakaway: (opts => {
				breakawayCalls.push(opts as unknown as Record<string, unknown>);
			}) as unknown as typeof import("@oh-my-pi/pi-natives").spawnBreakaway,
		});

		expect(breakawayCalls).toHaveLength(1);
		expect(breakawayCalls[0].application).toBe(OMP_EXE);
	});

	it("keeps Linux systemd-run --user --scope behavior unchanged", () => {
		const spawnSyncCalls: string[][] = [];
		const spawnCalls: Array<{ cmd: string[]; opts: Record<string, unknown> }> = [];
		let unrefCalled = false;
		let breakawayCalls = 0;
		const env = { HOME: "/home/alice" };

		spawnDaemonWith({
			platform: "linux",
			spawnCmd: { cmd: ["/usr/local/bin/omp", DAEMON_WORKER_ARG] },
			cwd: "/home/alice/.omp/daemon",
			env,
			which: (bin => (bin === "systemd-run" ? "/usr/bin/systemd-run" : "/usr/bin/systemctl")) as typeof Bun.which,
			spawnSync: ((cmd: string[]) => {
				spawnSyncCalls.push(cmd);
				return { exitCode: 0 };
			}) as unknown as typeof Bun.spawnSync,
			spawn: ((cmd: string[], opts: Record<string, unknown>) => {
				spawnCalls.push({ cmd, opts });
				return {
					unref() {
						unrefCalled = true;
					},
				};
			}) as unknown as typeof Bun.spawn,
			breakaway: (() => {
				breakawayCalls++;
			}) as unknown as typeof import("@oh-my-pi/pi-natives").spawnBreakaway,
		});

		expect(breakawayCalls).toBe(0);
		expect(unrefCalled).toBe(true);
		expect(spawnSyncCalls).toEqual([["/usr/bin/systemctl", "--user", "show-environment"]]);
		expect(spawnCalls).toHaveLength(1);
		expect(spawnCalls[0].cmd.slice(0, 5)).toEqual([
			"/usr/bin/systemd-run",
			"--user",
			"--scope",
			"--collect",
			"--quiet",
		]);
		expect(spawnCalls[0].cmd.slice(-3)).toEqual(["--", "/usr/local/bin/omp", DAEMON_WORKER_ARG]);
		expect(spawnCalls[0].opts.detached).toBe(true);
	});
});
