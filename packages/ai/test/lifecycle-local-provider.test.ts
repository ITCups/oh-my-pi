import { expect, test } from "bun:test";
import { streamOpenAICompletions } from "@oh-my-pi/pi-ai/providers/openai-completions";
import type { Model, ProviderLifecycle } from "@oh-my-pi/pi-ai/types";
import { buildModel } from "@oh-my-pi/pi-catalog/build";

test("local OpenAI stream reports metadata without request or response content", async () => {
	const encoder = new TextEncoder();
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		// Real local HTTP timing is intentional: this exercises first-response wait and stream delay.
		async fetch() {
			await Bun.sleep(30);
			return new Response(
				new ReadableStream<Uint8Array>({
					async start(controller) {
						await Bun.sleep(30);
						controller.enqueue(
							encoder.encode(
								'data: {"id":"local","object":"chat.completion.chunk","created":0,"model":"local","choices":[{"index":0,"delta":{"content":"private-response"}}]}\n\n',
							),
						);
						controller.enqueue(
							encoder.encode(
								'data: {"id":"local","object":"chat.completion.chunk","created":0,"model":"local","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
							),
						);
						controller.close();
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			);
		},
	});
	try {
		const model: Model<"openai-completions"> = buildModel({
			api: "openai-completions",
			provider: "openai",
			id: "local",
			name: "local",
			baseUrl: `http://127.0.0.1:${server.port}/v1`,
			contextWindow: 8192,
			maxTokens: 256,
			input: ["text"],
			reasoning: false,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
		const events: ProviderLifecycle[] = [];
		const terminal = Promise.withResolvers<void>();
		const result = await streamOpenAICompletions(
			model,
			{
				messages: [{ role: "user", content: "private-prompt", timestamp: Date.now() }],
			},
			{
				apiKey: "local-only",
				onProviderLifecycle: event => {
					events.push(event);
					if (event.phase === "complete") terminal.resolve();
				},
			},
		).result();
		await terminal.promise;
		expect(result.stopReason).toBe("stop");
		expect(events.map(event => event.phase)).toContain("start");
		expect(events.map(event => event.phase)).toContain("progress");
		expect(events.map(event => event.phase)).toContain("complete");
		expect(events.every(event => !("payload" in event))).toBe(true);
		expect(JSON.stringify(events)).not.toContain("private-prompt");
		expect(JSON.stringify(events)).not.toContain("private-response");
	} finally {
		server.stop(true);
	}
}, 10_000);
