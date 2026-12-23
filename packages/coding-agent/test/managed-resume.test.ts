import { expect, test } from "bun:test";
import * as fs from "node:fs";
import { TempDir } from "@oh-my-pi/pi-utils";

// Run the real CLI handoff in an isolated child: a successful attach must exit,
// not fall through to opening the journal or creating a second writer.
test("managed picker preserves the displayed generation, path and takeover across foreground attach", async () => {
	using dir = TempDir.createSync("managed-resume-");
	const python = Bun.which("python3") ?? Bun.which("python");
	if (!python) throw new Error("Managed launch tests require Python");
	const helper = dir.join("session_cli.py");
	const file = dir.join("saved history.jsonl");
	const id = crypto.randomUUID();
	const row = { sessionId: id, generation: crypto.randomUUID(), compatible: true, brokerId: "123456abcdef" };
	await Bun.write(file, "history");
	await Bun.write(
		helper,
		`import sys,json,os
if sys.argv[1]=='resume-targets': print(os.environ['TARGETS'])
else:
 print(json.dumps(sys.argv[1:]),flush=True)
 sys.exit(17)
`,
	);
	const code = `import {managedResume} from ${JSON.stringify(new URL("../src/cli/managed-resume.ts", import.meta.url).href)};
const reader = managedResume(true, () => {});
const rows = reader.listing({sessions:[{id:process.env.ID}],complete:Promise.resolve([{id:process.env.ID}])});
console.log(rows.sessions[0].recoveryAction,(await rows.complete)[0].recoveryAction);
try { await reader.route(process.env.ID,process.env.FILE); console.log('cold'); } catch (e) { console.log(e.message); }`;
	const run = (targets: unknown[], attachOnly = true, takeover = true) =>
		Bun.spawnSync([process.execPath, "-e", code], {
			env: {
				...process.env,
				TERMINAL_BROKER_SESSION_ID: "",
				ATLAS_HOST_ROOT: "",
				ID: id,
				FILE: file,
				TARGETS: JSON.stringify(targets),
				OMP_MANAGED_RESUME: JSON.stringify([python, "-I", helper]),
				OMP_MANAGED_ATTACH_ONLY: attachOnly ? "1" : "",
				OMP_MANAGED_TAKEOVER: takeover ? "1" : "",
			},
			windowsHide: true,
		});
	const attached = run([row]);
	expect(attached.stderr.toString()).toBe("");
	expect(attached.exitCode).toBe(17);
	const lines = attached.stdout.toString().trim().split(/\r?\n/);
	expect(lines[0]).toBe("Attach Attach");
	expect(JSON.parse(lines[1]!)).toEqual([
		"resume-attach",
		row.brokerId,
		row.generation,
		id,
		fs.realpathSync(file),
		"--takeover",
	]);
	expect(run([{ ...row, compatible: false }]).stdout.toString()).toContain(`asess attach ${row.brokerId}`);
	expect(run([row, row]).stdout.toString()).toContain("Multiple background terminals");
	expect(run([row], false).stdout.toString()).toContain("Cannot apply startup actions");
	expect(run([]).stdout.toString()).toContain("--takeover requires");
	expect(run([], true, false).stdout.toString()).toContain("cold");
}, process.platform === "win32" ? 60000 : 15000);
