import * as path from "node:path";
import { type } from "@oh-my-pi/omptype";
import type { AgentTool } from "@oh-my-pi/pi-agent-core";
import { cfgExtensions, cfgSkillsCustomDirectories } from "@oh-my-pi/pi-coding-agent/extensibility/settings";
import { afterEach, beforeEach, describe, expect, it, spyOn, vi } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { getAgentDir, setAgentDir } from "@oh-my-pi/pi-utils/dirs";
import { asGlobalFetch } from "./helpers/fetch-mock";
import { LeanSessionKit } from "./helpers/sdk-lean-session";
import { restoreEnvValue } from "./helpers/settings-test-state";

const SKILL = "pickup-watch";
const wireMessages = (body: string): Array<{ role: string; content: unknown }> => JSON.parse(body).messages;
const systemPrompt = (body: string) => JSON.stringify(wireMessages(body).filter(message => message.role === "system"));
/** Non-system messages that mention the skill: the notice, and nothing else in these tests. */
const noticeCount = (body: string) =>
	wireMessages(body).filter(message => message.role !== "system" && JSON.stringify(message.content).includes(SKILL))
		.length;

/**
 * Answers every `fetch` with an "ok" completion whose usage reads the prompt cache, so the session's
 * cache stays warm and a mid-session skill change is announced instead of rewriting the system prompt.
 */
function captureCachedFetchBodies(): string[] {
	const bodies: string[] = [];
	const chunk = {
		choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
		usage: {
			prompt_tokens: 101,
			completion_tokens: 1,
			total_tokens: 102,
			prompt_tokens_details: { cached_tokens: 100 },
		},
	};
	spyOn(globalThis, "fetch").mockImplementation(
		asGlobalFetch((_input, init) => {
			bodies.push(String(init?.body ?? ""));
			return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
				headers: { "content-type": "text/event-stream" },
			});
		}),
	);
	return bodies;
}

