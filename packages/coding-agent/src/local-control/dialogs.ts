export interface HostBinding {
  machine: string;
  sessionId: string;
  generation: string;
}

export type DialogSpec =
  | {kind: "select"; title: string; options: string[]}
  | {kind: "confirm"; title: string; message: string}
  | {kind: "input"; title: string; maxLength: number}
  | {kind: "ask"; questions: Array<{id: string; question: string; options: Array<{label: string; description?: string}>; multi?: boolean}>};
export type DialogAnswer = string | boolean
  | {kind: "submit"; results: Array<{id: string; selectedOptions: string[]; customInput?: string}>}
  | {kind: "chat"};
export interface PendingDialog { id: string; binding: HostBinding; spec: DialogSpec; }
export type Resolution = {status: "accepted" | "replayed" | "rejected"; reason?: string};
export interface DialogOutcome { answer: DialogAnswer | undefined; source: "local" | "remote" | "cancelled"; }

type Entry = {
  dialog: PendingDialog;
  finish: (answer: DialogAnswer | undefined, remote: boolean) => void;
};

const RECEIPT_LIMIT = 256;

function copySpec(spec: DialogSpec): DialogSpec {
  switch (spec.kind) {
    case "select": return {kind: "select", title: spec.title, options: [...spec.options]};
    case "confirm": return {kind: "confirm", title: spec.title, message: spec.message};
    case "input": return {kind: "input", title: spec.title, maxLength: spec.maxLength};
    case "ask": return {kind: "ask", questions: spec.questions.map(question => ({
      ...question, options: question.options.map(option => ({...option})),
    }))};
    default: throw new Error("Unsupported dialog kind");
  }
}

function normalizeAnswer(spec: DialogSpec, answer: DialogAnswer, trustedLocal = false): DialogAnswer | undefined {
  switch (spec.kind) {
    case "select": return typeof answer === "string" && spec.options.includes(answer) ? answer : undefined;
    case "confirm": return typeof answer === "boolean" ? answer : undefined;
    case "input": return typeof answer === "string" && (trustedLocal || answer.length <= spec.maxLength) ? answer : undefined;
    case "ask": {
      if (typeof answer !== "object" || answer === null) return undefined;
      if (answer.kind === "chat") return {kind: "chat"};
      if (answer.kind !== "submit" || !Array.isArray(answer.results) || answer.results.length !== spec.questions.length) return undefined;
      const byId = new Map(answer.results.map(result => [result?.id, result]));
      if (byId.size !== spec.questions.length || new Set(spec.questions.map(question => question.id)).size !== spec.questions.length) return undefined;
      const results: Array<{id: string; selectedOptions: string[]; customInput?: string}> = [];
      for (const question of spec.questions) {
        const result = byId.get(question.id);
        if (!result || !Array.isArray(result.selectedOptions) ||
            (!question.multi && result.selectedOptions.length > 1) ||
            new Set(result.selectedOptions).size !== result.selectedOptions.length ||
            result.selectedOptions.some(label => typeof label !== "string" || !question.options.some(option => option.label === label)) ||
            (result.customInput !== undefined && (typeof result.customInput !== "string" || (!trustedLocal && result.customInput.length > 4096)))) return undefined;
        results.push({id: question.id, selectedOptions: [...result.selectedOptions],
          ...(result.customInput === undefined ? {} : {customInput: result.customInput})});
      }
      return {kind: "submit", results};
    }
  }
}

export class NativeDialogBroker {
  readonly binding: HostBinding;
  private readonly pending = new Map<string, Entry>();
  private readonly receipts = new Map<string, {spec: DialogSpec; answer: DialogAnswer}>();
  private readonly listeners = new Set<(pending: PendingDialog[]) => void>();
  private closed = false;

  constructor(binding: HostBinding) {
    this.binding = Object.freeze({...binding});
  }

