import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { ToolSession } from "@oh-my-pi/pi-coding-agent/tools";
import { WriteTool } from "@oh-my-pi/pi-coding-agent/tools/write";

test("opt-in write receipts count actual changed content without retaining source", async () => {
 await Settings.init({ inMemory: true });
 const cwd = await mkdtemp(join(tmpdir(), "write-mutation-proof-"));
 const previous = process.env.PI_TOOL_MUTATION_METRICS;
 process.env.PI_TOOL_MUTATION_METRICS = "1";
 try {
  const session: ToolSession = {
   cwd, hasUI: false, settings: Settings.isolated(), enableLsp: false,
   getSessionFile: () => join(cwd, "session.jsonl"), getSessionSpawns: () => "*",
   getArtifactsDir: () => join(cwd, "artifacts"),
   allocateOutputArtifact: async () => ({ id: "artifact", path: join(cwd, "artifact.log") }),
  };
  const tool = new WriteTool(session);
  const first = await tool.execute("create", { path: "source.txt", content: "alpha\nbeta\n" });
  expect(first.details.observability_mutation).toMatchObject({ added_lines: 2, deleted_lines: 0 });
  const second = await tool.execute("change", { path: "source.txt", content: "alpha\ngamma\n" });
  const receipt = second.details.observability_mutation;
  expect(receipt).toMatchObject({ invocation_id: "change", added_lines: 1, deleted_lines: 1 });
  expect(receipt.before_sha256).toBe(createHash("sha256").update("alpha\nbeta\n").digest("hex"));
  expect(receipt.after_sha256).toBe(createHash("sha256").update(await readFile(join(cwd, "source.txt"))).digest("hex"));
  expect(JSON.stringify(receipt)).not.toContain("gamma");
 } finally {
  if (previous === undefined) delete process.env.PI_TOOL_MUTATION_METRICS;
  else process.env.PI_TOOL_MUTATION_METRICS = previous;
  await rm(cwd, { recursive: true, force: true });
 }
});
