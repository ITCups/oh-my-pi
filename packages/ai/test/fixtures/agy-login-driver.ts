import { loginAntigravityCli } from "../../src/registry/oauth/antigravity-cli";

try {
	const credentials = await loginAntigravityCli({ onManualCodeInput: async () => "dummy-code" });
	process.stdout.write(JSON.stringify({ email: credentials.email }));
} catch (error) {
	process.stderr.write(error instanceof Error ? error.message : "failure");
	process.exitCode = 1;
}
