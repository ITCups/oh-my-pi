import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { AuthStorage } from "@oh-my-pi/pi-ai/auth-storage";
import * as AIError from "@oh-my-pi/pi-ai/error";
import type { FetchImpl } from "@oh-my-pi/pi-ai/types";
import { agyProxyFetch } from "@oh-my-pi/pi-ai/providers/antigravity-cli/proxy";
import { getProviderDefinition } from "@oh-my-pi/pi-ai/registry";
import { GoogleTokenEndpoint } from "@oh-my-pi/pi-ai/registry/oauth/google-ai-ultra";
import { loginOpenAICodexDevice } from "@oh-my-pi/pi-ai/registry/oauth/openai-codex";
import {
	__resetGlobalProxyFetch,
	__resetProxyCache,
	connectProxiedSocket,
	getProxyForProvider,
	getProxyForUrl,
	installGlobalProxyFetch,
	isLocalOrMetadataHost,
	shouldBypassProxy,
	wrapFetchForProxy,
} from "@oh-my-pi/pi-ai/utils/proxy";
import { transportFetch } from "@oh-my-pi/pi-ai/utils/transport-fetch";
import { buildModel } from "@oh-my-pi/pi-catalog/build";

const PROXY = "http://127.0.0.1:24560";

interface SilentProxyServer {
	url: string;
	accepted: Promise<net.Socket>;
	close(): Promise<void>;
}

async function createSilentProxyServer(): Promise<SilentProxyServer> {
	const sockets = new Set<net.Socket>();
	const accepted = Promise.withResolvers<net.Socket>();
	const server = net.createServer(socket => {
		sockets.add(socket);
		socket.resume();
		socket.on("end", () => socket.destroy());
		socket.once("close", () => sockets.delete(socket));
		accepted.resolve(socket);
	});

	const listening = Promise.withResolvers<void>();
	const onError = (error: Error): void => listening.reject(error);
	server.once("error", onError);
	server.listen(0, "127.0.0.1", () => {
		server.off("error", onError);
		listening.resolve();
	});
	await listening.promise;

	const address = server.address();
	if (!address || typeof address === "string") throw new Error("expected TCP listener address");

	return {
		url: `http://127.0.0.1:${address.port}`,
		accepted: accepted.promise,
		async close() {
			for (const socket of sockets) socket.destroy();
			const closed = Promise.withResolvers<void>();
			server.close(error => {
				if (error) closed.reject(error);
				else closed.resolve();
			});
			await closed.promise;
		},
	};
}

async function waitForSocketClose(socket: net.Socket): Promise<void> {
	if (socket.destroyed) return;
	const closed = Promise.withResolvers<void>();
	socket.once("close", () => closed.resolve());
	await closed.promise;
}
// Bun may hide standard proxy variables from enumeration.
const HIDDEN_PROXY_KEYS = ["HTTP", "HTTPS", "ALL", "NO"].flatMap(prefix => [
	`${prefix}_PROXY`,
	`${prefix.toLowerCase()}_proxy`,
]);

function proxyEnvKeys(): Set<string> {
	const keys = new Set(HIDDEN_PROXY_KEYS);
	for (const key in Bun.env) {
		if (key.startsWith("PI_PROXY")) keys.add(key);
	}
	return keys;
}

// Snapshot + clear every proxy-related env var so each test starts clean and
// leaves nothing behind for later files.
let saved: Record<string, string | undefined>;

beforeEach(() => {
	// The resolver memoizes per provider for the lifetime of the process;
	// earlier files (e.g. openai-responses-sampling-params) drain real
	// providers with no proxy env set, which would otherwise cache
	// `undefined` past the env writes below.
	__resetProxyCache();
	saved = {};
	for (const key of proxyEnvKeys()) {
		saved[key] = Bun.env[key];
		delete Bun.env[key];
	}
});

