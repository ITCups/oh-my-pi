import { afterEach, expect, test } from "bun:test";
import { initializeExtensions } from "../src/modes/runtime-init";
import { createExtensionSession, disposeTestSessions } from "./helpers/t-agent-session-7";

afterEach(disposeTestSessions);

test("idle extensions observe nested native user waits through settlement and rejection", async () => {
	const { session } = await createExtensionSession(() => {}, {
		settings: { "compaction.enabled": false, "todo.enabled": false },
	});
	const context = session.extensionRunner!.createContext();
	expect(context.hasPendingUserInteraction?.()).toBeUndefined();
	await initializeExtensions(session, {
		reportSendError: (_action, error) => {
			throw error;
		},
		reportRuntimeError: error => {
			throw error;
		},
	});
	expect(context.isIdle()).toBe(true);
	expect(context.hasPendingUserInteraction?.()).toBe(false);
	const first = Promise.withResolvers<void>();
	const second = Promise.withResolvers<void>();
	const outer = session.waitForUser(() => first.promise);
	const inner = session.waitForUser(() => second.promise);
	const failure = new Error("dialog cancelled");
	const outcome = inner.catch(error => error);
	try {
		expect(context.isIdle()).toBe(true);
		expect(context.hasPendingUserInteraction?.()).toBe(true);
		first.resolve();
		await outer;
		expect(context.hasPendingUserInteraction?.()).toBe(true);
		second.reject(failure);
		expect(await outcome).toBe(failure);
		expect(context.hasPendingUserInteraction?.()).toBe(false);
	} finally {
		first.resolve();
		second.resolve();
		await Promise.allSettled([outer, inner]);
	}
});
