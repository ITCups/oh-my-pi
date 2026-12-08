import * as path from "node:path";

// Offline ACP peer compiled only into a temporary test executable.
await Bun.write(
	process.env.AGY_DUMMY_MARKER!,
	JSON.stringify({
		HTTP_PROXY: process.env.HTTP_PROXY,
		https_proxy: process.env.https_proxy,
		ALL_PROXY: process.env.ALL_PROXY,
		WS_PROXY: process.env.WS_PROXY,
		wss_proxy: process.env.wss_proxy,
		NO_PROXY: process.env.NO_PROXY,
		no_proxy: process.env.no_proxy,
	}),
);
await fetch("http://google.invalid/fixture-tunnel");
await fetch("http://other.invalid/fixture-direct");
if (process.argv.includes("--login")) {
	process.stderr.write(
		"https://accounts.google.com/auth?client_id=1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com\n",
	);
	for await (const line of console) {
		if (line.trim() !== "dummy-code") process.exit(1);
		const directory = process.argv[process.argv.indexOf("--app-data-dir") + 1];
		await Bun.write(
			path.join(directory, "antigravity-oauth-token"),
			JSON.stringify({
				auth_method: "consumer",
				id_token_email: "dummy@example.invalid",
				token: { access_token: "dummy-access", refresh_token: "dummy-refresh", expiry: "2099-01-01T00:00:00Z" },
			}),
		);
		process.exit(0);
	}
}
for await (const line of console) {
	const request = JSON.parse(line);
	if (request.method === "initialize") {
		process.stdout.write(
			`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } })}\n`,
		);
	}
}
