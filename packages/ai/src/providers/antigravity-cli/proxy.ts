import * as http from "node:http";
import * as https from "node:https";
import { Readable } from "node:stream";
import { connectProxiedSocket } from "../../utils/proxy";
import type { FetchImpl } from "../../types";

const CHECK_TIMEOUT_MS = 5_000;

/** Only an explicitly configured CLI proxy changes this provider's existing routing. */
function configuration(): { proxy: string; tunnel?: string; direct?: string } | undefined {
	const proxy = Bun.env.PI_PROXY_ANTIGRAVITY_CLI?.trim();
	const tunnel = Bun.env.PI_AGY_PROXY_TUNNEL_CHECK_URL?.trim();
	const direct = Bun.env.PI_AGY_PROXY_DIRECT_CHECK_URL?.trim();
	if ((!proxy && (tunnel || direct)) || Boolean(tunnel) !== Boolean(direct)) {
		throw new Error("Antigravity CLI proxy checks require a scoped proxy and both check URLs");
	}
	if (!proxy) return undefined;
	try {
		const url = new URL(proxy);
		if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
		for (const value of [tunnel, direct]) {
			if (value) {
				const check = new URL(value);
				if (check.protocol !== "https:") throw new Error();
			}
		}
	} catch {
		throw new Error("Antigravity CLI proxy configuration contains an invalid URL");
	}
	return { proxy, tunnel, direct };
}

/** Replace inherited proxy routing only in the owned CLI process. */
export function agyProxyEnv(): Record<string, string | undefined> {
	const env = { ...Bun.env };
	const config = configuration();
	if (!config) return env;
	for (const key of Object.keys(env)) {
		if (/^(?:http|https|all|ws|wss|no)_proxy$/i.test(key)) delete env[key];
	}
	for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "WS_PROXY", "WSS_PROXY"]) {
		env[key] = config.proxy;
		env[key.toLowerCase()] = config.proxy;
	}
	env.NO_PROXY = env.no_proxy = "localhost,127.0.0.1,::1";
	return env;
}

/** Explicit per-request proxy bypasses global PI_PROXY and inherited NO_PROXY decisions. */
export function agyProxyFetch(fetchImpl: FetchImpl): FetchImpl {
	const config = configuration();
	if (!config) return fetchImpl;
	return (input, init) => scopedFetch(input, init, config.proxy);
}

/** Explicit socket connections cannot be bypassed by the process-wide NO_PROXY. */
async function scopedFetch(
	input: string | URL | Request,
	init: RequestInit | undefined,
	proxy: string,
	redirects = 0,
): Promise<Response> {
	const target = new URL(input instanceof Request ? input.url : input);
	const gateway = new URL(proxy);
	const signal = init?.signal ?? undefined;
	signal?.throwIfAborted();
	const tunnel =
		target.protocol === "https:"
			? await connectProxiedSocket(proxy, target.href, { signal, tls: { ALPNProtocols: ["http/1.1"] } })
			: undefined;
	const headers = new Headers(init?.headers);
	const options: http.RequestOptions = tunnel
		? {
				method: init?.method,
				headers: Object.fromEntries(headers),
				agent: false,
				createConnection: () => tunnel,
				signal,
			}
		: {
				protocol: gateway.protocol,
				hostname: gateway.hostname,
				port: gateway.port || undefined,
				method: init?.method,
				path: target.href,
				headers: Object.fromEntries(headers),
				signal,
			};
	if (!tunnel) {
		options.headers = { ...options.headers, host: target.host };
		if (gateway.username || gateway.password) {
			options.headers["proxy-authorization"] =
				`Basic ${Buffer.from(`${decodeURIComponent(gateway.username)}:${decodeURIComponent(gateway.password)}`).toString("base64")}`;
		}
	}
	const result = Promise.withResolvers<Response>();
	const request = tunnel
		? https.request(target, options)
		: (gateway.protocol === "https:" ? https : http).request(options);
	request.once("error", result.reject);
	const onAbort = () => {
		request.destroy(new Error("Antigravity CLI request aborted"));
		tunnel?.destroy();
	};
	signal?.addEventListener("abort", onAbort, { once: true });
	request.once("close", () => signal?.removeEventListener("abort", onAbort));
	if (signal?.aborted) onAbort();
	request.once("response", response => {
		const responseHeaders = new Headers();
		response.once("end", () => tunnel?.destroy());
		for (const [name, value] of Object.entries(response.headers)) {
			if (Array.isArray(value)) for (const entry of value) responseHeaders.append(name, entry);
			else if (value !== undefined) responseHeaders.set(name, value);
		}
		const status = response.statusCode ?? 502;
		const body =
			status === 204 || status === 205 || status === 304
				? null
				: (Readable.toWeb(response) as ReadableStream<Uint8Array>);
		if (!body) response.resume();
		result.resolve(new Response(body, { status, headers: responseHeaders }));
	});
	const body = init?.body;
	if (body instanceof URLSearchParams || typeof body === "string") request.end(body.toString());
	else if (body == null) request.end();
	else {
		request.destroy();
		throw new Error("Unsupported Antigravity CLI request body");
	}
	const response = await result.promise;
	const location = response.headers.get("location");
	if (init?.redirect !== "manual" && location && [301, 302, 303, 307, 308].includes(response.status)) {
		if (init?.method && init.method.toUpperCase() !== "GET") return response;
		const next = new URL(location, target);
		if (next.protocol !== "https:" || next.username || next.password) {
			await response.body?.cancel();
			throw new Error("Antigravity CLI request refused an unsafe redirect");
		}
		await response.body?.cancel();
		if (redirects >= 20) throw new Error("Antigravity CLI request exceeded redirect limit");
		let nextInit = init;
		if (next.origin !== target.origin && init?.headers) {
			const safeHeaders = new Headers(init.headers);
			safeHeaders.delete("authorization");
			safeHeaders.delete("cookie");
			safeHeaders.delete("proxy-authorization");
			nextInit = { ...init, headers: safeHeaders };
		}
		return scopedFetch(next, nextInit, proxy, redirects + 1);
	}
	return response;
}

/** Verify both split routes before launching or downloading; errors never expose URLs or credentials. */
export async function checkAgyProxy(signal?: AbortSignal): Promise<void> {
	const config = configuration();
	if (!config?.tunnel || !config.direct) return;
	const timeout = AbortSignal.timeout(CHECK_TIMEOUT_MS);
	const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
	for (const [kind, url] of [
		["tunnel", config.tunnel],
		["direct", config.direct],
	] as const) {
		try {
			const response = await scopedFetch(url, { redirect: "manual", signal: requestSignal }, config.proxy);
			await response.body?.cancel();
			if (kind === "tunnel" && response.status !== 204) throw new Error();
		} catch {
			if (signal?.aborted) signal.throwIfAborted();
			throw new Error(`Antigravity CLI ${kind} proxy check ${timeout.aborted ? "timed out" : "failed"}`);
		}
	}
}
