import { expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { listAllSessionsForPicker } from "../src/session/session-listing";
import { FileSessionStorage } from "../src/session/session-storage";

test("listAllSessionsForPicker deduplicates shared trustedStores roots and session paths", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-picker-dedup-"));
	try {
		const sessionsRoot = path.join(root, "sessions");
		const bucket = path.join(sessionsRoot, "--tmp-project--");
		fs.mkdirSync(bucket, { recursive: true });
		const sessionId = "01a23cbf-f8e5-73a4-8063-900bc07a0e97";
		const file = path.join(bucket, `2026-12-05T10-00-00-000Z_${sessionId}.jsonl`);
		fs.writeFileSync(
			file,
			[
				JSON.stringify({
					type: "session",
					version: 3,
					id: sessionId,
					timestamp: "2026-12-05T10:00:00.000Z",
					cwd: "/tmp/project",
				}),
				JSON.stringify({
					type: "message",
					id: "m1",
					parentId: null,
					timestamp: "2026-12-05T10:00:01.000Z",
					message: { role: "user", content: [{ type: "text", text: "hello dedup" }] },
				}),
			].join("\n") + "\n",
		);

		const storage = new FileSessionStorage();
		const listing = await listAllSessionsForPicker(storage, new Set(), sessionsRoot, [
			{ profile: "primary", sessionsRoot },
			{ profile: "secondary", sessionsRoot: path.join(sessionsRoot, ".") },
			{ profile: "kimi", sessionsRoot },
		]);
		const complete = await listing.complete;

		expect(listing.sessions).toHaveLength(1);
		expect(complete).toHaveLength(1);
		expect(path.resolve(complete[0]!.path)).toBe(path.resolve(file));
		expect(complete[0]!.profile).toBe("default");
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
