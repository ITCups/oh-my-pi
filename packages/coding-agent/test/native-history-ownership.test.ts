import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { TempDir } from "@oh-my-pi/pi-utils";
import { IsolatedDaemon } from "./fixtures/daemon-harness";
import { withNativeHistoryOwnership } from "../src/local-control/native-history";
import * as sessionLoader from "../src/session/session-loader";
import { SessionManager, SessionMoveRefusedError } from "../src/session/session-manager";
import { FileSessionStorage, tryAcquireSessionLease } from "../src/session/session-storage";

async function savedHistory(cwd: string, directory: string) {
	const manager = SessionManager.create(cwd, directory);
	manager.appendMessage({ role: "user", content: "isolated history", timestamp: Date.now() });
	await manager.ensureOnDisk();
	const file = manager.getSessionFile();
	if (!file) throw new Error("Fixture history did not persist");
	const id = manager.getSessionId();
	await manager.close();
	return { file, id };
}

test("native startup and in-process adoption reject a live history owner without forking", async () => {
	await using _daemon = await IsolatedDaemon.running();
	const directory = TempDir.createSync("native-history-ownership-");
	const sessions = path.join(directory.path(), "sessions");
	const history = await savedHistory(directory.path(), sessions);
	const original = fs.readFileSync(history.file, "utf8");
	const ready = path.join(directory.path(), "ready");
	const child = Bun.spawn(
		[
			process.execPath,
			"-e",
			`
import { SessionManager } from ${JSON.stringify(new URL("../src/session/session-manager.ts", import.meta.url).href)};
import { withNativeHistoryOwnership } from ${JSON.stringify(new URL("../src/local-control/native-history.ts", import.meta.url).href)};
const [file, ready] = process.argv.slice(-2);
const manager = await withNativeHistoryOwnership(() => SessionManager.open(file));
await Bun.write(ready, "ready");
try { await Bun.stdin.text(); } finally { await manager.close(); }
`,
			history.file,
			ready,
		],
		{ stdin: "pipe", stdout: "ignore", stderr: "pipe", env: process.env, windowsHide: true },
	);
	let native: SessionManager | undefined;
	let ordinary: SessionManager | undefined;
	try {
		for (let attempt = 0; attempt < 500 && !fs.existsSync(ready) && child.exitCode === null; attempt++) {
			await Bun.sleep(10);
		}
		if (!fs.existsSync(ready)) {
			if (child.exitCode === null) child.kill();
			await child.exited;
			throw new Error(`Owned SDK child failed: ${await new Response(child.stderr).text()}`);
		}
		await expect(withNativeHistoryOwnership(() => SessionManager.open(history.file))).rejects.toThrow(
			"owned elsewhere",
		);
		native = withNativeHistoryOwnership(() => SessionManager.create(directory.path(), sessions));
		native.requireExclusiveOwnership();
		await native.ensureOnDisk();
		const previousId = native.getSessionId();
		const previousFile = native.getSessionFile();
		const before = fs
			.readdirSync(sessions)
			.filter(name => name.endsWith(".jsonl"))
			.sort();
		await expect(native.setSessionFile(history.file)).rejects.toThrow("owned elsewhere");
		expect(native.getSessionId()).toBe(previousId);
		expect(native.getSessionFile()).toBe(previousFile);
		expect(
			fs
				.readdirSync(sessions)
				.filter(name => name.endsWith(".jsonl"))
				.sort(),
		).toEqual(before);
		expect(fs.readFileSync(history.file, "utf8")).toBe(original);

		// Ordinary CLI/SDK callers retain their existing explicit persistence contract.
		ordinary = await SessionManager.open(history.file);
		ordinary.appendMessage({ role: "user", content: "ordinary continuation", timestamp: Date.now() });
		await ordinary.flush();
		expect(ordinary.getSessionId()).not.toBe(history.id);
		expect(ordinary.getSessionFile()).not.toBe(history.file);
		expect(fs.readFileSync(history.file, "utf8")).toBe(original);

		child.stdin.end();
		expect(await child.exited).toBe(0);
		await native.setSessionFile(history.file);
		expect(native.getSessionId()).toBe(history.id);
		expect(native.getSessionFile()).toBe(history.file);
	} finally {
		if (child.exitCode === null) {
			child.stdin.end();
			child.kill();
		}
		await child.exited;
		await native?.close();
		await ordinary?.close();
		directory.removeSync();
	}
}, 15000);

