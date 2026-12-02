import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as fsNative from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isEnoent, isRecord } from "@oh-my-pi/pi-utils";
import type { SessionManager } from "../../session/session-manager";
import { ownerActionIdentity } from "./owner-action";
import type { CompletionOwnerAction, CompletionOwnerVerification } from "./types";

// In-memory sessions never write keys. Persistent keys are host sidecars, not
// extension-writable custom entries. This authenticates journal provenance, not
// arbitrary same-user filesystem/code execution (which is already host trusted).
const transientKeys = new WeakMap<SessionManager, string>();

export async function loadOwnerAuditKey(manager: SessionManager, create: boolean): Promise<string | undefined> {
	const file = manager.getSessionFile();
	if (!file) {
		let key = transientKeys.get(manager);
		if (!key && create) {
			key = randomBytes(32).toString("hex");
			transientKeys.set(manager, key);
		}
		return key;
	}
	const keyPath = `${file}.owner-confirmation-key`;
	try {
		const handle = await fs.open(keyPath, fsNative.constants.O_RDONLY | fsNative.constants.O_NOFOLLOW);
		try {
			const stat = await handle.stat();
			if (!stat.isFile() || stat.size !== 64) throw new Error("Invalid owner confirmation key");
			const key = await handle.readFile("utf8");
			if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Invalid owner confirmation key");
			return key;
		} finally {
			await handle.close();
		}
	} catch (error) {
		if (!isEnoent(error)) throw error;
		if (!create) return undefined;
	}
	const key = randomBytes(32).toString("hex");
	try {
		await fs.mkdir(path.dirname(keyPath), { recursive: true });
		await fs.writeFile(keyPath, key, { flag: "wx", mode: 0o600 });
		return key;
	} catch (error) {
		if (!isRecord(error) || error.code !== "EEXIST") throw error;
		return loadOwnerAuditKey(manager, false);
	}
}

export function signOwnerAudit(key: string, kind: "decision" | "consumption", values: unknown[]): string {
	return createHmac("sha256", Buffer.from(key, "hex"))
		.update(JSON.stringify(["completion-owner-audit-v1", kind, ...values]))
		.digest("hex");
}

export async function verifyOwnerAudit(
	manager: SessionManager,
	receiptId: string,
	action: CompletionOwnerAction,
): Promise<CompletionOwnerVerification> {
	try {
		const proposal = structuredClone(action);
		const identity = ownerActionIdentity(proposal);
		const sessionId = manager.getSessionId();
		const navigation = manager.branchNavigationRevision;
		const key = await loadOwnerAuditKey(manager, false);
		if (!key || manager.getSessionId() !== sessionId || manager.branchNavigationRevision !== navigation) {
			return { status: "rejected" };
		}
		const entries = manager.getBranchView();
		const decisions = entries.filter(
			entry =>
				entry.type === "custom" &&
				entry.customType === "completion_owner_decision" &&
				isRecord(entry.data) &&
				entry.data.receiptId === receiptId,
		);
		const consumptions = entries.filter(
			entry =>
				entry.type === "custom" &&
				entry.customType === "completion_owner_decision_consumed" &&
				isRecord(entry.data) &&
				entry.data.receiptId === receiptId,
		);
		if (decisions.length !== 1 || consumptions.length !== 1) return { status: "rejected" };
		const decision = decisions[0],
			consumption = consumptions[0];
		if (
			decision.type !== "custom" ||
			consumption.type !== "custom" ||
			!isRecord(decision.data) ||
			!isRecord(consumption.data)
		)
			return { status: "rejected" };
		const d = decision.data,
			c = consumption.data;
		if (
			d.version !== 1 ||
			c.version !== 1 ||
			d.sessionId !== sessionId ||
			c.sessionId !== sessionId ||
			d.provenance !== "native-local-form-explicit-submit" ||
			d.decision !== "approved" ||
			d.branchAnchor !== decision.parentId ||
			c.decisionEntryId !== decision.id ||
			c.actionIdentity !== identity ||
			entries.indexOf(decision) >= entries.indexOf(consumption) ||
			!isRecord(d.action) ||
			ownerActionIdentity(d.action as unknown as CompletionOwnerAction) !== identity
		) {
			return { status: "rejected" };
		}
		const expectedDecision = signOwnerAudit(key, "decision", [
			receiptId,
			sessionId,
			decision.id,
			decision.parentId,
			identity,
		]);
		const expectedConsumption = signOwnerAudit(key, "consumption", [
			receiptId,
			sessionId,
			consumption.id,
			consumption.parentId,
			decision.id,
			identity,
		]);
		for (const [actual, expected] of [
			[d.signature, expectedDecision],
			[c.signature, expectedConsumption],
		]) {
			if (
				typeof actual !== "string" ||
				!/^[0-9a-f]{64}$/.test(actual) ||
				!timingSafeEqual(Buffer.from(actual, "hex"), Buffer.from(expected as string, "hex"))
			)
				return { status: "rejected" };
		}
		return {
			status: "verified",
			evidence: {
				version: 1,
				receiptId,
				sessionId,
				decisionEntryId: decision.id,
				consumptionEntryId: consumption.id,
				action: proposal,
				provenance: "native-local-form-explicit-submit",
			},
		};
	} catch {
		// Missing, malformed, inaccessible or old unsigned evidence is never approval.
		return { status: "rejected" };
	}
}
