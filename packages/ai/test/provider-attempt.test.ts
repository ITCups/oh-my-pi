import { expect, test } from "bun:test";
import { ProviderAttemptObserver } from "@oh-my-pi/pi-ai/providers/provider-attempt";
import type { Model, ProviderAttempt, ProviderLifecycle } from "@oh-my-pi/pi-ai/types";

async function* completedResponse() {
	yield { type: "response.created", response: { id: "response-one" } };
	yield { type: "response.completed", response: { id: "response-one" } };
}

test("physical HTTP resends receive distinct linked attempts and detached payload snapshots", async () => {
	const events: ProviderAttempt[] = [];
	const timings: ProviderLifecycle[] = [];
	const payload = { model: "local", reasoning: { effort: "low" } };
	let sends = 0;
	const observer = new ProviderAttemptObserver(
		{
			nativeRequestAttemptId: "native-one",
			onProviderAttempt: event => {
				events.push(event);
			},
			onProviderLifecycle: event => {
				timings.push(event);
			},
		},
		{} as Model,
	);
	const request = observer.sse(JSON.stringify(payload), async () => {
		sends++;
		return new Response(null, { status: sends === 1 ? 415 : 200 });
	});
	await request.fetch("http://127.0.0.1/first");
	await request.fetch("http://127.0.0.1/second");
	payload.reasoning.effort = "high";
	for await (const _event of request.observe(completedResponse())) {
		/* consume the provider stream */
	}
	await observer.settled();
	const starts = events.filter(event => event.phase === "start");
	expect(starts).toHaveLength(2);
	expect(starts[0].payload).toMatchObject({ reasoning: { effort: "low" } });
	expect(starts[1].providerAttemptId).not.toBe(starts[0].providerAttemptId);
	expect(starts[1].diagnostics).toMatchObject({
		attempt: 1,
		parentProviderAttemptId: starts[0].providerAttemptId,
		retryReason: "retry",
	});
	expect(events.find(event => event.phase === "error")?.status).toBe(415);
	expect(events.find(event => event.phase === "complete")).toMatchObject({
		nativeAttemptId: "native-one",
		providerAttemptId: starts[1].providerAttemptId,
		responseId: "response-one",
	});
	expect(timings.filter(event => event.phase === "start").map(event => event.providerAttemptId)).toEqual(
		starts.map(event => event.providerAttemptId),
	);
});

test("observer failures cannot fail inference and a failed WebSocket connect marks SSE fallback", async () => {
	const starts: ProviderAttempt[] = [];
	const observer = new ProviderAttemptObserver(
		{
			onProviderAttempt: event => {
				starts.push(event);
				throw new Error("observer unavailable");
			},
		},
		{} as Model,
	);
	observer.connectionFailed();
	const request = observer.sse("{}", async () => new Response(null));
	await request.fetch("http://127.0.0.1/request");
	for await (const _event of request.observe(completedResponse())) {
		/* consume the provider stream */
	}
	await observer.settled();
	expect(starts[0].diagnostics.retryReason).toBe("websocket_fallback");
	expect(starts.at(-1)?.phase).toBe("complete");
});

test("attaching to an existing WebSocket response does not fabricate a new dispatch", async () => {
	const events: ProviderAttempt[] = [];
	const observer = new ProviderAttemptObserver(
		{
			onProviderAttempt: event => {
				events.push(event);
			},
		},
		{} as Model,
	);
	for await (const _event of observer.observe(completedResponse(), () => undefined)) {
		/* receive-only attachment */
	}
	await observer.settled();
	expect(events).toEqual([]);
});
