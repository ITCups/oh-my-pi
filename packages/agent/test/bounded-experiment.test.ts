import { expect, test } from "bun:test";
import { runBoundedExperiment } from "../src/bounded-experiment";

// Actual loopback SSE protocol proof through native Agent and provider transport;
// these receipts are explicit protocol fixture units, never live model quality.
test("native restricted profile records reported usage and caps the actual request", async () => {
	let calls = 0;
	let limit = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			calls++;
			const body = (await request.json()) as { max_tokens: number; tools?: unknown[] };
			limit = body.max_tokens;
			expect(body.tools ?? []).toHaveLength(0);
			const event = {
				id: "protocol-one",
				object: "chat.completion.chunk",
				created: 1,
				model: "fixture-v1",
				choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
				usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
			};
			return new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
				headers: { "Content-Type": "text/event-stream" },
			});
		},
	});
	try {
		const result = await runBoundedExperiment({
			endpoint: `http://127.0.0.1:${server.port}/v1`,
			model: "fixture-v1",
			prompt: "abc",
			maxInputBytes: 1024,
			maxOutputBytes: 1024,
			maxOutputTokens: 8,
			timeoutMs: 5000,
		});
		expect(result.output).toBe("OK");
		expect(result.usage).toEqual({ input: 3, output: 2, total: 5, cached_input: null });
		expect(calls).toBe(1);
		expect(limit).toBe(8);
	} finally {
		server.stop(true);
	}
});

test("provider errors cannot cause an unreserved retry", async () => {
	let calls = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch() {
			calls++;
			return new Response("provider unavailable", { status: 503 });
		},
	});
	try {
		await expect(
			runBoundedExperiment({
				endpoint: `http://127.0.0.1:${server.port}/v1`,
				model: "fixture-v1",
				prompt: "abc",
				maxInputBytes: 1024,
				maxOutputBytes: 1024,
				maxOutputTokens: 8,
				timeoutMs: 1000,
			}),
		).rejects.toThrow();
		expect(calls).toBe(1);
	} finally {
		server.stop(true);
	}
});

test("network target and nonfinite limits refuse before dispatch", async () => {
	const input = {
		endpoint: "https://example.com/v1",
		model: "fixture-v1",
		prompt: "abc",
		maxInputBytes: 1024,
		maxOutputBytes: 1024,
		maxOutputTokens: 8,
		timeoutMs: 1000,
	};
	await expect(runBoundedExperiment(input)).rejects.toThrow("loopback");
	await expect(
		runBoundedExperiment({ ...input, endpoint: "http://127.0.0.1:9/v1", maxOutputTokens: Number.POSITIVE_INFINITY }),
	).rejects.toThrow("limit");
});

test("bounded wire response rejects an overproducing endpoint", async () => {
	let calls = 0;
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch() {
			calls++;
			return new Response("x".repeat(20000), { headers: { "Content-Type": "text/event-stream" } });
		},
	});
	try {
		await expect(
			runBoundedExperiment({
				endpoint: `http://127.0.0.1:${server.port}/v1`,
				model: "fixture-v1",
				prompt: "abc",
				maxInputBytes: 1024,
				maxOutputBytes: 8,
				maxOutputTokens: 8,
				timeoutMs: 1000,
			}),
		).rejects.toThrow();
		expect(calls).toBe(1);
	} finally {
		server.stop(true);
	}
});

for (const [name, usage, expected] of [
	[
		"multiline usage",
		{ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5, prompt_tokens_details: { cached_tokens: 1 } },
		{ input: 3, output: 2, total: 5, cached_input: 1 },
	],
	["missing usage", undefined, null],
	["inconsistent totals", { prompt_tokens: 3, completion_tokens: 2, total_tokens: 99 }, null],
	[
		"negative cache",
		{ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5, prompt_tokens_details: { cached_tokens: -1 } },
		{ input: 3, output: 2, total: 5, cached_input: null },
	],
	[
		"cache exceeds input",
		{ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5, prompt_tokens_details: { cached_tokens: 4 } },
		{ input: 3, output: 2, total: 5, cached_input: null },
	],
] as const) {
	test(`bounded experiment preserves reported accounting boundaries: ${name}`, async () => {
		const event = {
			id: "local-usage",
			object: "chat.completion.chunk",
			created: 1,
			model: "fixture-v1",
			choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }],
			usage,
		};
		const json = JSON.stringify(event, null, 2)
			.split("\n")
			.map(line => `data: ${line}`)
			.join("\n");
		const server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => new Response(`${json}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }),
		});
		try {
			const result = await runBoundedExperiment({
				endpoint: `http://127.0.0.1:${server.port}/v1`,
				model: "fixture-v1",
				prompt: "abc",
				maxInputBytes: 1024,
				maxOutputBytes: 1024,
				maxOutputTokens: 8,
				timeoutMs: 5000,
			});
			expect(result.output).toBe("OK");
			expect(result.usage).toEqual(expected);
			expect(result.requests).toBe(1);
		} finally {
			server.stop(true);
		}
	});
}
