import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Native module-loading boundary probe: set the disposable profile before loading
// modules from the caller-selected checkout; never import the installed CLI.
const source = resolve(Bun.argv[2] ?? "");
if (!Bun.argv[2]) throw new Error("Usage: bun completion-boundary.ts FORK_CHECKOUT");
const dir = await mkdtemp(join(tmpdir(), "completion-boundary-"));
const oldProfile = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = join(dir, "profile");
await mkdir(process.env.PI_CODING_AGENT_DIR, { recursive: true });
const { Agent } = await import(join(source, "node_modules/@oh-my-pi/pi-agent-core/src/agent.ts"));
const { AgentSession } = await import(join(source, "packages/coding-agent/src/session/agent-session.ts"));
const { ExtensionRunner } = await import(join(source, "packages/coding-agent/src/extensibility/extensions/runner.ts"));
const { AuthStorage } = await import(join(source, "packages/coding-agent/src/session/auth-storage.ts"));
const { SessionManager } = await import(join(source, "packages/coding-agent/src/session/session-manager.ts"));
const { Settings } = await import(join(source, "packages/coding-agent/src/config/settings.ts"));
const { ModelRegistry } = await import(join(source, "packages/coding-agent/src/config/model-registry.ts"));
const { sharedSkillDescriptionStore } = await import(join(source, "packages/coding-agent/src/extensibility/skill-descriptions.ts"));
const auth = await AuthStorage.create(":memory:");
const manager = SessionManager.create(dir, join(dir, "sessions"));
const settings = Settings.isolated({"compaction.enabled": false});
const registry = new ModelRegistry(auth, undefined, {cacheDbPath: ":memory:"});
const runner = new ExtensionRunner([], {}, dir, manager, registry, undefined, settings);
const agent = new Agent({initialState: {systemPrompt: [], tools: []}});
const session = new AgentSession({agent, sessionManager: manager, settings, modelRegistry: registry, extensionRunner: runner});
const { TaskTool } = await import(join(source, "packages/coding-agent/src/task/index.ts"));
const { resolveEffectiveSubagentPolicy, withCompletionValidatorRole } = await import(join(source, "packages/coding-agent/src/task/structured-subagent.ts"));
const active = [{name: "work", tasks: [{content: "requirement", status: "pending"}]}];
const done = [{name: "work", tasks: [{content: "requirement", status: "completed"}]}];
try {
  const native = runner.createContext().completionValidation;
  assert.ok(native);
  assert.equal(native.capabilities().taskAvailable, false);
  session.setTodoPhases(active);
  assert.throws(() => session.setTodoPhases(done), /completion-validation-required/);
  assert.deepEqual(session.getTodoPhases(), active);
  assert.throws(() => session.commitTodoPhases([]), /completion-validation-required/);
  assert.deepEqual(session.getTodoPhases(), active);
  const observed: unknown[] = [];
  native.setGate((before: unknown, after: unknown) => { observed.push([before, after]); return true; });
  session.commitTodoPhases(done);
  assert.deepEqual(observed, [[active, done]]);
  assert.deepEqual(session.getTodoPhases(), done);
  // Exercise the actual re-discovery boundary after TaskTool construction, without a model.
  const roleDir = join(process.env.PI_CODING_AGENT_DIR!, "agents");
  const projectDir = join(dir, "project");
  await mkdir(roleDir, {recursive: true});
  await mkdir(projectDir, {recursive: true});
  const rolePath = join(roleDir, "completion_validator.md");
  const roleText = "---\nname: completion_validator\ndescription: Independent review\nblocking: true\nspawns: []\n---\nTrusted instructions.\n";
  await writeFile(rolePath, roleText);
  const role = {path: rolePath, sha256: createHash("sha256").update(roleText).digest("hex")};
  const taskSession = {cwd: projectDir, settings, getSessionSpawns: () => undefined};
  const taskTool = await TaskTool.create(taskSession);
  taskTool.assertCompletionValidator(role);
  const request = {session: taskSession, invocationKind: "task", assignment: "Review", agent: "completion_validator"};
  const resolveBound = () => withCompletionValidatorRole(role, () => resolveEffectiveSubagentPolicy(request));
  const policy = await resolveBound();
  assert.equal(policy.effectiveAgent.systemPrompt.trim(), "Trusted instructions.");
  assert.deepEqual(policy.effectiveAgent.spawns, []);
  await mkdir(join(projectDir, ".omp", "agents"), {recursive: true});
  await writeFile(join(projectDir, ".omp", "agents", "completion_validator.md"), roleText.replace("Trusted instructions", "Untrusted override"));
  taskTool.assertCompletionValidator(role); // The construction-time cache still passes.
  await assert.rejects(resolveBound, /provenance\/policy refused/);
  await rm(join(projectDir, ".omp", "agents", "completion_validator.md"));
  const again = await resolveBound();
  assert.deepEqual(again.effectiveAgent.spawns, []);
  await writeFile(rolePath, roleText.replace("Trusted instructions", "Modified instructions"));
  await assert.rejects(resolveBound, /provenance\/policy refused/);
  console.log(JSON.stringify({nativeSetter: true, nativeCommit: true, trustedRoleProvenance: true, noSpawn: true, modelCalls: 0}));
} finally {
  await session.dispose();
  await manager.close();
  auth.close();
  await sharedSkillDescriptionStore()?.close();
  if (oldProfile === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = oldProfile;
  await rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50});
}
