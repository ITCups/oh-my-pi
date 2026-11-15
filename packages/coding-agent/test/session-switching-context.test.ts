import { describe, expect, test } from "bun:test";
import { type } from "@oh-my-pi/omptype";
import { Agent, type AgentTool } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage, Context } from "@oh-my-pi/pi-ai";
import { AssistantMessageEventStream } from "@oh-my-pi/pi-ai/utils/event-stream";
import { TempDir } from "@oh-my-pi/pi-utils";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { ModelRegistry } from "../src/config/model-registry";
import { Settings } from "../src/config/settings";
import { AgentSession } from "../src/session/agent-session";
import { AuthStorage } from "../src/session/auth-storage";
import { SessionManager } from "../src/session/session-manager";
import { createTaskFamily } from "../src/task/family-budget";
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
   await expect(agent.onRequestAttempt?.("attempt", model, undefined)).rejects.toThrow("Selection changed after the held boundary");
  } finally { await session.dispose(); auth.close(); }
 });
 test("owner reselection during asynchronous family admission invalidates capture", async () => {
  const auth = await AuthStorage.create(":memory:");
  const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
  const session = new AgentSession({ agent, sessionManager: SessionManager.inMemory(), settings: Settings.isolated({}), modelRegistry: new ModelRegistry(auth) });
  const family = createTaskFamily(session.sessionId);
  const release = Promise.withResolvers<void>();
  session.taskFamily = { ...family, request: async id => { await release.promise; await family.request(id); } };
  try {
   await agent.inferenceBoundary?.({ systemPrompt: ["system"], tools: [], messages: [] }, new AbortController().signal);
   const admission = agent.onRequestAttempt?.("delayed", model, undefined);
   session.setThinkingLevel(session.configuredThinkingLevel());
   release.resolve();
   await expect(admission).rejects.toThrow("Selection changed after the held boundary");
  } finally { await family.shutdown(); await session.dispose(); auth.close(); }
 });


 test("links the actual persisted assistant entry to its native selection and response ID", async () => {
  const dir = TempDir.createSync("native-request-link-");
  const auth = await AuthStorage.create(":memory:");
  const manager = SessionManager.create(dir.path(), dir.join("sessions"));
  const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] }, streamFn: () => {
   const stream = new AssistantMessageEventStream();
   queueMicrotask(() => stream.push({ type: "done", reason: "stop", message: { ...message, provider: model.provider, model: model.id, responseId: "response-1" } }));
   return stream;
  }});
  const session = new AgentSession({ agent, sessionManager: manager, settings: Settings.isolated({ "compaction.enabled": false }), modelRegistry: new ModelRegistry(auth) });
  try {
   await agent.prompt("hello");
   await session.settleInFlightMessagePersistence();
   manager.appendMessageToBranch({ role: "user", content: "off-branch", timestamp: 2 }, null);
   session.sessionSwitching!.persistState("fixture", { enabled: true });
   const allEntries = manager.getEntries();
   for (const [index, entry] of allEntries.entries()) {
    if (entry.type === "custom" && ["session_request_selection", "session_request_usage", "session_switching_state"].includes(entry.customType)) {
     expect(entry.data).toMatchObject({ journalRevision: index });
    }
   }
   expect(session.sessionSwitching!.readState("fixture")).toEqual({ enabled: true });
   const entries = manager.getBranchView();
   const link = entries.find(entry => entry.type === "custom" && entry.customType === "session_request_usage");
   expect(link?.type).toBe("custom");
   if (!link || link.type !== "custom") throw new Error("Missing request link");
   const data = link.data as { attemptId: string; usageEntryId: string; requestId: string; selectionId: string };
   expect(data.requestId).toBe("response-1");
   expect(data.selectionId).toBeTruthy();
   const persisted = entries.find(entry => entry.id === data.usageEntryId);
   expect(persisted?.type).toBe("message");
   if (!persisted || persisted.type !== "message") throw new Error("Missing assistant entry");
   expect(persisted.message).toMatchObject({ role: "assistant", nativeRequestAttemptId: data.attemptId });
  } finally { await session.dispose(); auth.close(); dir.removeSync(); }
 });
 test("does not link a response whose model differs from the selected request", async () => {
  const dir = TempDir.createSync("native-request-mismatch-");
  const auth = await AuthStorage.create(":memory:");
  const manager = SessionManager.create(dir.path(), dir.join("sessions"));
  const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] }, streamFn: () => {
   const stream = new AssistantMessageEventStream();
   queueMicrotask(() => stream.push({ type: "done", reason: "stop", message: { ...message, provider: "other", model: "other", responseId: "other-response" } }));
   return stream;
  }});
  const session = new AgentSession({ agent, sessionManager: manager, settings: Settings.isolated({ "compaction.enabled": false }), modelRegistry: new ModelRegistry(auth) });
  try {
   await agent.prompt("hello");
   await session.settleInFlightMessagePersistence();
   expect(manager.getBranchView().some(entry => entry.type === "custom" && entry.customType === "session_request_usage")).toBe(false);
  } finally { await session.dispose(); auth.close(); dir.removeSync(); }
 });
 test("child inference journals its exact persisted assistant entry without a switching facade", async () => {
  const dir = TempDir.createSync("native-child-link-");
  const auth = await AuthStorage.create(":memory:");
  const manager = SessionManager.create(dir.path(), dir.join("sessions"));
  const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] }, streamFn: () => {
   const stream = new AssistantMessageEventStream();
   queueMicrotask(() => stream.push({ type: "done", reason: "stop", message: { ...message, provider: model.provider, model: model.id, responseId: "child-response" } }));
   return stream;
  }});
  const session = new AgentSession({ agent, agentKind: "sub", sessionManager: manager, settings: Settings.isolated({ "compaction.enabled": false }), modelRegistry: new ModelRegistry(auth) });
  const root = createTaskFamily("child-root");
  await root.acquire("spawn", "main", "task");
  session.taskFamily = await root.attach("spawn", session.sessionId, "main");
  try {
   await agent.prompt("hello");
   await session.settleInFlightMessagePersistence();
   expect(session.sessionSwitching).toBeUndefined();
   const entries = manager.getEntries();
   const link = entries.find(entry => entry.type === "custom" && entry.customType === "session_request_usage");
   if (!link || link.type !== "custom") throw new Error("Missing child request link");
   const data = link.data as { attemptId: string; usageEntryId: string; requestId: string; selection: unknown };
   const selection = entries.find(entry => entry.type === "custom" && entry.customType === "session_request_selection");
   if (!selection || selection.type !== "custom") throw new Error("Missing child request selection");
   if (!selection.data || typeof selection.data !== "object" || !("snapshot" in selection.data)) throw new Error("Missing selection snapshot");
   expect(selection.data.snapshot).toEqual(data.selection);
   expect(data.requestId).toBe("child-response");
   expect(entries.find(entry => entry.id === data.usageEntryId)).toMatchObject({ type: "message", message: { nativeRequestAttemptId: data.attemptId } });
  } finally { await root.shutdown(); await session.dispose(); auth.close(); dir.removeSync(); }
 });

 test("finite root seal records membership and prevents a later request", async () => {
  const dir = TempDir.createSync("native-family-seal-");
  const auth = await AuthStorage.create(":memory:");
  const manager = SessionManager.create(dir.path(), dir.join("sessions"));
  const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
  const session = new AgentSession({ agent, sessionManager: manager, settings: Settings.isolated({}), modelRegistry: new ModelRegistry(auth) });
  const family = createTaskFamily(session.sessionId);
  session.taskFamily = family;
  try {
   await family.request("first");
   const closure = await session.sealTaskFamilyObservation();
   expect(closure.requests).toEqual([{ attemptId: "first", sessionId: session.sessionId }]);
   const record = manager.getBranchView().find(entry => entry.type === "custom" && entry.customType === "session_family_closure");
   expect(record?.type).toBe("custom");
   if (!record || record.type !== "custom") throw new Error("Missing family closure");
   expect(record.data).toMatchObject({ rootSessionId: session.sessionId, timestamp: expect.any(Number), journalRevision: expect.any(Number) });
   await expect(agent.onRequestAttempt?.("continued", model, undefined)).rejects.toThrow("lineage_unavailable");
  } finally { await family.shutdown(); await session.dispose(); auth.close(); dir.removeSync(); }
 });
 test("a live root request cannot be sealed as a finished observation", async () => {
  const dir = TempDir.createSync("native-family-live-");
  const auth = await AuthStorage.create(":memory:");
  const manager = SessionManager.create(dir.path(), dir.join("sessions"));
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] }, streamFn: () => {
   const stream = new AssistantMessageEventStream();
   started.resolve();
   void release.promise.then(() => stream.push({ type: "done", reason: "stop", message: { ...message, provider: model.provider, model: model.id } }));
   return stream;
  }});
  const session = new AgentSession({ agent, sessionManager: manager, settings: Settings.isolated({ "compaction.enabled": false }), modelRegistry: new ModelRegistry(auth) });
  const family = createTaskFamily(session.sessionId);
  session.taskFamily = family;
  try {
   const running = agent.prompt("hello");
   await started.promise;
   await expect(session.sealTaskFamilyObservation()).rejects.toThrow("family_not_settled");
   release.resolve();
   await running;
  } finally { release.resolve(); await family.shutdown(); await session.dispose(); auth.close(); dir.removeSync(); }
 });
 test("side inference in flight prevents sealing and post-seal side inference cannot dispatch", async () => {
  const dir = TempDir.createSync("native-side-fence-");
  const auth = await AuthStorage.create(":memory:");
  const make = () => {
   const manager = SessionManager.create(dir.path(), dir.join("sessions"));
   const agent = new Agent({ initialState: { model, systemPrompt: ["system"], tools: [] } });
   const started = Promise.withResolvers<void>();
   const release = Promise.withResolvers<void>();
   let calls = 0;
   const session = new AgentSession({ agent, sessionManager: manager, settings: Settings.isolated({ "compaction.enabled": false }), modelRegistry: new ModelRegistry(auth), sideStreamFn: () => {
    calls++;
    const stream = new AssistantMessageEventStream();
    started.resolve();
    void release.promise.then(() => stream.push({ type: "done", reason: "stop", message: { ...message, provider: model.provider, model: model.id } }));
    return stream;
   }});
   const family = createTaskFamily(session.sessionId);
   session.taskFamily = family;
   return { session, family, started, release, calls: () => calls };
  };
  const active = make();
  const sealed = make();
  try {
   const running = active.session.runEphemeralTurn({ promptText: "side" });
   await active.started.promise;
   await expect(active.session.sealTaskFamilyObservation()).rejects.toThrow("family_not_settled");
   active.release.resolve();
   await running;
   await sealed.session.sealTaskFamilyObservation();
   await expect(sealed.session.runEphemeralTurn({ promptText: "late side" })).rejects.toThrow("lineage_unavailable");
   expect(sealed.calls()).toBe(0);
  } finally {
   active.release.resolve(); sealed.release.resolve();
   await active.family.shutdown(); await sealed.family.shutdown();
   await active.session.dispose(); await sealed.session.dispose(); auth.close(); dir.removeSync();
  }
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
