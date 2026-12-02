import { expect, test } from "bun:test";
import { LifecycleObserver } from "@oh-my-pi/pi-ai/providers/lifecycle-observer";
import type { Model, ProviderLifecycle } from "@oh-my-pi/pi-ai/types";

test("blocked observers retain a bounded terminal and report dropped frames", async () => {
	const gate = Promise.withResolvers<void>();
	const terminal = Promise.withResolvers<void>();
	const events: ProviderLifecycle[] = [];
	const observer = new LifecycleObserver(
		{
			onProviderLifecycle: event => {
				events.push(event);
				if (event.providerAttemptId === "attempt-b" && event.phase === "complete") terminal.resolve();
				return gate.promise;
			},
		},
		{} as Model,
	);
	observer.begin("sse", "attempt-a");
	for (let index = 0; index < 40; index++) observer.response();
	observer.end(true);
	observer.begin("sse", "attempt-b");
	observer.end(true);
	await Promise.resolve();
	expect(events.length).toBeLessThanOrEqual(32);
	gate.resolve();
	await terminal.promise;
	const last = events.find(event => event.providerAttemptId === "attempt-b" && event.phase === "complete");
	expect(last?.lifecycleMetrics?.dropped_count).toBeGreaterThan(0);
});

test("disabled observers preserve fetch identity and enabled chunk observations stay bounded", async () => {
	const iterations = 10_000;
	const disabled = new LifecycleObserver(undefined, {} as Model);
	const originalFetch = fetch;
	expect(disabled.fetch(originalFetch)).toBe(originalFetch);
	disabled.begin("sse");
	for (let index = 0; index < iterations; index++) disabled.chunk();
	disabled.end(true);
	let callbacks = 0;
	const enabled = new LifecycleObserver(
		{
			onProviderLifecycle: () => {
				callbacks++;
			},
		},
		{} as Model,
	);
	enabled.begin("sse");
	for (let index = 0; index < iterations; index++) enabled.chunk();
	enabled.end(true);
	await Promise.resolve();
	expect(callbacks).toBeGreaterThan(0);
	expect(callbacks).toBeLessThanOrEqual(32);
});
