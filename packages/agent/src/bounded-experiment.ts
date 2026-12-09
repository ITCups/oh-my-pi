import { type AssistantMessage, streamSimple } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { readSseJson } from "@oh-my-pi/pi-utils";
import { Agent } from "./agent";

/** Restricted native Agent profile, not a general coding session or extension hook.
 * No tools, credential discovery, config discovery, fallback models or replay.
 * The transport gate reserves before fetch, including any hidden provider retries.
 */
export interface BoundedExperimentRequest {
	endpoint: string;
	model: string;
	prompt: string;
	maxInputBytes: number;
	maxOutputBytes: number;
	maxOutputTokens: number;
	timeoutMs: number;
}

export interface BoundedExperimentResult {
	provider: "local-openai";
	model: string;
	output: string;
	requests: number;
	usage: { input: number; output: number; cached_input: number | null; total: number } | null;
	stopReason: string;
}

export const BOUNDED_EXPERIMENT_VERSION = "omp-native-text-v1";

export async function runBoundedExperiment(input: BoundedExperimentRequest): Promise<BoundedExperimentResult> {
	const endpoint = new URL(input.endpoint);
	if (
		endpoint.protocol !== "http:" ||
		!["127.0.0.1", "[::1]"].includes(endpoint.hostname) ||
		endpoint.username ||
		endpoint.password ||
		endpoint.search ||
		endpoint.hash
	) {
		throw new Error("Only explicit credential-free loopback HTTP providers are supported");
	}
	for (const [value, maximum] of [
		[input.maxInputBytes, 65536],
		[input.maxOutputBytes, 65536],
		[input.maxOutputTokens, 16384],
		[input.timeoutMs, 60000],
	]) {
		if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error("Invalid experiment limit");
	}
	if (!input.model || input.model.length > 200 || /[\x00-\x1f*?]/.test(input.model))
		throw new Error("Exact model required");
	if (Buffer.byteLength(input.prompt) > input.maxInputBytes) throw new Error("Input byte limit exceeded");
	const deadline = AbortSignal.timeout(input.timeoutMs);
	const requestUrl = `${input.endpoint.replace(/\/$/, "")}/chat/completions`;
	let requests = 0;
	let reported: BoundedExperimentResult["usage"] = null;
	const model = buildModel({
		id: input.model,
		name: input.model,
		api: "openai-completions",
		provider: "local-openai",
		baseUrl: input.endpoint,
		reasoning: false,
		input: ["text"],
		contextWindow: 65536,
		maxTokens: input.maxOutputTokens,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	});
	const agent = new Agent({
		initialState: { model, tools: [], systemPrompt: [], messages: [] },
		deadline: Date.now() + input.timeoutMs,
		getApiKey: () => "local-no-credential",
		streamFn: (selected, context, options) => {
			if (selected.provider !== model.provider || selected.id !== model.id)
				throw new Error("Model switching refused");
			return streamSimple(model, context, {
				...options,
				apiKey: "local-no-credential",
				maxTokens: input.maxOutputTokens,
				maxHttpAttempts: 1,
				signal: AbortSignal.any([deadline, ...(options?.signal ? [options.signal] : [])]),
				fetch: async (resource, init) => {
					const request =
						resource instanceof Request ? new Request(resource, init) : new Request(String(resource), init);
					if (request.url !== requestUrl || request.method !== "POST") throw new Error("Transport target refused");
					deadline.throwIfAborted();
					if (requests >= 1) throw new Error("Experiment request budget exhausted; automatic retries refused");
					const body = await request.text();
					if (Buffer.byteLength(body) > input.maxInputBytes + 16384) throw new Error("Wire input limit exceeded");
					const payload = JSON.parse(body);
					if (payload.model !== input.model || payload.tools?.length)
						throw new Error("Model or tools changed at dispatch");
					delete payload.max_completion_tokens;
					payload.max_tokens = input.maxOutputTokens;
					payload.stream_options = { include_usage: true };
					requests += 1; // irrevocable reservation before actual HTTP dispatch
					const response = await fetch(requestUrl, {
						method: "POST",
						headers: request.headers,
						body: JSON.stringify(payload),
						redirect: "error",
						signal: AbortSignal.any([deadline, request.signal]),
					});
					const reader = response.body?.getReader();
					const chunks: Uint8Array[] = [];
					let bytes = 0;
					try {
						while (reader) {
							const next = await reader.read();
							if (next.done) break;
							bytes += next.value.byteLength;
							if (bytes > input.maxOutputBytes * 6 + 16384) throw new Error("Wire response limit exceeded");
							chunks.push(next.value);
						}
					} catch (error) {
						await reader?.cancel();
						throw error;
					} finally {
						reader?.releaseLock();
					}
					const raw = Buffer.concat(chunks, bytes);
					for await (const event of readSseJson<Record<string, unknown>>(new Response(raw).body!, deadline)) {
						const usage = event.usage as
							| {
									prompt_tokens?: number;
									completion_tokens?: number;
									total_tokens?: number;
									prompt_tokens_details?: { cached_tokens?: number };
							  }
							| undefined;
						if (
							usage &&
							[usage.prompt_tokens, usage.completion_tokens, usage.total_tokens].every(
								value => Number.isSafeInteger(value) && value! >= 0,
							) &&
							usage.prompt_tokens! + usage.completion_tokens! === usage.total_tokens
						) {
							const cached = usage.prompt_tokens_details?.cached_tokens;
							reported = {
								input: usage.prompt_tokens!,
								output: usage.completion_tokens!,
								total: usage.total_tokens!,
								cached_input:
									Number.isSafeInteger(cached) && cached! >= 0 && cached! <= usage.prompt_tokens!
										? cached!
										: null,
							};
						}
					}
					return new Response(raw, {
						status: response.status,
						statusText: response.statusText,
						headers: response.headers,
					});
				},
			});
		},
	});
	const abort = () => agent.abort();
	deadline.addEventListener("abort", abort, { once: true });
	try {
		await agent.prompt(input.prompt);
		const last = agent.state.messages.findLast(
			(message): message is AssistantMessage => message.role === "assistant",
		);
		if (!last || last.stopReason === "error" || last.stopReason === "aborted")
			throw new Error("Native provider request failed or interrupted");
		const output = last.content
			.filter(part => part.type === "text")
			.map(part => part.text)
			.join("");
		if (Buffer.byteLength(output) > input.maxOutputBytes) throw new Error("Artifact output limit exceeded");
		return {
			provider: "local-openai",
			model: input.model,
			output,
			requests,
			usage: reported,
			stopReason: last.stopReason,
		};
	} finally {
		deadline.removeEventListener("abort", abort);
		agent.abort();
	}
}
