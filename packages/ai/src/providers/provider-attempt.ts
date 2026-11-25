import { randomUUID } from "node:crypto";
import type { Model, ProviderAttempt, SimpleStreamOptions } from "../types";

type Attempt = Omit<ProviderAttempt, "phase" | "payload" | "responseId" | "status">;

/** One observer per native invocation. Never interpret a transport attempt as a billing receipt. */
export class ProviderAttemptObserver {
  #last?: Attempt;
  #pending = new Set<Promise<void>>();
  #connectionFailed = false;
  #callback: NonNullable<SimpleStreamOptions["onProviderAttempt"]>;
  constructor(private options: SimpleStreamOptions, private model: Model) {
    this.#callback = options.onProviderAttempt!;
  }
  #emit(event: ProviderAttempt): void {
    // Snapshot before a deferred observer runs: it cannot mutate the request sent on the wire.
    let snapshot: ProviderAttempt;
    try { snapshot = structuredClone(event); } catch { return; }
    try {
      const pending = Promise.resolve().then(() => this.#callback(snapshot, this.model)).then(() => {}, () => {});
      this.#pending.add(pending);
      void pending.then(() => this.#pending.delete(pending));
    } catch {}
  }
  async settled(): Promise<void> { await Promise.all(this.#pending); }
  connectionFailed(): void { this.#connectionFailed = true; }
  begin(payload: unknown, transport: "websocket" | "sse"): Attempt {
    const previous = this.#last;
    const attempt: Attempt = {
      nativeAttemptId: this.options.nativeRequestAttemptId,
      providerAttemptId: randomUUID(),
      diagnostics: {
        transport, attempt: previous ? previous.diagnostics.attempt + 1 : 0,
        ...(previous ? {
          parentProviderAttemptId: previous.providerAttemptId,
          retryReason: previous.diagnostics.transport === "websocket" && transport === "sse"
            ? "websocket_fallback" as const : "retry" as const,
        } : {}),
        ...(transport === "sse" && this.#connectionFailed ? {retryReason: "websocket_fallback" as const} : {}),
      },
    };
    this.#last = attempt;
    this.#connectionFailed = false;
    this.#emit({ ...attempt, phase: "start", payload });
    return attempt;
  }
  rejected(attempt: Attempt, status?: number): void {
    this.#emit({ ...attempt, phase: "error", ...(status === undefined ? {} : {status}) });
  }
  async *observe(events: AsyncGenerator<Record<string, unknown>>, attempt: Attempt): AsyncGenerator<Record<string, unknown>> {
    let responseId: string | undefined;
    let completed = false;
    try {
      for await (const event of events) {
        const response = event.response;
        if (response && typeof response === "object" && "id" in response && typeof response.id === "string") {
          responseId = response.id;
        }
        if (!completed && (event.type === "response.completed" || event.type === "response.done" || event.type === "response.incomplete")) {
          completed = true;
          this.#emit({ ...attempt, phase: "complete", responseId });
        }
        yield event;
      }
    } finally {
      if (!completed) this.#emit({ ...attempt, phase: "error", responseId });
    }
  }
  async *websocket(payload: unknown, events: AsyncGenerator<Record<string, unknown>>): AsyncGenerator<Record<string, unknown>> {
    const attempt = this.begin(payload, "websocket");
    yield* this.observe(events, attempt);
  }
  /** Wrap the actual fetch used by fetchWithRetry, not merely the outer payload callback. */
  sse(payload: unknown, fetchImpl: typeof fetch): {
    fetch: typeof fetch;
    observe: (events: AsyncGenerator<Record<string, unknown>>) => AsyncGenerator<Record<string, unknown>>;
    failed: () => void;
    prepare: () => void;
  } {
    let accepted: Attempt | undefined;
    let prepared: Attempt | undefined;
    const wrapped = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const attempt = prepared ?? this.begin(payload, "sse");
      prepared = undefined;
      try {
        const response = await fetchImpl(input, init);
        if (response.ok) accepted = attempt;
        else this.rejected(attempt, response.status);
        return response;
      } catch (error) {
        this.rejected(attempt);
        throw error;
      }
    };
    return {
      fetch: Object.assign(wrapped, fetchImpl.preconnect ? {preconnect: fetchImpl.preconnect} : {}) as typeof fetch,
      observe: events => accepted ? this.observe(events, accepted) : events,
      failed: () => { if (accepted) { this.rejected(accepted); accepted = undefined; } },
      prepare: () => { prepared = this.begin(payload, "sse"); },
    };
  }
}
