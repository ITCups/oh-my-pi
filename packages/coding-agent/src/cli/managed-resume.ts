import * as fs from "node:fs";
import * as path from "node:path";
import type { PickerListing, SessionInfo } from "../session/session-listing";
import { SessionResumeRefusedError } from "../session/session-manager";

interface Target {
	sessionId: string;
	brokerId: string;
	generation: string;
	compatible: boolean;
}

export interface ManagedResume {
	listing(listing: PickerListing): PickerListing;
	route(id: string, file: string, selectedId?: string): Promise<void>;
}

/** Consume the launcher's one-shot handoff. Neither child processes nor nested launches inherit it. */
export function managedResume(enabled: boolean, pause: () => void): ManagedResume | undefined {
	const raw = process.env.OMP_MANAGED_RESUME;
	const takeover = process.env.OMP_MANAGED_TAKEOVER === "1";
	const attachOnly = process.env.OMP_MANAGED_ATTACH_ONLY === "1";
	delete process.env.OMP_MANAGED_RESUME;
	delete process.env.OMP_MANAGED_TAKEOVER;
	delete process.env.OMP_MANAGED_ATTACH_ONLY;
	if (!raw || !enabled || process.env.ATLAS_HOST_ROOT || process.env.TERMINAL_BROKER_SESSION_ID) return;
	const invalid = () =>
		new SessionResumeRefusedError("Cannot verify running background sessions. Check the managed launcher.");
	let command: string[];
	try {
		command = JSON.parse(raw);
		if (
			!Array.isArray(command) ||
			command.length !== 3 ||
			command[1] !== "-I" ||
			!path.isAbsolute(command[0]!) ||
			!path.isAbsolute(command[2]!) ||
			path.basename(command[2]!) !== "session_cli.py"
		)
			throw invalid();
	} catch {
		throw invalid();
	}
	function discover(): Map<string, Target | null> {
		const targets = new Map<string, Target | null>();
		try {
			const result = Bun.spawnSync([...command, "resume-targets"], { timeout: 10000, windowsHide: true });
			if (!result.success) throw invalid();
			const rows: Target[] = JSON.parse(result.stdout.toString());
			if (!Array.isArray(rows)) throw invalid();
			for (const row of rows) {
				if (
					typeof row.sessionId !== "string" ||
					typeof row.brokerId !== "string" ||
					!/^[a-f0-9]{12}$/.test(row.brokerId) ||
					typeof row.generation !== "string" ||
					!row.generation ||
					typeof row.compatible !== "boolean"
				)
					throw invalid();
				targets.set(row.sessionId, targets.has(row.sessionId) ? null : row);
			}
		} catch {
			throw invalid();
		}
		return targets;
	}
	const initial = discover();
	function decorate(rows: SessionInfo[]) {
		for (const row of rows) {
			const target = initial.get(row.id);
			if (target !== undefined)
				Object.assign(row, { recoveryAction: target?.compatible ? "Attach" : "Unavailable" });
		}
		return rows;
	}
	return {
		listing(listing: PickerListing): PickerListing {
			return { ...listing, sessions: decorate(listing.sessions), complete: listing.complete.then(decorate) };
		},
		async route(id: string, file: string, selectedId = id) {
			const target = initial.get(id);
			if (selectedId !== id && initial.has(selectedId)) {
				throw new SessionResumeRefusedError("The selected background history moved. Open the picker again.");
			}
			if (target === null)
				throw new SessionResumeRefusedError("Multiple background terminals claim this history. Use asess.");
			if (!target) {
				if (takeover) throw new SessionResumeRefusedError("--takeover requires a running background terminal.");
				if (discover().has(id)) throw new SessionResumeRefusedError("Background ownership changed. Retry resume.");
				return;
			}
			if (!target.compatible)
				throw new SessionResumeRefusedError(`Older background terminal. Use asess attach ${target.brokerId}`);
			if (!attachOnly)
				throw new SessionResumeRefusedError(
					"Cannot apply startup actions to a running terminal. Use -r alone with the session selector.",
				);
			pause();
			const child = Bun.spawn(
				[
					...command,
					"resume-attach",
					target.brokerId,
					target.generation,
					id,
					fs.realpathSync(file),
					...(takeover ? ["--takeover"] : []),
				],
				{ stdin: "inherit", stdout: "inherit", stderr: "inherit" },
			);
			process.exit(await child.exited);
		},
	};
}
