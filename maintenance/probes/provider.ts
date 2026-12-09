import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const [source, proof] = Bun.argv.slice(2);
if (!source || !proof) throw new Error("Usage: bun provider-probe.ts PREPARED_SOURCE PROOF_JSON");
// The source/dependency tree is selected by the caller; never load the active installed provider.
const { streamOpenAICodexResponses } = await import(join(source, "packages/ai/src/providers/openai-codex-responses.ts"));
const { buildModel } = await import(join(source, "node_modules/@oh-my-pi/pi-catalog/src/build.ts"));
const { ProviderAttemptObserver } = await import(join(source, "packages/ai/src/providers/provider-attempt.ts"));
const mode = { websocketFailure: false, handshakeFailure: false, rejectHttp: false, noBody: false };
const wires: {transport: string; body: unknown}[] = [];
let httpFailures = 0;
let responses = 0;
function events() {
  const id = "resp_fixture_" + ++responses;
  const message = {id: "msg_" + responses, type: "message", role: "assistant", status: "completed",
    content: [{type: "output_text", text: "fixture", annotations: []}]};
  const response = {id, object: "response", status: "completed", output: [message],
    usage: {input_tokens: 100, output_tokens: 3, total_tokens: 103, input_tokens_details: {cached_tokens: 80}}};
  return [
    {type: "response.created", response: {id, status: "in_progress", output: []}},
    {type: "response.output_item.added", output_index: 0, item: {...message, status: "in_progress", content: []}},
    {type: "response.content_part.added", item_id: message.id, output_index: 0, content_index: 0,
      part: {type: "output_text", text: "", annotations: []}},
    {type: "response.output_text.delta", item_id: message.id, output_index: 0, content_index: 0, delta: "fixture"},
    {type: "response.output_item.done", output_index: 0, item: message},
    {type: "response.completed", response},
  ];
}
const server = Bun.serve({hostname: "127.0.0.1", port: 0,
  async fetch(request, server) {
    if (request.headers.get("upgrade") === "websocket") {
      if (mode.handshakeFailure) return new Response("fixture handshake rejected", {status: 400});
      if (server.upgrade(request)) return;
      return new Response("upgrade refused", {status: 400});
    }
    assert.equal(new URL(request.url).hostname, "127.0.0.1");
    wires.push({transport: "sse", body: await request.json()});
    if (mode.rejectHttp && httpFailures++ === 0) return new Response("fixture retry", {status: 503, headers: {"retry-after": "0"}});
    if (mode.noBody) return new Response(null, {status: 204});
    return new Response(events().map(event => "data: " + JSON.stringify(event) + "\n\n").join(""), {
      headers: {"content-type": "text/event-stream"},
    });
  },
  websocket: {
    message(socket, frame) {
      wires.push({transport: "websocket", body: JSON.parse(String(frame))});
      if (mode.websocketFailure) { socket.close(1008, "fixture-only"); return; }
      for (const event of events()) socket.send(JSON.stringify(event));
    },
  },
});
const model = buildModel({id: "fixture", name: "Fixture", provider: "fixture", api: "openai-codex-responses",
  baseUrl: `http://127.0.0.1:${server.port}`, reasoning: false, input: ["text"],
  cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, contextWindow: 8192, maxTokens: 128});
