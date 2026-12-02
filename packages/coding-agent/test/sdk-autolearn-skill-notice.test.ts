import { afterEach, beforeEach, describe, expect, it, spyOn, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type } from "@oh-my-pi/omptype";
import type { AgentTool } from "@oh-my-pi/pi-agent-core";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { cfgExtensions, cfgSkillsCustomDirectories } from "@oh-my-pi/pi-coding-agent/extensibility/settings";
import { createAgentSession } from "@oh-my-pi/pi-coding-agent/sdk";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { removeWithRetries } from "@oh-my-pi/pi-utils";
import { getAgentDir, setAgentDir } from "@oh-my-pi/pi-utils/dirs";
import { asGlobalFetch } from "./helpers/fetch-mock";
import { restoreEnvValue } from "./helpers/settings-test-state";

const SKILL = "pickup-watch";

function sseDone(): Response {
	const chunk = {
		id: "gen-1",
		object: "chat.completion.chunk",
		created: 0,
		model: "deepseek-v4-1-flash",
		choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
		usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
	};
	return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
		status: 200,
		headers: { "content-type": "text/event-stream" },
	});
}

function wireMessages(body: string): Array<{ role: string; content: unknown }> {
	return JSON.parse(body).messages;
}

function systemPrompt(body: string): string {
	return JSON.stringify(wireMessages(body).filter(message => message.role === "system"));
}

/** Non-system messages that mention the skill: the notice, and nothing else in these tests. */
function noticeCount(body: string): number {
	return wireMessages(body).filter(
		message => message.role !== "system" && JSON.stringify(message.content).includes(SKILL),
	).length;
}