test("native storage refuses a reserved lease instead of returning an ownership no-op", () => {
	const id = crypto.randomUUID();
	const reservation = tryAcquireSessionLease(id);
	expect(reservation).not.toBeNull();
	try {
		expect(new FileSessionStorage().claimExclusiveSession(id, "/nonexistent-native-history.jsonl")).toBeNull();
	} finally {
		reservation?.release();
	}
});

test("native adoption reloads the conversation after acquiring ownership", async () => {
	const directory = TempDir.createSync("native-history-fresh-");
	const history = await savedHistory(directory.path(), directory.join("sessions"));
	const former = await SessionManager.open(history.file);
	const storage = new FileSessionStorage();
	const acquire = storage.claimExclusiveSession.bind(storage);
	const finalAppend = spyOn(storage, "claimExclusiveSession").mockImplementationOnce((id, file) => {
		former.appendMessage({ role: "user", content: "last owner message", timestamp: Date.now() });
		former.flushSync();
		return acquire(id, file);
	});
	let native: SessionManager | undefined;
	try {
		native = await withNativeHistoryOwnership(() => SessionManager.open(history.file, undefined, storage));
		expect(
			native
				.getEntries()
				.some(
					entry =>
						entry.type === "message" &&
						entry.message.role === "user" &&
						entry.message.content === "last owner message",
				),
		).toBe(true);
	} finally {
		finalAppend.mockRestore();
		await native?.close();
		await former.close();
		directory.removeSync();
	}
});

test("native relocation refuses unknown destination ownership before touching either history", async () => {
	const directory = TempDir.createSync("native-history-move-");
	const source = await savedHistory(directory.path(), directory.join("source"));
	const other = await savedHistory(directory.path(), directory.join("destination"));
	const destination = path.join(path.dirname(other.file), path.basename(source.file));
	fs.copyFileSync(other.file, destination);
	const sourceBefore = fs.readFileSync(source.file, "utf8");
	const destinationBefore = fs.readFileSync(destination, "utf8");
	const cwd = directory.join("new-project");
	fs.mkdirSync(cwd);
	const storage = new FileSessionStorage();
	const acquire = storage.claimExclusiveSession.bind(storage);
	const unknown = spyOn(storage, "claimExclusiveSession").mockImplementation((id, file) =>
		file === destination ? null : acquire(id, file),
	);
	let native: SessionManager | undefined;
	try {
		native = await withNativeHistoryOwnership(() => SessionManager.open(source.file, undefined, storage));
		await expect(native.moveTo(cwd, path.dirname(destination))).rejects.toBeInstanceOf(SessionMoveRefusedError);
		expect(native.getSessionId()).toBe(source.id);
		expect(native.getSessionFile()).toBe(source.file);
		expect(fs.readFileSync(source.file, "utf8")).toBe(sourceBefore);
		expect(fs.readFileSync(destination, "utf8")).toBe(destinationBefore);
	} finally {
		unknown.mockRestore();
		await native?.close();
		directory.removeSync();
	}
});

test("failed direct native adoption restores the original identity and ownership", async () => {
	await using _daemon = await IsolatedDaemon.running();
	const directory = TempDir.createSync("native-history-rollback-");
	const sessions = path.join(directory.path(), "sessions");
	const original = await savedHistory(directory.path(), sessions);
	const target = await savedHistory(directory.path(), sessions);
	const manager = await withNativeHistoryOwnership(() => SessionManager.open(original.file));
	const resolution = spyOn(sessionLoader, "resolveBlobRefsInEntries").mockRejectedValueOnce(
		new Error("Synthetic blob resolution failure"),
	);
	try {
		await expect(manager.setSessionFile(target.file)).rejects.toThrow("Synthetic blob resolution failure");
		expect(manager.getSessionId()).toBe(original.id);
		expect(manager.getSessionFile()).toBe(original.file);
		manager.appendMessage({ role: "user", content: "after rollback", timestamp: Date.now() });
		await manager.ensureOnDisk();
		expect(fs.readFileSync(original.file, "utf8")).toContain("after rollback");
		expect(fs.readFileSync(target.file, "utf8")).not.toContain("after rollback");
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`
			import { FileSessionStorage } from ${JSON.stringify(path.resolve(import.meta.dir, "../src/session/session-storage.ts"))};
			const release = new FileSessionStorage().claimExclusiveSession(process.argv[1], process.argv[2]);
			release?.();
			process.exit(release ? 1 : 0);
		`,
				original.id,
				original.file,
			],
			{ env: process.env, stdout: "ignore", stderr: "pipe", windowsHide: true },
		);
		expect(await child.exited).toBe(0);
	} finally {
		resolution.mockRestore();
		await manager.close();
		directory.removeSync();
	}
});