  snapshot(): PendingDialog[] {
    return Array.from(this.pending.values(), ({dialog}) => ({
      id: dialog.id, binding: {...dialog.binding}, spec: copySpec(dialog.spec),
    }));
  }

  subscribe(listener: (pending: PendingDialog[]) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.snapshot());
      } catch {
        // Observer failures must not turn a failed view into a host-process crash.
        console.warn("native-control dialog observer failed");
      }
    }
  }

  resolve(binding: HostBinding, id: string, answer: DialogAnswer): Resolution {
    if (binding.machine !== this.binding.machine || binding.sessionId !== this.binding.sessionId ||
        binding.generation !== this.binding.generation) {
      return {status: "rejected", reason: "binding mismatch"};
    }
    const entry = this.pending.get(id);
    if (!entry) {
      const receipt = this.receipts.get(id);
      if (receipt) {
        const normalized = normalizeAnswer(receipt.spec, answer);
        if (normalized !== undefined && JSON.stringify(normalized) === JSON.stringify(receipt.answer)) return {status: "replayed"};
      }
      return {status: "rejected", reason: "stale or conflicting answer"};
    }
    const normalized = normalizeAnswer(entry.dialog.spec, answer);
    if (normalized === undefined) return {status: "rejected", reason: "invalid answer"};
    entry.finish(normalized, true);
    return {status: "accepted"};
  }

  race(spec: DialogSpec, local: (signal: AbortSignal) => Promise<DialogAnswer | undefined>, signal?: AbortSignal): Promise<DialogAnswer | undefined> {
    return this.raceWithWinner(spec, local, signal).then(outcome => outcome.answer);
  }

  raceWithWinner(spec: DialogSpec, local: (signal: AbortSignal) => Promise<DialogAnswer | undefined>, signal?: AbortSignal): Promise<DialogOutcome> {
    if (this.closed || signal?.aborted) return Promise.resolve({answer: undefined, source: "cancelled"});
    const dialog: PendingDialog = {id: crypto.randomUUID(), binding: this.binding, spec: copySpec(spec)};
    const controller = new AbortController();
    const {promise, resolve, reject} = Promise.withResolvers<DialogOutcome>();
      const cleanup = () => {
        this.pending.delete(dialog.id);
        signal?.removeEventListener("abort", cancel);
      };
      const finish = (answer: DialogAnswer | undefined, remote: boolean) => {
        if (!this.pending.has(dialog.id)) return;
        cleanup();
        if (remote && answer !== undefined) {
          this.receipts.set(dialog.id, {spec: dialog.spec, answer: structuredClone(answer)});
          if (this.receipts.size > RECEIPT_LIMIT) {
            const oldest = this.receipts.keys().next().value;
            if (oldest !== undefined) this.receipts.delete(oldest);
          }
        }
        if (remote || answer === undefined) controller.abort();
        resolve({answer, source: remote ? "remote" : answer === undefined ? "cancelled" : "local"});
        this.notify();
      };
      const fail = (error: unknown) => {
        if (!this.pending.has(dialog.id)) return;
        cleanup();
        controller.abort();
        reject(error);
        this.notify();
      };
      const cancel = () => finish(undefined, false);
      this.pending.set(dialog.id, {dialog, finish});
      signal?.addEventListener("abort", cancel, {once: true});
      this.notify();
      if (!this.pending.has(dialog.id)) return promise;
      try {
        Promise.resolve(local(controller.signal)).then(answer => {
          if (!this.pending.has(dialog.id)) return;
          if (answer === undefined) {
            finish(undefined, false);
            return;
          }
          const normalized = normalizeAnswer(dialog.spec, answer, true);
          if (normalized === undefined) fail(new Error("Invalid local dialog answer"));
          else finish(normalized, false);
        }, fail);
      } catch (error) {
        fail(error);
      }
    return promise;
  }

  cancelPending(): void {
    for (const entry of Array.from(this.pending.values())) entry.finish(undefined, false);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelPending();
    this.receipts.clear();
  }
}
