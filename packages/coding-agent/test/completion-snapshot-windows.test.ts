import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { assertCompletionSnapshot } from "../src/task/completion-snapshot";

// Use Windows' own ACL tools, independently of the managed snapshot producer.
test.skipIf(process.platform !== "win32")("only owner-sealed Windows snapshots can authorize validation", async () => {
	const system = path.join(process.env.SystemRoot!, "System32");
	const identity = Bun.spawnSync([path.join(system, "whoami.exe"), "/user", "/fo", "csv", "/nh"], {
		windowsHide: true,
	});
	const sid = identity.stdout.toString().match(/S-1-\d+(?:-\d+)+/)?.[0];
	if (!sid) throw new Error("Missing test user SID");
	const grant = (file: string, rights: string) => {
		const result = Bun.spawnSync(
			[path.join(system, "icacls.exe"), file, "/inheritance:r", "/grant:r", `*${sid}:${rights}`],
			{
				windowsHide: true,
			},
		);
		if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	};
	const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "completion-ntfs-")));
	const cwd = path.join(root, "project");
	const file = path.join(cwd, "source");
	const marker = path.join(root, ".snapshot-lease");
	const id = "a".repeat(64);
	const snapshot = {
		id,
		path: root,
		cwd,
		roots: [{ key: "project", path: cwd }],
		inputs: [{ key: "project/source", digest: createHash("sha256").update("original").digest("hex") }],
	};
	try {
		await fs.mkdir(cwd);
		await fs.writeFile(marker, id);
		await fs.writeFile(file, "original");
		await expect(assertCompletionSnapshot(snapshot)).rejects.toThrow();
		grant(file, "R");
		grant(marker, "R");
		grant(cwd, "RX");
		grant(root, "RX");
		await assertCompletionSnapshot(snapshot);
		await expect(fs.writeFile(file, "denied")).rejects.toThrow();
		grant(file, "F");
		await expect(assertCompletionSnapshot(snapshot)).rejects.toThrow();
		await fs.writeFile(file, "tampered");
		grant(file, "R");
		await expect(assertCompletionSnapshot(snapshot)).rejects.toThrow();
	} finally {
		grant(root, "F");
		grant(cwd, "F");
		await fs.rm(root, { recursive: true, force: true });
	}
});
