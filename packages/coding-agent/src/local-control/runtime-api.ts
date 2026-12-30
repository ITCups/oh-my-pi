import { logger } from "@oh-my-pi/pi-utils";
import { NativeDialogBroker, type HostBinding } from "./dialogs";
import { NativeAttachments } from "./attachments";
import * as fs from "node:fs";
import * as path from "node:path";
import { NativeIdleController, nativeIdleInterval } from "./idle-controller";
import { BrokerAttachments, WindowsAttachments } from "./windows-attachments";
import { privatePath, windowsNative } from "./platform-security";
import type { AgentModelChange } from "../session/agent-session-handle";
import type { ConfiguredThinkingLevel } from "../utils/render-utils";

/** Local host API v1. One owning interactive session per process, no transport globals. */
export const nativeControlApiVersion = 1;
let current: NativeDialogBroker | undefined;
let hostSession: NativePromptSession | undefined;
let hostModelControls: NativeModelControls | undefined;
let stopHost: (() => Promise<void>) | undefined;
let stopRequested = false;
let attachments: NativeAttachments | BrokerAttachments | undefined;
let transitionDepth = 0;
const idle = new NativeIdleController({ now: idleNow, every: nativeIdleInterval });
let activityUnsubscribe: (() => void) | undefined;

function idleNow(): number {
	if (process.platform === "win32") {
		const value = windowsNative().native("clock");
		if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Native boot clock unavailable");
		return value;
	}
	// CLOCK_BOOTTIME includes suspend, unlike performance.now() on Linux.
	const now = Number.parseFloat(fs.readFileSync("/proc/uptime", "utf8")) * 1000;
	if (!Number.isFinite(now) || now < 0) throw new Error("Host boot clock unavailable");
	return now;
}

export function recordNativeActivity(): void {
	idle.activity();
}

export function assertNativePromptAdmission(session: unknown): void {
	if (!hostSession || session !== hostSession) return;
	if (stopRequested) throw new Error("Persistent native host is stopping");
	if (process.env.ATLAS_HOST_ROOT) hostSession.sessionManager.requireExclusiveOwnership?.();
	recordNativeActivity();
}

export function nativeIdleState() {
	return idle.state();
}

export function setNativeIdleProbe(binding: HostBinding, probe: () => boolean): void {
	if (current?.binding.generation !== binding.generation) throw new Error("Stale idle probe");
	let continuity: string | undefined;
	let scopeContinuity: string | undefined;
	const eligible = () => {
		if (
			stopRequested ||
			transitionDepth ||
			!current ||
			!hostSession ||
			!attachments ||
			hostSession.sessionManager.getSessionId() !== current.binding.sessionId ||
			hostSession.nativeIdleEvidence?.() !== "idle" ||
			current.snapshot().length ||
			!probe() ||
			attachments.attendance()
		)
			return false;
		const root = process.env.ATLAS_HOST_ROOT,
			probePath = process.env.ATLAS_SCOPE_PROBE;
		if (!root || (process.platform !== "win32" && !probePath)) return false;
		const observationPath = path.join(root, "control", "observation.json");
		const stat = fs.lstatSync(observationPath);
		if (process.platform === "win32") privatePath(observationPath, "file");
		else if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || stat.mode & 0o077)
			return false;
		if (stat.size > 4096) return false;
		const observation = JSON.parse(fs.readFileSync(observationPath, "utf8"));
		const age = idleNow() - observation.observed_at * 1000;
		if (
			observation.schema_version !== 1 ||
			typeof observation.observed_at !== "number" ||
			!observation.binding ||
			observation.binding.machine !== binding.machine ||
			observation.binding.sessionId !== binding.sessionId ||
			observation.binding.generation !== binding.generation ||
			observation.process_id !== process.pid ||
			!Number.isFinite(age) ||
			age < -20 ||
			age > 10000 ||
			typeof observation.continuity_id !== "string" ||
			!/^[a-f0-9-]{36}$/.test(observation.continuity_id)
		)
			return false;
		if (continuity !== observation.continuity_id) {
			continuity = observation.continuity_id;
			recordNativeActivity();
		}
		if (process.platform === "win32") {
			const scope = windowsNative().native("infrastructure", root, String(process.pid));
			if (
				!scope ||
				typeof scope !== "object" ||
				!("eligible" in scope) ||
				typeof scope.eligible !== "boolean" ||
				!("continuity" in scope) ||
				typeof scope.continuity !== "string" ||
				!("workEpoch" in scope) ||
				typeof scope.workEpoch !== "number" ||
				!Number.isSafeInteger(scope.workEpoch) ||
				scope.workEpoch < 0
			)
				return false;
			const proof = `${scope.continuity}:${scope.workEpoch}`;
			if (scopeContinuity !== proof) {
				scopeContinuity = proof;
				recordNativeActivity();
			}
			return scope.eligible && attachments.attendance() === 0;
		}
		const result = Bun.spawnSync(["python3", probePath!, path.join(root, "host.json")], {
			stdout: "pipe",
			stderr: "ignore",
			timeout: 6000,
		});
		return (
			result.exitCode === 0 &&
			result.stdout.toString().trim() === "infrastructure_only" &&
			attachments.attendance() === 0
		);
	};
	idle.start(eligible);
}

