import { agyProxyFetch } from "../../src/providers/antigravity-cli/proxy";

try {
	const impl = process.env.AGY_CUSTOM_FETCH ? (input, init) => fetch(input, init) : fetch;
	const response = await agyProxyFetch(impl)("http://token.invalid/redirect", {
		method: "POST",
		body: new URLSearchParams({ refresh_token: "synthetic-secret" }),
	});
	process.stdout.write(String(response.status));
} catch (error) {
	process.stderr.write(error instanceof Error ? error.message : "failure");
	process.exitCode = 1;
}