afterEach(() => {
	__resetProxyCache();
	for (const key of proxyEnvKeys()) delete Bun.env[key];
	for (const key in saved) {
		const value = saved[key];
		if (value !== undefined) Bun.env[key] = value;
	}
});

describe("getProxyForProvider", () => {
	it.each([
		["sakana", { PI_PROXY_SAKANA: PROXY }, PROXY],
		["github-copilot", { PI_PROXY_GITHUB_COPILOT: PROXY }, PROXY],
		["fallback", { PI_PROXY: PROXY }, PROXY],
		["specific", { PI_PROXY: "http://fallback:1", PI_PROXY_SPECIFIC: PROXY }, PROXY],
		["unset", {}, undefined],
	] as const)("resolves the proxy for %s", (provider, env, expected) => {
		Object.assign(Bun.env, env);
		expect(getProxyForProvider(provider)).toBe(expected);
	});
});

describe("getProxyForUrl", () => {
	it("uses protocol-specific standard proxy variables", () => {
		Bun.env.HTTPS_PROXY = "http://secure-proxy:8080";
		Bun.env.HTTP_PROXY = "http://plain-proxy:8080";

		expect(getProxyForUrl("standard-secure-proxy", new URL("wss://api.openai.com/v1/live"))).toBe(
			"http://secure-proxy:8080",
		);
		expect(getProxyForUrl("standard-plain-proxy", new URL("ws://api.openai.com/v1/live"))).toBe(
			"http://plain-proxy:8080",
		);
	});

	it("falls back to ALL_PROXY", () => {
		Bun.env.ALL_PROXY = PROXY;

		expect(getProxyForUrl("standard-all-proxy", new URL("wss://api.openai.com/v1/live"))).toBe(PROXY);
	});

	it("bypasses configured proxies for NO_PROXY targets", () => {
		Bun.env.PI_PROXY_NO_PROXY_TEST = PROXY;
		Bun.env.NO_PROXY = "api.openai.com";

		expect(getProxyForUrl("no-proxy-test", new URL("wss://api.openai.com/v1/live"))).toBeUndefined();
	});
});

describe("Anthropic inference proxy", () => {
	it.each(["HTTPS_PROXY", "https_proxy", "ALL_PROXY"])("sends CONNECT to %s for the dispatched URL", async key => {
		const model = buildModel({
			id: "proxy-test",
			name: "Proxy test",
			provider: "anthropic",
			api: "anthropic-messages",
			baseUrl: "http://configured.invalid",
			input: ["text"],
			contextWindow: 4096,
			maxTokens: 256,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		});
		let connectRequest = "";
		const proxy = Bun.listen({
			hostname: "127.0.0.1",
			port: 0,
			socket: {
				data(socket, chunk) {
					connectRequest += chunk.toString();
					if (connectRequest.includes("\r\n\r\n")) {
						socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n");
					}
				},
			},
		});
		try {
			Bun.env[key] = `http://127.0.0.1:${proxy.port}`;
			const response = transportFetch(model, undefined)("https://anthropic-proxy.invalid/v1/messages", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "{}",
				signal: AbortSignal.timeout(1500),
			});
			await expect(response).rejects.toThrow("407 Proxy Authentication Required");
			expect(connectRequest.split("\r\n", 1)[0]).toBe("CONNECT anthropic-proxy.invalid:443 HTTP/1.1");
		} finally {
			proxy.stop(true);
		}
	});
});