export function requestNativeIdleStop(binding: HostBinding, epoch: number): boolean {
	if (
		stopRequested ||
		current?.binding.generation !== binding.generation ||
		current.binding.sessionId !== binding.sessionId ||
		current.binding.machine !== binding.machine
	)
		return false;
	return idle.admit(epoch, () => {
		if (attachments instanceof BrokerAttachments) {
			if (!attachments.stopIfIdle(binding)) return false;
			stopRequested = true;
			current!.cancelPending();
		} else {
			requestNativeStop(binding);
		}
		return true;
	});
}

/** Native SDK transition hook, restricted to the owning interactive session. */
export function fenceNativeSessionTransition(session: unknown): (() => void) | undefined {
	if (!hostSession || session !== hostSession) return undefined;
	assertNativePromptAdmission(session);
	const releaseHistory = hostSession.sessionManager.retainExclusiveOwnership?.();
	const root = process.env.ATLAS_HOST_ROOT;
	let createdMarker = false;
	try {
		if (root && !transitionDepth) {
			fs.writeFileSync(path.join(root, "transition.json"), JSON.stringify({ binding: current?.binding }) + "\n", {
				mode: 0o600,
				flag: "wx",
			});
			createdMarker = true;
		}
		attachments?.suspend();
	} catch (error) {
		try {
			if (createdMarker) fs.unlinkSync(path.join(root!, "transition.json"));
		} finally {
			releaseHistory?.();
		}
		throw error;
	}
	transitionDepth++;
	return () => {
		try {
			transitionDepth--;
			attachments?.release();
			if (root && !transitionDepth) {
				try {
					fs.unlinkSync(path.join(root, "transition.json"));
				} catch {
					logger.error("native-control transition marker cleanup failed; force-stop remains unavailable");
				}
			}
		} finally {
			releaseHistory?.();
		}
	};
}

export function nativeAttachmentState() {
	if (!attachments) return { supported: false, takeoverView: false, views: [] };
	const views = attachments.snapshot();
	return { supported: true, takeoverView: attachments.takeoverViewSupported, views };
}

/** Minimal public AgentSession boundary, supplied by the owning TUI controller. */
export interface NativePromptSession {
	sessionManager: {
		getSessionId(): string;
		requireExclusiveOwnership?(): void;
		retainExclusiveOwnership?(): (() => void) | undefined;
	};
	nativeIdleEvidence?(): "idle" | "busy" | "unknown";
	asyncJobManager?: { onJobSettled(listener: () => void): () => void };
	prompt(
		text: string,
		options: {
			streamingBehavior: "followUp" | "steer";
			expandPromptTemplates: true;
			runCommands: boolean;
			throwOnDrop: true;
			onPromptAdmitted(): void;
		},
	): Promise<boolean>;
	abort(): Promise<void>;
	withQueueDrainPaused?(operation: () => Promise<void>): Promise<void>;
	compact(instructions?: string): Promise<unknown>;
	applyAgentModelChange(change: AgentModelChange): Promise<unknown>;
	getAvailableEffortSelectors(): ConfiguredThinkingLevel[];
	getPendingModelSwitch?(): { model: string; thinkingLevel?: ConfiguredThinkingLevel } | null;
}

