import { describe, expect, test } from "bun:test";
import type { FetchImpl } from "@oh-my-pi/pi-ai";
import { Effort } from "@oh-my-pi/pi-catalog/effort";
import { discoverLlamaCppModels, type DiscoveryContext } from "../src/config/model-discovery";

function jsonFetch(routes: Record<string, unknown>): FetchImpl {
	return (async (input: string | URL | Request) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		if (url in routes) {
			return new Response(JSON.stringify(routes[url]), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		}
		return new Response("Not Found", { status: 404 });
	}) as FetchImpl;
}

function makeCtx(routes: Record<string, unknown>): DiscoveryContext {
	return {
		fetch: jsonFetch(routes),
		getBearerApiKeyResolver: async () => async () => "test-key",
	};
}

describe("llama.cpp gateway multi-kind discovery", () => {
	test("routes chat+vision, embeddings, and images accurately and drops api_modes=[] rows", async () => {
		const BASE = "https://gateway.example:31200/v1";
		const models = await discoverLlamaCppModels(
			{
				provider: "llama-cpp",
				api: "openai-completions",
				baseUrl: BASE,
				discovery: { type: "llama.cpp", timeoutMs: 5000 },
			},
			makeCtx({
				[`${BASE}/models`]: {
					object: "list",
					data: [
						{
							id: "gemma-4-31b-heretic",
							context_length: 131072,
							architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
							gateway: {
								context_length: 131072,
								capabilities: { api_modes: ["chat_completions"], supports_tools: true },
								supports_images: true,
								supports_tools: true,
								supports_reasoning: true,
							},
						},
						{
							id: "qwen3.8-27b",
							context_length: 190464,
							architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
							gateway: {
								context_length: 190464,
								capabilities: { api_modes: ["chat_completions"], supports_tools: true },
								supports_images: true,
								supports_tools: true,
								supports_reasoning: true,
							},
						},
						{
							id: "qwen4-35b-a3b-speed",
							context_length: 131072,
							architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
							supported_reasoning_levels: ["low", "high", "xhigh"],
							gateway: {
								context_length: 131072,
								capabilities: { api_modes: ["chat_completions"], supports_tools: true },
								supports_images: true,
								supports_tools: true,
								supports_reasoning: true,
								reasoning_effort_choices: ["low", "high", "xhigh"],
							},
						},
						{
							id: "Qwen3-Embedding-4B",
							context_length: 8192,
							architecture: { input_modalities: ["text"], output_modalities: ["embeddings"] },
							gateway: {
								context_length: 8192,
								capabilities: { api_modes: ["embeddings"], supports_tools: false },
							},
						},
						{
							id: "comfy-z-image",
							metadata: { display_name: "ComfyUI Z-Image Turbo (BF16)" },
							architecture: { input_modalities: ["text", "image"], output_modalities: ["image"] },
							gateway: {
								context_length: null,
								capabilities: { api_modes: ["images"], supports_tools: false },
								supports_images: true,
								supports_tools: false,
							},
						},
						{
							id: "triposg",
							gateway: {
								context_length: null,
								capabilities: { api_modes: [], supports_tools: false },
							},
						},
						{
							id: "cv-projector-alignment",
							gateway: {
								context_length: null,
								capabilities: { api_modes: [], supports_tools: false },
							},
						},
					],
				},
			}),
		);

		const byId = new Map(models.map(m => [m.id, m]));
		expect([...byId.keys()].sort()).toEqual([
			"Qwen3-Embedding-4B",
			"comfy-z-image",
			"gemma-4-31b-heretic",
			"qwen3.8-27b",
			"qwen4-35b-a3b-speed",
		]);

		const gemma = byId.get("gemma-4-31b-heretic")!;
		expect(gemma.api).toBe("openai-completions");
		expect(gemma.contextWindow).toBe(131072);
		expect(gemma.input).toEqual(["text", "image"]);
		expect(gemma.supportsTools).toBe(true);
		expect(gemma.reasoning).toBe(true);

		const qwen38 = byId.get("qwen3.8-27b")!;
		expect(qwen38.contextWindow).toBe(190464);
		expect(qwen38.input).toEqual(["text", "image"]);
		expect(qwen38.thinking?.efforts).toEqual([Effort.Low, Effort.Medium, Effort.XHigh]);
		expect(qwen38.thinking?.requiresEffort).toBe(true);

		const qwen4 = byId.get("qwen4-35b-a3b-speed")!;
		expect(qwen4.contextWindow).toBe(131072);
		expect(qwen4.input).toEqual(["text", "image"]);
		expect(qwen4.thinking?.efforts).toEqual([Effort.Low, Effort.High, Effort.XHigh]);
		expect(qwen4.thinking?.requiresEffort).toBe(true);

		const embed = byId.get("Qwen3-Embedding-4B")!;
		expect(embed.api).toBe("openai-embeddings");
		expect(embed.kind).toBe("embedding");
		expect(embed.baseUrl).toBe(BASE);
		expect(embed.contextWindow).toBe(8192);
		expect(embed.maxTokens).toBeNull();
		expect(embed.supportsTools).toBe(false);

		const img = byId.get("comfy-z-image")!;
		expect(img.api).toBe("openai-images");
		expect(img.kind).toBe("image");
		expect(img.name).toBe("ComfyUI Z-Image Turbo (BF16)");
		expect(img.baseUrl).toBe(BASE);
		expect(img.contextWindow).toBeNull();
		expect(img.maxTokens).toBeNull();
		expect(img.supportsTools).toBe(false);
	});
});
