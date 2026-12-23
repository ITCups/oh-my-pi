import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";

interface BrokerNativeAccess {
	pipe: string;
	secret: string;
}

export interface BrokerBridgeOptions {
	accessPath?: string;
	getResumeTarget?: () => { sessionId: string; sessionFile?: string };
	onDetachedChange: (detached: boolean) => void;
}

/**
 * Lightweight client for `terminal-broker`'s private native socket (`TERMINAL_NATIVE_ACCESS`).
 * Subscribes to live client-attendance transitions (0 <-> 1+) so OMP pauses TUI rendering
 * while detached, and reports explicit busy/idle state so broker-owned 24h idle-close never
 * kills an active detached turn. Works for both Atlas-hosted OMP and direct `omp-bg`.
 */
export class BrokerSessionBridge {
	#access: BrokerNativeAccess | undefined;
	#socket: net.Socket | undefined;
	#buffer = "";
	#disposed = false;
	#lastBusy: boolean | undefined;
	#lastDetached: boolean | undefined;
	#onDetachedChange: (detached: boolean) => void;
	#getResumeTarget: BrokerBridgeOptions["getResumeTarget"];
	#reconnectTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(options: BrokerBridgeOptions) {
		this.#onDetachedChange = options.onDetachedChange;
		this.#getResumeTarget = options.getResumeTarget;
		const accessPath = options.accessPath ?? process.env.TERMINAL_NATIVE_ACCESS;
		if (!accessPath) return;
		try {
			const parsed = JSON.parse(fs.readFileSync(accessPath, "utf8")) as Partial<BrokerNativeAccess>;
			if (typeof parsed.pipe === "string" && typeof parsed.secret === "string" && parsed.pipe && parsed.secret) {
				this.#access = { pipe: parsed.pipe, secret: parsed.secret };
				this.#connect();
			}
		} catch {
			// Best-effort bridge: never crash OMP if access file is absent or unreadable.
		}
	}

	get active(): boolean {
		return this.#access !== undefined && !this.#disposed;
	}

	setBusy(busy: boolean, integrationProcesses?: unknown[]): void {
		if (this.#disposed || !this.#access) return;
		if (this.#lastBusy === busy && integrationProcesses === undefined) return;
		this.#lastBusy = busy;
		this.#send({
			action: "activity-state",
			busy,
			...(integrationProcesses !== undefined ? { integrationProcesses } : {}),
		});
	}

	/** Refresh discovery even with tracker extensions disabled. Never a proof of ownership. */
	publishSession(): void {
		if (this.#getResumeTarget) this.#send({ action: "resume-session", sessionId: this.#getResumeTarget().sessionId });
	}

	dispose(): void {
		this.#disposed = true;
		if (this.#reconnectTimer) {
			clearTimeout(this.#reconnectTimer);
			this.#reconnectTimer = undefined;
		}
		if (this.#socket) {
			try {
				this.#socket.destroy();
			} catch {
				// ignore
			}
			this.#socket = undefined;
		}
	}

	#connect(): void {
		if (this.#disposed || !this.#access) return;
		const { pipe } = this.#access;
		const socket = net.createConnection(pipe);
		this.#socket = socket;
		this.#buffer = "";
		socket.setEncoding("utf8");
		socket.on("connect", () => {
			if (this.#disposed || this.#socket !== socket) return;
			this.#send({ action: "subscribe-attendance", resumeProtocol: this.#getResumeTarget ? 1 : undefined });
			this.publishSession();
			if (this.#lastBusy !== undefined) {
				this.#send({ action: "activity-state", busy: this.#lastBusy });
			}
		});
		socket.on("data", (chunk: string) => {
			this.#buffer += chunk;
			let nl: number;
			while ((nl = this.#buffer.indexOf("\n")) >= 0) {
				const line = this.#buffer.slice(0, nl);
				this.#buffer = this.#buffer.slice(nl + 1);
				this.#handleMessage(line);
			}
		});
		socket.on("error", () => {
			// Handled on close.
		});
		socket.on("close", () => {
			if (this.#socket === socket) this.#socket = undefined;
			if (!this.#disposed && this.#access && !this.#reconnectTimer) {
				this.#reconnectTimer = setTimeout(() => {
					this.#reconnectTimer = undefined;
					this.#connect();
				}, 2000);
				this.#reconnectTimer.unref?.();
			}
		});
		socket.unref?.();
	}

	#send(payload: Record<string, unknown>): void {
		if (!this.#access || !this.#socket || this.#socket.destroyed) return;
		try {
			const msg = JSON.stringify({ id: randomUUID(), nativeSecret: this.#access.secret, ...payload });
			this.#socket.write(`${msg}\n`);
		} catch {
			// Best-effort.
		}
	}

	#handleMessage(line: string): void {
		if (!line.trim()) return;
		try {
			const msg = JSON.parse(line) as { attendance?: unknown; event?: string; challenge?: string };
			if (msg.event === "verify-resume" && typeof msg.challenge === "string" && this.#getResumeTarget) {
				const target = this.#getResumeTarget();
				this.#send({
					action: "verify-resume",
					challenge: msg.challenge,
					sessionId: target?.sessionId ?? null,
					sessionFile: target?.sessionFile ?? null,
				});
				return;
			}
			if (typeof msg.attendance === "number" && Number.isFinite(msg.attendance)) {
				const detached = msg.attendance <= 0;
				if (detached !== this.#lastDetached) {
					this.#lastDetached = detached;
					this.#onDetachedChange(detached);
				}
			}
		} catch {
			// Ignore malformed frames.
		}
	}
}
