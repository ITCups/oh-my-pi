import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { OutputSink, enforceInlineByteCap } from "../src/tools/streaming-output";
import { Settings } from "../src/config/settings";
import { resolveInlineByteCapBudget, resolveOutputSinkOptions } from "../src/tools/output-meta";

const raw = Array.from({ length: 700 }, (_, i) => `ROW_${String(i + 1).padStart(4, "0")} ${"x".repeat(34)}\n`).join("");

async function capture(text: string, headBytes = 4096, tailLines = 100) {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-window-"));
	const artifactPath = path.join(dir, "output.log");
	const sink = new OutputSink({
		allocateArtifact: async () => ({ id: "window", path: artifactPath }),
		spillThreshold: 20480,
		headBytes,
		tailBytes: 4096,
		tailLines,
	});
	try {
		for (let i = 0; i < text.length; i += 137) sink.push(text.slice(i, i + 137));
		const preview = sink.preview();
		const result = await sink.dump();
		return { preview, result, artifact: result.artifactId ? await Bun.file(artifactPath).text() : undefined };
	} finally {
		await sink.dispose();
		await fs.rm(dir, { recursive: true, force: true });
	}
}

test("independent preview windows retain both ends and exact recoverable output", async () => {
	const { preview, result, artifact } = await capture(raw);
	expect(result.truncated).toBe(true);
	expect(result.output).toBe(preview);
	expect(Buffer.byteLength(result.output)).toBeLessThan(8400);
	expect(result.output).toContain("ROW_0001");
	expect(result.output).toContain("ROW_0700");
	expect(result.output).not.toContain("ROW_0350");
	expect(artifact).toBe(raw);
});

test("sub-threshold output remains complete even above the preview window sum", async () => {
	const text = raw.slice(0, 16000);
	const { result, artifact } = await capture(text);
	expect(result.output).toBe(text);
	expect(result.truncated).toBe(false);
	expect(artifact).toBeUndefined();
});

test("configured line limits apply to both retained windows", async () => {
	const { result, artifact } = await capture(raw, 4096, 3);
	const rows = [...result.output.matchAll(/ROW_(\d{4})/g)].map(match => Number(match[1]));
	expect(rows).toEqual([1, 2, 3, 699, 700]);
	expect(artifact).toBe(raw);
});

test("head disabled retains only bounded tail with a complete artifact", async () => {
	const { result, artifact } = await capture(raw, 0, 4);
	expect(result.output).not.toContain("ROW_0001");
	expect(result.output).toContain("ROW_0700");
	expect([...result.output.matchAll(/ROW_\d{4}/g)]).toHaveLength(3);
	expect(artifact).toBe(raw);
});

test("explicit windows may exceed the spill trigger without losing recoverable bytes", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-wide-window-"));
	const artifactPath = path.join(dir, "output.log");
	const sink = new OutputSink({
		allocateArtifact: async () => ({ id: "wide-window", path: artifactPath }),
		spillThreshold: 1024,
		headBytes: 4096,
		tailBytes: 8192,
		tailLines: 1000,
	});
	try {
		for (let i = 0; i < raw.length; i += 137) sink.push(raw.slice(i, i + 137));
		const result = await sink.dump();
		const rows = [...result.output.matchAll(/ROW_(\d{4})/g)].map(match => Number(match[1]));
		expect(rows[0]).toBe(1);
		expect(rows.at(-1)).toBe(700);
		expect(rows).toContain(600);
		expect(rows).not.toContain(350);
		expect(Buffer.byteLength(result.output)).toBeGreaterThan(1024);
		expect(Buffer.byteLength(result.output)).toBeLessThan(12500);
		expect(await Bun.file(artifactPath).text()).toBe(raw);
	} finally {
		await sink.dispose();
		await fs.rm(dir, { recursive: true, force: true });
	}
});

test("a line-aligned tail is not shortened again at the middle marker", async () => {
	const { result, artifact } = await capture(raw.trimEnd(), 4096, 3);
	const rows = [...result.output.matchAll(/ROW_(\d{4})/g)].map(match => Number(match[1]));
	expect(rows).toEqual([1, 2, 3, 698, 699, 700]);
	expect(artifact).toBe(raw.trimEnd());
});

test("tail-only line clipping reports truncation before the byte buffer overflows", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-tail-lines-"));
	const artifactPath = path.join(dir, "output.log");
	const text = raw.slice(0, 4400);
	const sink = new OutputSink({
		allocateArtifact: async () => ({ id: "tail-lines", path: artifactPath }),
		spillThreshold: 1024,
		headBytes: 0,
		tailBytes: 8192,
		tailLines: 3,
	});
	try {
		sink.push(text);
		const result = await sink.dump();
		expect(result.truncated).toBe(true);
		expect(result.output.split("\n")).toHaveLength(3);
		expect(result.output).not.toContain("ROW_0001");
		expect(await Bun.file(artifactPath).text()).toBe(text);
	} finally {
		await sink.dispose();
		await fs.rm(dir, { recursive: true, force: true });
	}
});

test("the final tool-result cap preserves configured windows larger than the spill trigger", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omp-final-window-"));
	const settings = Settings.isolated({
		"tools.artifactSpillThreshold": 1,
		"tools.artifactHeadBytes": 20,
		"tools.artifactTailBytes": 20,
		"tools.artifactTailLines": 1000,
	});
	const sink = new OutputSink({
		allocateArtifact: async () => ({ id: "wide", path: path.join(dir, "output.log") }),
		...resolveOutputSinkOptions(settings),
	});
	try {
		sink.push(raw.repeat(5));
		const result = await sink.dump();
		let resaved = false;
		const capped = await enforceInlineByteCap(result.output, {
			maxBytes: resolveInlineByteCapBudget(settings),
			saveArtifact: () => {
				resaved = true;
				return "duplicate";
			},
		});
		expect(Buffer.byteLength(result.output)).toBeGreaterThan(30 * 1024);
		expect(capped).toBe(result.output);
		expect(resaved).toBe(false);
	} finally {
		await sink.dispose();
		await fs.rm(dir, { recursive: true, force: true });
	}
});
