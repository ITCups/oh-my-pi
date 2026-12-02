/** Native root-owned admission authority. Context methods cross the existing worker RPC by reference. */
import { logger } from "@oh-my-pi/pi-utils";
import type { Agent } from "@oh-my-pi/pi-agent-core";
import type { TaskNestedBenefit } from "./task-details";
export type { TaskNestedBenefit } from "./task-details";
import type {
	SubagentCompleteEvent,
	SubagentSpawnTerminalEvent,
	SubagentStartedEvent,
	TaskSpawnIdentity,
} from "../extensibility/extensions/types";
import { currentThreadId, isMainThread, type ThreadId } from "../thread/identity";

export type TaskSpawnStatus = SubagentSpawnTerminalEvent["status"];
export type TaskFamilyEvent = SubagentStartedEvent | SubagentCompleteEvent | SubagentSpawnTerminalEvent;
export interface TaskFamilyAdmission {
	identity: TaskSpawnIdentity;
	denial?: string;
}

export interface TaskFamilyTurnAdmission extends TaskFamilyAdmission {
	/** The spawn/earlier request already owns this agent's slot; no second release is owed. */
	reused: boolean;
}
export interface TaskFamilyClosure {
	version: 1;
	rootSessionId: string;
	sessionIds: string[];
	requests: { attemptId: string; sessionId: string }[];
}

/** All operations execute on the root's owner, including when called from another worker. */
export interface TaskFamilyContext {
	readonly rootSessionId: string;
	readonly sessionId: string;
	readonly depth: number;
	readonly budget: { maxInflight: 4; maxDepth: 2 } | undefined;
	/** Register a native inference attempt before provider dispatch. */
	request(attemptId: string): Promise<void>;
	/** Fence inference lanes not represented by native request captures. */
	untrackedRequest(): Promise<void>;
	assertOpen(): Promise<void>;
	/** Query native membership without granting lineage; closed families refuse the query. */
	hasSession(sessionId: string): Promise<boolean>;
	acquire(
		attemptId: string,
		owner: ThreadId,
		agent: string,
		benefit?: TaskNestedBenefit,
	): Promise<TaskFamilyAdmission>;
	attach(attemptId: string, sessionId: string, owner: ThreadId): Promise<TaskFamilyContext>;
	revive(sessionId: string, owner: ThreadId): Promise<TaskFamilyContext>;
	enterTurn(attemptId: string, owner: ThreadId, agent: string, id: string): Promise<TaskFamilyTurnAdmission>;
	started(attemptId: string, id: string, sessionId: string): Promise<void>;
	/** Called by the executing thread once its run has actually stopped. */
	childSettled(attemptId: string, id: string, status: TaskSpawnStatus, reason?: string): Promise<void>;
	complete(attemptId: string, id: string, status: TaskSpawnStatus): Promise<void>;
	finish(attemptId: string, status: TaskSpawnStatus, reason?: string): Promise<void>;
	shutdown(): Promise<void>;
}

interface FamilyNode {
	depth: number;
	owner: ThreadId;
	closed: boolean;
	generation: number;
	parentSessionId?: string;
	activeAttemptId?: string;
}
interface Attempt {
	identity: TaskSpawnIdentity;
	callerSessionId: string;
	agent: string;
	owner: ThreadId;
	callerOwner: ThreadId;
	benefit?: TaskNestedBenefit;
	active: boolean;
	terminal: boolean;
	started: boolean;
	completed: boolean;
	settled?: { id: string; status: TaskSpawnStatus; reason?: string };
	denial?: string;
	id?: string;
	sessionId?: string;
}

/** Main-thread registry is only for worker-exit notification; each root owns its admission state. */
const owners = new Set<FamilyAuthority>();
const rootAuthorities = new WeakMap<TaskFamilyContext, FamilyAuthority>();

