/** Native inference-boundary selection contract. No provider calls or policy ranking live here. */
export type SelectionOrigin = "owner" | "extension" | "native" | "unknown";
export interface SessionSwitchTarget {
	provider: string;
	model: string;
	effort: string | null;
	contextWindow: number;
	supportedEfforts: string[];
}
export interface SessionSwitchSnapshot {
	sessionId: string;
	sessionRevision: string;
	selectionRevision: number;
	contextRevision: string;
	provider: string;
	model: string;
	configuredEffort: string | null;
	resolvedEffort: string | null;
	origin: SelectionOrigin;
	contextTokens: number;
	contextWindow: number;
	contextEstimate: true;
	receiptId: string | null;
}
export interface SessionSwitchRequest {
	id: string;
	target: Pick<SessionSwitchTarget, "provider" | "model" | "effort">;
	expected: Pick<SessionSwitchSnapshot, "sessionId" | "sessionRevision" | "selectionRevision" | "contextRevision">;
	maxContextFraction: number;
	compact?: { instructions: string };
	signal?: AbortSignal;
}
export interface SessionSwitchReceipt {
	version: 1;
	id: string;
	receiptId: string;
	status:
		| "queued"
		| "compaction_started"
		| "compaction_completed"
		| "compaction_noop"
		| "compaction_failed"
		| "applied"
		| "noop"
		| "rejected"
		| "cancelled"
		| "failed";
	reason: string | null;
	target: SessionSwitchRequest["target"];
	snapshot: SessionSwitchSnapshot;
	timestamp: number;
	durable: boolean;
}
export interface SessionSwitchingAPI {
	readonly version: 1;
	snapshot(): SessionSwitchSnapshot;
	resolveExact(provider: string, model: string, effort: string | null): SessionSwitchTarget | undefined;
	queue(request: SessionSwitchRequest): Promise<SessionSwitchReceipt>;
	cancel(id: string): boolean;
	onBoundary(handler: (snapshot: SessionSwitchSnapshot) => void | Promise<void>): () => void;
	onSelection(handler: (snapshot: SessionSwitchSnapshot) => void): () => void;
	onReceipt(handler: (receipt: SessionSwitchReceipt) => void): () => void;
	persistState(key: string, data: unknown): void;
	readState(key: string): unknown;
}
export interface SessionSwitchingHost {
	snapshot(): Omit<SessionSwitchSnapshot, "selectionRevision" | "origin" | "receiptId">;
	resolveExact(provider: string, model: string, effort: string | null): SessionSwitchTarget | undefined;
	/** Estimate the prepared replay history as read by the exact target model. */
	projectTarget(target: SessionSwitchTarget): number;
	/** Must synchronously persist locally or throw. Never a network operation. */
	journal(value: SessionSwitchReceipt | { type: "selection_intent"; snapshot: SessionSwitchSnapshot }): void;
	/** Mutate the complete pair synchronously before the first await; never roll back a newer selection. */
	apply(target: SessionSwitchTarget, current: () => boolean): Promise<void>;
	compact(instructions: string, signal: AbortSignal, switchId: string): Promise<"completed" | "noop">;
	persistState?(key: string, data: unknown): void;
	readState?(key: string): unknown;
}

