import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as net from "node:net";
import * as tls from "node:tls";
import * as path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "agy-proxy-test-"));
const binary = path.join(directory, process.platform === "win32" ? "dummy.exe" : "dummy");
const marker = path.join(directory, "started.json");
const cert = `-----BEGIN CERTIFICATE-----
MIIBeDCCAR6gAwIBAgIUUwabqd3Od7EpG/ATV629mXWtBsQwCgYIKoZIzj0EAwIw
FDESMBAGA1UEAwwJbG9jYWxob3N0MB4XDTI2MTEwOTE1NTk1NFoXDTM2MTEwNjE1
NTk1NFowFDESMBAGA1UEAwwJbG9jYWxob3N0MFkwEwYHKoZIzj0CAQYIKoZIzj0D
AQcDQgAEjvF5z4aomNL5GdUqnM1yLEgQiM8Sb/rJibj0fLBNbmM5oDcTdGJUntrZ
v9WW+eG3c+/Lq/igRBtMkdavU/07mqNOMEwwHQYDVR0OBBYEFHDpHVV9wIE8Gl5X
+mockv/85YhmMA8GA1UdEwEB/wQFMAMBAf8wGgYDVR0RBBMwEYIJbG9jYWxob3N0
hwR/AAABMAoGCCqGSM49BAMCA0gAMEUCIQCmy4ctVfbwjBvnX4Gugym8ufhGvFcs
3sWcUOIn65HLZwIgVJ2ME54BhenZsJFj3IrVgK0VIzlc56Vu4sMYxrf5Mak=
-----END CERTIFICATE-----`;
const key = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgoH/zLt4tzIx+JpyO
SjEUvLUB4G73eBx89eXc4f103WmhRANCAASO8XnPhqiY0vkZ1SqczXIsSBCIzxJv
+smJuPR8sE1uYzmgNxN0YlSe2tm/1Zb54bdz78ur+KBEG0yR1q9T/Tua
-----END PRIVATE KEY-----`;
const tlsServer = tls.createServer({ cert, key }, socket => {
	socket.on("error", () => {});
	socket.once("data", data => {
		const target = data.toString().split(" ")[1];
		requests.push(`origin${target}`);
		if (target === "/stall") return;
		const status = target === "/tunnel" ? tunnelStatus : 404;
		socket.end(`HTTP/1.1 ${status} Test\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
	});
});
const tlsListening = Promise.withResolvers<void>();
tlsServer.listen(0, "127.0.0.1", tlsListening.resolve);
await tlsListening.promise;
const tlsAddress = tlsServer.address();
if (!tlsAddress || typeof tlsAddress === "string") throw new Error("Cannot start TLS fixture");
const tlsUrl = `https://localhost:${tlsAddress.port}/tunnel`;
const certFile = path.join(directory, "test-ca.pem");
await Bun.write(certFile, cert);
let tunnelStatus = 204;
let requests: string[] = [];
const proxy = net.createServer(socket => {
	let pending = "";
	const authority = "";
	socket.on("data", data => {
		pending += data.toString();
		const end = pending.indexOf("\r\n\r\n");
		if (end < 0) return;
		const header = pending.slice(0, end);
		pending = pending.slice(end + 4);
		const [method, target] = header.split("\r\n", 1)[0].split(" ");
		if (method === "CONNECT") {
			requests.push(`CONNECT ${target}`);
			if (target === `localhost:${tlsAddress.port}`) {
				const upstream = net.connect(tlsAddress.port, "127.0.0.1", () => {
					socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
					socket.pipe(upstream).pipe(socket);
				});
				upstream.on("error", () => socket.destroy());
				return;
			}
			socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
			return;
		}
		const url = target.startsWith("http") ? new URL(target) : new URL(`http://${authority}${target}`);
		requests.push(`${url.hostname}${url.pathname}`);
		if (url.pathname === "/redirect") {
			socket.end(
				"HTTP/1.1 307 Temporary Redirect\r\nLocation: https://attacker.invalid/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
			);
			return;
		}
		if (url.pathname === "/stall") return;
		const status = url.pathname === "/tunnel" ? tunnelStatus : 404;
		socket.end(`HTTP/1.1 ${status} Test\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
	});
});
const listening = Promise.withResolvers<void>();
proxy.listen(0, "127.0.0.1", listening.resolve);
await listening.promise;
const address = proxy.address();
if (!address || typeof address === "string") throw new Error("Cannot start test proxy");
const proxyUrl = `http://127.0.0.1:${address.port}`;
beforeAll(async () => {
	const result = await Bun.build({
		entrypoints: [path.join(import.meta.dir, "fixtures/agy-dummy.ts")],
		compile: { outfile: binary },
	});
	if (!result.success) throw new Error(`Could not compile offline ACP fixture: ${result.logs.join(", ")}`);
	const nc = path.join(directory, process.platform === "win32" ? "nc.exe" : "nc");
	await Bun.write(nc, "unused");
	await fs.chmod(nc, 0o755);
}, 30_000);
afterAll(async () => {
	proxy.close();
	tlsServer.close();
	await fs.rm(directory, { recursive: true, force: true });
});

async function run(overrides: Record<string, string> = {}) {
	await fs.rm(marker, { force: true });
	requests = [];
	const driver = overrides.AGY_FETCH_TEST
		? "agy-fetch-driver.ts"
		: overrides.AGY_LOGIN_TEST
			? "agy-login-driver.ts"
			: "agy-proxy-driver.ts";
	const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "fixtures", driver)], {
		stdout: "pipe",
		stderr: "pipe",
		signal: AbortSignal.timeout(10_000),
		env: {
			...process.env,
			HOME: directory,
			USERPROFILE: directory,
			PATH: `${directory}${path.delimiter}${process.env.PATH ?? ""}`,
			PI_AGY_PATH: binary,
			AGY_DUMMY_DIR: directory,
			AGY_DUMMY_MARKER: marker,
			PI_PROXY_ANTIGRAVITY_CLI: proxyUrl,
			PI_AGY_PROXY_TUNNEL_CHECK_URL: tlsUrl,
			PI_AGY_PROXY_DIRECT_CHECK_URL: `https://localhost:${tlsAddress.port}/direct`,
			NODE_EXTRA_CA_CERTS: certFile,
			HTTP_PROXY: "http://conflict.invalid:1",
			HTTPS_PROXY: "http://conflict.invalid:1",
			ALL_PROXY: "http://conflict.invalid:1",
			NO_PROXY: "*",
			no_proxy: "*",
			...overrides,
		},
	});
	const [stdout, stderr, exit] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	return { stdout, stderr, exit, started: await Bun.file(marker).exists() };
}

describe("Antigravity CLI scoped proxy", () => {
	test("checks both routes, speaks ACP and closes the owned child with isolated proxy settings", async () => {
		tunnelStatus = 204;
		const result = await run();
		if (result.exit !== 0) throw new Error(`${result.stderr}; requests: ${JSON.stringify(requests)}`);
		expect(result.exit).toBe(0);
		expect(result.stderr).toBe("");
		expect(JSON.parse(result.stdout).initialized.protocolVersion).toBe(1);
		expect(requests).toEqual([
			`CONNECT localhost:${tlsAddress.port}`,
			"origin/tunnel",
			`CONNECT localhost:${tlsAddress.port}`,
			"origin/direct",
			"google.invalid/fixture-tunnel",
			"other.invalid/fixture-direct",
		]);
		const env = await Bun.file(marker).json();
		for (const key of ["HTTP_PROXY", "https_proxy", "ALL_PROXY", "WS_PROXY", "wss_proxy"])
			expect(env[key]).toBe(proxyUrl);
		expect(env.NO_PROXY).toBe("localhost,127.0.0.1,::1");
		expect(env.no_proxy).toBe(env.NO_PROXY);
	}, 15_000);
	test("refuses to spawn when the tunnel route fails", async () => {
		tunnelStatus = 503;
		const result = await run();
		expect(result.exit).not.toBe(0);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("tunnel proxy check failed");
		expect(result.started).toBe(false);
	});

	test("refuses incomplete route checks without spawning", async () => {
		const result = await run({ PI_AGY_PROXY_DIRECT_CHECK_URL: "" });
		expect(result.exit).not.toBe(0);
		expect(result.started).toBe(false);
		expect(result.stdout).toBe("");
	});

	test("cancels a stalled proxy check without spawning", async () => {
		const result = await run({
			AGY_ABORT: "1",
			PI_AGY_PROXY_TUNNEL_CHECK_URL: `https://localhost:${tlsAddress.port}/stall`,
		});
		expect(result.exit).not.toBe(0);
		expect(result.started).toBe(false);
		expect(result.stdout).toBe("");
	});

	test("accepts a trusted HTTPS tunnel and rejects an untrusted certificate", async () => {
		tunnelStatus = 204;
		const trusted = await run({ PI_AGY_PROXY_TUNNEL_CHECK_URL: tlsUrl, NODE_EXTRA_CA_CERTS: certFile });
		if (trusted.exit !== 0) throw new Error(`${trusted.stderr}; requests: ${JSON.stringify(requests)}`);
		expect(trusted.exit).toBe(0);
		const rejected = await run({ PI_AGY_PROXY_TUNNEL_CHECK_URL: tlsUrl, NODE_EXTRA_CA_CERTS: "" });
		expect(rejected.exit).not.toBe(0);
		expect(rejected.started).toBe(false);
		expect(rejected.stderr).toContain("tunnel proxy check failed");
	}, 15_000);

	test("never replays a credential POST to a redirect target, even with custom fetch", async () => {
		const result = await run({ AGY_FETCH_TEST: "1", AGY_CUSTOM_FETCH: "1" });
		expect(result.exit).toBe(0);
		expect(result.stdout).toBe("307");
		expect(requests).toEqual(["token.invalid/redirect"]);
	});

	test("official login uses the scoped child proxy and exports its native credential", async () => {
		tunnelStatus = 204;
		const result = await run({ AGY_LOGIN_TEST: "1" });
		if (result.exit !== 0) throw new Error(result.stderr);
		expect(JSON.parse(result.stdout).email).toBe("dummy@example.invalid");
		expect(requests.slice(-2)).toEqual(["google.invalid/fixture-tunnel", "other.invalid/fixture-direct"]);
		expect((await Bun.file(marker).json()).NO_PROXY).toBe("localhost,127.0.0.1,::1");
	}, 15_000);

	test("refuses a CONNECT failure before launching", async () => {
		const result = await run({ PI_AGY_PROXY_TUNNEL_CHECK_URL: "https://blocked.invalid/tunnel" });
		expect(result.exit).not.toBe(0);
		expect(result.started).toBe(false);
		expect(result.stderr).toContain("tunnel proxy check failed");
	});

	test("times out a stalled HTTPS check before launching", async () => {
		const result = await run({ PI_AGY_PROXY_TUNNEL_CHECK_URL: `https://localhost:${tlsAddress.port}/stall` });
		expect(result.exit).not.toBe(0);
		expect(result.started).toBe(false);
		expect(result.stderr).toContain("timed out");
	}, 15_000);
});
