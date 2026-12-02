import { expect, test } from "bun:test";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { Agent } from "../src/agent";

test("stream callbacks and durable successful messages retain the same native invocation identity", async () => {
	const mock = createMockModel({ responses: [{ content: ["finished"] }] });
	let dispatched: string | undefined;
	const agent = new Agent({
		initialState: { model: mock.model, tools: [], systemPrompt: [], messages: [] },
		streamFn: (model, context, options) => {
			dispatched = options?.nativeRequestAttemptId;
			return mock.stream(model, context, options);
		},
	});
	await agent.prompt("hello");
	const message = agent.state.messages.findLast((entry): entry is AssistantMessage => entry.role === "assistant");
	expect(dispatched).toMatch(/^[a-f0-9-]{36}$/);
	expect(message?.nativeRequestAttemptId).toBe(dispatched);
	expect(JSON.parse(JSON.stringify(message)).nativeRequestAttemptId).toBe(dispatched);
});

test("a stream invocation that throws before returning a stream keeps its native failure identity", async () => {
	const mock = createMockModel({ responses: [] });
	let dispatched: string | undefined;
	const agent = new Agent({
		initialState: { model: mock.model, tools: [], systemPrompt: [], messages: [] },
		streamFn: (_model, _context, options) => {
			dispatched = options?.nativeRequestAttemptId;
			throw new Error("transport setup failed");
		},
	});
	await agent.prompt("hello");
	const message = agent.state.messages.findLast((entry): entry is AssistantMessage => entry.role === "assistant");
	expect(dispatched).toMatch(/^[a-f0-9-]{36}$/);
	expect(message?.stopReason).toBe("error");
	expect(message?.nativeRequestAttemptId).toBe(dispatched);
});
