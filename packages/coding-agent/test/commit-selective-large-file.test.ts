import { afterEach, expect, it, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createDraft } from "../src/commit/selective/draft";
import { commitSelection } from "../src/commit/selective/apply";
import { cleanupTempDirs, git, initRepo, tempDir } from "./helpers/tcodingagen38";

afterEach(async () => {
	vi.restoreAllMocks();
	await cleanupTempDirs();
});

it("snapshots sparse oversized files without whole-file reads and preserves the captured blob", async () => {
	const root = await tempDir("omp-large-draft-");
	await initRepo(root);
	const file = "- sparse dump.sql";
	const absolute = path.join(root, file);
	const handle = await fs.open(absolute, "w");
	try {
		await handle.truncate(32 * 1024 * 1024);
	} finally {
		await handle.close();
	}
	const readFile = fs.readFile.bind(fs);
	vi.spyOn(fs, "readFile").mockImplementation(((...args: Parameters<typeof fs.readFile>) => {
		if (String(args[0]) === absolute) throw new Error("Unbounded worktree read");
		return readFile(...args);
	}) as typeof fs.readFile);
	const draft = await createDraft({ cwd: root, journal: null, caller: "Main" });
	expect(draft.summary()).toContain(file);
	expect(draft.selection()).toEqual([]);
	draft.take({ path: file });
	const selected = draft.selection();
	expect(selected[0]?.kind).toBe("whole");
	if (selected[0]?.kind !== "whole") throw new Error("Expected a whole-file snapshot");
	const id = selected[0].after!.id;
	expect((await git(root, ["cat-file", "-s", id])).trim()).toBe(String(32 * 1024 * 1024));
	await fs.writeFile(absolute, "later user edit\n");
	await commitSelection(draft, { subject: "chore: capture sparse file" }, {});
	expect((await git(root, ["rev-parse", `HEAD:${file}`])).trim()).toBe(id);
	expect(await Bun.file(absolute).text()).toBe("later user edit\n");
	// The next draft must not inflate the oversized HEAD blob just to reject line attribution.
	const next = await createDraft({ cwd: root, journal: null, caller: "Main" });
	expect(next.summary()).toContain(file);
});

it.skipIf(process.platform === "win32")(
	"keeps oversized clean-filtered text attributable and recovers from filter failures",
	async () => {
		const root = await tempDir("omp-large-filter-");
		await initRepo(root);
		await fs.writeFile(path.join(root, ".gitattributes"), "*.dat filter=asset\n");
		await git(root, ["add", ".gitattributes"]);
		await git(root, ["commit", "-qm", "seed"]);
		await git(root, ["config", "filter.asset.clean", "cat >/dev/null; printf 'pointer\\n'"]);
		await git(root, ["config", "filter.asset.required", "true"]);
		const absolute = path.join(root, "large.dat");
		const handle = await fs.open(absolute, "w");
		try {
			await handle.truncate(5 * 1024 * 1024);
		} finally {
			await handle.close();
		}
		const source = { cwd: root, journal: null, caller: "Main" };
		const draft = await createDraft(source);
		draft.take({ path: "large.dat" });
		expect(draft.selection()).toEqual([
			{
				kind: "text",
				path: "large.dat",
				before: null,
				after: { text: "pointer\n", mode: "100644" },
			},
		]);
		await git(root, ["config", "filter.asset.clean", "exit 1"]);
		await expect(createDraft(source)).rejects.toThrow();
		expect((await fs.stat(absolute)).size).toBe(5 * 1024 * 1024);
		expect(await git(root, ["diff", "--cached", "--name-only"])).toBe("");
		await git(root, ["config", "filter.asset.clean", "cat >/dev/null; printf 'pointer\\n'"]);
		const retry = await createDraft(source);
		retry.take({ path: "large.dat" });
		expect(retry.selection()).toEqual(draft.selection());
	},
);
