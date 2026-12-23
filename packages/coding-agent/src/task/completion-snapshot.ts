import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as fsNative from "node:fs";
import { createHash } from "node:crypto";
import type { CompletionValidationSnapshot } from "../extensibility/extensions/types";
import { windowsSnapshotAccess } from "./completion-snapshot-windows";

/** Validate the complete private snapshot, including files not named by the caller. */
export async function assertCompletionSnapshot(snapshot: CompletionValidationSnapshot): Promise<void> {
	const windows = process.platform === "win32";
	const fail = (): never => {
		throw new Error("Invalid completion validation snapshot");
	};
	if (
		!snapshot ||
		!/^[a-f0-9]{64}$/.test(snapshot.id) ||
		!path.isAbsolute(snapshot.path) ||
		path.resolve(snapshot.path) !== snapshot.path ||
		!Array.isArray(snapshot.roots) ||
		!Array.isArray(snapshot.inputs)
	)
		fail();
	const expected = new Map<string, string>();
	for (const input of snapshot.inputs) {
		if (!input || !/^[a-f0-9]{64}$/.test(input.digest) || typeof input.key !== "string" || expected.has(input.key))
			fail();
		expected.set(input.key, input.digest);
	}
	const rootStat = await fs.lstat(snapshot.path);
	if (
		!rootStat.isDirectory() ||
		rootStat.isSymbolicLink() ||
		(windows
			? !windowsSnapshotAccess(snapshot.path, true)
			: (rootStat.mode & 0o777) !== 0o500 || rootStat.uid !== process.getuid?.()) ||
		(await fs.realpath(snapshot.path)) !== snapshot.path
	)
		fail();
	const marker = path.join(snapshot.path, ".snapshot-lease");
	const markerStat = await fs.lstat(marker);
	if (
		!markerStat.isFile() ||
		markerStat.nlink !== 1 ||
		(windows ? !windowsSnapshotAccess(marker, false) : (markerStat.mode & 0o777) !== 0o400) ||
		(await fs.readFile(marker, "utf8")) !== snapshot.id
	)
		fail();
	const roots = new Map<string, string>();
	for (const root of snapshot.roots) {
		if (
			!root ||
			typeof root.key !== "string" ||
			!root.key ||
			root.key === "." ||
			root.key === ".." ||
			root.key === ".snapshot-lease" ||
			root.key.includes("/") ||
			root.key.includes("\\") ||
			roots.has(root.key) ||
			root.path !== path.join(snapshot.path, root.key)
		)
			fail();
		roots.set(root.key, root.path);
	}
	if (roots.get("project") !== snapshot.cwd) fail();
	const entries = await fs.readdir(snapshot.path);
	if (entries.length !== roots.size + 1 || entries.some(entry => entry !== ".snapshot-lease" && !roots.has(entry)))
		fail();
	const visit = async (dir: string, key: string): Promise<void> => {
		const stat = await fs.lstat(dir);
		if (
			!stat.isDirectory() ||
			stat.isSymbolicLink() ||
			(windows ? !windowsSnapshotAccess(dir, true) : (stat.mode & 0o777) !== 0o500)
		)
			fail();
		for (const name of await fs.readdir(dir)) {
			const file = path.join(dir, name),
				logical = `${key}/${name}`;
			const item = await fs.lstat(file);
			if (item.isDirectory() && !item.isSymbolicLink()) await visit(file, logical);
			else {
				if (
					!item.isFile() ||
					item.isSymbolicLink() ||
					item.nlink !== 1 ||
					(windows ? !windowsSnapshotAccess(file, false) : (item.mode & 0o666) !== 0o400)
				)
					fail();
				const hash = createHash("sha256");
				for await (const chunk of fsNative.createReadStream(file)) hash.update(chunk);
				if (expected.get(logical) !== hash.digest("hex")) fail();
				expected.delete(logical);
			}
		}
	};
	for (const [key, dir] of roots) await visit(dir, key);
	if (expected.size) fail();
}
