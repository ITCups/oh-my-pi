import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools";
import { WriteTool } from "@oh-my-pi/pi-coding-agent/tools/write";
import { __resetDirsFromEnvForTests, setAgentDir } from "@oh-my-pi/pi-utils";

async function withMetrics(run: (tool: WriteTool, cwd: string) => Promise<void>): Promise<void> {
	await Settings.init({ inMemory: true });
	const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "write-mutation-proof-"));
	const agentDir = path.join(cwd, ".omp-agent");
	const previous = process.env.PI_TOOL_MUTATION_METRICS;
	setAgentDir(agentDir);
	process.env.PI_TOOL_MUTATION_METRICS = "1";
	try {
		const session: ToolSession = {
			cwd,
			hasUI: false,
			settings: Settings.isolated(),
			enableLsp: false,
			getSessionFile: () => path.join(cwd, "session.jsonl"),
			getSessionSpawns: () => "*",
			getArtifactsDir: () => path.join(cwd, "artifacts"),
			allocateOutputArtifact: async () => ({ id: "artifact", path: path.join(cwd, "artifact.log") }),
		};
		await run(new WriteTool(session), cwd);
	} finally {
		__resetDirsFromEnvForTests();
		if (previous === undefined) delete process.env.PI_TOOL_MUTATION_METRICS;
		else process.env.PI_TOOL_MUTATION_METRICS = previous;
		await fs.rm(cwd, { recursive: true, force: true });
	}
}

test("opt-in write receipts count actual changed content without retaining source", async () => {
	await withMetrics(async (tool, cwd) => {
		const first = await tool.execute("create", { path: "source.txt", content: "alpha\nbeta\n" });
		expect(first.details?.observability_mutation).toMatchObject({ added_lines: 2, deleted_lines: 0 });
		const second = await tool.execute("change", { path: "source.txt", content: "alpha\ngamma\n" });
		const receipt = second.details?.observability_mutation;
		expect(receipt).toMatchObject({ invocation_id: "change", added_lines: 1, deleted_lines: 1 });
		expect(receipt?.before_sha256).toBe(createHash("sha256").update("alpha\nbeta\n").digest("hex"));
		expect(receipt?.after_sha256).toBe(
			createHash("sha256")
				.update(await fs.readFile(path.join(cwd, "source.txt")))
				.digest("hex"),
		);
		expect(JSON.stringify(receipt)).not.toContain("gamma");
	});
});

test("metrics-enabled writes create missing parent directories without leaving workspace .lock sidecars", async () => {
	await withMetrics(async (tool, cwd) => {
		const result = await tool.execute("nested-create", { path: "new/nested/source.txt", content: "created\n" });
		expect(await Bun.file(path.join(cwd, "new/nested/source.txt")).text()).toBe("created\n");
		expect(await fs.readdir(path.join(cwd, "new/nested"))).toEqual(["source.txt"]);
		expect(result.details?.observability_mutation).toMatchObject({
			invocation_id: "nested-create",
			added_lines: 1,
			deleted_lines: 0,
		});
	});
});

test("invalid UTF-8 preimages cannot produce replacement-decoded mutation hashes", async () => {
	await withMetrics(async (tool, cwd) => {
		const target = path.join(cwd, "invalid.txt");
		await Bun.write(target, new Uint8Array([0x61, 0xff, 0x0a]));
		const result = await tool.execute("replace-invalid", { path: "invalid.txt", content: "valid\n" });
		expect(result.details?.observability_mutation).toBeUndefined();
		expect(await Bun.file(target).text()).toBe("valid\n");
	});
});

test("valid UTF-8 BOM preimages retain their actual-byte hash", async () => {
	await withMetrics(async (tool, cwd) => {
		const original = Buffer.from("\uFEFFalpha\nbeta\n", "utf8");
		await Bun.write(path.join(cwd, "bom.txt"), original);
		const result = await tool.execute("replace-bom", { path: "bom.txt", content: "alpha\ngamma\n" });
		expect(result.details?.observability_mutation?.before_sha256).toBe(
			createHash("sha256").update(original).digest("hex"),
		);
	});
});