describe("auto-learn skill notice", () => {
	let kit: LeanSessionKit;
	let cwd: string;
	let originalAgentDir: string;
	let originalClaudeConfigDir: string | undefined;
	let requests: string[];
	const turns = () => requests.filter(body => body.includes('"messages"'));

	beforeEach(() => {
		// Keep the developer's own skills out of discovery: only the managed skill under the fake home exists.
		originalClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
		delete process.env.CLAUDE_CONFIG_DIR;
		delete Bun.env.CLAUDE_CONFIG_DIR;
		originalAgentDir = getAgentDir();
		kit = new LeanSessionKit("omp-skill-notice-", { keys: ["venice"] });
		cwd = kit.dir.join("work");
		fs.mkdirSync(cwd);
		spyOn(os, "homedir").mockReturnValue(kit.dir.path());
		setAgentDir(kit.dir.join(".omp", "agent"));
		requests = captureCachedFetchBodies();
	});

	afterEach(async () => {
		await kit[Symbol.asyncDispose]();
		vi.restoreAllMocks();
		restoreEnvValue("CLAUDE_CONFIG_DIR", originalClaudeConfigDir);
		setAgentDir(originalAgentDir);
	});

	const startSession = (
		sessionManager = SessionManager.inMemory(cwd),
		toolNames?: string[],
		settings = Settings.isolated({ "compaction.enabled": false, "autolearn.enabled": true }),
	) =>
		kit.start({
			cwd,
			agentDir: getAgentDir(),
			sessionManager,
			settings,
			model: getBundledModel("venice", "deepseek-v4-1-flash"),
			skills: undefined,
			...(toolNames ? { toolNames } : {}),
		});

	async function writeSkill(session: AgentSession, action = "create", description = "Poll Apple store pickup") {
		await session.getToolByName("manage_skill")!.execute(`call-${action}`, {
			action,
			name: SKILL,
			description,
			body: "# Pickup watch\n\nPoll the endpoint.",
		});
	}

	/** first turn → create the skill → second turn. */
	async function learnBetweenTurns(session: AgentSession) {
		await session.sendUserMessage("first");
		await writeSkill(session);
		await session.sendUserMessage("second");
	}

	it("announces a changed description of a skill the model already knows", async () => {
		const session = await startSession();
		await learnBetweenTurns(session);
		await writeSkill(session, "update", "Watch Apple store stock and file a deploy ticket");
		await session.sendUserMessage("third");

		const third = turns()[2]!;
		expect(noticeCount(third)).toBe(2);
		expect(JSON.stringify(wireMessages(third).at(-2)?.content)).toContain("file a deploy ticket");
	});

	it("announces an extension-hidden skill only once it is shown again (#21279)", async () => {
		const session = await startSession();
		await session.setSkillHidden(SKILL, true);
		await learnBetweenTurns(session);
		await session.setSkillHidden(SKILL, false);
		await session.sendUserMessage("third");

		const [first, second, third] = turns() as [string, string, string];
		expect(noticeCount(second)).toBe(0);
		expect(noticeCount(third)).toBe(1);
		expect(systemPrompt(second)).toBe(systemPrompt(first));
		expect(systemPrompt(third)).toBe(systemPrompt(first));
	});

	it("does not tell the model a skill it knows is gone when an extension hides it (#21279)", async () => {
		const session = await startSession();
		await learnBetweenTurns(session);
		await session.setSkillHidden(SKILL, true);
		await session.sendUserMessage("third");

		const [, second, third] = turns() as [string, string, string];
		expect(noticeCount(second)).toBe(1);
		// Only the earlier announcement mentions it: no "No longer available" notice was added.
		expect(noticeCount(third)).toBe(1);
	});

	it("sends no notice when no active tool can read skill://", async () => {
		const session = await startSession(undefined, ["edit"]);
		expect(session.getActiveToolNames()).toContain("manage_skill");
		await learnBetweenTurns(session);
		expect(noticeCount(turns()[1]!)).toBe(0);
	});

	it("keeps the system prompt byte-identical and announces once, even across an unrelated rebuild", async () => {
		const session = await startSession();
		await learnBetweenTurns(session);
		await session.proposeHeadRefresh();
		await session.sendUserMessage("third");

		const [first, second, third] = turns() as [string, string, string];
		expect(systemPrompt(first)).not.toContain(SKILL);
		expect(systemPrompt(second)).toBe(systemPrompt(first));
		expect(systemPrompt(third)).toBe(systemPrompt(first));
		expect(noticeCount(second)).toBe(1);
		// Delivered once: the third request replays that notice, it does not add another.
		expect(noticeCount(third)).toBe(1);
	});

	it("keeps removed skill metadata out of the prefix until an explicit refresh", async () => {
		// Regression for the Nov24 captured skill-index removals: automatic discovery
		// must announce the removal without rewriting an already-sent provider prefix.
		const names = ["imagegen", "openai-docs", "review-agent", "skill-creator", "skill-installer"];
		const root = path.join(cwd, ".omp", "skills");
		for (const name of names) {
			const directory = path.join(root, name);
			await fs.promises.mkdir(directory, { recursive: true });
			await Bun.write(
				path.join(directory, "SKILL.md"),
				`---\nname: ${name}\ndescription: Fixture capability\n---\n`,
			);
		}
		const session = await startSession(SessionManager.inMemory(cwd));
		await session.sendUserMessage("first");
		const first = turns()[0] as string;
		for (const name of names) expect(systemPrompt(first)).toContain(name);

		for (const name of names) await fs.promises.rm(path.join(root, name), { recursive: true });
		await session.refreshSkills();
		await session.sendUserMessage("second");
		const second = turns()[1] as string;
		expect(systemPrompt(second)).toBe(systemPrompt(first));
		expect(JSON.parse(second).tools).toEqual(JSON.parse(first).tools);
		const notices = wireMessages(second).filter(message => message.role !== "system");
		for (const name of names) expect(JSON.stringify(notices)).toContain(name);
		for (const name of names) expect(session.skills.some(skill => skill.name === name)).toBe(false);

		// Positive control: an explicit inventory refresh intentionally changes
		// the rendered prefix. The same test distinguishes the two lifecycles.
		await session.reloadContext(false);
		await session.sendUserMessage("third");
		const third = turns()[2] as string;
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
		const session = await startSession(SessionManager.inMemory(cwd), undefined, settings);
		await session.sendUserMessage("first");
		const first = JSON.parse(turns()[0] as string);
		const taskDescription = (body: typeof first): string =>
			body.tools.find((tool: { function: { name: string } }) => tool.function.name === "task").function.description;
		expect(taskDescription(first)).toContain(selector);

		settings.setModelRole("default", `${selector}:medium`);
		await session.sendUserMessage("second");
		const second = JSON.parse(turns()[1] as string);
		expect(second.tools).toEqual(first.tools);
		expect(systemPrompt(turns()[1] as string)).toBe(systemPrompt(turns()[0] as string));

		await session.foldHead();
		await session.sendUserMessage("third");
		const third = JSON.parse(turns()[2] as string);
		expect(taskDescription(third)).toContain(`${selector}:medium`);
		expect(taskDescription(third)).not.toBe(taskDescription(first));
	});

	it("keeps the prefix stable when the settings watcher removes an installed skill source until explicit fold", async () => {
		const root = path.join(kit.dir.path(), "installer-skills");
		const directory = path.join(root, "retired-skill");
		await fs.promises.mkdir(directory, { recursive: true });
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
		const session = await startSession(SessionManager.inMemory(cwd), undefined, settings);
		await session.sendUserMessage("first");
		const first = turns()[0] as string;
		expect(systemPrompt(first)).toContain("retired-skill");

		// Role advertisements stay frozen until a separate prompt refresh absorbs them.
		settings.setModelRole("default", `${selector}:medium`);
		await session.sendUserMessage("second");
		expect(JSON.parse(turns()[1] as string).tools).toEqual(JSON.parse(first).tools);

		const refreshed = Promise.withResolvers<void>();
		const unsubscribe = session.subscribeCommandMetadataChanged(() => refreshed.resolve());
		try {
			cfgSkillsCustomDirectories.override(settings, []);
			await refreshed.promise;
		} finally {
			unsubscribe();
		}
		await session.sendUserMessage("third");
		const third = turns()[2] as string;
		expect(session.skills.some(skill => skill.name === "retired-skill")).toBe(false);
		expect(systemPrompt(third)).toBe(systemPrompt(first));

		await session.foldHead();
		await session.sendUserMessage("fourth");
		const fourth = turns()[3] as string;
		expect(systemPrompt(fourth)).not.toContain("retired-skill");
		expect(systemPrompt(fourth)).not.toBe(systemPrompt(first));
		const fourthTask = JSON.parse(fourth).tools.find(
			(tool: { function: { name: string } }) => tool.function.name === "task",
		);
		expect(fourthTask.function.description).toContain(`${selector}:medium`);
		expect(JSON.parse(fourth).tools).not.toEqual(JSON.parse(first).tools);
	});

	it("keeps skill summaries stable when an installer changes configured extension sources until explicit fold", async () => {
		const directory = path.join(cwd, ".omp", "skills", "investigation-docs");
		await fs.promises.mkdir(directory, { recursive: true });
		const file = path.join(directory, "SKILL.md");
		await Bun.write(file, "---\nname: investigation-docs\ndescription: Previous investigation summary\n---\n");
		const settings = Settings.isolated({ "compaction.enabled": false, "autolearn.enabled": true });
		const session = await startSession(SessionManager.inMemory(cwd), undefined, settings);
		await session.sendUserMessage("first");
		const first = turns()[0] as string;
		expect(systemPrompt(first)).toContain("Previous investigation summary");

		await Bun.write(file, "---\nname: investigation-docs\ndescription: Updated investigation summary\n---\n");
		const extension = path.join(kit.dir.path(), "completion-extension.ts");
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
		const second = turns()[1] as string;
		expect(systemPrompt(second)).toBe(systemPrompt(first));

		await session.foldHead();
		await session.sendUserMessage("third");
		const third = turns()[2] as string;
		expect(systemPrompt(third)).toContain("Updated investigation summary");
		expect(systemPrompt(third)).not.toContain("Previous investigation summary");
		expect(systemPrompt(third)).not.toBe(systemPrompt(first));
	});

	it("keeps a changed mounted-device summary out of the prefix until explicit refresh", async () => {
		const session = await startSession(SessionManager.inMemory(cwd));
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
		await session.foldHead();
		await session.sendUserMessage("first");
		const first = turns()[0] as string;
		expect(systemPrompt(first)).toContain(device.description);

		const updated = { ...device, description: `${device.description} diagnoseDispatch captures failures.` };
		await session.refreshRpcHostTools([updated]);
		await session.sendUserMessage("second");
		const second = turns()[1] as string;
		expect(systemPrompt(second)).toBe(systemPrompt(first));
		expect(JSON.parse(second).tools).toEqual(JSON.parse(first).tools);

		await session.foldHead();
		await session.sendUserMessage("third");
		const third = turns()[2] as string;
		expect(systemPrompt(third)).toContain(updated.description);
		expect(systemPrompt(third)).not.toBe(systemPrompt(first));
	});

	it("does not announce the skill again after a resume", async () => {
		const sessionManager = SessionManager.create(cwd, kit.dir.join("sessions"));
		const session = await startSession(sessionManager);
		await learnBetweenTurns(session);
		await session.dispose();

		const resumed = await startSession(await SessionManager.open(sessionManager.getSessionFile()!));
		await resumed.sendUserMessage("third");

		const [first, , third] = turns() as [string, string, string];
		// The cache is still warm, so the resume keeps the persisted head: the skill stays out of the prompt
		// and the earlier notice is replayed, not repeated.
		expect(systemPrompt(third)).toBe(systemPrompt(first));
		expect(noticeCount(third)).toBe(1);
	});
});
