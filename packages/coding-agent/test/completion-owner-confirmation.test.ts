import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Agent } from "@oh-my-pi/pi-agent-core";
import type { HtmlFormModel } from "../src/ui/forms/html-form/model";
import { Settings } from "../src/config/settings";
import { ModelRegistry } from "../src/config/model-registry";
import { ExtensionRunner } from "../src/extensibility/extensions/runner";
import { ExtensionRuntime } from "../src/extensibility/extensions/loader";
import { createOwnerActionDialog } from "../src/extensibility/extensions/owner-action";
import type { CompletionOwnerAction, ExtensionUIContext } from "../src/extensibility/extensions/types";
import { AgentSession } from "../src/session/agent-session";
import { AuthStorage } from "../src/session/auth-storage";
import { SessionManager } from "../src/session/session-manager";
import { initializeExtensions } from "../src/modes/runtime-init";

const action: CompletionOwnerAction = {
	kind: "correction",
	scopeId: "phase02",
	originalTaskId: "owner-entry-1",
	before: '{"source":"phase02.md"}',
	after: '{"source":"[IN-PROGRESS]_phase02.md"}',
	explanation: "Amend the source locator; historical identity remains unknown.",
};

async function fixture(manager: SessionManager = SessionManager.inMemory()) {
	const auth = await AuthStorage.create(":memory:");
	const settings = Settings.isolated({ "compaction.enabled": false });
	const registry = new ModelRegistry(auth, undefined, { cacheDbPath: ":memory:" });
	const runner = new ExtensionRunner(
		[],
		new ExtensionRuntime(),
		process.cwd(),
		manager,
		registry,
		undefined,
		settings,
	);
	const session = new AgentSession({
		agent: new Agent({ initialState: { systemPrompt: [], tools: [] } }),
		sessionManager: manager,
		settings,
		modelRegistry: registry,
		extensionRunner: runner,
	});
	let dialog: HtmlFormModel | undefined;
	const showOwnerAction: NonNullable<ExtensionUIContext["ownerActionDialog"]> = (proposal, signal) => {
		const result = Promise.withResolvers<object | undefined>();
		const form = createOwnerActionDialog(proposal, {}, result.resolve);
		dialog = form;
		const cancel = () => form.cancel();
		signal?.addEventListener("abort", cancel, { once: true });
		return result.promise.finally(() => signal?.removeEventListener("abort", cancel));
	};
	const mount = async (surface?: ExtensionUIContext["ownerActionDialog"]) =>
		initializeExtensions(session, {
			reportSendError: (_action, error) => {
				throw error;
			},
			reportRuntimeError: () => {},
			uiContext: { ...runner.getUIContext(), ownerActionDialog: surface },
		});
	await mount(showOwnerAction);
	return {
		runner,
		manager,
		session,
		mount,
		registry,
		settings,
		api: runner.createContext().completionValidation!,
		answer(approve = true) {
			if (!dialog) throw new Error("Question not presented");
			dialog.pick(0, approve ? 1 : 0);
			dialog.submit();
		},
		cancel() {
			dialog?.cancel();
		},
		async close() {
			dialog?.cancel();
			await session.dispose();
			await manager.close();
			auth.close();
		},
	};
}

test("explicit native submission authorizes exactly one unchanged scoped action, with audit-only persistence", async () => {
	const f = await fixture();
	try {
		const pending = f.api.confirmOwnerAction(action);
		f.answer();
		const decision = await pending;
		expect(decision.status).toBe("approved");
		const id = decision.receiptId!;
		for (const mismatch of [
			{ ...action, kind: "resume" as const },
			{ ...action, scopeId: "other" },
			{ ...action, originalTaskId: "another-owner" },
			{ ...action, after: "different-state" },
		])
			expect(f.api.consumeOwnerAction(id, mismatch)).toBe("rejected");
		expect(f.api.consumeOwnerAction("forged", action)).toBe("rejected");
		expect(f.api.consumeOwnerAction(id, action)).toBe("authorized");
		expect(f.api.consumeOwnerAction(id, action)).toBe("already_consumed");
		const records = f.manager.getBranch().filter(entry => entry.type === "custom");
		expect(records.filter(entry => entry.customType === "completion_owner_decision_consumed")).toHaveLength(1);
		// A new native runner must not turn persisted audit provenance into live authority.
		const reloaded = new ExtensionRunner(
			[],
			new ExtensionRuntime(),
			process.cwd(),
			f.manager,
			f.registry,
			undefined,
			f.settings,
		);
		expect(reloaded.createContext().completionValidation!.consumeOwnerAction(id, action)).toBe("rejected");
		expect((await reloaded.createContext().completionValidation!.verifyOwnerAction(id, action)).status).toBe(
			"verified",
		);
		expect((await f.api.verifyOwnerAction(id, { ...action, after: "different-state" })).status).toBe("rejected");
	} finally {
		await f.close();
	}
});

