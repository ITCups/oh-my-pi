import { createHash } from "node:crypto";
import { diffLines } from "@oh-my-pi/pi-natives";

export interface MutationMetrics {
	invocation_id: string;
	before_sha256: string;
	after_sha256: string;
	added_lines: number;
	deleted_lines: number;
	granularity: "tool";
}

/** No content or paths escape this local counter. Enabled explicitly by the collector. */
export function mutationMetrics(before: string, after: string, invocationId: string): MutationMetrics {
	let added = 0;
	let deleted = 0;
	for (const change of diffLines(before, after)) {
		if (!change.added && !change.removed) continue;
		let lines = change.value.endsWith("\n") || !change.value ? 0 : 1;
		for (let i = 0; i < change.value.length; i++) if (change.value.charCodeAt(i) === 10) lines++;
		if (change.added) added += lines;
		if (change.removed) deleted += lines;
	}
	return {
		invocation_id: invocationId,
		before_sha256: createHash("sha256").update(before).digest("hex"),
		after_sha256: createHash("sha256").update(after).digest("hex"),
		added_lines: added,
		deleted_lines: deleted,
		granularity: "tool" as const,
	};
}
