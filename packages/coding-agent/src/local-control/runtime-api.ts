import { logger } from "@oh-my-pi/pi-utils";
import { NativeDialogBroker, type HostBinding } from "./dialogs";
import { NativeAttachments } from "./attachments";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { ContinuousIdle } from "./idle-policy";
import { WindowsAttachments } from "./windows-attachments";
import { privatePath, windowsNative } from "./platform-security";

/** Local host API v1. One owning interactive session per process, no transport globals. */
export const nativeControlApiVersion = 1;
let current: NativeDialogBroker | undefined;
let hostSession: NativePromptSession | undefined;
let stopHost: (() => Promise<void>) | undefined;
let stopRequested = false;
let attachments: NativeAttachments | WindowsAttachments | undefined;
let transitionDepth = 0;
let idleClock = new ContinuousIdle();
let idleTimer: NodeJS.Timeout | undefined;
let idleContext: (() => boolean) | undefined;
let idleEpoch = 0;
let idleState = {eligible: false, elapsed: 0, due: false, epoch: idleEpoch, reason: "unknown"};
let activityUnsubscribe: (() => void) | undefined;
let idleAdmission: (() => boolean) | undefined;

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
  idleEpoch++;
  idleClock.reset();
  idleState.eligible = false;
  idleState.elapsed = 0;
  idleState.due = false;
  idleState.epoch = idleEpoch;
  idleState.reason = "activity_since_last_observation";
}

export function assertNativePromptAdmission(session: unknown): void {
  if (session === hostSession && stopRequested) throw new Error("Persistent native host is stopping");
  if (session === hostSession) {
    if (process.env.ATLAS_HOST_ROOT) hostSession.sessionManager.requireExclusiveOwnership?.();
    recordNativeActivity();
  }
}

export function nativeIdleState() { return {...idleState}; }

export function setNativeIdleProbe(binding: HostBinding, probe: () => boolean): void {
  if (current?.binding.generation !== binding.generation) throw new Error("Stale idle probe");
  idleContext = probe;
  idleClock.reset();
  recordNativeActivity();
  clearInterval(idleTimer);
  let continuity: string | undefined;
  let scopeContinuity: string | undefined;
  const eligible = () => {
    if (stopRequested || transitionDepth || !current || !hostSession || !attachments || !idleContext ||
        hostSession.sessionManager.getSessionId() !== current.binding.sessionId ||
        hostSession.nativeIdleEvidence?.() !== "idle" || current.snapshot().length || !idleContext() ||
        attachments.attendance()) return false;
    const root = process.env.ATLAS_HOST_ROOT, probePath = process.env.ATLAS_SCOPE_PROBE;
    if (!root || (process.platform !== "win32" && !probePath)) return false;
    const observationPath = path.join(root, "control", "observation.json");
    const stat = fs.lstatSync(observationPath);
    if (process.platform === "win32") privatePath(observationPath, "file");
    else if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || stat.mode & 0o077) return false;
    if (stat.size > 4096) return false;
    const observation = JSON.parse(fs.readFileSync(observationPath, "utf8"));
    const age = idleNow() - observation.observed_at * 1000;
    if (observation.schema_version !== 1 || typeof observation.observed_at !== "number" ||
        !observation.binding || observation.binding.machine !== binding.machine ||
        observation.binding.sessionId !== binding.sessionId || observation.binding.generation !== binding.generation ||
        observation.process_id !== process.pid || !Number.isFinite(age) || age < -20 || age > 10000 ||
        typeof observation.continuity_id !== "string" || !/^[a-f0-9-]{36}$/.test(observation.continuity_id)) return false;
    if (continuity !== observation.continuity_id) { continuity = observation.continuity_id; recordNativeActivity(); }
    if (process.platform === "win32") {
      const scope = windowsNative().native("infrastructure", root, String(process.pid));
      if (!scope || typeof scope !== "object" || !("eligible" in scope) || typeof scope.eligible !== "boolean" ||
          !("continuity" in scope) || typeof scope.continuity !== "string" || !("workEpoch" in scope) ||
          typeof scope.workEpoch !== "number" || !Number.isSafeInteger(scope.workEpoch) || scope.workEpoch < 0) return false;
      const proof = `${scope.continuity}:${scope.workEpoch}`;
      if (scopeContinuity !== proof) {scopeContinuity = proof; recordNativeActivity();}
      return scope.eligible && attachments.attendance() === 0;
    }
    const result = spawnSync("python3", [probePath!, path.join(root, "host.json")], {encoding: "utf8", timeout: 6000});
    return result.status === 0 && result.stdout.trim() === "infrastructure_only" && attachments.attendance() === 0;
  };
  idleAdmission = () => {
    try {
      const ready = eligible();
      const sample = idleClock.sample(ready, idleNow());
      if (!ready || sample.elapsed < idleState.elapsed) idleEpoch++;
      idleState = {...sample, epoch: idleEpoch,
        reason: ready ? "proven_idle_unattended" : "busy_attended_or_unknown"};
      return idleState.due;
    } catch {
      recordNativeActivity();
      return false;
    }
  };
  // Publish due proof only. Tracker first fences its own queued input and admits
  // an epoch-bound idle_stop through the existing durable command ledger.
  idleTimer = setInterval(() => { idleAdmission?.(); }, 30000);
  idleTimer.unref();
}