type NativeModelControls = Pick<NativePromptSession, "applyAgentModelChange" | "getPendingModelSwitch"> & {
	clearPendingModelSwitch(): void;
};

export function bindNativeControlSession(
	session: NativePromptSession,
	stop: () => Promise<void>,
	modelControls?: NativeModelControls,
): void {
	if (process.env.ATLAS_HOST_ROOT) {
		if (!session.sessionManager.requireExclusiveOwnership || !session.sessionManager.retainExclusiveOwnership)
			throw new Error("Native history ownership API required");
		session.sessionManager.requireExclusiveOwnership();
	}
	hostSession = session;
	hostModelControls = modelControls;
	stopHost = stop;
	activityUnsubscribe?.();
	activityUnsubscribe = session.asyncJobManager?.onJobSettled(recordNativeActivity);
}

function requireNativeSession(binding: HostBinding): NativePromptSession {
	if (
		stopRequested ||
		!current ||
		!hostSession ||
		current.binding.machine !== binding.machine ||
		current.binding.sessionId !== binding.sessionId ||
		current.binding.generation !== binding.generation ||
		hostSession.sessionManager.getSessionId() !== binding.sessionId
	)
		throw new Error("Stale native session binding");
	return hostSession;
}

/** Read the owning interactive session's deferred selection without changing it. */
export function nativePendingModelSwitch(
	binding?: HostBinding,
): { model: string; thinkingLevel?: ConfiguredThinkingLevel } | null {
	const session = binding ? requireNativeSession(binding) : hostSession;
	if (!current || stopRequested || session?.sessionManager.getSessionId() !== current.binding.sessionId) return null;
	return (hostModelControls ?? session)?.getPendingModelSwitch?.() ?? null;
}

/** Resolves at native admission, not model or turn completion. */
export async function queueNativeInput(
	binding: HostBinding,
	text: string,
	options?: { streamingBehavior?: "followUp" | "steer"; allowCommands?: boolean },
): Promise<void> {
	const session = requireNativeSession(binding);
	const admitted = Promise.withResolvers<void>();
	let accepted = false;
	session
		.prompt(text, {
			streamingBehavior: options?.streamingBehavior ?? "followUp",
			expandPromptTemplates: true,
			runCommands: options?.allowCommands !== false,
			throwOnDrop: true,
			onPromptAdmitted: () => {
				accepted = true;
				admitted.resolve();
			},
		})
		.then(() => {
			if (!accepted) admitted.reject(new Error("Native prompt was not admitted"));
		}, admitted.reject);
	await admitted.promise;
}

export function steerNativeInput(binding: HostBinding, text: string): Promise<void> {
	return queueNativeInput(binding, text, { streamingBehavior: "steer" });
}

export async function cancelNativeTurn(binding: HostBinding): Promise<void> {
	const session = requireNativeSession(binding);
	current!.cancelPending();
	await session.abort();
}

export async function compactNativeSession(binding: HostBinding, instructions?: string): Promise<void> {
	await requireNativeSession(binding).compact(instructions);
}

export async function setNativeModel(
	binding: HostBinding,
	modelSelector: string,
	options?: { immediate?: boolean },
): Promise<void> {
	const session = requireNativeSession(binding);
	const controls = hostModelControls;
	const apply = async () => {
		if (options?.immediate === true) {
			// Abort emits the old turn's end and can drain input: discard its pending selection first.
			controls?.clearPendingModelSwitch();
			await session.abort();
			if (requireNativeSession(binding) !== session || hostModelControls !== controls) {
				throw new Error("Stale native session binding");
			}
		}
		await (controls ?? session).applyAgentModelChange({ kind: "native", patterns: [modelSelector] });
	};
	if (options?.immediate === true && session.withQueueDrainPaused) await session.withQueueDrainPaused(apply);
	else await apply();
}

