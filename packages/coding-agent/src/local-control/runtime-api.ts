import { NativeDialogBroker, type HostBinding } from "./dialogs";

/** Local host API v1. One owning interactive session per process, no transport globals. */
export const nativeControlApiVersion = 1;
let current: NativeDialogBroker | undefined;
let hostSession: NativePromptSession | undefined;
let stopHost: (() => Promise<void>) | undefined;
let stopRequested = false;

/** Minimal public AgentSession boundary, supplied by the owning TUI controller. */
export interface NativePromptSession {
  sessionManager: {getSessionId(): string};
  prompt(text: string, options: {streamingBehavior: "followUp"; expandPromptTemplates: false; runCommands: false; throwOnDrop: true; onPromptAdmitted(): void}): Promise<boolean>;
}

export function bindNativeControlSession(session: NativePromptSession, stop: () => Promise<void>): void {
  hostSession = session;
  stopHost = stop;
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
  return current;
}

export function nativeDialogsForSession(sessionId: string): NativeDialogBroker | undefined {
  return current?.binding.sessionId === sessionId ? current : undefined;
}

export function releaseNativeDialogs(broker: NativeDialogBroker): void {
  if (current !== broker) return;
  current = undefined;
  broker.close();
}
