import { randomUUID } from "node:crypto";
import type { FetchImpl, Model, ProviderLifecycle, SimpleStreamOptions } from "../types";

/** A bounded observer of transport metadata. It never receives request or response bodies. */
export class LifecycleObserver {
	#id?: string;
	#previous?: string;
	#sawText = false;
	#sawReasoning = false;
	#transport: "sse" | "websocket" = "sse";
	#attempt = 0;
	#pending = 0;
	#dropped = 0;
	#terminal?: ProviderLifecycle;
	#healthSent = false;
	#chunks = 0;
	#last = 0;
	#lastReport = 0;
	#maxGap = 0;

	constructor(
		readonly options: SimpleStreamOptions | undefined,
		readonly model: Model,
	) {}

	#emit(
		phase: ProviderLifecycle["phase"],
		metrics?: ProviderLifecycle["lifecycleMetrics"],
		signal?: ProviderLifecycle["lifecycleSignal"],
	): void {
		const callback = this.options?.onProviderLifecycle;
		const id =
			this.#id ??
			(signal === "backoff_start" || signal === "backoff_end" || signal === "retry" ? this.#previous : undefined);
		if (!callback || !id) return;
		const terminal = phase === "complete" || phase === "error";
		if (!terminal && this.#pending >= 31) {
			this.#dropped++;
			return;
		}
		const event: ProviderLifecycle = {
			phase,
			providerAttemptId: id,
			nativeAttemptId: this.options?.nativeRequestAttemptId,
			occurredAt: Date.now() / 1000,
			monotonicMs: performance.now(),
			...(signal ? { lifecycleSignal: signal } : {}),
			...(phase === "error" && this.options?.signal?.aborted ? { cancelled: true } : {}),
			diagnostics: { transport: this.#transport, attempt: this.#attempt },
			...(metrics || this.#dropped
				? { lifecycleMetrics: { ...metrics, ...(this.#dropped ? { dropped_count: this.#dropped } : {}) } }
				: {}),
		};
		if (this.#pending >= 32) {
			if (this.#terminal)
				event.lifecycleMetrics = {
					...event.lifecycleMetrics,
					dropped_count:
						(event.lifecycleMetrics?.dropped_count ?? 0) +
						(this.#terminal.lifecycleMetrics?.dropped_count ?? 0) +
						1,
				};
			this.#terminal = event;
			this.#dropped = 0;
			return;
		}
		this.#dropped = 0;
		this.#send(event);
	}

	#send(event: ProviderLifecycle): void {
		const callback = this.options?.onProviderLifecycle;
		if (!callback) return;
		this.#pending++;
		void Promise.resolve()
			.then(() => callback(event, this.model))
			.catch(() => {
				this.#dropped++;
			})
			.finally(() => {
				this.#pending--;
				if (this.#terminal && this.#pending < 32) {
					const terminal = this.#terminal;
					this.#terminal = undefined;
					if (this.#dropped) {
						terminal.lifecycleMetrics = {
							...terminal.lifecycleMetrics,
							dropped_count: (terminal.lifecycleMetrics?.dropped_count ?? 0) + this.#dropped,
						};
						this.#dropped = 0;
					}
					this.#send(terminal);
				} else if (this.#pending === 0 && this.#dropped && !this.#healthSent) {
					this.#healthSent = true;
					const lost = this.#dropped;
					this.#dropped = 0;
					this.#send({
						...event,
						phase: "progress",
						lifecycleSignal: undefined,
						occurredAt: Date.now() / 1000,
						monotonicMs: performance.now(),
						lifecycleMetrics: { dropped_count: lost },
					});
				}
			});
	}

	begin(transport: "sse" | "websocket", id?: string): void {
		if (!this.options?.onProviderLifecycle) return;
		if (this.#id) this.end(false);
		this.#id = id ?? randomUUID();
		this.#previous = this.#id;
		this.#healthSent = false;
		this.#sawText = false;
		this.#sawReasoning = false;
		this.#transport = transport;
		this.#attempt++;
		this.#chunks = 0;
		this.#last = performance.now();
		this.#lastReport = this.#last;
		this.#maxGap = 0;
		this.#emit("start", undefined, "dispatch");
		if (this.#attempt > 1) this.#emit("progress", undefined, "retry");
	}

	response(): void {
		this.#emit("progress", undefined, "response_headers");
	}

	visible(kind: "text" | "reasoning"): void {
		if (!this.options?.onProviderLifecycle) return;
		if (kind === "text" ? this.#sawText : this.#sawReasoning) return;
		if (kind === "text") this.#sawText = true;
		else this.#sawReasoning = true;
		this.#emit("progress", undefined, kind === "text" ? "first_text" : "first_reasoning");
	}

	backoff(signal: "retry" | "backoff_start" | "backoff_end"): void {
		this.#emit("progress", undefined, signal);
	}

	chunk(): void {
		if (!this.#id) return;
		const now = performance.now();
		const gap = this.#chunks === 0 ? undefined : Math.max(0, now - this.#last);
		this.#last = now;
		this.#chunks++;
		if (gap !== undefined) this.#maxGap = Math.max(this.#maxGap, gap);
		if (this.#chunks === 1 || now - this.#lastReport >= 10_000 || (gap !== undefined && gap >= 30_000)) {
			this.#lastReport = now;
			this.#emit(
				"progress",
				{ chunk_count: this.#chunks, ...(gap === undefined ? {} : { gap_ms: gap, max_gap_ms: this.#maxGap }) },
				this.#chunks === 1 ? "first_response" : "stream_progress",
			);
		}
	}

	end(ok: boolean): void {
		if (!this.#id) return;
		// Flush the aggregate before the terminal request event so shorter configured
		// stream-gap thresholds can still be evaluated without archiving every chunk.
		if (this.#chunks > 1)
			this.#emit(
				"progress",
				{ chunk_count: this.#chunks, gap_ms: this.#maxGap, max_gap_ms: this.#maxGap },
				"stream_progress",
			);
		this.#emit(
			ok ? "complete" : "error",
			this.#chunks
				? { chunk_count: this.#chunks, ...(this.#chunks > 1 ? { max_gap_ms: this.#maxGap } : {}) }
				: undefined,
		);
		this.#id = undefined;
	}

	/** Observe every actual HTTP retry, without looking at the request or response body. */
	fetch(inner: FetchImpl): FetchImpl {
		if (!this.options?.onProviderLifecycle) return inner;
		const wrapped: FetchImpl = async (input, init) => {
			this.begin("sse");
			try {
				const response = await inner(input, init);
				this.response();
				if (!response.ok) this.end(false);
				return response;
			} catch (error) {
				this.end(false);
				throw error;
			}
		};
		return wrapped;
	}
}