describe("auto-learn skill notice", () => {
	const sessions: AgentSession[] = [];
	let tempHome: string;
	let tempCwd: string;
	let originalAgentDir: string;
	let originalClaudeConfigDir: string | undefined;
	let bodies: string[];

	beforeEach(async () => {
		// Keep the developer's own skills out of discovery: only the managed skill under the fake home exists.
		originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
		delete process.env.CLAUDE_CONFIG_DIR;
		delete Bun.env.CLAUDE_CONFIG_DIR;
		originalAgentDir = getAgentDir();
		tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "omp-skill-notice-"));
		tempCwd = path.join(tempHome, "work");
		await fs.mkdir(tempCwd, { recursive: true });
		spyOn(os, "homedir").mockReturnValue(tempHome);
		setAgentDir(path.join(tempHome, ".omp", "agent"));
		bodies = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(
			asGlobalFetch((_input, init) => {
				const body = String(init?.body ?? "");
				if (body.includes('"messages"')) bodies.push(body);
				return sseDone();
			}),
		);
	});

	afterEach(async () => {
		for (const session of sessions.splice(0)) await session.dispose();
		vi.restoreAllMocks();
		restoreEnvValue("CLAUDE_CONFIG_DIR", originalClaudeConfigDir);
		setAgentDir(originalAgentDir);
		await removeWithRetries(tempHome);
	});

	async function startSession(
		sessionManager: SessionManager,
		toolNames?: string[],
		settings = Settings.isolated({ "compaction.enabled": false, "autolearn.enabled": true }),
	): Promise<AgentSession> {
		const model = getBundledModel("venice", "deepseek-v4-1-flash");
		const authStorage = await AuthStorage.create(path.join(tempHome, "auth.db"));
		authStorage.keys.setRuntime(model.provider, "test-key");
		const { session } = await createAgentSession({
			cwd: tempCwd,
			agentDir: getAgentDir(),
			sessionManager,
			authStorage,
			modelRegistry: new ModelRegistry(authStorage, path.join(tempHome, "models.yml")),
			settings,
			model,
			disableExtensionDiscovery: true,
			contextFiles: [],
			promptTemplates: [],
			slashCommands: [],
			enableMCP: false,
			enableLsp: false,
			skipPythonPreflight: true,
			...(toolNames ? { toolNames } : {}),
		});
		sessions.push(session);
		return session;
	}

	async function createSkill(
		session: AgentSession,
		action: "create" | "update" = "create",
		description = "Poll Apple store pickup availability",
	): Promise<void> {
		const tool = session.getToolByName("manage_skill");
		if (!tool) throw new Error("manage_skill is not registered");
		await tool.execute(`call-${action}`, {
			action,
			name: SKILL,
			description,
			body: "# Pickup watch\n\nPoll the endpoint.",
		});
	}

	it("announces a changed description of a skill the model already knows", async () => {
		const session = await startSession(SessionManager.inMemory(tempCwd));
		await session.sendUserMessage("first");
		await createSkill(session);
		await session.sendUserMessage("second");
		await createSkill(session, "update", "Watch Apple store stock and file a deploy ticket");
		await session.sendUserMessage("third");

		const third = bodies[2] as string;
		expect(noticeCount(third)).toBe(2);
		expect(JSON.stringify(wireMessages(third).at(-2)?.content)).toContain("file a deploy ticket");
		expect(systemPrompt(third)).toBe(systemPrompt(bodies[0] as string));
	});

	it("sends no notice when no active tool can read skill://", async () => {
		const session = await startSession(SessionManager.inMemory(tempCwd), ["edit"]);
		expect(session.getActiveToolNames()).toContain("manage_skill");
		await session.sendUserMessage("first");
		await createSkill(session);
		await session.sendUserMessage("second");

		expect(noticeCount(bodies[1] as string)).toBe(0);
	});

	it("keeps the system prompt byte-identical and announces the skill once in the transcript", async () => {
		const session = await startSession(SessionManager.inMemory(tempCwd));
		await session.sendUserMessage("first");
		await createSkill(session);
		await session.sendUserMessage("second");
		await session.sendUserMessage("third");

		const [first, second, third] = bodies as [string, string, string];
		expect(systemPrompt(first)).not.toContain(SKILL);
		expect(systemPrompt(second)).toBe(systemPrompt(first));
		expect(noticeCount(second)).toBe(1);
		// Delivered once: the third request replays that notice, it does not add another.
		expect(noticeCount(third)).toBe(1);
	});

	it("keeps the announced skill out of the system prompt across an unrelated rebuild", async () => {
		const session = await startSession(SessionManager.inMemory(tempCwd));
		await session.sendUserMessage("first");
		await createSkill(session);
		await session.sendUserMessage("second");
		await session.refreshBaseSystemPrompt();
		await session.sendUserMessage("third");

		const [first, , third] = bodies as [string, string, string];
		expect(systemPrompt(third)).toBe(systemPrompt(first));
		expect(noticeCount(third)).toBe(1);
	});

	it("keeps removed skill metadata out of the prefix until an explicit refresh", async () => {
		// Regression for the Nov24 captured skill-index removals: automatic discovery
		// must announce the removal without rewriting an already-sent provider prefix.
		const names = ["imagegen", "openai-docs", "review-agent", "skill-creator", "skill-installer"];
		const root = path.join(tempCwd, ".omp", "skills");
		for (const name of names) {
			const directory = path.join(root, name);
			await fs.mkdir(directory, { recursive: true });
			await Bun.write(
				path.join(directory, "SKILL.md"),
				`---\nname: ${name}\ndescription: Fixture capability\n---\n`,
			);
		}
		const session = await startSession(SessionManager.inMemory(tempCwd));
		await session.sendUserMessage("first");
		const first = bodies[0] as string;
		for (const name of names) expect(systemPrompt(first)).toContain(name);

		for (const name of names) await fs.rm(path.join(root, name), { recursive: true });
		await session.reloadSkills();
		await session.sendUserMessage("second");
		const second = bodies[1] as string;
		expect(systemPrompt(second)).toBe(systemPrompt(first));
		expect(JSON.parse(second).tools).toEqual(JSON.parse(first).tools);
		const notices = wireMessages(second).filter(message => message.role !== "system");
		for (const name of names) expect(JSON.stringify(notices)).toContain(name);
		for (const name of names) expect(session.skills.some(skill => skill.name === name)).toBe(false);

		// Positive control: an explicit inventory refresh intentionally changes
		// the rendered prefix. The same test distinguishes the two lifecycles.
		await session.refreshSkills();
		await session.sendUserMessage("third");
		const third = bodies[2] as string;
		expect(systemPrompt(third)).not.toBe(systemPrompt(first));
		for (const name of names) expect(systemPrompt(third)).not.toContain(name);
	});

	it("holds a default-role effort suffix out of tool definitions until explicit refresh", async () => {
		const selector = "venice/deepseek-v4-1-flash";
		const settings = Settings.isolated({
			"compaction.enabled": false,
			"autolearn.enabled": true,
			"task.perCallModel": "on",
			modelRoles: { default: selector },
		});
		const session = await startSession(SessionManager.inMemory(tempCwd), undefined, settings);
		await session.sendUserMessage("first");
		const first = JSON.parse(bodies[0] as string);
		const taskDescription = (body: typeof first): string =>
			body.tools.find((tool: { function: { name: string } }) => tool.function.name === "task").function.description;
		expect(taskDescription(first)).toContain(selector);

		settings.setModelRole("default", `${selector}:medium`);
		await session.sendUserMessage("second");
		const second = JSON.parse(bodies[1] as string);
		expect(second.tools).toEqual(first.tools);
		expect(systemPrompt(bodies[1] as string)).toBe(systemPrompt(bodies[0] as string));

		await session.refreshBaseSystemPrompt();
		await session.sendUserMessage("third");
		const third = JSON.parse(bodies[2] as string);
		expect(taskDescription(third)).toContain(`${selector}:medium`);
		expect(taskDescription(third)).not.toBe(taskDescription(first));
	});

	it("rebuilds the prefix when the settings watcher removes an installed skill source", async () => {
		const root = path.join(tempHome, "installer-skills");
		const directory = path.join(root, "retired-skill");
		await fs.mkdir(directory, { recursive: true });
		await Bun.write(
			path.join(directory, "SKILL.md"),
			"---\nname: retired-skill\ndescription: Installed-source fixture\n---\n",
		);
		const selector = "venice/deepseek-v4-1-flash";
		const settings = Settings.isolated({
			"compaction.enabled": false,
			"autolearn.enabled": true,
			"task.perCallModel": "on",
			"skills.customDirectories": [root],
			modelRoles: { default: selector },
		});
		const session = await startSession(SessionManager.inMemory(tempCwd), undefined, settings);
		await session.sendUserMessage("first");
		const first = bodies[0] as string;
		expect(systemPrompt(first)).toContain("retired-skill");

		// Role advertisements stay frozen until a separate prompt refresh absorbs them.
		settings.setModelRole("default", `${selector}:medium`);
		await session.sendUserMessage("second");
		expect(JSON.parse(bodies[1] as string).tools).toEqual(JSON.parse(first).tools);

		const refreshed = Promise.withResolvers<void>();
		const unsubscribe = session.subscribeCommandMetadataChanged(() => refreshed.resolve());
		try {
			// Same effective configuration mutation as the Nov24 managed install.
			// Do not call refreshSkills/refreshBaseSystemPrompt directly.
			cfgSkillsCustomDirectories.override(settings, []);
			await refreshed.promise;
		} finally {
			unsubscribe();
		}
		await session.sendUserMessage("third");
		const third = bodies[2] as string;
		expect(session.skills.some(skill => skill.name === "retired-skill")).toBe(false);
		expect(systemPrompt(third)).not.toContain("retired-skill");
		expect(systemPrompt(third)).not.toBe(systemPrompt(first));
		const thirdTask = JSON.parse(third).tools.find(
			(tool: { function: { name: string } }) => tool.function.name === "task",
		);
		expect(thirdTask.function.description).toContain(`${selector}:medium`);
		expect(JSON.parse(third).tools).not.toEqual(JSON.parse(first).tools);
	});

	it("refreshes skill summaries when an installer changes configured extension sources", async () => {
		const directory = path.join(tempCwd, ".omp", "skills", "investigation-docs");
		await fs.mkdir(directory, { recursive: true });
		const file = path.join(directory, "SKILL.md");
		await Bun.write(file, "---\nname: investigation-docs\ndescription: Previous investigation summary\n---\n");
		const settings = Settings.isolated({ "compaction.enabled": false, "autolearn.enabled": true });
		const session = await startSession(SessionManager.inMemory(tempCwd), undefined, settings);
		await session.sendUserMessage("first");
		const first = bodies[0] as string;
		expect(systemPrompt(first)).toContain("Previous investigation summary");

		// The installer changes extension settings; its discovery refresh also
		// picks up skill metadata changed on disk, without an owner /reload.
		await Bun.write(file, "---\nname: investigation-docs\ndescription: Updated investigation summary\n---\n");
		const extension = path.join(tempHome, "completion-extension.ts");
		await Bun.write(extension, "export default function extension() {}\n");
		const refreshed = Promise.withResolvers<void>();
		const unsubscribe = session.subscribeCommandMetadataChanged(() => refreshed.resolve());
		try {
			cfgExtensions.override(settings, [extension]);
			await refreshed.promise;
		} finally {
			unsubscribe();
		}
		await session.sendUserMessage("second");
		const second = bodies[1] as string;
		expect(systemPrompt(second)).toContain("Updated investigation summary");
		expect(systemPrompt(second)).not.toContain("Previous investigation summary");
		expect(systemPrompt(second)).not.toBe(systemPrompt(first));
	});

	it("keeps a changed mounted-device summary out of the prefix until explicit refresh", async () => {
		const session = await startSession(SessionManager.inMemory(tempCwd));
		const device: AgentTool = {
			name: "completion_validate",
			label: "Completion validation",
			description: "Inspect validation evidence.",
			loadMode: "discoverable",
			parameters: type({}),
			async execute() {
				return { content: [{ type: "text", text: "Fixture validation evidence" }] };
			},
		};
		await session.refreshRpcHostTools([device]);
		await session.refreshBaseSystemPrompt();
		await session.sendUserMessage("first");
		const first = bodies[0] as string;
		expect(systemPrompt(first)).toContain(device.description);

		const updated = { ...device, description: `${device.description} diagnoseDispatch captures failures.` };
		await session.refreshRpcHostTools([updated]);
		await session.sendUserMessage("second");
		const second = bodies[1] as string;
		expect(systemPrompt(second)).toBe(systemPrompt(first));
		expect(JSON.parse(second).tools).toEqual(JSON.parse(first).tools);

		await session.refreshBaseSystemPrompt();
		await session.sendUserMessage("third");
		const third = bodies[2] as string;
		expect(systemPrompt(third)).toContain(updated.description);
		expect(systemPrompt(third)).not.toBe(systemPrompt(first));
	});

	it("does not announce the skill again after a resume", async () => {
		const sessionManager = SessionManager.create(tempCwd, path.join(tempHome, "sessions"));
		const session = await startSession(sessionManager);
		await session.sendUserMessage("first");
		await createSkill(session);
		await session.sendUserMessage("second");
		const sessionFile = sessionManager.getSessionFile();
		if (!sessionFile) throw new Error("Expected a persisted session file");
		await session.dispose();
		sessions.splice(sessions.indexOf(session), 1);

		const resumed = await startSession(await SessionManager.open(sessionFile));
		await resumed.sendUserMessage("third");

		const third = bodies[2] as string;
		// A resume rebuilds the prompt from disk, so the skill is listed there now (one cache miss, by design).
		expect(systemPrompt(third)).toContain(SKILL);
		expect(noticeCount(third)).toBe(1);
	});
});
