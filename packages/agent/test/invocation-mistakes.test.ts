import { expect, test } from "bun:test";
import { type } from "@oh-my-pi/omptype";
import { agentLoop } from "@oh-my-pi/pi-agent-core/agent-loop";
import type { AgentLoopConfig, AgentMessage, AgentTool } from "@oh-my-pi/pi-agent-core/types";
import type { Message, ToolResultMessage } from "@oh-my-pi/pi-ai";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { createUserMessage } from "./helpers";

async function run(
	args: Record<string, unknown>,
	beforeToolCall?: AgentLoopConfig["beforeToolCall"],
	name = "example",
	succeed = false,
	known = true,
) {
	const executed: string[] = [];
	const schema = type({ value: "string" });
	const tool: AgentTool<typeof schema> = {
		name,
		label: "Example",
		description: "Fixture contract",
		parameters: schema,
		async execute(_id, input) {
			executed.push(input.value);
			if (succeed) return { content: [{ type: "text", text: "done" }], details: {} };
			throw new Error("Valid request, unavailable resource");
		},
	};
	const mock = createMockModel({
		responses: [{ content: [{ type: "toolCall", id: "attempt", name, arguments: args }] }, { content: ["finished"] }],
	});
	const config: AgentLoopConfig = {
		model: mock.model,
		beforeToolCall,
		convertToLlm: (messages: AgentMessage[]) =>
			messages.filter(m => ["user", "assistant", "toolResult"].includes(m.role)) as Message[],
	};
	const stream = agentLoop(
		[createUserMessage("Exercise the tool")],
		{ systemPrompt: [""], messages: [], tools: known ? [tool] : [] },
		config,
		undefined,
		mock.stream,
	);
	const results: ToolResultMessage[] = [];
	for await (const event of stream) {
		if (event.type === "message_end" && event.message.role === "toolResult") results.push(event.message);
	}
	return { executed, result: results[0] };
}

interface InvocationDetails {
	observability_invocation?: {
		invocation_id?: string;
		name?: string;
		responsibility?: string;
		evidence_basis?: string;
		failure_code?: string;
		invocation_kind?: string;
		contract_sha256?: string;
	};
	observability_invocation_success?: {
		invocation_kind?: string;
		contract_sha256?: string;
		state?: string;
	};
}

function detailsOf(result: ToolResultMessage): InvocationDetails | undefined {
	return result.details as InvocationDetails | undefined;
}

test("original invalid invocation carries structural proof but legitimate execution errors do not", async () => {
	const wrong = await run({ bogus: 42 });
	expect(wrong.executed).toEqual([]);
	expect(wrong.result.isError).toBe(true);
	expect(detailsOf(wrong.result)?.observability_invocation).toMatchObject({
		invocation_id: "attempt",
		responsibility: "agent",
		evidence_basis: "validation",
		failure_code: "invalid_arguments",
	});
	expect(detailsOf(wrong.result)?.observability_invocation?.contract_sha256).toMatch(/^[a-f0-9]{64}$/);
	const legitimate = await run({ value: "valid" });
	expect(legitimate.executed).toEqual(["valid"]);
	expect(legitimate.result.isError).toBe(true);
	expect(detailsOf(legitimate.result)?.observability_invocation).toBeUndefined();
});

test("a hook introducing invalid arguments is not blamed on the agent", async () => {
	const revised = await run({ value: "valid" }, async () => ({ args: { bogus: 42 } }));
	expect(revised.executed).toEqual([]);
	expect(revised.result.isError).toBe(true);
	expect(detailsOf(revised.result)?.observability_invocation).toBeUndefined();
});

test("MCP and process schema mistakes retain kind and a matching successful contract", async () => {
	const previous = process.env.PI_TOOL_MUTATION_METRICS;
	process.env.PI_TOOL_MUTATION_METRICS = "1";
	try {
		for (const [name, kind] of [
			["mcp_fixture", "mcp"],
			["bash", "process"],
		]) {
			const wrong = await run({ bogus: 42 }, undefined, name);
			const corrected = await run({ value: "valid" }, undefined, name, true);
			expect(wrong.executed).toEqual([]);
			expect(detailsOf(wrong.result)?.observability_invocation?.invocation_kind).toBe(kind);
			expect(corrected.result.isError).not.toBe(true);
			expect(detailsOf(corrected.result)?.observability_invocation_success).toMatchObject({
				invocation_kind: kind,
				contract_sha256: detailsOf(wrong.result)?.observability_invocation?.contract_sha256,
				state: "success",
			});
			expect(detailsOf(corrected.result)?.observability_invocation).toBeUndefined();
		}
	} finally {
		if (previous === undefined) delete process.env.PI_TOOL_MUTATION_METRICS;
		else process.env.PI_TOOL_MUTATION_METRICS = previous;
	}
});

test("unknown model-authored tool names carry dispatch evidence without executing a tool", async () => {
	const missing = await run({}, undefined, "missing_tool", false, false);
	expect(missing.executed).toEqual([]);
	expect(missing.result.isError).toBe(true);
	expect(detailsOf(missing.result)?.observability_invocation).toMatchObject({
		invocation_id: "attempt",
		name: "missing_tool",
		failure_code: "unknown_tool",
		evidence_basis: "dispatch",
		responsibility: "agent",
	});
});
