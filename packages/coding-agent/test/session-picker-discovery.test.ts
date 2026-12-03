import { Database } from "bun:sqlite";
import { expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { __saveDirsForTests, getLocalSessionStores, setAgentDir } from "@oh-my-pi/pi-utils/dirs";
import { listAllSessionsForPicker, listSessionsForPicker } from "../src/session/session-listing";
import { closeSessionIndex, recordSessionTitle } from "../src/session/session-index";
import { closeTranscriptIndex } from "../src/session/transcript-index";
import { FileSessionStorage, MemorySessionStorage } from "../src/session/session-storage";

it("orders saved histories by conversation activity, not later housekeeping writes", async () => {
	const storage = new MemorySessionStorage();
	const directory = "/sessions/checkout";
	for (const [id, at, housekeeping] of [
		["older", "2026-01-01T00:00:00Z", "2026-12-03T00:00:00Z"],
		["newer", "2026-02-01T00:00:00Z", "2026-02-02T00:00:00Z"],
	] as const) {
		storage.writeTextSync(
			`${directory}/${id}.jsonl`,
			[
				{ type: "session", id, cwd: "/checkout" },
				{ type: "message", timestamp: at, message: { role: "user", content: "owner request" } },
				{ type: "session_exit", timestamp: housekeeping },
				{ type: "custom_message", timestamp: housekeeping, customType: "memory-recall", attribution: "agent" },
				{
					type: "message",
					timestamp: housekeeping,
					message: { role: "user", content: "maintenance", attribution: "agent", synthetic: true },
				},
			]
				.map(entry => JSON.stringify(entry))
				.join("\n") + "\n",
		);
	}
	storage.writeTextSync(
		`${directory}/unknown.jsonl`,
		JSON.stringify({ type: "session", id: "unknown", title: "Named history", cwd: "/checkout" }) + "\n",
	);
	const rows = await (await listSessionsForPicker(directory, storage, new Set())).complete;
	expect(rows.map(row => row.id)).toEqual(["newer", "older", "unknown"]);
	expect(rows[2]?.activity).toBeNull();
});

it("uses owner-written requests rather than synthetic or agent-sent text for unnamed history", async () => {
	const storage = new MemorySessionStorage();
	storage.writeTextSync(
		"/sessions/public/a.jsonl",
		[
			{ type: "session", id: "public", cwd: "/checkout" },
			{
				type: "message",
				message: { role: "user", content: "hidden injection", attribution: "agent", synthetic: true },
			},
			{ type: "compaction", shortSummary: "Changing task, not a session name" },
			{ type: "message", message: { role: "user", content: "Fix checkout discovery", attribution: "user" } },
		]
			.map(entry => JSON.stringify(entry))
			.join("\n") + "\n",
	);
	const rows = await (await listSessionsForPicker("/sessions/public", storage, new Set())).complete;
	expect(rows[0]?.firstMessage).toBe("Fix checkout discovery");
	expect(rows[0]?.title).toBeUndefined();
});

it("discovers readable local profiles without activating them or exposing request-derived names", async () => {
	const home = fs.mkdtempSync(path.join(os.tmpdir(), "omp-profile-picker-"));
	const restoreDirs = __saveDirsForTests();
	const homeSpy = spyOn(os, "homedir").mockReturnValue(home);
	const envKeys = ["XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"] as const;
	const savedEnv = envKeys.map(key => [key, process.env[key]] as const);
	try {
		for (const key of envKeys) process.env[key] = path.join(home, key);
		const xdgProfile = path.join(process.env.XDG_DATA_HOME!, "omp", "profiles", "xdg");
		fs.mkdirSync(xdgProfile, { recursive: true });
		setAgentDir(path.join(home, "current-agent"));
		closeSessionIndex();
		recordSessionTitle("known-id", "Known stable name");
		await Bun.write(
			path.join(home, "current-agent", "sessions", "checkout", "known-id.jsonl"),
			[
				{ type: "session", id: "known-id", cwd: "/checkout" },
				{ type: "compaction", shortSummary: "Changing task, not the native name" },
			]
				.map(entry => JSON.stringify(entry))
				.join("\n") + "\n",
		);
		await Bun.write(
			path.join(xdgProfile, "sessions", "checkout", "xdg-id.jsonl"),
			JSON.stringify({ type: "session", id: "xdg-id", title: "XDG history", cwd: "/xdg" }) + "\n",
		);
		const profileRoot = path.join(home, ".omp", "profiles", "private", "agent");
		const file = path.join(profileRoot, "sessions", "checkout", "private-id.jsonl");
		await Bun.write(
			file,
			[
				{ type: "session", id: "private-id", cwd: "/other/worktree" },
				{
					type: "message",
					timestamp: "2026-12-01T00:00:00Z",
					message: { role: "user", content: "private secret" },
				},
				{ type: "compaction", shortSummary: "private changing task" },
			]
				.map(entry => JSON.stringify(entry))
				.join("\n") + "\n",
		);
		const named = path.join(profileRoot, "sessions", "checkout", "named-id.jsonl");
		await Bun.write(
			named,
			JSON.stringify({ type: "session", id: "named-id", cwd: "/other/worktree", title: "Explicit native name" }) +
				"\n",
		);
		const indexedProfileFile = path.join(profileRoot, "sessions", "checkout", "indexed-id.jsonl");
		await Bun.write(
			indexedProfileFile,
			JSON.stringify({ type: "session", id: "indexed-id", cwd: "/other/worktree" }) + "\n",
		);
		const profileDbPath = path.join(profileRoot, "history.db");
		using profileIndex = new Database(profileDbPath);
		profileIndex.exec("CREATE TABLE session_titles (session_id TEXT, title TEXT)");
		profileIndex.query("INSERT INTO session_titles VALUES (?, ?)").run("indexed-id", "Indexed private name");
		const profileIndexBytes = await Bun.file(profileDbPath).bytes();
		const before = [process.env.OMP_PROFILE, process.env.PI_PROFILE, process.env.PI_CODING_AGENT_DIR];
		const stores = await getLocalSessionStores();
		expect(stores.find(store => store.profile === "private")?.sessionsRoot).toBe(path.join(profileRoot, "sessions"));
		expect(stores.find(store => store.profile === "xdg")?.sessionsRoot).toBe(path.join(xdgProfile, "sessions"));
		const rows = await (await listAllSessionsForPicker(new FileSessionStorage(), new Set())).complete;
		const privateRow = rows.find(row => row.id === "private-id")!;
		expect(privateRow.path).toBe(file);
		expect(privateRow.profile).toBe("private");
		expect(privateRow.title).toBeUndefined();
		expect(privateRow.firstMessage).toBe("");
		expect(privateRow.allMessagesText).toBe("");
		expect(privateRow.activity?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
		expect(rows.find(row => row.id === "named-id")?.title).toBe("Explicit native name");
		expect(rows.find(row => row.id === "known-id")?.title).toBe("Known stable name");
		expect(rows.find(row => row.id === "xdg-id")?.profile).toBe("xdg");
		expect([process.env.OMP_PROFILE, process.env.PI_PROFILE, process.env.PI_CODING_AGENT_DIR]).toEqual(before);
		expect(rows.find(row => row.id === "indexed-id")?.title).toBe("Indexed private name");
		expect(await Bun.file(profileDbPath).bytes()).toEqual(profileIndexBytes);
		expect(fs.existsSync(path.join(xdgProfile, "history.db"))).toBe(false);
	} finally {
		closeSessionIndex();
		closeTranscriptIndex();
		restoreDirs();
		homeSpy.mockRestore();
		for (const [key, value] of savedEnv) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		fs.rmSync(home, { recursive: true, force: true });
	}
});

it("lists an authorized custom store without exposing its request text or activating its profile", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "omp-managed-store-"));
	const sessionsRoot = path.join(root, "sessions");
	try {
		const file = path.join(sessionsRoot, "checkout", "managed-id.jsonl");
		await Bun.write(
			file,
			[
				{ type: "session", id: "managed-id", cwd: "/managed/checkout", title: "Native managed name" },
				{
					type: "message",
					timestamp: "2026-12-03T00:00:00Z",
					message: { role: "user", content: "private request" },
				},
			]
				.map(entry => JSON.stringify(entry))
				.join("\n") + "\n",
		);
		const before = [process.env.OMP_PROFILE, process.env.PI_PROFILE, process.env.PI_CODING_AGENT_DIR];
		const rows = await (
			await listAllSessionsForPicker(new FileSessionStorage(), new Set(), undefined, [
				{ profile: "managed-profile", sessionsRoot },
			])
		).complete;
		expect(rows.map(row => row.path)).toEqual([file]);
		expect(rows[0]?.profile).toBe("managed-profile");
		expect(rows[0]?.title).toBe("Native managed name");
		expect(rows[0]?.metadataOnly).toBe(true);
		expect(rows[0]?.firstMessage).toBe("");
		expect(rows[0]?.allMessagesText).toBe("");
		expect([process.env.OMP_PROFILE, process.env.PI_PROFILE, process.env.PI_CODING_AGENT_DIR]).toEqual(before);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
});
