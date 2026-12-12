import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { BrokerAttachments } from "../src/local-control/windows-attachments";

test.skipIf(process.platform !== "linux")(
	"BrokerAttachments binds, fences, and stops via ATLAS_BROKER_API on Linux",
	() => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-broker-attach-test-"));
		fs.chmodSync(root, 0o700);
		const brokerDir = path.join(root, "broker");
		fs.mkdirSync(brokerDir, { mode: 0o700 });
		const nativeAccess = path.join(brokerDir, "native-access.json");
		fs.writeFileSync(nativeAccess, JSON.stringify({ pipe: "/tmp/stub.sock", secret: "sec" }), { mode: 0o600 });
		const logFile = path.join(root, "calls.json");
		const stubApi = path.join(root, "stub-transport.cjs");
		fs.writeFileSync(
			stubApi,
			`
const fs = require("node:fs");
const calls = [];
let activity = 1;
module.exports = {
  native(action, ...args) {
    calls.push({ kind: "native", action, args });
    fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(calls));
    if (action === "identity") return { pid: Number(args[0]), start: "12345" };
    return true;
  },
  fence(file, action, fields = {}) {
    calls.push({ kind: "fence", file, action, fields });
    fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(calls));
    if (action === "state") return { attendance: 0, activity, views: [], takeoverView: true };
    if (action === "idle-stopping") return { ok: true, admitted: fields.expectedActivity === activity };
    return { ok: true };
  },
};
`,
			{ mode: 0o600 },
		);

		const prevApi = process.env.ATLAS_BROKER_API;
		const prevAccess = process.env.TERMINAL_NATIVE_ACCESS;
		process.env.ATLAS_BROKER_API = stubApi;
		process.env.TERMINAL_NATIVE_ACCESS = nativeAccess;
		try {
			const binding = { machine: "itcupsserver", sessionId: randomUUID(), generation: randomUUID() };
			const broker = new BrokerAttachments(
				root,
				() => binding,
				() => {},
			);
			expect(broker.attendance()).toBe(0);
			expect(broker.takeoverViewSupported).toBe(true);
			expect(broker.snapshot()).toEqual([]);
			broker.suspend();
			broker.release();
			expect(broker.stopIfIdle(binding)).toBe(true);
			broker.invalidate(); // no-op once stopping

			const calls = JSON.parse(fs.readFileSync(logFile, "utf8")) as Array<{ kind: string; action: string }>;
			expect(calls.map(c => `${c.kind}:${c.action}`)).toEqual([
				"native:identity",
				"fence:bind",
				"fence:state",
				"fence:state",
				"fence:hold",
				"fence:release",
				"fence:idle-stopping",
			]);
		} finally {
			if (prevApi === undefined) delete process.env.ATLAS_BROKER_API;
			else process.env.ATLAS_BROKER_API = prevApi;
			if (prevAccess === undefined) delete process.env.TERMINAL_NATIVE_ACCESS;
			else process.env.TERMINAL_NATIVE_ACCESS = prevAccess;
			fs.rmSync(root, { recursive: true, force: true });
		}
	},
);

test("BrokerAttachments.snapshot strips internal clientIdentity from broker views", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-broker-views-test-"));
	const nativeAccess = path.join(root, "native-access.json");
	fs.writeFileSync(nativeAccess, JSON.stringify({ pipe: "\\\\.\\pipe\\stub", secret: "sec" }));
	const binding = { machine: "itcupsws", sessionId: randomUUID(), generation: randomUUID() };
	const requestId = randomUUID();
	const stubApi = path.join(root, "stub-transport.cjs");
	fs.writeFileSync(
		stubApi,
		`
module.exports = {
  native(action, ...args) {
    if (action === "identity") return { pid: Number(args[0]), start: "12345" };
    return true;
  },
  fence(file, action) {
    if (action === "state") {
      return {
        attendance: 1,
        activity: 1,
        takeoverView: true,
        views: [{ requestId: ${JSON.stringify(requestId)}, binding: ${JSON.stringify(binding)}, clientIdentity: "internal-client-1", writable: true }],
      };
    }
    return { ok: true };
  },
};
`,
	);

	const prevApi = process.env.ATLAS_BROKER_API;
	const prevWinApi = process.env.ATLAS_WINDOWS_BROKER_API;
	const prevAccess = process.env.TERMINAL_NATIVE_ACCESS;
	process.env.ATLAS_BROKER_API = stubApi;
	process.env.ATLAS_WINDOWS_BROKER_API = stubApi;
	process.env.TERMINAL_NATIVE_ACCESS = nativeAccess;
	try {
		const broker = new BrokerAttachments(
			root,
			() => binding,
			() => {},
		);
		const views = broker.snapshot();
		expect(views).toEqual([{ requestId, binding, writable: true }]);
		expect("clientIdentity" in (views[0] as Record<string, unknown>)).toBe(false);
	} finally {
		if (prevApi === undefined) delete process.env.ATLAS_BROKER_API;
		else process.env.ATLAS_BROKER_API = prevApi;
		if (prevWinApi === undefined) delete process.env.ATLAS_WINDOWS_BROKER_API;
		else process.env.ATLAS_WINDOWS_BROKER_API = prevWinApi;
		if (prevAccess === undefined) delete process.env.TERMINAL_NATIVE_ACCESS;
		else process.env.TERMINAL_NATIVE_ACCESS = prevAccess;
		fs.rmSync(root, { recursive: true, force: true });
	}
});
