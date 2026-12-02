import type { ProviderRequestEvidence } from "../../types";

/** Internal-only marker: provider JSON cannot forge transport ownership. */
export const kCodexRequestEvidence = Symbol("codexRequestEvidence");

export type CodexEvidenceEvent = Record<string, unknown> & {
	[kCodexRequestEvidence]?: ProviderRequestEvidence;
};

interface SerializedCodexRequest {
	payload: string;
	model?: string;
	reasoningEffort?: string;
	responseCreate: boolean;
}

/**
 * Observe JSON's actual primitive values after toJSON/getters, without parsing or
 * copying the transcript. Only the serialized string and bounded scalars escape.
 */
export function serializeCodexRequest(request: unknown): SerializedCodexRequest {
	let root: object | undefined;
	let reasoning: object | undefined;
	let model: string | undefined;
	let reasoningEffort: string | undefined;
	let sawEffort = false;
	let responseCreate = false;
	let first = true;
	const payload = JSON.stringify(request, function (this: object, key: string, value: unknown): unknown {
		if (first) {
			first = false;
			if (value && typeof value === "object" && !Array.isArray(value)) root = value;
		} else if (this === root) {
			// The previous root property's traversal is complete. Object identity
			// alone is insufficient: a later getter can mutate/reuse that object.
			reasoning = undefined;
			if (key === "model" && typeof value === "string" && value.length > 0 && value.length <= 1024) model = value;
			if (key === "type") responseCreate = value === "response.create";
			if (key === "reasoning" && value && typeof value === "object" && !Array.isArray(value)) reasoning = value;
		} else if (this === reasoning && key === "effort" && !sawEffort) {
			sawEffort = true;
			if (typeof value === "string" && value.length > 0 && value.length <= 128) reasoningEffort = value;
		}
		return value;
	});
	if (payload === undefined) throw new TypeError("Codex request did not serialize to JSON");
	return { payload, model, reasoningEffort, responseCreate };
}

/** One physical send owns this binder; never store it in shared session state. */
export class CodexRequestEvidenceBinding {
	#attempt: Omit<ProviderRequestEvidence, "responseId"> | undefined;
	#responseId: string | undefined;
	#valid = true;

	constructor(request: SerializedCodexRequest, transport: "http" | "websocket", provider: string) {
		// Generate even for unknown payloads: identity describes a physical send,
		// while whether we can expose it depends on the wire model/frame shape.
		const attemptId = crypto.randomUUID();
		if (
			request.model &&
			provider.length > 0 &&
			provider.length <= 1024 &&
			(transport === "http" || request.responseCreate)
		) {
			this.#attempt = {
				schemaVersion: 1,
				source: "final_transport_request",
				attemptId,
				transport,
				provider,
				model: request.model,
				...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
			};
		}
	}

	observe(event: CodexEvidenceEvent): void {
		if (!this.#attempt || !this.#valid) return;
		const response = event.response;
		const nestedId = response && typeof response === "object" && "id" in response ? response.id : undefined;
		if (!this.#acceptId(nestedId) || !this.#acceptId(event.response_id)) return;
		if (
			(event.type === "response.completed" ||
				event.type === "response.done" ||
				event.type === "response.incomplete") &&
			typeof nestedId === "string" &&
			nestedId === this.#responseId
		) {
			event[kCodexRequestEvidence] = { ...this.#attempt, responseId: nestedId };
		}
	}

	#acceptId(id: unknown): boolean {
		if (id === undefined) return true;
		if (
			typeof id !== "string" ||
			id.length === 0 ||
			id.length > 1024 ||
			(this.#responseId !== undefined && id !== this.#responseId)
		) {
			this.#valid = false;
			return false;
		}
		this.#responseId = id;
		return true;
	}
}

export async function* bindCodexRequestEvidence(
	source: AsyncGenerator<Record<string, unknown>>,
	binding: CodexRequestEvidenceBinding | undefined,
): AsyncGenerator<Record<string, unknown>> {
	for await (const event of source) {
		binding?.observe(event);
		yield event;
	}
}
