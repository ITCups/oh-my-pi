import {randomUUID} from "node:crypto";
import {join} from "node:path";
import type {HostBinding} from "./dialogs";
import {privatePath, windowsNative} from "./platform-security";

type View = {requestId: string; binding: HostBinding; clientIdentity: string; writable: boolean};
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
function binding(value: unknown): value is HostBinding {
  return record(value) && Object.keys(value).sort().join(",") === "generation,machine,sessionId" &&
    typeof value.machine === "string" && typeof value.sessionId === "string" && typeof value.generation === "string";
}
function state(value: unknown): {attendance: number; activity: number; views: View[]} {
  if (!record(value) || !Number.isSafeInteger(value.attendance) || Number(value.attendance) < 0 ||
      !Number.isSafeInteger(value.activity) || !Array.isArray(value.views) || value.views.length > 16) throw new Error("Invalid native attachment state");
  const views = value.views.map((view: unknown) => {
    if (!record(view) || typeof view.requestId !== "string" || typeof view.clientIdentity !== "string" ||
        typeof view.writable !== "boolean" || !binding(view.binding)) throw new Error("Invalid native view receipt");
    return {requestId: view.requestId, clientIdentity: view.clientIdentity, writable: view.writable,
      binding: {...view.binding}};
  });
  return {attendance: Number(value.attendance), activity: Number(value.activity), views};
}

/** Same synchronous SDK fence as Linux: failed IPC forbids identity mutation. */
export class WindowsAttachments {
  private readonly api = windowsNative();
  private readonly access: string;
  private readonly holds: string[] = [];
  private previousActivity = -1;
  private stopping = false;
  constructor(root: string, binding: () => HostBinding | undefined, private readonly activity: () => void) {
    privatePath(root, "directory");
    this.access = join(root, "native-access.json"); privatePath(this.access, "file");
    const live = binding();
    if (!live) throw new Error("Native session not ready for binding");
    this.bind(live);
  }
  bind(binding: HostBinding): void {
    this.api.fence(this.access, "bind", {binding, process: this.api.native("identity", String(process.pid))});
    this.stopping = false;
  }
  private observe() {
    const snapshot = state(this.api.fence(this.access, "state"));
    if (snapshot.activity !== this.previousActivity) {this.previousActivity = snapshot.activity; this.activity();}
    return snapshot;
  }
  attendance(): number { return this.observe().attendance; }
  snapshot(): View[] { return this.observe().views; }
  suspend(): void {
    const hold = randomUUID(); this.api.fence(this.access, "hold", {hold}); this.holds.push(hold);
  }
  release(): void {
    const hold = this.holds.at(-1);
    if (!hold) throw new Error("Unbalanced native transition fence");
    this.api.fence(this.access, "release", {hold}); this.holds.pop();
  }
  stop(binding: HostBinding): void {
    this.api.fence(this.access, "stopping", {binding}); this.stopping = true;
  }
  invalidate(): void { if (!this.stopping) this.api.fence(this.access, "invalidate"); }
  close(): void { this.invalidate(); }
}
