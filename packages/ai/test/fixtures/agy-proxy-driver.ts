import { startTransport } from "../../src/providers/antigravity-cli/host";

const controller = new AbortController();
if (process.env.AGY_ABORT) setTimeout(() => controller.abort(), 100);
try {
	const transport = await startTransport({
		geminiDir: process.env.AGY_DUMMY_DIR!,
		cwd: process.env.AGY_DUMMY_DIR!,
		signal: controller.signal,
		tools: [],
		onCall: async () => ({ content: [] }),
		onUpdate: () => {},
	});
	try {
		const deadline = Promise.withResolvers<never>();
		const timer = setTimeout(() => deadline.reject(new Error("Dummy ACP initialize timed out")), 3_000);
		let initialized;
		try {
			initialized = await Promise.race([
				transport.connection.initialize({ protocolVersion: 1, clientCapabilities: {} }),
				deadline.promise,
			]);
		} finally {
			clearTimeout(timer);
		}
		transport.close();
		const exit = await transport.exited;
		process.stdout.write(JSON.stringify({ initialized, exit }));
	} finally {
		transport.close();
	}
} catch (error) {
	process.stderr.write(error instanceof Error ? error.message : "failure");
	process.exitCode = 1;
}
