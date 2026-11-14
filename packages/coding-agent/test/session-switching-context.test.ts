import { describe, expect, test } from "bun:test";
import { type } from "@oh-my-pi/omptype";
import { Agent, type AgentTool } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage, Context } from "@oh-my-pi/pi-ai";
import { AssistantMessageEventStream } from "@oh-my-pi/pi-ai/utils/event-stream";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { ModelRegistry } from "../src/config/model-registry";
import { Settings } from "../src/config/settings";
import { AgentSession } from "../src/session/agent-session";
import { AuthStorage } from "../src/session/auth-storage";
import { SessionManager } from "../src/session/session-manager";
import { SessionStatsTracker } from "../src/session/session-stats";

const model = buildModel({ id: "cursor-test", name: "Cursor", provider: "cursor", api: "cursor-agent", baseUrl: "https://example.invalid", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 2048 });
const tool: AgentTool = { name: "fixture_tool", label: "Fixture", description: "Fixture tool", parameters: type({}) as unknown as AgentTool["parameters"], execute: async () => ({ content: [], details: {} }) };
const message: AssistantMessage = { role: "assistant", content: [{ type: "text", text: "ok" }], api: "mock", provider: "mock", model: "mock", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: 1 };

describe("held session inference boundary", () => {
 test("preserves Cursor-specific prepared tools when no switch is requested", async () => {
  const auth = await AuthStorage.create(":memory:");
  let request: Context | undefined;
  const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] }, getCursorTools: () => [tool], streamFn: (_model, context) => {
   request = context;
   const stream = new AssistantMessageEventStream();
   queueMicrotask(() => stream.push({ type: "done", reason: "stop", message }));
   return stream;
  }});
  const session = new AgentSession({ agent, sessionManager: SessionManager.inMemory(), settings: Settings.isolated({ "compaction.enabled": false }), modelRegistry: new ModelRegistry(auth) });
  try {
   await agent.prompt("hello");
   expect(request?.tools?.map(entry => entry.name)).toContain("fixture_tool");
  } finally { await session.dispose(); auth.close(); }
 });

 test("same-value owner intent between the held boundary and capture stops the request", async () => {
  const auth = await AuthStorage.create(":memory:");
  const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
  const session = new AgentSession({ agent, sessionManager: SessionManager.inMemory(), settings: Settings.isolated({}), modelRegistry: new ModelRegistry(auth) });
  try {
   await agent.inferenceBoundary?.({ systemPrompt: ["system"], tools: [], messages: [] }, new AbortController().signal);
   session.setThinkingLevel(session.configuredThinkingLevel());
   expect(() => agent.onRequestAttempt?.("attempt", model, undefined)).toThrow("Selection changed after the held boundary");
  } finally { await session.dispose(); auth.close(); }
 });

 test("native target projection recounts expanded replay history", async () => {
  const auth = await AuthStorage.create(":memory:");
  const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
  const manager = SessionManager.inMemory();
  const settings = Settings.isolated({});
  const tracker = new SessionStatsTracker({ agent, sessionManager: manager, modelRegistry: new ModelRegistry(auth), model: () => model, sessionId: () => manager.getSessionId(), session: { model, systemPrompt: ["system"], settings } });
  try {
   const small = tracker.estimateProjectedContext(model, { systemPrompt: ["system"], tools: [], messages: [{ role: "user", content: "short", timestamp: 1 }] });
   const expanded = tracker.estimateProjectedContext(model, { systemPrompt: ["system"], tools: [], messages: [{ role: "user", content: "expanded historical replay ".repeat(1000), timestamp: 1 }] });
   expect(expanded).toBeGreaterThan(small);
  } finally { await manager.close(); auth.close(); }
 });
});