export function nestedBenefitDenial(benefit: TaskNestedBenefit | undefined): string | undefined {
	if (!benefit || (benefit.comparator !== "inline" && benefit.comparator !== "root_delegation")) {
		return "nested_benefit: an explicit inline or root_delegation comparator is required";
	}
	const numbers = [
		benefit.expected_comparator_tokens,
		benefit.avoided_comparator_tokens,
		benefit.nested_prefill,
		benefit.dispatch,
		benefit.result_transfer,
		benefit.integration,
	];
	if (numbers.some(value => typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
		return "nested_benefit: all token estimates must be finite and nonnegative";
	}
	const cost = benefit.nested_prefill + benefit.dispatch + benefit.result_transfer + benefit.integration;
	if (
		!Number.isFinite(cost) ||
		benefit.avoided_comparator_tokens > benefit.expected_comparator_tokens ||
		!(benefit.avoided_comparator_tokens > cost + Math.max(1000, Math.ceil(0.2 * cost)))
	) {
		return "nested_benefit: avoided tokens must not exceed the comparator total and must strictly exceed nested cost plus max(1000, ceil(20% of cost))";
	}
	return undefined;
}

class FamilyAuthority {
	readonly #nodes = new Map<string, FamilyNode>();
	readonly #attempts = new Map<string, Attempt>();
	readonly #requests = new Map<string, string>();
	readonly #exitedWorkers = new Set<ThreadId>();
	#inflight = 0;
	#closed = false;
	#untracked = false;
	constructor(
		readonly rootSessionId: string,
		readonly emit: ((event: TaskFamilyEvent) => Promise<void>) | undefined,
		readonly enabled: boolean,
	) {
		this.#nodes.set(rootSessionId, { depth: 0, owner: "main", closed: false, generation: 0 });
	}
	seal(): TaskFamilyClosure {
		if (
			this.#closed ||
			this.#untracked ||
			this.#inflight !== 0 ||
			this.#exitedWorkers.size !== 0 ||
			[...this.#attempts.values()].some(attempt => attempt.sessionId && !attempt.settled)
		) {
			throw new Error("family_not_settled: family closure cannot be established");
		}
		this.#closed = true;
		return {
			version: 1,
			rootSessionId: this.rootSessionId,
			sessionIds: [...this.#nodes.keys()],
			requests: [...this.#requests].map(([attemptId, sessionId]) => ({ attemptId, sessionId })),
		};
	}

	context(sessionId: string): TaskFamilyContext {
		const node = this.#nodes.get(sessionId);
		if (!node) throw new Error("lineage_unavailable: native session is not attached to this root family");
		const generation = node.generation;
		const current = (): void => {
			if (node.generation !== generation) throw new Error("lineage_unavailable: native session context was retired");
		};
		return {
			rootSessionId: this.rootSessionId,
			sessionId,
			depth: node.depth,
			budget: this.enabled ? { maxInflight: 4, maxDepth: 2 } : undefined,
			request: async attemptId => {
				current();
				if (this.#closed || node.closed) throw new Error("lineage_unavailable: family is closed");
				if (this.#requests.has(attemptId)) throw new Error("attempt_replay: native request already registered");
				this.#requests.set(attemptId, sessionId);
			},
			untrackedRequest: async () => {
				current();
				if (this.#closed || node.closed) throw new Error("lineage_unavailable: family is closed");
				this.#untracked = true;
			},
			assertOpen: async () => {
				current();
				if (this.#closed || node.closed) throw new Error("lineage_unavailable: family is closed");
			},
			hasSession: async childSessionId => {
				current();
				if (this.#closed || node.closed) throw new Error("lineage_unavailable: family is closed");
				return this.#nodes.has(childSessionId);
			},
			acquire: async (attemptId, owner, agent, benefit) => {
				current();
				return this.acquire(sessionId, attemptId, owner, agent, benefit);
			},
			attach: async (attemptId, childSessionId, owner) => {
				current();
				return this.attach(sessionId, attemptId, childSessionId, owner);
			},
			revive: async (childSessionId, owner) => {
				current();
				return this.revive(sessionId, childSessionId, owner);
			},
			enterTurn: async (attemptId, owner, agent, id) => {
				current();
				return this.enterTurn(sessionId, attemptId, owner, agent, id);
			},
			started: async (attemptId, id, childSessionId) => {
				const attempt = this.ownedAttempt(sessionId, attemptId);
				if (!attempt.active || attempt.started) return;
				if (this.#exitedWorkers.has(attempt.callerOwner))
					throw new Error("worker_unavailable: spawn caller exited before child start");
				attempt.started = true;
				attempt.id = id;
				await this.publish({
					type: "subagent_started",
					identity: attempt.identity,
					agent: attempt.agent,
					id,
					sessionId: childSessionId,
				});
			},
			complete: async (attemptId, id, status) => {
				const attempt = this.ownedAttempt(sessionId, attemptId);
				if (attempt.terminal || attempt.completed) return;
				attempt.completed = true;
				await this.publish({
					type: "subagent_complete",
					identity: attempt.identity,
					agent: attempt.agent,
					id,
					sessionId: attempt.sessionId,
					status,
				});
			},
			childSettled: async (attemptId, id, status, reason) => {
				const attempt = this.ownedAttempt(sessionId, attemptId);
				if (attempt.settled) return;
				attempt.settled = { id, status, reason };
				if (this.#exitedWorkers.has(attempt.callerOwner)) await this.finish(attempt, status, reason);
			},
			finish: async (attemptId, status, reason) => {
				const attempt = this.ownedAttempt(sessionId, attemptId);
				if (attempt.sessionId && !attempt.settled && this.#exitedWorkers.has(attempt.callerOwner)) return;
				await this.finish(attempt, status, reason);
			},
			shutdown: async () => {
				if (node.generation !== generation) return;
				if (sessionId !== this.rootSessionId) {
					node.closed = true;
					return;
				}
				this.#closed = true;
				owners.delete(this);
				await Promise.all(
					[...this.#attempts.values()].map(attempt => this.finish(attempt, "aborted", "Root session shut down")),
				);
			},
		};
	}

	ownedAttempt(sessionId: string, attemptId: string): Attempt {
		const attempt = this.#attempts.get(attemptId);
		if (!attempt || attempt.callerSessionId !== sessionId) {
			throw new Error("attempt_owner: spawn attempt does not belong to this native parent session");
		}
		return attempt;
	}

	acquire(
		sessionId: string,
		attemptId: string,
		owner: ThreadId,
		agent: string,
		benefit?: TaskNestedBenefit,
	): TaskFamilyAdmission {
		const previous = this.#attempts.get(attemptId);
		if (previous) {
			const attempt = this.ownedAttempt(sessionId, attemptId);
			return {
				identity: attempt.identity,
				denial: attempt.terminal ? "attempt_terminal: spawn attempt already finalized" : attempt.denial,
			};
		}
		const node = this.#nodes.get(sessionId);
		const depth = (node?.depth ?? 0) + 1;
		const denial = this.#closed
			? "family_shutdown: root session is closed"
			: !node || node.closed
				? "lineage_unavailable: native parent session is unavailable"
				: this.#exitedWorkers.has(owner)
					? "worker_unavailable: native caller worker has exited"
					: this.enabled && depth > 2
						? "family_depth: depth-2 agents are leaves; return needed help to the parent"
						: this.enabled && depth === 2 && nestedBenefitDenial(benefit)
							? nestedBenefitDenial(benefit)
							: this.enabled && this.#inflight >= 4
								? "family_concurrency: all four root-family slots are occupied; nested admission does not wait on coordinators"
								: undefined;
		const identity: TaskSpawnIdentity = {
			attemptId,
			rootSessionId: this.rootSessionId,
			parentSessionId: sessionId,
			depth,
			reservationId: denial ? null : attemptId,
		};
		this.#attempts.set(attemptId, {
			identity,
			callerSessionId: sessionId,
			agent,
			owner,
			callerOwner: owner,
			benefit: benefit && { ...benefit },
			active: !denial,
			terminal: false,
			started: false,
			completed: false,
			denial,
		});
		if (!denial) this.#inflight++;
		return { identity, denial };
	}

	enterTurn(
		sessionId: string,
		attemptId: string,
		owner: ThreadId,
		agent: string,
		id: string,
	): TaskFamilyTurnAdmission {
		const node = this.#nodes.get(sessionId);
		const active = node?.activeAttemptId ? this.#attempts.get(node.activeAttemptId) : undefined;
		if (active?.active) return { identity: active.identity, reused: true };
		const previous = this.#attempts.get(attemptId);
		if (previous) {
			const attempt = this.ownedAttempt(sessionId, attemptId);
			return {
				identity: attempt.identity,
				reused: false,
				denial: attempt.terminal ? "attempt_terminal: activity already finalized" : attempt.denial,
			};
		}
		const denial = this.#closed
			? "family_shutdown: root session is closed"
			: !node || node.closed || node.depth === 0
				? "lineage_unavailable: native child session is unavailable"
				: this.#exitedWorkers.has(owner)
					? "worker_unavailable: native child worker has exited"
					: this.enabled && this.#inflight >= 4
						? "family_concurrency: all four root-family slots are occupied; resumed agent cannot wait on coordinators"
						: undefined;
		const identity: TaskSpawnIdentity = {
			attemptId,
			rootSessionId: this.rootSessionId,
			parentSessionId: node?.parentSessionId ?? this.rootSessionId,
			depth: node?.depth ?? 0,
			reservationId: denial ? null : attemptId,
		};
		this.#attempts.set(attemptId, {
			identity,
			callerSessionId: sessionId,
			agent,
			owner,
			callerOwner: owner,
			id,
			sessionId,
			active: !denial,
			terminal: false,
			started: false,
			completed: false,
			denial,
		});
		if (!denial && node) {
			this.#inflight++;
			node.activeAttemptId = attemptId;
		}
		return { identity, denial, reused: false };
	}

	attach(parentSessionId: string, attemptId: string, sessionId: string, owner: ThreadId): TaskFamilyContext {
		const attempt = this.ownedAttempt(parentSessionId, attemptId);
		if (!attempt.active || this.#closed)
			throw new Error("attempt_terminal: cannot attach a session to an inactive reservation");
		if (this.#exitedWorkers.has(owner)) throw new Error("worker_unavailable: native child worker has exited");
		if (attempt.sessionId && attempt.sessionId !== sessionId)
			throw new Error("attempt_session: reservation already attached to another native session");
		const existing = this.#nodes.get(sessionId);
		if (existing && attempt.sessionId !== sessionId)
			throw new Error("attempt_session: native session already belongs to another attempt");
		attempt.sessionId = sessionId;
		attempt.owner = owner;
		if (!existing)
			this.#nodes.set(sessionId, {
				depth: attempt.identity.depth,
				owner,
				closed: false,
				generation: 0,
				parentSessionId,
				activeAttemptId: attemptId,
			});
		return this.context(sessionId);
	}

	revive(callerSessionId: string, sessionId: string, owner: ThreadId): TaskFamilyContext {
		const node = this.#nodes.get(sessionId);
		if (
			(callerSessionId !== this.rootSessionId && callerSessionId !== sessionId) ||
			this.#closed ||
			!node ||
			node.depth === 0 ||
			!node.closed ||
			node.activeAttemptId ||
			this.#exitedWorkers.has(owner)
		) {
			throw new Error("lineage_unavailable: native child session cannot be revived in this family");
		}
		node.owner = owner;
		node.closed = false;
		node.generation++;
		return this.context(sessionId);
	}

	async finish(attempt: Attempt, status: TaskSpawnStatus, reason?: string): Promise<void> {
		if (attempt.terminal) return;
		attempt.terminal = true;
		if (attempt.active) {
			attempt.active = false;
			this.#inflight--;
			const node = attempt.sessionId ? this.#nodes.get(attempt.sessionId) : undefined;
			if (node?.activeAttemptId === attempt.identity.attemptId) node.activeAttemptId = undefined;
		}
		await this.publish({
			type: "subagent_spawn_terminal",
			identity: attempt.identity,
			agent: attempt.agent,
			id: attempt.id,
			status,
			reason,
			nestedBenefit: attempt.benefit,
		});
	}

	async workerExited(owner: ThreadId): Promise<void> {
		if (
			![...this.#nodes.values()].some(node => node.owner === owner) &&
			![...this.#attempts.values()].some(attempt => attempt.owner === owner || attempt.callerOwner === owner)
		)
			return;
		this.#exitedWorkers.add(owner);
		for (const node of this.#nodes.values()) if (node.owner === owner) node.closed = true;
		await Promise.all(
			[...this.#attempts.values()]
				.filter(
					attempt =>
						attempt.owner === owner || (attempt.callerOwner === owner && (!attempt.sessionId || attempt.settled)),
				)
				.map(attempt =>
					this.finish(
						attempt,
						attempt.settled?.status ?? "failed",
						attempt.settled?.reason ?? `Subagent worker ${owner} exited`,
					),
				),
		);
	}

	async publish(event: TaskFamilyEvent): Promise<void> {
		try {
			await this.emit?.(event);
		} catch (error) {
			logger.warn("Task family lifecycle hook failed", {
				attemptId: event.identity.attemptId,
				error: String(error),
			});
		}
	}
}

/** SDK root sessions create this once. Workers inherit contexts; they must never create competing authorities. */
export function createTaskFamily(
	rootSessionId: string,
	emit?: (event: TaskFamilyEvent) => Promise<void>,
	enabled = false,
): TaskFamilyContext {
	if (!isMainThread())
		throw new Error("lineage_unavailable: task family authorities must be created on the main thread");
	const authority = new FamilyAuthority(rootSessionId, emit, enabled);
	owners.add(authority);
	const context = authority.context(rootSessionId);
	rootAuthorities.set(context, authority);
	return context;
}

/** Only the local native root context can seal; worker RPC proxies have no authority. */
export function sealTaskFamily(family: TaskFamilyContext): TaskFamilyClosure {
	const authority = rootAuthorities.get(family);
	if (!authority) throw new Error("lineage_unavailable: local root family authority required");
	return authority.seal();
}

/** Called by the existing worker lifecycle service, not by an extension-local counter. */
export async function releaseTaskFamiliesForWorker(owner: ThreadId): Promise<void> {
	await Promise.all([...owners].map(authority => authority.workerExited(owner)));
}

/**
 * Guard every request boundary of an attached child, including autonomous wakes and
 * workpool/focused follow-up turns. The lease spans the conversation's tools/waits,
 * never a provider semaphore: HTTP slots remain released by provider-concurrency.
 */
export function registerTaskFamilyAgent(
	agent: Agent,
	family: TaskFamilyContext,
	agentName: string,
	agentId: string,
): () => Promise<void> {
	let ownedAttempt: string | undefined;
	let settling: Promise<void> = Promise.resolve();
	let disposed = false;
	const pending = new Set<Promise<void>>();
	const finish = (status: TaskSpawnStatus, reason?: string): Promise<void> => {
		const attemptId = ownedAttempt;
		ownedAttempt = undefined;
		if (!attemptId) return settling;
		settling = settling
			.catch(() => {})
			.then(async () => {
				try {
					await family.childSettled(attemptId, agentId, status, reason);
					await family.complete(attemptId, agentId, status);
				} finally {
					await family.finish(attemptId, status, reason);
				}
			});
		return settling;
	};
	const removeHook = agent.addBeforeModelCallHook(signal => {
		const admissionWork = (async () => {
			await settling;
			if (disposed) throw new Error("lineage_unavailable: child session is disposed");
			signal?.throwIfAborted();
			const attemptId = ownedAttempt ?? crypto.randomUUID();
			const admission = await family.enterTurn(attemptId, currentThreadId(), agentName, agentId);
			if (admission.denial) {
				await family.finish(attemptId, "denied", admission.denial);
				throw new Error(admission.denial);
			}
			if (!admission.reused) {
				ownedAttempt = attemptId;
				try {
					if (disposed) throw new Error("lineage_unavailable: child session is disposed");
					signal?.throwIfAborted();
					await family.started(attemptId, agentId, family.sessionId);
					if (disposed) throw new Error("lineage_unavailable: child session is disposed");
					signal?.throwIfAborted();
				} catch (error) {
					await finish(signal?.aborted ? "cancelled" : "aborted", String(error));
					throw error;
				}
			} else {
				if (disposed) throw new Error("lineage_unavailable: child session is disposed");
				signal?.throwIfAborted();
			}
		})();
		pending.add(admissionWork);
		void admissionWork.then(
			() => pending.delete(admissionWork),
			() => pending.delete(admissionWork),
		);
		return admissionWork;
	});
	const unsubscribe = agent.subscribe(event => {
		if (event.type !== "agent_end") return;
		const response = event.messages.findLast(message => message.role === "assistant");
		const status =
			response?.role === "assistant" && response.stopReason === "aborted"
				? "aborted"
				: response?.role === "assistant" && response.stopReason === "error"
					? "failed"
					: "completed";
		void finish(status).catch(error => logger.warn("Task family activity cleanup failed", { error: String(error) }));
	});
	return async () => {
		disposed = true;
		removeHook();
		unsubscribe();
		await Promise.allSettled([...pending]);
		await finish("aborted", "Child session disposed");
	};
}
