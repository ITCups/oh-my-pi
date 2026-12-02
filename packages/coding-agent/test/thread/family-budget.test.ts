import { expect, test } from "bun:test";
import { createTaskFamily } from "../../src/task/family-budget";
import { RpcLink, type RpcApi, type RpcFrame } from "../../src/thread/rpc";
import type { FamilyWorkerApi } from "../fixtures/family-budget-worker";

/** Separate worker module graphs must call one root-owned authority, not copy counters. */
test("worker branches share native lineage, reservation identity, and the four-slot ceiling", async () => {
	const root = createTaskFamily("rpc-root", undefined, true);
	const workers: Worker[] = [];
	const links: RpcLink<RpcApi, FamilyWorkerApi>[] = [];
	try {
		for (let index = 0; index < 2; index++) {
			const worker = new Worker(new URL("../fixtures/family-budget-worker.ts", import.meta.url).href, {
				type: "module",
			});
			workers.push(worker);
			const ready = Promise.withResolvers<void>();
			const listener = (event: MessageEvent): void => {
				if (event.data?.ready) {
					worker.removeEventListener("message", listener);
					ready.resolve();
				}
			};
			worker.addEventListener("message", listener);
			await ready.promise;
			links.push(
				new RpcLink<RpcApi, FamilyWorkerApi>(
					{
						send: frame => worker.postMessage(frame),
						listen: handler => {
							const receive = (event: MessageEvent<RpcFrame>): void => handler(event.data);
							worker.addEventListener("message", receive);
							return () => worker.removeEventListener("message", receive);
						},
					},
					{ name: `family-test-${index}` },
				),
			);
		}
		await links[0].call("admit", root, "a", "w1");
		await links[1].call("admit", root, "b", "w2");
		const branch = await links[0].call("attach", root, "a", "native-child", "w1");
		const benefit = {
			comparator: "inline" as const,
			expected_comparator_tokens: 10000,
			avoided_comparator_tokens: 9000,
			nested_prefill: 100,
			dispatch: 100,
			result_transfer: 100,
			integration: 100,
		};
		const nested = await links[1].call("admit", branch, "c", "w2", benefit);
		expect(nested.identity).toMatchObject({ rootSessionId: "rpc-root", parentSessionId: "native-child", depth: 2 });
		await links[1].call("admit", root, "d", "w2");
		expect((await links[0].call("admit", root, "e", "w1")).denial).toContain("family_concurrency");
		await links[1].call("finish", branch, "c");
		await links[0].call("finish", branch, "c");
		expect((await links[0].call("admit", root, "f", "w1")).denial).toBeUndefined();
		expect((await links[1].call("admit", root, "g", "w2")).denial).toContain("family_concurrency");
	} finally {
		await root.shutdown();
		for (const link of links) link.close();
		for (const worker of workers) worker.terminate();
	}
}, 15000);