test("default submission, cancel, synthetic answers and unsupported hosts never authorize", async () => {
	const f = await fixture();
	try {
		let pending = f.api.confirmOwnerAction(action);
		f.answer(false);
		expect((await pending).status).toBe("rejected");
		pending = f.api.confirmOwnerAction(action);
		f.cancel();
		expect((await pending).status).toBe("rejected");
		await f.mount(async () => ({ data: { decision: "approve" }, timedOut: false, approved: true }));
		expect((await f.api.confirmOwnerAction(action)).status).toBe("rejected");
		await f.mount(undefined);
		expect((await f.api.confirmOwnerAction(action)).status).toBe("unsupported");
	} finally {
		await f.close();
	}
});

test("Stop before or after the answer and proposal changes revoke approval", async () => {
	const f = await fixture();
	try {
		const stopped = new AbortController();
		stopped.abort();
		expect((await f.api.confirmOwnerAction(action, stopped.signal)).status).toBe("stale");
		let pending = f.api.confirmOwnerAction(action);
		await f.session.abort();
		expect((await pending).status).toBe("stale");
		pending = f.api.confirmOwnerAction(action);
		f.answer();
		const decision = await pending;
		await f.session.abort();
		expect(f.api.consumeOwnerAction(decision.receiptId!, action)).toBe("rejected");
		const changed = { ...action };
		pending = f.api.confirmOwnerAction(changed);
		changed.after = "changed while question was visible";
		f.answer();
		expect((await pending).status).toBe("stale");
	} finally {
		await f.close();
	}
});

test("branch movement while asking and stale tree receipts cannot authorize", async () => {
	const f = await fixture();
	try {
		const root = f.manager.appendCustomEntry("test-root");
		const pending = f.api.confirmOwnerAction(action);
		f.manager.appendCustomEntry("changed-branch");
		f.answer();
		expect((await pending).status).toBe("stale");
		const next = f.api.confirmOwnerAction(action);
		f.answer();
		const decision = await next;
		f.manager.branch(root);
		expect(f.api.consumeOwnerAction(decision.receiptId!, action)).toBe("rejected");
		const receiptEntry = f.manager
			.getEntries()
			.find(entry => entry.type === "custom" && entry.customType === "completion_owner_decision");
		if (!receiptEntry) throw new Error("Missing persisted decision");
		f.manager.branch(receiptEntry.id);
		expect(f.api.consumeOwnerAction(decision.receiptId!, action)).toBe("rejected");
	} finally {
		await f.close();
	}
});

test("unattended timeout after selecting approval still cannot authorize and reports timed_out", async () => {
	const f = await fixture();
	let dialog: HtmlFormModel | undefined;
	try {
		await f.mount(proposal => {
			const pending = Promise.withResolvers<object | undefined>();
			dialog = createOwnerActionDialog(proposal, {}, pending.resolve);
			dialog.pick(0, 1);
			expect(dialog.data().decision).toBe("approve");
			dialog.timeout();
			return pending.promise;
		});
		const decision = await f.api.confirmOwnerAction(action);
		expect(decision.status).toBe("timed_out");
		expect(decision.receiptId).toBeUndefined();
	} finally {
		dialog?.cancel();
		await f.close();
	}
});

test("large before/after payloads are bounded in rendered form while full payload remains signature-bound", async () => {
	const f = await fixture();
	const huge = JSON.stringify({ files: Array.from({ length: 200 }, (_, i) => `@server/wui_main/file_${i}.py`) });
	const largeAction: CompletionOwnerAction = { ...action, before: huge, after: huge };
	let dialog: HtmlFormModel | undefined;
	try {
		await f.mount(proposal => {
			const pending = Promise.withResolvers<object | undefined>();
			dialog = createOwnerActionDialog(proposal, {}, pending.resolve);
			const preBlocks = dialog.form.sections.flatMap(section =>
				section.blocks.filter(block => block.kind === "pre"),
			);
			expect(preBlocks).toHaveLength(2);
			for (const block of preBlocks) {
				expect(block.text.length).toBeLessThan(2000);
				expect(block.text).toContain("full payload bound by approval signature");
			}
			dialog.pick(0, 1);
			dialog.submit();
			return pending.promise;
		});
		const decision = await f.api.confirmOwnerAction(largeAction);
		expect(decision.status).toBe("approved");
		expect(f.api.consumeOwnerAction(decision.receiptId!, largeAction)).toBe("authorized");
		expect((await f.api.verifyOwnerAction(decision.receiptId!, largeAction)).status).toBe("verified");
		expect(
			(await f.api.verifyOwnerAction(decision.receiptId!, { ...largeAction, after: `${huge} ` })).status,
		).toBe("rejected");
	} finally {
		dialog?.cancel();
		await f.close();
	}
});

