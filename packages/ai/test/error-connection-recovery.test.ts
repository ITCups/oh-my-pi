import { describe, expect, it } from "bun:test";
import * as AIError from "@oh-my-pi/pi-ai/error";
import { createProviderErrorMessage } from "../src/providers/error-message";
import type { Api, Model } from "../src/types";

const handshake = "EPROTO: The TLS handshake failed. Does the server speak TLS on this port?";

describe("connection establishment recovery", () => {
	it("normalizes the reported Bun failure as transient and recoverable", async () => {
		const result = await AIError.finalize(new Error(handshake));
		expect(AIError.is(result.id, AIError.Flag.Transient)).toBe(true);
		expect(AIError.isTransientConnectionError(result.message)).toBe(true);
	});

	it("preserves an aggregate handshake cause as a connection failure after normalization", async () => {
		const error = new AggregateError([new Error(handshake)], "All connection attempts failed");
		const result = await AIError.finalize(error);
		expect(AIError.isTransientConnectionError(result.message)).toBe(true);
	});

	it("keeps provider HTTP diagnostics distinct from local connection failures", async () => {
		const error = Object.assign(new Error("Unable to connect to database"), { status: 503 });
		const result = await AIError.finalize(error);
		expect(result.status).toBe(503);
		expect(result.message).toContain("database");
		expect(AIError.isTransientConnectionError(error)).toBe(false);
		const model = { api: "openai-responses", provider: "test", id: "test" } as Model<Api>;
		const message = createProviderErrorMessage(model, error);
		expect(message.errorStatus).toBe(503);
		expect(message.errorMessage).toContain("database");
	});

	it("retains safe connection cause detail through normalization", async () => {
		for (const cause of [
			new Error(handshake),
			Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1234"), { code: "ECONNREFUSED" }),
			new Error("getaddrinfo ENOTFOUND api.example.com"),
		]) {
			const result = await AIError.finalize(new Error("fetch failed", { cause }));
			expect(AIError.is(result.id, AIError.Flag.Transient)).toBe(true);
			expect(AIError.isTransientConnectionError(result.message)).toBe(true);
		}
	});

	it("makes nested certificate failures terminal even beneath retryable wrappers", async () => {
		for (const cause of [
			Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" }),
			Object.assign(new Error("hostname mismatch"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }),
			new Error("self-signed certificate"),
		]) {
			for (const wrapper of [handshake, "fetch failed", "Unable to connect"]) {
				const error = new Error(wrapper, { cause });
				const result = await AIError.finalize(error);
				expect(AIError.is(AIError.classify(error), AIError.Flag.Transient)).toBe(false);
				expect(AIError.is(result.id, AIError.Flag.Transient)).toBe(false);
				expect(AIError.isProviderRetryableError(error)).toBe(false);
				expect(AIError.isTransientConnectionError(result.message)).toBe(false);
				expect(AIError.is(AIError.classify(result.message), AIError.Flag.Transient)).toBe(false);
				expect(result.message).toContain("certificate");
			}
		}
	});

	it("keeps certificate diagnostics at the provider message boundary", () => {
		const model = { api: "openai-responses", provider: "test", id: "test" } as Model<Api>;
		const error = new Error("fetch failed", { cause: new Error("certificate has expired") });
		const result = createProviderErrorMessage(model, error);
		expect(result.errorMessage).toContain("certificate");
		expect(AIError.isTransientConnectionError(result.errorMessage)).toBe(false);
		expect(AIError.is(AIError.classifyMessage(result), AIError.Flag.Transient)).toBe(false);
	});

	it("excludes ambiguous TLS, timeouts, and midstream disconnects", () => {
		for (const text of [
			"EPROTO protocol error",
			"TLS bad record mac",
			"fetch failed",
			"timeout",
			"socket hang up",
			"ECONNRESET",
			"stream closed before completion",
		]) {
			expect(AIError.isTransientConnectionError(text)).toBe(false);
		}
		expect(AIError.isTransientConnectionError("connect ECONNRESET 127.0.0.1:443")).toBe(true);
	});
});