it.each([
	["ollama", undefined],
	["local-models", "ollama"],
] as const)(
	"keeps %s Ollama loopback inference direct while preserving explicit and remote proxies",
	async (provider, providerType) => {
		const ollama = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("direct") });
		const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("proxied") });
		try {
			Bun.env.HTTP_PROXY = proxy.url.href;
			const model = buildModel({
				id: "phi4-mini",
				name: "Phi 4 Mini",
				provider,
				providerType,
				api: "openai-responses",
				baseUrl: new URL("/v1", ollama.url).href,
				input: ["text"],
				contextWindow: 4096,
				maxTokens: 256,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			});
			const inference = transportFetch(model, undefined);
			const endpoint = new URL("/v1/responses", ollama.url);
			const request = { method: "POST", body: "{}", signal: AbortSignal.timeout(1500) };
			expect(await (await inference(endpoint, request)).text()).toBe("direct");
			expect(await (await inference(endpoint, { ...request, proxy: proxy.url.href })).text()).toBe("proxied");
			expect(await (await inference("http://remote-ollama.invalid/v1/responses", request)).text()).toBe("proxied");
		} finally {
			await Promise.all([ollama.stop(true), proxy.stop(true)]);
		}
	},
);

describe("proxy bypass rules", () => {
	const local = [
		"localhost",
		"app.localhost",
		"127.5.5.5",
		"10.1.2.3",
		"192.168.1.1",
		"172.16.0.1",
		"172.31.255.255",
		"169.254.169.254",
		"169.254.170.2",
		"metadata.google.internal",
		"::1",
		"fd00:ec2::254",
		"fe80::1",
	];
	const publicHosts = ["api.sakana.ai", "172.15.0.1", "172.32.0.1", "11.0.0.1"];
	const hosts = [...local.map(host => [host, true] as const), ...publicHosts.map(host => [host, false] as const)];
	it.each(hosts)("classifies host %s bypass=%s", (host, bypass) => {
		const hostname = host.includes(":") ? `[${host}]` : host;
		expect(isLocalOrMetadataHost(host)).toBe(bypass);
		expect(shouldBypassProxy(new URL(`https://${hostname}/`))).toBe(bypass);
	});

	it.each([
		["api.sakana.ai", "https://api.sakana.ai/v1", true],
		["api.sakana.ai", "https://api.openai.com/v1", false],
		[".sakana.ai", "https://api.sakana.ai/v1", true],
		[".sakana.ai", "https://sakana.ai/v1", true],
		["sakana.ai", "https://api.sakana.ai/v1", true],
		["*", "https://api.openai.com/v1", true],
		["api.sakana.ai:8080", "https://api.sakana.ai/v1", false],
		["api.sakana.ai:8080", "http://api.sakana.ai:8080/v1", true],
		["api.sakana.ai:443", "wss://api.sakana.ai/v1", true],
	] as const)("applies NO_PROXY=%s to %s", (rule, url, bypass) => {
		Bun.env.NO_PROXY = rule;
		expect(shouldBypassProxy(new URL(url))).toBe(bypass);
	});
});

type FetchCall = { url: string; proxy: unknown };
function captureFetch(calls: FetchCall[]): FetchImpl {
	return async (input, init) => {
		calls.push({
			url: input instanceof Request ? input.url : String(input),
			proxy: (init as { proxy?: unknown } | undefined)?.proxy,
		});
		return new Response("ok");
	};
}

describe("wrapFetchForProxy", () => {
	it.each([
		["https://api.sakana.ai/v1/responses", "sakana", PROXY],
		["http://127.0.0.1:11434/api/chat", "sakana", undefined],
		["https://api.openai.com/v1", "openai", undefined],
		["not a url", "sakana", undefined],
	] as const)("forwards %s for %s", async (url, provider, proxy) => {
		Bun.env.PI_PROXY_SAKANA = PROXY;
		const calls: FetchCall[] = [];
		await wrapFetchForProxy(captureFetch(calls), provider)(url);
		expect(calls).toEqual([{ url, proxy }]);
	});
});