export class SessionSwitching implements SessionSwitchingAPI {
	readonly version = 1;
	readonly #host: SessionSwitchingHost;
	#selectionRevision = 0;
	#origin: SelectionOrigin = "unknown";
	#receiptId: string | null = null;
	#pending?: SessionSwitchRequest;
	#active?: { request: SessionSwitchRequest; controller: AbortController };
	#boundaries = new Set<(snapshot: SessionSwitchSnapshot) => void | Promise<void>>();
	#selections = new Set<(snapshot: SessionSwitchSnapshot) => void>();
	#receipts = new Set<(receipt: SessionSwitchReceipt) => void>();
	#seen = new Map<string, SessionSwitchReceipt>();
	#automationDisabled = false;
	constructor(host: SessionSwitchingHost) {
		this.#host = host;
	}
	snapshot(): SessionSwitchSnapshot {
		return {
			...this.#host.snapshot(),
			selectionRevision: this.#selectionRevision,
			origin: this.#origin,
			receiptId: this.#receiptId,
		};
	}
	resolveExact(provider: string, model: string, effort: string | null): SessionSwitchTarget | undefined {
		return this.#host.resolveExact(provider, model, effort);
	}
	persistState(key: string, data: unknown): void {
		if (!this.#host.persistState) throw new Error("Durable policy state unavailable");
		this.#host.persistState(key, data);
	}
	readState(key: string): unknown {
		return this.#host.readState?.(key);
	}
	onBoundary(handler: (snapshot: SessionSwitchSnapshot) => void | Promise<void>): () => void {
		this.#boundaries.add(handler);
		return () => this.#boundaries.delete(handler);
	}
	onSelection(handler: (snapshot: SessionSwitchSnapshot) => void): () => void {
		this.#selections.add(handler);
		return () => this.#selections.delete(handler);
	}
	onReceipt(handler: (receipt: SessionSwitchReceipt) => void): () => void {
		this.#receipts.add(handler);
		return () => this.#receipts.delete(handler);
	}
	/** Synchronous owner intent invalidates work even when selecting the same tuple. */
	selectionIntent(origin: SelectionOrigin): number {
		this.#selectionRevision++;
		this.#origin = origin;
		this.#receiptId = null;
		const pending = this.#pending;
		this.#pending = undefined;
		this.#active?.controller.abort(new Error("Selection superseded"));
		const snapshot = this.snapshot();
		try {
			this.#host.journal({ type: "selection_intent", snapshot });
		} catch {
			this.#automationDisabled = true;
		}
		if (pending) {
			try {
				this.#record(pending, "cancelled", "selection_superseded");
			} catch {
				this.#automationDisabled = true;
			}
		}
		for (const listener of this.#selections) {
			try {
				listener(snapshot);
			} catch {
				/* Observers cannot undo owner intent. */
			}
		}
		return this.#selectionRevision;
	}
	/** Stop automation after local evidence fails without interrupting ordinary inference. */
	evidenceUnavailable(): void {
		this.#automationDisabled = true;
		this.#pending = undefined;
		this.#active?.controller.abort(new Error("Local switching evidence unavailable"));
	}
	isCurrent(revision: number): boolean {
		return this.#selectionRevision === revision;
	}
	#record(
		request: SessionSwitchRequest,
		status: SessionSwitchReceipt["status"],
		reason: string | null = null,
	): SessionSwitchReceipt {
		const receiptId = crypto.randomUUID();
		if (status === "applied") this.#receiptId = receiptId;
		let receipt: SessionSwitchReceipt = {
			version: 1,
			id: request.id,
			receiptId,
			status,
			reason,
			target: { ...request.target },
			snapshot: this.snapshot(),
			timestamp: Date.now(),
			durable: true,
		};
		try {
			this.#host.journal(receipt);
		} catch (error) {
			if (status !== "applied") throw error;
			this.#automationDisabled = true;
			this.#receiptId = null;
			receipt = {
				...receipt,
				status: "failed",
				reason: "applied_receipt_persistence_failed",
				snapshot: this.snapshot(),
				durable: false,
			};
		}
		this.#seen.set(request.id, receipt);
		for (const listener of this.#receipts) {
			try {
				listener(receipt);
			} catch {
				/* Observers cannot change the outcome. */
			}
		}
		return receipt;
	}
	#matches(request: SessionSwitchRequest, context = true): boolean {
		const actual = this.snapshot();
		const expected = request.expected;
		return (
			actual.sessionId === expected.sessionId &&
			actual.sessionRevision === expected.sessionRevision &&
			actual.selectionRevision === expected.selectionRevision &&
			(!context || actual.contextRevision === expected.contextRevision)
		);
	}
	async queue(request: SessionSwitchRequest): Promise<SessionSwitchReceipt> {
		const replay = this.#seen.get(request.id);
		if (this.#automationDisabled) {
			const receipt: SessionSwitchReceipt = {
				version: 1,
				id: request.id,
				receiptId: crypto.randomUUID(),
				status: "rejected",
				reason: "local_evidence_unavailable",
				target: { ...request.target },
				snapshot: this.snapshot(),
				timestamp: Date.now(),
				durable: false,
			};
			this.#seen.set(request.id, receipt);
			for (const listener of this.#receipts) {
				try {
					listener(receipt);
				} catch {}
			}
			return receipt;
		}
		if (replay) return replay;
		const target = this.resolveExact(request.target.provider, request.target.model, request.target.effort);
		if (
			!target ||
			!this.#matches(request) ||
			request.signal?.aborted ||
			!Number.isFinite(request.maxContextFraction) ||
			request.maxContextFraction <= 0 ||
			request.maxContextFraction > 1 ||
			target.provider !== this.snapshot().provider
		) {
			return this.#record(request, "rejected", "invalid_or_stale_selection");
		}
		if (this.#active) return this.#record(request, "rejected", "boundary_busy");
		if (this.#pending) this.cancel(this.#pending.id);
		const copy: SessionSwitchRequest = {
			...request,
			target: { ...request.target },
			expected: { ...request.expected },
			compact: request.compact ? { ...request.compact } : undefined,
		};
		const receipt = this.#record(copy, "queued");
		this.#pending = copy;
		return receipt;
	}
	cancel(id: string): boolean {
		if (this.#active?.request.id === id) {
			this.#active.controller.abort(new Error("Transition cancelled"));
			return true;
		}
		if (this.#pending?.id !== id) return false;
		const pending = this.#pending;
		this.#pending = undefined;
		this.#record(pending, "cancelled", "cancelled");
		return true;
	}
	#gate(request: SessionSwitchRequest, target: SessionSwitchTarget): boolean {
		const s = this.snapshot();
		if (s.model === target.model && s.provider === target.provider) return true;
		const targetTokens = this.#host.projectTarget(target);
		return (
			Number.isFinite(s.contextTokens) &&
			s.contextTokens >= 0 &&
			Number.isFinite(targetTokens) &&
			targetTokens >= 0 &&
			Number.isFinite(s.contextWindow) &&
			s.contextWindow > 0 &&
			Number.isFinite(target.contextWindow) &&
			target.contextWindow > 0 &&
			Math.max(s.contextTokens, targetTokens) <=
				request.maxContextFraction * Math.min(s.contextWindow, target.contextWindow)
		);
	}
	/** Called by the native loop after foreground settlement and queue/maintenance preparation. */
	async boundary(signal?: AbortSignal): Promise<void> {
		for (const handler of this.#boundaries) {
			try {
				await handler(this.snapshot());
			} catch {
				try {
					if (this.#pending) this.cancel(this.#pending.id);
				} catch {
					this.evidenceUnavailable();
				}
			}
		}
		const request = this.#pending;
		if (!request) return;
		this.#pending = undefined;
		const controller = new AbortController();
		const abort = () => controller.abort(signal?.reason ?? request.signal?.reason);
		signal?.addEventListener("abort", abort, { once: true });
		request.signal?.addEventListener("abort", abort, { once: true });
		this.#active = { request, controller };
		try {
			if (signal?.aborted || request.signal?.aborted) abort();
			let target = this.resolveExact(request.target.provider, request.target.model, request.target.effort);
			if (!target || !this.#matches(request)) {
				this.#record(request, "rejected", "stale_boundary");
				return;
			}
			if (!this.#gate(request, target) && request.compact) {
				this.#record(request, "compaction_started");
				try {
					const outcome = await this.#host.compact(request.compact.instructions, controller.signal, request.id);
					this.#record(request, outcome === "noop" ? "compaction_noop" : "compaction_completed");
				} catch {
					this.#record(request, "compaction_failed", "native_compaction_failure");
					this.#record(request, "failed", "compaction_failed");
					return;
				}
				// Only this boundary's own compaction may advance the context revision.
				request.expected.contextRevision = this.snapshot().contextRevision;
			}
			target = this.resolveExact(request.target.provider, request.target.model, request.target.effort);
			if (controller.signal.aborted) {
				this.#record(request, "cancelled", "superseded_or_aborted");
				return;
			}
			if (!target || !this.#matches(request) || !this.#gate(request, target)) {
				this.#record(request, "rejected", "context_or_selection_gate");
				return;
			}
			const before = this.snapshot();
			if (
				before.model === target.model &&
				before.provider === target.provider &&
				before.configuredEffort === target.effort
			) {
				this.#record(request, "noop");
				return;
			}
			// The queued intent is durable before mutation. No await separates final admission and pair commit.
			this.#selectionRevision++;
			this.#origin = "extension";
			const revision = this.#selectionRevision;
			this.#receiptId = null;
			await this.#host.apply(target, () => this.isCurrent(revision) && !controller.signal.aborted);
			const after = this.snapshot();
			if (!this.isCurrent(revision) || controller.signal.aborted) {
				this.#record(request, "cancelled", "superseded_during_reconciliation");
				return;
			}
			if (
				after.provider !== target.provider ||
				after.model !== target.model ||
				after.configuredEffort !== target.effort ||
				after.resolvedEffort !== target.effort
			) {
				this.#record(request, "failed", "partial_application");
				return;
			}
			this.#record(request, "applied");
		} catch {
			try {
				this.#record(request, "failed", "native_application_failure");
			} catch {
				this.evidenceUnavailable();
				const receipt: SessionSwitchReceipt = {
					version: 1,
					id: request.id,
					receiptId: crypto.randomUUID(),
					status: "failed",
					reason: "local_evidence_unavailable",
					target: { ...request.target },
					snapshot: this.snapshot(),
					timestamp: Date.now(),
					durable: false,
				};
				this.#seen.set(request.id, receipt);
				for (const listener of this.#receipts) {
					try {
						listener(receipt);
					} catch {}
				}
			}
		} finally {
			this.#active = undefined;
			signal?.removeEventListener("abort", abort);
			request.signal?.removeEventListener("abort", abort);
		}
	}
}