const context = {systemPrompt: ["Isolated transport evidence."], messages: [{role: "user", content: "fixture", timestamp: Date.now()}]};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const cases = [];
async function run(name: string, preferWebsockets: boolean, observerThrows = false) {
  const observed: Record<string, any>[] = [];
  const state = new Map();
  const nativeAttemptId = randomUUID();
  const offset = wires.length;
  try {
    const stream = streamOpenAICodexResponses(model, context, {
      apiKey: "fixture-only", sessionId: randomUUID(), nativeRequestAttemptId: nativeAttemptId, promptCacheKey: nativeAttemptId,
      providerSessionState: state, preferWebsockets, codexSseMaxAttempts: 2,
      onProviderAttempt: (event: Record<string, any>) => {
        observed.push(structuredClone(event));
        if (observerThrows) throw new Error("diagnostic failure must not fail generation");
      },
    });
    for await (const event of stream) { /* Consume the actual native provider stream. */ }
    const result = await stream.result();
    assert.equal(result.stopReason, "stop", JSON.stringify({stop: result.stopReason, error: result.errorMessage}));
    assert.equal(result.responseId?.startsWith("resp_fixture_"), true);
    assert.equal(result.usage.cacheRead, 80);
    assert.equal(result.usage.totalTokens, 103);
    const starts = observed.filter(event => event.phase === "start");
    const terminals = observed.filter(event => event.phase !== "start");
    const ownWires = wires.slice(offset).filter(wire =>
      (wire.body as Record<string, unknown>).prompt_cache_key === nativeAttemptId);
    assert.equal(starts.length, ownWires.length, "Each actual request, including HTTP retries, needs one identity");
    assert.equal(new Set(starts.map(event => event.providerAttemptId)).size, starts.length);
    for (let index = 0; index < starts.length; index++) {
      const event = starts[index];
      assert.match(event.providerAttemptId, uuid);
      assert.equal(event.nativeAttemptId, nativeAttemptId);
      assert.equal(event.diagnostics.attempt, index);
      assert.deepEqual(event.payload, ownWires[index].body, "Diagnostics cannot rewrite sent prompt bytes");
      assert.equal(event.diagnostics.transport, ownWires[index].transport);
      if (index) assert.equal(event.diagnostics.parentProviderAttemptId, starts[index - 1].providerAttemptId);
      assert.equal(terminals.filter(end => end.providerAttemptId === event.providerAttemptId).length, 1);
    }
    const completed = terminals.filter(event => event.phase === "complete");
    assert.equal(completed.length, 1);
    assert.equal(completed[0].responseId, result.responseId);
    if (name === "websocket-fallback" || name === "handshake-fallback") {
      const fallback = starts.find(event => event.diagnostics.retryReason === "websocket_fallback");
      assert.ok(fallback, "WS failure must be linked to its SSE fallback");
      assert.equal(fallback.diagnostics.transport, "sse");
    }
    if (name === "http-retry") {
      assert.equal(starts.length, 2);
      assert.equal(starts[1].diagnostics.retryReason, "retry");
      assert.equal(terminals.find(event => event.phase === "error")?.status, 503);
    }
    cases.push({name, attempts: starts.length, responseId: result.responseId,
      nativeAttemptId, events: observed.map(({payload, ...event}) => event)});
  } finally { for (const value of state.values()) value.close(); }
}
try {
  await run("websocket-success", true);
  mode.websocketFailure = true;
  await run("websocket-fallback", true);
  mode.websocketFailure = false; mode.rejectHttp = true;
  await run("http-retry", false);
  mode.rejectHttp = false;
  await Promise.all([run("overlap-a", false), run("overlap-b", false)]);
  await run("observer-failure", false, true);
  mode.handshakeFailure = true;
  await run("handshake-fallback", true);
  mode.handshakeFailure = false;
  mode.noBody = true;
  const failureEvents: Record<string, any>[] = [];
  const failed = streamOpenAICodexResponses(model, context, {
    apiKey: "fixture-only", preferWebsockets: false,
    onProviderAttempt: (event: Record<string, any>) => { failureEvents.push(event); },
  });
  for await (const event of failed) {}
  assert.equal((await failed.result()).stopReason, "error");
  assert.deepEqual(failureEvents.map(event => event.phase), ["start", "error"]);
  mode.noBody = false;
  // A blocked, mutating observer must neither delay dispatch nor rewrite the original payload.
  const gate = Promise.withResolvers<void>();
  let dispatched = false;
  const original = {input: ["unchanged"]};
  const isolated = new ProviderAttemptObserver({
    onProviderAttempt: async (event: Record<string, any>) => {
      if (event.payload) event.payload.input[0] = "mutated snapshot";
      await gate.promise;
    },
  }, model);
  const controlledFetch = Object.assign(async () => {
    dispatched = true;
    return new Response(null, {status: 204});
  }, {preconnect: () => {}});
  const attempt = isolated.sse(JSON.stringify(original), controlledFetch);
  await attempt.fetch("http://127.0.0.1");
  assert.equal(dispatched, true, "Do not wait for diagnostic handlers before network dispatch");
  assert.deepEqual(original, {input: ["unchanged"]});
  attempt.failed();
  gate.resolve();
  await isolated.settled();
  assert.deepEqual(original, {input: ["unchanged"]});
  await Bun.write(proof, JSON.stringify({passed: true, cases, external_model_requests: 0}, null, 2));
  console.log(JSON.stringify({passed: true, cases: cases.length, attempts: cases.reduce((n, row) => n + row.attempts, 0), external_model_requests: 0}));
} finally { await server.stop(true); }
