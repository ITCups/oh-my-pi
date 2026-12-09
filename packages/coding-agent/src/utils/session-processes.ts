import * as fs from "node:fs";

/** A launch reference, never a command line or an inferred shared-host ownership claim. */
export interface SessionProcessRoot {
	pid: number;
	start: string | null;
	parentPid: number | null;
	parentStart: string | null;
	source: "bash" | "python_eval" | "javascript_eval";
	observedAt: number;
}

const roots = new Map<string, Map<string, SessionProcessRoot>>();
let bootId: string | undefined;

/** Synchronous identity read at the native launch boundary, before a short-lived PID can be reused. */
export function observeSessionProcess(
	session: string | undefined,
	pid: number,
	source: SessionProcessRoot["source"],
): void {
	if (!session || !Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return;
	let start: string | null = null;
	let parentPid: number | null = null;
	let parentStart: string | null = null;
	if (process.platform === "linux") {
		try {
			bootId ??= fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
			const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
			const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
			const ticks = fields[19];
			if (ticks && /^\d+$/.test(ticks)) start = `${bootId}:${ticks}`;
			const ppid = Number(fields[1]);
			if (Number.isSafeInteger(ppid) && ppid > 0) {
				parentPid = ppid;
				const parent = fs.readFileSync(`/proc/${ppid}/stat`, "utf8");
				const parentTicks = parent.slice(parent.lastIndexOf(")") + 2).split(" ")[19];
				if (parentTicks && /^\d+$/.test(parentTicks)) parentStart = `${bootId}:${parentTicks}`;
			}
		} catch {
			// An exited/inaccessible process remains an observed reference, not verified ownership.
		}
	}
	let records = roots.get(session);
	if (!records) {
		if (roots.size >= 256) roots.delete(roots.keys().next().value!);
		records = new Map();
		roots.set(session, records);
	}
	const key = `${pid}:${start}`;
	if (!records.has(key))
		records.set(key, { pid, start, parentPid, parentStart, source, observedAt: Date.now() / 1000 });
	if (records.size > 256) records.delete(records.keys().next().value!);
}

/** Sample only this run's native shell PID probe; builtins produce no external PID. */
export function watchSessionProcesses(session: string | undefined, probe: () => readonly number[]): () => void {
	if (!session) return () => {};
	const seen = new Set<number>();
	const sample = () => {
		const pids = probe();
		for (const pid of seen) if (!pids.includes(pid)) seen.delete(pid);
		for (const pid of pids) {
			if (seen.has(pid)) continue;
			seen.add(pid);
			observeSessionProcess(session, pid, "bash");
		}
	};
	sample();
	const timer = setInterval(sample, 100);
	timer.unref();
	return () => {
		sample();
		clearInterval(timer);
	};
}

export function sessionProcessRoots(session: string): SessionProcessRoot[] {
	return [...(roots.get(session)?.values() ?? [])].map(root => ({ ...root }));
}