describe("usage provider proxies", () => {
	const CODEX_PROXY = "http://127.0.0.1:24561";
	const ANTHROPIC_PROXY = "http://127.0.0.1:24562";
	const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
	const ANTHROPIC_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

	it.each([
		["both proxies", CODEX_PROXY, ANTHROPIC_PROXY, undefined, CODEX_PROXY],
		["only Codex proxied", CODEX_PROXY, undefined, undefined, CODEX_PROXY],
		["Codex in NO_PROXY", CODEX_PROXY, ANTHROPIC_PROXY, "chatgpt.com", undefined],
	] as const)("routes usage with %s", async (_label, codexProxy, anthropicProxy, noProxy, expectedCodex) => {
		Bun.env.PI_PROXY_OPENAI_CODEX = codexProxy;
		if (anthropicProxy) Bun.env.PI_PROXY_ANTHROPIC = anthropicProxy;
		if (noProxy) Bun.env.NO_PROXY = noProxy;
		const calls: FetchCall[] = [];
		const usageFetch = Object.assign(
			async (input: string | URL | Request, init?: RequestInit) => {
				const url = String(input);
				calls.push({ url, proxy: (init as { proxy?: unknown } | undefined)?.proxy });
				return Response.json(
					url === CODEX_USAGE_URL
						? { rate_limit: { primary_window: { used_percent: 10 } } }
						: url === ANTHROPIC_USAGE_URL
							? { five_hour: { utilization: 10 } }
							: {},
				);
			},
			{ preconnect: fetch.preconnect },
		);
		const storage = await AuthStorage.create(":memory:", { usageFetch });
		try {
			const expires = Date.now() + 3_600_000;
			for (const [provider, access, refresh, accountId] of [
				["openai-codex", "codex-access", "codex-refresh", "acct-codex"],
				["anthropic", "claude-access", "claude-refresh", undefined],
			] as const) {
				await storage.credentials.set(provider, { type: "oauth", access, refresh, expires, accountId });
			}
			await storage.usage.reports();
		} finally {
			storage.close();
		}
		expect(calls).toContainEqual({ url: CODEX_USAGE_URL, proxy: expectedCodex });
		expect(calls).toContainEqual({ url: ANTHROPIC_USAGE_URL, proxy: anthropicProxy });
	});
});

describe("installGlobalProxyFetch", () => {
	const nativeFetch = globalThis.fetch;
	let calls: FetchCall[];

	beforeEach(() => {
		calls = [];
		globalThis.fetch = Object.assign(captureFetch(calls), { preconnect: nativeFetch.preconnect });
	});

	afterEach(() => {
		globalThis.fetch = nativeFetch;
		__resetGlobalProxyFetch();
	});

	it("routes bare global fetch through PI_PROXY", async () => {
		Bun.env.PI_PROXY = PROXY;
		installGlobalProxyFetch();
		await fetch("https://api.anthropic.com/v1/oauth/token", { method: "POST" });
		expect(calls[0].proxy).toBe(PROXY);
	});

	it("leaves global fetch untouched when PI_PROXY is unset", async () => {
		const before = globalThis.fetch;
		installGlobalProxyFetch();
		expect(globalThis.fetch).toBe(before);
		await fetch("https://api.anthropic.com/v1/oauth/token");
		expect(calls[0].proxy).toBeUndefined();
	});

	it("keeps a caller-supplied proxy so PI_PROXY_<PROVIDER> still wins", async () => {
		Bun.env.PI_PROXY = PROXY;
		Bun.env.PI_PROXY_GLOBAL_PREC = "http://127.0.0.1:24561";
		installGlobalProxyFetch();
		await wrapFetchForProxy(globalThis.fetch, "global-prec")("https://api.anthropic.com/v1/messages");
		expect(calls[0].proxy).toBe("http://127.0.0.1:24561");
	});

	it("bypasses loopback targets so local model servers stay direct", async () => {
		Bun.env.PI_PROXY = PROXY;
		installGlobalProxyFetch();
		await fetch("http://127.0.0.1:11434/api/chat");
		expect(calls[0].proxy).toBeUndefined();
	});

	it.skipIf(process.platform === "win32")(
		"reaches a Unix-socket service instead of sending it to PI_PROXY",
		async () => {
			const socket = path.join(os.tmpdir(), `omp-proxy-${process.pid}.sock`);
			const connections = new Set<net.Socket>();
			const server = net.createServer(connection => {
				connections.add(connection);
				connection.once("close", () => connections.delete(connection));
				connection.end("HTTP/1.1 200 OK\r\nContent-Length: 12\r\n\r\nlocal broker");
			});
			const listening = Promise.withResolvers<void>();
			server.once("error", listening.reject);
			server.listen(socket, listening.resolve);
			await listening.promise;

			try {
				Bun.env.PI_PROXY = PROXY;
				globalThis.fetch = nativeFetch;
				installGlobalProxyFetch();
				const response = await fetch("http://blob-broker.local/info", {
					unix: socket,
					signal: AbortSignal.timeout(1_500),
				});
				expect(await response.text()).toBe("local broker");
			} finally {
				for (const connection of connections) connection.destroy();
				const closed = Promise.withResolvers<void>();
				server.close(error => {
					if (error) closed.reject(error);
					else closed.resolve();
				});
				await closed.promise;
			}
		},
	);

	it("installs once", async () => {
		Bun.env.PI_PROXY = PROXY;
		installGlobalProxyFetch();
		const wrapped = globalThis.fetch;
		installGlobalProxyFetch();
		expect(globalThis.fetch).toBe(wrapped);
	});
});

