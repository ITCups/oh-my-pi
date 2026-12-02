import { randomUUID } from "node:crypto";
import type { FetchImpl, Model, ProviderAttempt, SimpleStreamOptions } from "../types";
import { LifecycleObserver } from "./lifecycle-observer";

export type ObservedProviderAttempt = Omit<ProviderAttempt, "phase" | "payload" | "responseId" | "status">;

/** One observer per native invocation. Transport attempts are not billing receipts. */
export class ProviderAttemptObserver {
	#last?: ObservedProviderAttempt;
	#pending = new Set<Promise<void>>();
	#connectionFailed = false;
	#lifecycle: LifecycleObserver;

	constructor(
		readonly options: SimpleStreamOptions,
		readonly model: Model,
	) {
		this.#lifecycle = new LifecycleObserver(options, model);
	}

	#emit(event: ProviderAttempt): void {
		const callback = this.options.onProviderAttempt;
		if (!callback) return;
		// Payloads are freshly parsed from the wire string. Only diagnostics still
		// share state with retry ancestry, so detach those before invoking observers.
		const snapshot: ProviderAttempt = { ...event, diagnostics: { ...event.diagnostics } };
		const pending = Promise.resolve()
			.then(() => callback(snapshot, this.model))
			.then(
				() => {},
				() => {},
			);
		this.#pending.add(pending);
		void pending.then(() => this.#pending.delete(pending));
	}

	async settled(): Promise<void> {
		await Promise.all(this.#pending);
	}

	connectionFailed(): void {
		this.#connectionFailed = true;
	}

	/** Called at actual send, after payload transformation and serialization. */
	begin(serializedPayload: string, transport: "websocket" | "sse"): ObservedProviderAttempt {
		const previous = this.#last;
		const attempt: ObservedProviderAttempt = {
			nativeAttemptId: this.options.nativeRequestAttemptId,
			providerAttemptId: randomUUID(),
			diagnostics: {
				transport,
				attempt: previous ? previous.diagnostics.attempt + 1 : 0,
				...(previous
					? {
							parentProviderAttemptId: previous.providerAttemptId,
							retryReason:
								previous.diagnostics.transport === "websocket" && transport === "sse"
									? ("websocket_fallback" as const)
									: ("retry" as const),
						}
					: {}),
				...(transport === "sse" && this.#connectionFailed ? { retryReason: "websocket_fallback" as const } : {}),
			},
		};
		this.#last = attempt;
		this.#connectionFailed = false;
		this.#lifecycle.begin(transport, attempt.providerAttemptId);
		this.#emit({
			...attempt,
			phase: "start",
			payload: this.options.onProviderAttempt ? JSON.parse(serializedPayload) : undefined,
		});
		return attempt;
	}

	rejected(attempt: ObservedProviderAttempt, status?: number): void {
		this.#lifecycle.end(false);
		this.#emit({ ...attempt, phase: "error", ...(status === undefined ? {} : { status }) });
	}

	/** Lazy ownership supports WebSocket serialization occurring on first iteration. */
	async *observe(
		events: AsyncGenerator<Record<string, unknown>>,
		owner: ObservedProviderAttempt | (() => ObservedProviderAttempt | undefined),
	): AsyncGenerator<Record<string, unknown>> {
		const attempt = () => (typeof owner === "function" ? owner() : owner);
		let responseId: string | undefined;
		let completed = false;
		try {
			for await (const event of events) {
				if (attempt()) {
					this.#lifecycle.chunk();
					if (event.type === "response.output_text.delta" && event.delta) this.#lifecycle.visible("text");
					if (
						(event.type === "response.reasoning_summary_text.delta" ||
							event.type === "response.reasoning_text.delta") &&
						event.delta
					)
						this.#lifecycle.visible("reasoning");
					const response = event.response;
					if (response && typeof response === "object" && "id" in response && typeof response.id === "string")
						responseId = response.id;
					if (
						!completed &&
						(event.type === "response.completed" ||
							event.type === "response.done" ||
							event.type === "response.incomplete")
					) {
						completed = true;
						this.#lifecycle.end(true);
						this.#emit({ ...attempt()!, phase: "complete", responseId });
					}
				}
				yield event;
			}
		} finally {
			const owned = attempt();
			if (owned && !completed) {
				this.#lifecycle.end(false);
				this.#emit({ ...owned, phase: "error", responseId });
			}
		}
	}

	/** Installed below compression, so every physical encoding retry gets an identity. */
	sse(
		serializedPayload: string,
		fetchImpl: FetchImpl,
	): {
		fetch: FetchImpl;
		observe(events: AsyncGenerator<Record<string, unknown>>): AsyncGenerator<Record<string, unknown>>;
		failed(): void;
	} {
		let accepted: ObservedProviderAttempt | undefined;
		return {
			fetch: async (input, init) => {
				const attempt = this.begin(serializedPayload, "sse");
				try {
					const response = await fetchImpl(input, init);
					this.#lifecycle.response();
					if (response.ok) accepted = attempt;
					else this.rejected(attempt, response.status);
					return response;
				} catch (error) {
					this.rejected(attempt);
					throw error;
				}
			},
			observe: events => (accepted ? this.observe(events, accepted) : events),
			failed: () => {
				if (accepted) this.rejected(accepted);
				accepted = undefined;
			},
		};
	}
}
