import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { NativeAttachments } from "../src/local-control/attachments";

const linux = process.platform === "linux";
test.skipIf(!linux)(
	"stale views see only staging; takeover retains peers; transitions revoke old screens",
	async () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-view-test-"));
		const socket = path.join(root, "tmux.sock");
		const tmux = (...args: string[]) =>
			execFileSync("tmux", ["-S", socket, ...args], { encoding: "utf8", timeout: 3000 });
		let binding = { machine: "fixture", sessionId: randomUUID(), generation: randomUUID() };
		const clients: Bun.Subprocess[] = [];
		let broker: NativeAttachments | undefined;
		try {
			fs.writeFileSync(path.join(root, "host.json"), JSON.stringify({ tmuxSocket: socket }), { mode: 0o600 });
			tmux("new-session", "-d", "-s", "omp", "sleep", "600");
			broker = new NativeAttachments(root, () => binding);
			const token = fs.readFileSync(path.join(root, "attachment.token"), "utf8");
			const rows = () =>
				tmux("list-clients", "-F", "#{client_tty}\t#{session_name}\t#{client_flags}")
					.trim()
					.split("\n")
					.filter(Boolean)
					.map(line => line.split("\t"));
			async function view() {
				const staging = `atlas-view-${randomUUID()}`;
				tmux("new-session", "-d", "-s", staging, "sleep", "30");
				let output = "";
				const child = Bun.spawn(["tmux", "-S", socket, "attach-session", "-r", "-t", staging], {
					env: { ...process.env, TERM: "xterm-256color" },
					terminal: {
						cols: 100,
						rows: 30,
						data(_terminal, bytes) {
							output += Buffer.from(bytes).toString("utf8");
						},
					},
				});
				clients.push(child);
				// Real tmux registers the PTY asynchronously; fake JS time cannot drive this OS boundary.
				for (let i = 0; i < 100; i++) {
					const row = rows().find(row => row[1] === staging);
					if (row) return { tty: row[0], staging, child };
					await Bun.sleep(10);
				}
				throw new Error(`Disposable terminal did not attach: ${output}`);
			}
			async function admit(tty: string, takeover = false, requestedBinding = binding, originalRequestId?: string) {
				const requestId = randomUUID();
				const reserved = await fetch("http://localhost/reserve", {
					unix: path.join(root, "attachment.sock"),
					method: "POST",
					headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
					body: JSON.stringify({ binding: requestedBinding, requestId }),
				});
				if (!reserved.ok) return reserved;
				return fetch("http://localhost/view", {
					unix: path.join(root, "attachment.sock"),
					method: "POST",
					headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
					body: JSON.stringify({
						binding: requestedBinding,
						requestId,
						tty,
						takeover,
						...(originalRequestId ? { originalRequestId } : {}),
					}),
				});
			}
			const one = await view();
			expect((await admit(one.tty, false, { ...binding, generation: randomUUID() })).status).toBe(409);
			expect(rows().find(row => row[0] === one.tty)?.[1]).toBe(one.staging);
			expect(await (await admit(one.tty)).json()).toMatchObject({ writable: true });
			expect(rows().find(row => row[0] === one.tty)?.[2]).not.toContain("ignore-size");
			const two = await view();
			expect(await (await admit(two.tty)).json()).toMatchObject({ writable: false });
			expect(await (await admit(two.tty, true)).json()).toMatchObject({ writable: true });
			expect(rows()).toHaveLength(2);
			expect(rows().find(row => row[0] === one.tty)?.[2]).toContain("read-only");
			expect(broker.snapshot().filter(view => view.writable)).toHaveLength(1);
			const originalOne = broker.snapshot().find(view => view.tty === one.tty)!.requestId;
			const originalTwo = broker.snapshot().find(view => view.tty === two.tty)!.requestId;
			expect((await admit(one.tty, true, binding, originalTwo)).status).toBe(409);
			expect(broker.snapshot().find(view => view.writable)?.tty).toBe(two.tty);
			expect((await admit(one.tty, false, binding, originalOne)).status).toBe(409);
			expect(await (await admit(one.tty, true, binding, originalOne)).json()).toMatchObject({ writable: true });
			expect(broker.snapshot().find(view => view.writable)?.tty).toBe(one.tty);
			expect(rows().find(row => row[0] === two.tty)?.[2]).toContain("read-only");
			expect(broker.snapshot().filter(view => view.writable)).toHaveLength(1);
			expect((await admit(one.tty, true, binding, originalOne)).status).toBe(409);
			broker.suspend();
			binding = { ...binding, generation: randomUUID() };
			broker.release();
			await Promise.all(clients.map(client => client.exited));
			expect(rows()).toHaveLength(0);
			expect(broker.snapshot()).toEqual([]);
		} finally {
			broker?.close();
			for (const client of clients) {
				client.kill();
				client.terminal?.close();
			}
			try {
				tmux("kill-server");
			} finally {
				fs.rmSync(root, { recursive: true, force: true });
			}
		}
	},
	15000,
);
