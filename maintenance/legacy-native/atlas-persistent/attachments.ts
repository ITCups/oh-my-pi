import { execFileSync } from "node:child_process";
import { chmodSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import type { HostBinding } from "./dialogs";

interface Client {tty: string; readOnly: boolean; session: string; identity: string}
interface ViewReceipt {requestId: string; binding: HostBinding; tty: string; clientIdentity: string}

/** Synchronous tmux mutations share the owning SDK's transition and stop fence. */
export class NativeAttachments {
  private readonly socket: string;
  private readonly token = randomBytes(32).toString("hex");
  private readonly server: {stop(closeActiveConnections?: boolean): void};
  private suspended = 0;
  private writer: string | undefined;
  private readonly admitted = new Map<string, string>();
  private readonly receipts = new Map<string, ViewReceipt>();
  private readonly reservations = new Map<string, number>();
  constructor(root: string, private readonly binding: () => HostBinding | undefined, private readonly activity: () => void = () => {}) {
    const metadata = JSON.parse(readFileSync(join(root, "host.json"), "utf8"));
    this.socket = join(root, "tmux.sock");
    if (metadata.tmuxSocket !== this.socket) throw new Error("Attachment host metadata mismatch");
    const st = lstatSync(root);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid?.() || (st.mode & 0o077)) throw new Error("Unsafe attachment root");
    writeFileSync(join(root, "attachment.token"), this.token, {mode: 0o600, flag: "wx"});
    const unix = join(root, "attachment.sock");
    this.server = Bun.serve({unix, maxRequestBodySize: 2048, fetch: async request => {
      const expected = Buffer.from(`Bearer ${this.token}`), actual = Buffer.from(request.headers.get("authorization") ?? "");
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || request.headers.has("origin")) return new Response(null, {status: 403});
      const path = new URL(request.url).pathname;
      if (request.method !== "POST" || !["/reserve", "/view"].includes(path)) return new Response(null, {status: 404});
      try {
        const value = await request.json();
        // No await between the native binding check, reservation and screen/input admission.
        const live = this.binding();
        if (!value || typeof value !== "object" || !live || this.suspended ||
            !value.binding || typeof value.binding !== "object" || Object.keys(value.binding).sort().join(",") !== "generation,machine,sessionId" ||
            value.binding.machine !== live.machine || value.binding.sessionId !== live.sessionId || value.binding.generation !== live.generation ||
            typeof value.requestId !== "string" || !/^[a-f0-9-]{36}$/.test(value.requestId)) throw new Error("Stale attachment binding");
        if (path === "/reserve") {
          if (Object.keys(value).sort().join(",") !== "binding,requestId") throw new Error("Invalid reservation");
          this.prune();
          if (this.reservations.size >= 128) throw new Error("Attachment reservations full");
          this.activity();
          this.reservations.set(value.requestId, performance.now() + 10000);
          return Response.json({reserved: true, binding: live});
        }
        if (Object.keys(value).sort().join(",") !== "binding,requestId,takeover,tty" ||
            typeof value.tty !== "string" || !/^\/dev\/pts\/\d+$/.test(value.tty) || typeof value.takeover !== "boolean") throw new Error("Invalid attachment");
        const clients = this.clients();
        this.prune(clients);
        if (!this.reservations.has(value.requestId)) throw new Error("Reserve before creating a terminal view");
        const candidate = clients.find(client => client.tty === value.tty);
        if (!candidate) throw new Error("Unknown terminal client");
        const admitted = this.admitted.get(value.tty) === candidate.identity;
        if (!admitted && (!/^atlas-view-[a-f0-9-]{36}$/.test(candidate.session) || !candidate.readOnly)) throw new Error("Terminal lacks a private admission screen");
        if (admitted && candidate.session !== "omp") throw new Error("Admitted terminal changed session");
        if (!admitted && this.admitted.size >= 128) throw new Error("Attachment views full");
        this.activity();
        if (!admitted) {
          this.tmux(["switch-client", "-c", value.tty, "-t", "omp"]);
          this.admitted.set(value.tty, candidate.identity);
        }
        if (!this.writer || this.writer === candidate.identity || value.takeover) {
          this.freeze();
          this.tmux(["refresh-client", "-t", value.tty, "-f", "!read-only,!ignore-size"]);
          this.writer = candidate.identity;
        }
        const confirmed = this.clients();
        if (confirmed.filter(client => !client.readOnly).length > 1 || !confirmed.some(client => client.identity === candidate.identity && client.session === "omp")) {
          this.freeze(); throw new Error("Input ownership could not be confirmed");
        }
        this.receipts.set(value.tty, {requestId: value.requestId, binding: live, tty: value.tty, clientIdentity: candidate.identity});
        this.reservations.delete(value.requestId);
        return Response.json({binding: live, attached: true, tty: value.tty, writable: this.writer === candidate.identity});
      } catch {
        return Response.json({attached: false, reason: "Attachment unavailable or binding changed"}, {status: 409});
      }
    }});
    chmodSync(unix, 0o600);
  }
  private tmux(args: string[]): string {
    return execFileSync("tmux", ["-S", this.socket, ...args], {encoding: "utf8", timeout: 3000});
  }
  private clients(): Client[] {
    return this.tmux(["list-clients", "-F", "#{client_tty}\t#{client_readonly}\t#{session_name}\t#{client_pid}"]).trim().split("\n").filter(Boolean).map(line => {
      const [tty, flag, session, pid] = line.split("\t");
      if (!/^\/dev\/pts\/\d+$/.test(tty) || !["0", "1"].includes(flag) || !session || !/^[1-9][0-9]*$/.test(pid)) throw new Error("Unknown tmux client identity");
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const start = stat.slice(stat.lastIndexOf(")") + 2).split(/\s+/)[19];
      return {tty, readOnly: flag === "1", session, identity: `${tty}:${pid}:${start}`};
    });
  }
  private prune(clients = this.clients()): void {
    for (const [tty, identity] of this.admitted) if (!clients.some(client => client.identity === identity && client.session === "omp")) this.admitted.delete(tty);
    for (const [tty, receipt] of this.receipts) if (this.admitted.get(tty) !== receipt.clientIdentity) this.receipts.delete(tty);
    if (this.writer && !clients.some(client => client.identity === this.writer)) this.writer = undefined;
    for (const [request, expiry] of this.reservations) if (expiry <= performance.now()) this.reservations.delete(request);
  }
  attendance(): number {
    const clients = this.clients(); this.prune(clients);
    return clients.length + this.reservations.size;
  }
  snapshot() {
    this.prune();
    return [...this.receipts.values()].map(({clientIdentity, ...receipt}) => ({...receipt, writable: clientIdentity === this.writer}));
  }
  private freeze(): void {
    for (const client of this.clients()) this.tmux(["refresh-client", "-t", client.tty, "-f", "read-only"]);
    this.writer = undefined;
  }
  /** Revoke output before any SDK identity mutation; failed fences forbid the transition. */
  suspend(): void { this.invalidate(); this.suspended++; }
  release(): void { if (this.suspended) this.suspended--; }
  invalidate(): void {
    this.freeze();
    for (const client of this.clients()) this.tmux(["detach-client", "-t", client.tty]);
    this.admitted.clear(); this.receipts.clear(); this.reservations.clear();
  }
  close(): void { this.invalidate(); this.server.stop(true); }
}