describe("connectProxiedSocket", () => {
	it.each([
		["times out", false, AIError.StreamTimeoutError],
		["aborts", true, AIError.AbortError],
	] as const)("closes an unresponsive CONNECT tunnel when it %s", async (_label, abort, ErrorClass) => {
		const proxy = await createSilentProxyServer();
		try {
			const controller = new AbortController();
			const pending = connectProxiedSocket(proxy.url, "https://cursor.example", {
				signal: controller.signal,
				timeoutMs: abort ? 1_000 : 20,
			}).catch((error: unknown) => error);
			const socket = await proxy.accepted;
			if (abort) controller.abort();
			expect(await pending).toBeInstanceOf(ErrorClass);
			await waitForSocketClose(socket);
			expect(socket.destroyed).toBe(true);
		} finally {
			await proxy.close();
		}
	});
});

describe("provider-scoped OAuth proxy routing", () => {
	const nativeFetch = globalThis.fetch;
	const savedProxy = Bun.env.PI_PROXY;
	const savedCodexProxy = Bun.env.PI_PROXY_OPENAI_CODEX;

	beforeEach(() => {
		__resetProxyCache();
		__resetGlobalProxyFetch();
	});

	afterEach(() => {
		globalThis.fetch = nativeFetch;
		__resetGlobalProxyFetch();
		__resetProxyCache();
		if (savedProxy === undefined) delete Bun.env.PI_PROXY;
		else Bun.env.PI_PROXY = savedProxy;
		if (savedCodexProxy === undefined) delete Bun.env.PI_PROXY_OPENAI_CODEX;
		else Bun.env.PI_PROXY_OPENAI_CODEX = savedCodexProxy;
	});

	it("routes openai-codex OAuth token refresh through PI_PROXY_OPENAI_CODEX over PI_PROXY", async () => {
		const calls: FetchCall[] = [];
		const jwtPayload = Buffer.from(
			JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } }),
		).toString("base64url");
		const accessToken = `eyJ0eXAiOiJKV1QifQ.${jwtPayload}.sig`;
		globalThis.fetch = Object.assign(
			async (input: string | URL | Request, init?: RequestInit) => {
				calls.push({
					url: input instanceof Request ? input.url : String(input),
					proxy: (init as { proxy?: unknown } | undefined)?.proxy,
				});
				return new Response(
					JSON.stringify({
						access_token: accessToken,
						refresh_token: "rt-new",
						expires_in: 3600,
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			},
			{ preconnect: nativeFetch.preconnect },
		);

		Bun.env.PI_PROXY = PROXY;
		Bun.env.PI_PROXY_OPENAI_CODEX = "http://127.0.0.1:10808";
		installGlobalProxyFetch();

		const provider = getProviderDefinition("openai-codex");
		expect(provider?.refreshToken).toBeDefined();
		await provider!.refreshToken!({
			access: accessToken,
			refresh: "rt-old",
			expires: 0,
			accountId: "acct-1",
		});

		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe("https://auth.openai.com/oauth/token");
		expect(calls[0].proxy).toBe("http://127.0.0.1:10808");
	});

	it("routes openai-codex device login initiation through PI_PROXY_OPENAI_CODEX over PI_PROXY", async () => {
		const calls: FetchCall[] = [];
		globalThis.fetch = Object.assign(
			async (input: string | URL | Request, init?: RequestInit) => {
				calls.push({
					url: input instanceof Request ? input.url : String(input),
					proxy: (init as { proxy?: unknown } | undefined)?.proxy,
				});
				return new Response("blocked", { status: 503 });
			},
			{ preconnect: nativeFetch.preconnect },
		);

		Bun.env.PI_PROXY = PROXY;
		Bun.env.PI_PROXY_OPENAI_CODEX = "http://127.0.0.1:10808";
		installGlobalProxyFetch();

		await expect(loginOpenAICodexDevice({})).rejects.toThrow("Device authorization initiation failed: 503");
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe("https://auth.openai.com/api/accounts/deviceauth/usercode");
		expect(calls[0].proxy).toBe("http://127.0.0.1:10808");
	});
});