export async function setNativeThinkingLevel(binding: HostBinding, level: ConfiguredThinkingLevel): Promise<void> {
	const session = requireNativeSession(binding);
	if (!session.getAvailableEffortSelectors().includes(level)) throw new Error("Unsupported thinking level");
	await session.applyAgentModelChange({ effort: level });
}

/** Fence suspended admission/interrupt continuations before acknowledging Stop. */
export function requestNativeStop(binding: HostBinding): void {
	if (
		!current ||
		!hostSession ||
		!stopHost ||
		current.binding.machine !== binding.machine ||
		current.binding.sessionId !== binding.sessionId ||
		current.binding.generation !== binding.generation ||
		hostSession.sessionManager.getSessionId() !== binding.sessionId
	)
		throw new Error("Stale or unsupported native stop");
	if (attachments instanceof BrokerAttachments) attachments.stop(binding);
	stopRequested = true;
	current.cancelPending();
}

/** Explicit owner Stop closes native dialogs and runs the native teardown, not idle-only shutdown. */
export async function stopNativeHost(binding: HostBinding): Promise<void> {
	if (
		!current ||
		!hostSession ||
		!stopHost ||
		current.binding.machine !== binding.machine ||
		current.binding.sessionId !== binding.sessionId ||
		current.binding.generation !== binding.generation ||
		hostSession.sessionManager.getSessionId() !== binding.sessionId
	)
		throw new Error("Stale or unsupported native stop");
	current.close();
	await stopHost();
}

function isBrokerHost(root: string): boolean {
	if (process.platform === "win32") return true;
	if (process.env.TERMINAL_NATIVE_ACCESS) return true;
	if (fs.existsSync(path.join(root, "broker", "native-access.json"))) return true;
	const hostMetaPath = path.join(root, "host.json");
	if (fs.existsSync(hostMetaPath)) {
		try {
			const metadata = JSON.parse(fs.readFileSync(hostMetaPath, "utf8")) as Record<string, unknown>;
			if (typeof metadata.brokerAccess === "string" || typeof metadata.brokerReceipt === "string") return true;
		} catch {
			// Fall through to legacy NativeAttachments metadata validation.
		}
	}
	return false;
}

export function installNativeDialogs(binding: HostBinding): NativeDialogBroker {
	if (current) throw new Error("A native dialog owner is already installed");
	stopRequested = false;
	current = new NativeDialogBroker(binding);
	current.subscribe(recordNativeActivity);
	recordNativeActivity();
	const root = process.env.ATLAS_HOST_ROOT;
	if (root && !attachments) {
		const live = () => {
			const binding = current?.binding;
			return !stopRequested &&
				!transitionDepth &&
				binding &&
				hostSession?.sessionManager.getSessionId() === binding.sessionId
				? binding
				: undefined;
		};
		// During an SDK transition the newly adopted identity stays held until settlement.
		attachments =
			process.platform === "win32"
				? new WindowsAttachments(root, () => current?.binding, recordNativeActivity)
				: isBrokerHost(root)
					? new BrokerAttachments(root, () => current?.binding, recordNativeActivity)
					: new NativeAttachments(root, live, recordNativeActivity);
		for (let i = 0; i < transitionDepth; i++) attachments.suspend();
	} else if (attachments instanceof BrokerAttachments) {
		attachments.bind(binding);
	}
	return current;
}

export function nativeDialogsForSession(sessionId: string): NativeDialogBroker | undefined {
	return current?.binding.sessionId === sessionId ? current : undefined;
}

export function releaseNativeDialogs(broker: NativeDialogBroker): void {
	if (current !== broker) return;
	idle.dispose();
	attachments?.invalidate();
	current = undefined;
	broker.close();
}