export function requestNativeIdleStop(binding: HostBinding, epoch: number): boolean {
  if (stopRequested || current?.binding.generation !== binding.generation ||
      current.binding.sessionId !== binding.sessionId || current.binding.machine !== binding.machine ||
      idleEpoch !== epoch || !idleAdmission?.() || idleEpoch !== epoch) return false;
  if (attachments instanceof WindowsAttachments) {
    if (!attachments.stopIfIdle(binding)) {
      recordNativeActivity();
      return false;
    }
    stopRequested = true;
    current.cancelPending();
  } else {
    requestNativeStop(binding);
  }
  return true;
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
      fs.writeFileSync(path.join(root, "transition.json"), JSON.stringify({binding: current?.binding}) + "\n", {mode: 0o600, flag: "wx"});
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
        try { fs.unlinkSync(path.join(root, "transition.json")); }
        catch { logger.error("native-control transition marker cleanup failed; force-stop remains unavailable"); }
      }
    } finally {
      releaseHistory?.();
    }
  };
}

export function nativeAttachmentState() {
  return attachments ? {supported: true, views: attachments.snapshot()} : {supported: false, views: []};
}

/** Minimal public AgentSession boundary, supplied by the owning TUI controller. */
export interface NativePromptSession {
  sessionManager: {
    getSessionId(): string;
    requireExclusiveOwnership?(): void;
    retainExclusiveOwnership?(): (() => void) | undefined;
  };
  nativeIdleEvidence?(): "idle" | "busy" | "unknown";
  asyncJobManager?: {onJobSettled(listener: () => void): () => void};
  prompt(text: string, options: {streamingBehavior: "followUp"; expandPromptTemplates: false; runCommands: false; throwOnDrop: true; onPromptAdmitted(): void}): Promise<boolean>;
}

export function bindNativeControlSession(session: NativePromptSession, stop: () => Promise<void>): void {
  if (process.env.ATLAS_HOST_ROOT) {
    if (!session.sessionManager.requireExclusiveOwnership || !session.sessionManager.retainExclusiveOwnership) throw new Error("Native history ownership API required");
    session.sessionManager.requireExclusiveOwnership();
  }
  hostSession = session;
  stopHost = stop;
  activityUnsubscribe?.();
  activityUnsubscribe = session.asyncJobManager?.onJobSettled(recordNativeActivity);
}

/** Resolves at native admission, NOT model/turn completion. Busy input never becomes steering. */
export async function queueNativeInput(binding: HostBinding, text: string): Promise<void> {
  if (stopRequested || !current || !hostSession || current.binding.machine !== binding.machine ||
      current.binding.sessionId !== binding.sessionId || current.binding.generation !== binding.generation ||
      hostSession.sessionManager.getSessionId() !== binding.sessionId) throw new Error("Stale native session binding");
  const admitted = Promise.withResolvers<void>();
  let accepted = false;
  hostSession.prompt(text, {streamingBehavior: "followUp", expandPromptTemplates: false, runCommands: false, throwOnDrop: true,
    onPromptAdmitted: () => { accepted = true; admitted.resolve(); },
  }).then(() => {
    if (!accepted) admitted.reject(new Error("Native prompt was not admitted"));
  }, admitted.reject);
  await admitted.promise;
}

/** Fence suspended admission/interrupt continuations before acknowledging Stop. */
export function requestNativeStop(binding: HostBinding): void {
  if (!current || !hostSession || !stopHost ||
      current.binding.machine !== binding.machine || current.binding.sessionId !== binding.sessionId ||
      current.binding.generation !== binding.generation ||
      hostSession.sessionManager.getSessionId() !== binding.sessionId) throw new Error("Stale or unsupported native stop");
  if (attachments instanceof WindowsAttachments) attachments.stop(binding);
  stopRequested = true;
  current.cancelPending();
}

/** Explicit owner Stop closes native dialogs and runs the native teardown, not idle-only shutdown. */
export async function stopNativeHost(binding: HostBinding): Promise<void> {
  if (!current || !hostSession || !stopHost ||
      current.binding.machine !== binding.machine || current.binding.sessionId !== binding.sessionId ||
      current.binding.generation !== binding.generation ||
      hostSession.sessionManager.getSessionId() !== binding.sessionId) throw new Error("Stale or unsupported native stop");
  current.close();
  await stopHost();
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
      return !stopRequested && !transitionDepth && binding &&
        hostSession?.sessionManager.getSessionId() === binding.sessionId ? binding : undefined;
    };
    // During an SDK transition the newly adopted identity stays held until settlement.
    attachments = process.platform === "win32"
      ? new WindowsAttachments(root, () => current?.binding, recordNativeActivity)
      : new NativeAttachments(root, live, recordNativeActivity);
    for (let i = 0; i < transitionDepth; i++) attachments.suspend();
  } else if (attachments instanceof WindowsAttachments) {
    attachments.bind(binding);
  }
  return current;
}

export function nativeDialogsForSession(sessionId: string): NativeDialogBroker | undefined {
  return current?.binding.sessionId === sessionId ? current : undefined;
}

export function releaseNativeDialogs(broker: NativeDialogBroker): void {
  if (current !== broker) return;
  idleContext = undefined;
  idleAdmission = undefined;
  clearInterval(idleTimer);
  attachments?.invalidate();
  current = undefined;
  broker.close();
}