test("a caller cancellation or a different native session cannot reuse an affirmative receipt", async () => {
	const first = await fixture();
	const other = await fixture();
	try {
		const cancel = new AbortController();
		const pending = first.api.confirmOwnerAction(action, cancel.signal);
		first.answer();
		const decision = await pending;
		expect(other.api.consumeOwnerAction(decision.receiptId!, action)).toBe("rejected");
		cancel.abort();
		expect(first.api.consumeOwnerAction(decision.receiptId!, action)).toBe("rejected");
	} finally {
		await first.close();
		await other.close();
	}
});

test("journal-authenticated consumption survives disk reload without restoring authority", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "owner-confirmation-"));
	const f = await fixture(SessionManager.create(dir, dir));
	let closed = false;
	let reopened: SessionManager | undefined;
	try {
		const pending = f.api.confirmOwnerAction(action);
		f.answer();
		const decision = await pending;
		const id = decision.receiptId!;
		expect((await f.api.verifyOwnerAction(id, action)).status).toBe("rejected");
		expect(f.api.consumeOwnerAction(id, action)).toBe("authorized");
		await f.manager.ensureOnDisk();
		await f.manager.flush();
		const file = f.manager.getSessionFile()!;
		await f.close();
		closed = true;
		reopened = await SessionManager.open(file, dir);
		const runner = new ExtensionRunner([], new ExtensionRuntime(), dir, reopened, f.registry, undefined, f.settings);
		const api = runner.createContext().completionValidation!;
		expect((await api.verifyOwnerAction(id, action)).status).toBe("verified");
		expect(api.consumeOwnerAction(id, action)).toBe("rejected");
		await fs.unlink(`${file}.owner-confirmation-key`);
		expect((await api.verifyOwnerAction(id, action)).status).toBe("rejected");
	} finally {
		if (!closed) await f.close();
		await reopened?.close();
		await fs.rm(dir, { recursive: true, force: true });
	}
});

test("forged custom entries and duplicated signed receipts are not verified", async () => {
	const f = await fixture();
	try {
		const pending = f.api.confirmOwnerAction(action);
		f.answer();
		const decision = await pending;
		const id = decision.receiptId!;
		expect(f.api.consumeOwnerAction(id, action)).toBe("authorized");
		await f.session.abort();
		expect((await f.api.verifyOwnerAction(id, action)).status).toBe("verified");
		expect(f.api.consumeOwnerAction(id, action)).toBe("rejected");
		const signed = f.manager
			.getBranch()
			.find(entry => entry.type === "custom" && entry.customType === "completion_owner_decision_consumed");
		if (!signed || signed.type !== "custom") throw new Error("Missing consumption entry");
		f.manager.appendCustomEntry("completion_owner_decision_consumed", structuredClone(signed.data));
		expect((await f.api.verifyOwnerAction(id, action)).status).toBe("rejected");
		const forged = "forged-receipt";
		const anchor = f.manager.getLeafId();
		const entry = f.manager.appendCustomEntry("completion_owner_decision", {
			version: 1,
			receiptId: forged,
			sessionId: f.manager.getSessionId(),
			branchAnchor: anchor,
			action,
			provenance: "native-local-form-explicit-submit",
			decision: "approved",
			signature: "a".repeat(64),
		});
		f.manager.appendCustomEntry("completion_owner_decision_consumed", {
			version: 1,
			receiptId: forged,
			sessionId: f.manager.getSessionId(),
			decisionEntryId: entry,
			actionIdentity: JSON.stringify([
				action.kind,
				action.scopeId,
				action.originalTaskId,
				action.before,
				action.after,
				action.explanation,
			]),
			signature: "b".repeat(64),
		});
		expect((await f.api.verifyOwnerAction(forged, action)).status).toBe("rejected");
	} finally {
		await f.close();
	}
});

test("copying a consumed record onto a new branch cannot forge branch-local audit provenance", async () => {
	const f = await fixture();
	try {
		const pending = f.api.confirmOwnerAction(action);
		f.answer();
		const decision = await pending;
		const id = decision.receiptId!;
		expect(f.api.consumeOwnerAction(id, action)).toBe("authorized");
		const original = await f.api.verifyOwnerAction(id, action);
		if (original.status !== "verified") throw new Error("Missing genuine audit evidence");
		const consumed = f.manager.getEntry(original.evidence.consumptionEntryId);
		if (!consumed || consumed.type !== "custom") throw new Error("Missing consumed entry");
		f.manager.branch(original.evidence.decisionEntryId);
		f.manager.appendCustomEntry("completion_owner_decision_consumed", structuredClone(consumed.data));
		expect((await f.api.verifyOwnerAction(id, action)).status).toBe("rejected");
		expect(f.api.consumeOwnerAction(id, action)).toBe("rejected");
	} finally {
		await f.close();
	}
});