interface MockConnectProxy {
	url: string;
	targets: string[];
	close(): Promise<void>;
}

async function createMockConnectProxy(): Promise<MockConnectProxy> {
	const targets: string[] = [];
	const sockets = new Set<net.Socket>();
	const server = net.createServer(socket => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
		let buf = "";
		socket.on("data", chunk => {
			buf += chunk.toString("latin1");
			const headerEnd = buf.indexOf("\r\n\r\n");
			if (headerEnd === -1) return;
			const firstLine = buf.slice(0, buf.indexOf("\r\n"));
			const match = /^CONNECT\s+(\S+)\s+HTTP\/1\.[01]$/i.exec(firstLine);
			if (match) targets.push(match[1]);
			socket.end("HTTP/1.1 502 Mock Proxy Intercepted\r\nConnection: close\r\n\r\n");
		});
	});
	const listening = Promise.withResolvers<void>();
	server.once("error", listening.reject);
	server.listen(0, "127.0.0.1", listening.resolve);
	await listening.promise;
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Expected TCP address");
	return {
		url: `http://127.0.0.1:${address.port}`,
		targets,
		async close() {
			for (const s of sockets) s.destroy();
			const closed = Promise.withResolvers<void>();
			server.close(err => (err ? closed.reject(err) : closed.resolve()));
			await closed.promise;
		},
	};
}

