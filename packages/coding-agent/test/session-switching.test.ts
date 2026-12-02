import { describe, expect, test } from "bun:test";
import {
	SessionSwitching,
	type SessionSwitchingHost,
	type SessionSwitchSnapshot,
	type SessionSwitchTarget,
} from "../src/session/session-switching";

function fixture() {
	let selection = { provider: "fixture", model: "source", configuredEffort: "low", resolvedEffort: "low" };
	const journal: unknown[] = [];
	let failJournal = false;
	let failAfterApply = false;
	let compactCount = 0;
	let compactSwitchId: string | undefined;
	let tokens = 10;
	let projectedTokens: number | undefined;
	const host: SessionSwitchingHost = {
		snapshot: () => ({
			sessionId: "s",
			sessionRevision: "epoch",
			contextRevision: String(tokens),
			...selection,
			contextTokens: tokens,
			contextWindow: 100,
			contextEstimate: true,
		}),
		resolveExact: (provider, model, effort) =>
			provider === "fixture" && ["source", "target"].includes(model) && ["low", "high"].includes(effort ?? "")
				? { provider, model, effort, contextWindow: 100, supportedEfforts: ["low", "high"] }
				: undefined,
		projectTarget: () => projectedTokens ?? tokens,
		journal: value => {
			if (failJournal) throw new Error("disk unavailable");
			journal.push(value);
		},
		apply: async target => {
			selection = {
				provider: target.provider,
				model: target.model,
				configuredEffort: target.effort!,
				resolvedEffort: target.effort!,
			};
			if (failAfterApply) failJournal = true;
		},
		compact: async (_instructions, _signal, switchId) => {
			compactCount++;
			compactSwitchId = switchId;
			tokens = 10;
			return "completed";
		},
	};
	const switching = new SessionSwitching(host);
	const target: SessionSwitchTarget = {
		provider: "fixture",
		model: "target",
		effort: "high",
		contextWindow: 100,
		supportedEfforts: ["low", "high"],
	};
	const queue = (snapshot: SessionSwitchSnapshot = switching.snapshot(), compact = false) =>
		switching.queue({
			id: crypto.randomUUID(),
			target,
			expected: snapshot,
			maxContextFraction: 0.15,
			...(compact ? { compact: { instructions: "handoff" } } : {}),
		});
	return {
		switching,
		queue,
		journal,
		target,
		setTokens: (value: number) => {
			tokens = value;
		},
		setProjectedTokens: (value: number) => {
			projectedTokens = value;
		},
		failJournal: () => {
			failJournal = true;
		},
		failAfterApply: () => {
			failAfterApply = true;
		},
		compactCount: () => compactCount,
		compactSwitchId: () => compactSwitchId,
	};
}

describe("native session switching boundary", () => {
	test("queues without mutating, commits an exact pair only at held boundary", async () => {
		const f = fixture();
		const receipts: string[] = [];
		f.switching.onReceipt(r => {
			receipts.push(r.status);
		});
		await f.queue();
		expect(f.switching.snapshot().model).toBe("source");
		await f.switching.boundary();
		expect(f.switching.snapshot().model).toBe("target");
		expect(f.switching.snapshot().resolvedEffort).toBe("high");
		expect(receipts).toEqual(["queued", "applied"]);
	});
	test("same-value owner intent cancels pending work before it can commit", async () => {
		const f = fixture();
		await f.queue();
		f.switching.selectionIntent("owner");
		await f.switching.boundary();
		expect(f.switching.snapshot().model).toBe("source");
		expect(f.switching.snapshot().origin).toBe("owner");
	});
	test("rejects unsupported effort and stale context unchanged", async () => {
		const f = fixture();
		const snapshot = f.switching.snapshot();
		const denied = await f.switching.queue({
			id: "bad",
			target: { ...f.target, effort: "xhigh" },
			expected: snapshot,
			maxContextFraction: 0.15,
		});
		expect(denied.status).toBe("rejected");
		await f.queue();
		f.setTokens(11);
		await f.switching.boundary();
		expect(f.switching.snapshot().model).toBe("source");
	});
	test("refuses a switch when target replay expands beyond the gate", async () => {
		const f = fixture();
		f.setTokens(10);
		f.setProjectedTokens(80);
		const receipts: string[] = [];
		f.switching.onReceipt(receipt => receipts.push(receipt.status));
		await f.queue();
		await f.switching.boundary();
		expect(f.switching.snapshot().model).toBe("source");
		expect(receipts).toEqual(["queued", "rejected"]);
	});
	test("compacts once under ownership and remeasures before commit", async () => {
		const f = fixture();
		f.setTokens(80);
		const queued = await f.queue(undefined, true);
		await f.switching.boundary();
		expect(f.compactCount()).toBe(1);
		expect(f.compactSwitchId()).toBe(queued.id);
		expect(f.switching.snapshot().model).toBe("target");
	});
	test("required local evidence failure prevents mutation", async () => {
		const f = fixture();
		f.failJournal();
		await expect(f.queue()).rejects.toThrow("disk unavailable");
		expect(f.switching.snapshot().model).toBe("source");
	});
	test("post-mutation journal failure reports the gap and permanently refuses further automation", async () => {
		const f = fixture();
		const receipts: Array<{ status: string; reason: string | null; durable: boolean }> = [];
		f.switching.onReceipt(receipt => receipts.push(receipt));
		f.failAfterApply();
		await f.queue();
		await f.switching.boundary();
		expect(f.switching.snapshot().model).toBe("target");
		expect(receipts.at(-1)).toMatchObject({
			status: "failed",
			reason: "applied_receipt_persistence_failed",
			durable: false,
		});
		expect(receipts.some(receipt => receipt.status === "applied")).toBe(false);
		const denied = await f.queue();
		expect(denied).toMatchObject({ status: "rejected", reason: "local_evidence_unavailable", durable: false });
		expect(() => f.switching.selectionIntent("owner")).not.toThrow();
	});
	test("owner intent remains usable when the session journal is unavailable", () => {
		const f = fixture();
		f.failJournal();
		expect(() => f.switching.selectionIntent("owner")).not.toThrow();
		expect(f.switching.snapshot().origin).toBe("owner");
		expect(f.switching.snapshot().selectionRevision).toBe(1);
	});
	test("boundary callback sees prepared input and may queue without another scheduler", async () => {
		const f = fixture();
		f.setTokens(16);
		f.switching.onBoundary(async s => {
			await f.queue(s);
		});
		await f.switching.boundary();
		expect(f.switching.snapshot().model).toBe("source");
	});
});
