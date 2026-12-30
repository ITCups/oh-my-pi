import { calculateCost, getEffectiveTokenCost } from "@oh-my-pi/pi-catalog/models";
import type { Api, Model } from "@oh-my-pi/pi-catalog/types";
import { generateImage } from "../../images";
import { validateImageInput } from "../../images/shared";
import * as imagesServer from "../../providers/images-server";
import { type AuthGatewayRouteOptions, buildGatewayApiKeyResolver, recordGatewayUsage } from "../dispatch";
import { codedErrorResponse, gatewayResponseHeaders, json, mirrorRequestAbort, resolveClientIdentity } from "../http";
import { abortedResponse, gatewayFailureResponse, logGatewayRequest, resolveRouteCredential } from "./gateway-request";

function isGatewayImageApi(api: string): boolean {
	return api === "openai-images" || api === "openrouter-images" || api === "google-generative-ai";
}

function isHostedImageApi(api: string): boolean {
	return api === "openai-responses" || api === "openai-codex-responses";
}

function resolveHostedImageCarrier(bootOpts: AuthGatewayRouteOptions, selectedModel: Model<Api>): Model<Api> | undefined {
	if (selectedModel.hostedImage) return selectedModel;
	let carrier: Model<Api> | undefined;
	let carrierInput = Infinity;
	for (const candidate of bootOpts.listModels?.() ?? []) {
		if (candidate.provider !== selectedModel.provider || !candidate.hostedImage) continue;
		const input = getEffectiveTokenCost(candidate.cost).input;
		if (!carrier || input < carrierInput) {
			carrier = candidate;
			carrierInput = input;
		}
	}
	return carrier;
}

async function handleImages(
	bootOpts: AuthGatewayRouteOptions,
	req: Request,
	peer: string,
	kind: imagesServer.ImageRequestKind,
): Promise<Response> {
	const startedAt = performance.now();
	const requestId = crypto.randomUUID();
	const controller = mirrorRequestAbort(req);
	if (controller.signal.aborted) return abortedResponse();

	let body: unknown | FormData;
	try {
		body =
			kind === "edits" && req.headers.get("content-type")?.includes("multipart/form-data")
				? await req.formData()
				: await req.json();
	} catch (error) {
		if (controller.signal.aborted) return abortedResponse();
		return codedErrorResponse(400, "invalid_request_error", `Invalid request body: ${String(error)}`);
	}
	if (controller.signal.aborted) return abortedResponse();

	let parsed: imagesServer.ImagesParsedRequest;
	try {
		parsed = await imagesServer.parseRequest(body, kind);
		for (const image of parsed.request.inputImages ?? []) validateImageInput(image);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return codedErrorResponse(400, "invalid_request_error", message);
	}

	const model = bootOpts.resolveModel(parsed.modelId);
	if (!model) {
		return codedErrorResponse(404, "invalid_request_error", `Unknown model: ${parsed.modelId}`);
	}
	let carrier: Model<Api> | undefined;
	if (isHostedImageApi(model.api)) {
		carrier = resolveHostedImageCarrier(bootOpts, model);
		if (!carrier) {
			return codedErrorResponse(
				400,
				"invalid_request_error",
				`Model ${parsed.modelId} requires a hosted image carrier, which the auth gateway cannot resolve`,
			);
		}
	} else if (!isGatewayImageApi(model.api)) {
		return codedErrorResponse(
			400,
			"invalid_request_error",
			`Model ${parsed.modelId} does not support image generation`,
		);
	}

	const client = resolveClientIdentity(req.headers);
	const credential = await resolveRouteCredential(bootOpts, model, "images", controller.signal, peer);
	if (credential instanceof Response) return credential;
	const { sessionId, apiKey } = credential;
	logGatewayRequest(bootOpts, {
		requestId,
		format: "images",
		modelId: parsed.modelId,
		model,
		stream: false,
		peer,
		apiKey,
	});

	try {
		const result = await generateImage(model, parsed.request, {
			apiKey: buildGatewayApiKeyResolver(bootOpts, model, sessionId, apiKey, controller.signal, "images", peer),
			...(carrier ? { carrier } : {}),
			fetch: bootOpts.fetch,
			signal: controller.signal,
		});
		if (result.usage.cost.total === 0) calculateCost(model, result.usage);
		recordGatewayUsage(bootOpts.storage, model, client, result.usage);
		return json(
			200,
			imagesServer.encodeResponse(result, parsed.modelId),
			gatewayResponseHeaders(model, { requestId, costUsd: result.usage.cost.total, startedAt }),
		);
	} catch (error) {
		return gatewayFailureResponse(error, controller.signal, "image generation", "images", peer);
	}
}

export function handleImageGenerations(
	bootOpts: AuthGatewayRouteOptions,
	req: Request,
	peer: string,
): Promise<Response> {
	return handleImages(bootOpts, req, peer, "generations");
}

export function handleImageEdits(bootOpts: AuthGatewayRouteOptions, req: Request, peer: string): Promise<Response> {
	return handleImages(bootOpts, req, peer, "edits");
}