describe("end-to-end dual mock proxy routing (Kazakhstan split vs Slovakia OpenAI)", () => {
	const nativeFetch = globalThis.fetch;
	const savedEnv: Record<string, string | undefined> = {};
	const envKeys = [
		"HTTP_PROXY",
		"HTTPS_PROXY",
		"ALL_PROXY",
		"NO_PROXY",
		"http_proxy",
		"https_proxy",
		"all_proxy",
		"no_proxy",
		"PI_PROXY",
		"PI_PROXY_ANTIGRAVITY_CLI",
		"PI_PROXY_GOOGLE_ANTIGRAVITY",
		"PI_PROXY_GOOGLE_AI_ULTRA",
		"PI_PROXY_OPENAI_CODEX",
		"PI_PROXY_OPENAI",
	];

	beforeEach(() => {
		for (const key of envKeys) {
			savedEnv[key] = Bun.env[key];
			delete Bun.env[key];
		}
		globalThis.fetch = nativeFetch;
		__resetGlobalProxyFetch();
		__resetProxyCache();
	});

	afterEach(() => {
		globalThis.fetch = nativeFetch;
		__resetGlobalProxyFetch();
		__resetProxyCache();
		for (const key of envKeys) {
			if (savedEnv[key] === undefined) delete Bun.env[key];
			else Bun.env[key] = savedEnv[key];
		}
	});

	it("sends Antigravity + default traffic to mock KZ proxy and OpenAI/Codex traffic to mock SK proxy", async () => {
		const kzProxy = await createMockConnectProxy();
		const skProxy = await createMockConnectProxy();
		try {
			// Exact env layout produced by AI-Agents oh-my-pi/launch.py
			Bun.env.HTTP_PROXY = Bun.env.HTTPS_PROXY = Bun.env.ALL_PROXY = kzProxy.url;
			Bun.env.NO_PROXY = "localhost,127.0.0.1,::1,kimi.com";
			Bun.env.PI_PROXY = kzProxy.url;
			Bun.env.PI_PROXY_ANTIGRAVITY_CLI = kzProxy.url;
			Bun.env.PI_PROXY_GOOGLE_ANTIGRAVITY = kzProxy.url;
			Bun.env.PI_PROXY_GOOGLE_AI_ULTRA = skProxy.url;
			Bun.env.PI_PROXY_OPENAI_CODEX = skProxy.url;
			Bun.env.PI_PROXY_OPENAI = skProxy.url;

			installGlobalProxyFetch();

			// 1. OpenAI Codex stream fetch -> SK proxy
			await wrapFetchForProxy(
				globalThis.fetch,
				"openai-codex",
			)("https://chatgpt.com/backend-api/codex/responses").catch(() => {});
			// 2. OpenAI Codex OAuth token refresh -> SK proxy
			const codexProvider = getProviderDefinition("openai-codex");
			await codexProvider!.refreshToken!({ access: "a", refresh: "r", expires: 0, accountId: "acct" }).catch(
				() => {},
			);
			// 3. OpenAI Codex device login -> SK proxy
			await loginOpenAICodexDevice({}).catch(() => {});
			// 4. OpenAI API -> SK proxy
			await wrapFetchForProxy(globalThis.fetch, "openai")("https://api.openai.com/v1/responses").catch(() => {});
			// 4b. Google AI Ultra OAuth token endpoint + Interactions API -> SK proxy
			await new GoogleTokenEndpoint().revoke("rt-test").catch(() => {});
			await wrapFetchForProxy(
				globalThis.fetch,
				"google-ai-ultra",
			)("https://generativelanguage.googleapis.com/v1beta/interactions:createPerUserQuota").catch(() => {});

			// 5. Google Antigravity -> KZ proxy
			await wrapFetchForProxy(
				globalThis.fetch,
				"google-antigravity",
			)("https://cloudcode-pa.googleapis.com/v1internal").catch(() => {});
			// 6. Antigravity CLI scoped fetch -> KZ proxy
			await agyProxyFetch(globalThis.fetch)("https://www.googleapis.com/oauth2/v1/userinfo").catch(() => {});
			// 7. Default/non-AI fetch -> KZ split proxy (which routes unmatched hosts direct)
			await globalThis.fetch("https://example.com/").catch(() => {});

			expect(skProxy.targets).toEqual([
				"chatgpt.com:443",
				"auth.openai.com:443",
				"auth.openai.com:443",
				"api.openai.com:443",
				"oauth2.googleapis.com:443",
				"generativelanguage.googleapis.com:443",
			]);
			expect(kzProxy.targets).toEqual([
				"cloudcode-pa.googleapis.com:443",
				"www.googleapis.com:443",
				"example.com:443",
			]);
			// 8. Kimi bypasses both proxies
			expect(shouldBypassProxy(new URL("https://api.kimi.com/coding/v1"))).toBe(true);
		} finally {
			await kzProxy.close();
			await skProxy.close();
		}
	});
});
