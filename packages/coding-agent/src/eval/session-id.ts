import type { ToolSession } from "../tools";

export type EvalSessionSource = Pick<ToolSession, "cwd" | "getSessionFile" | "getSessionId">;

export function defaultEvalSessionId(session: EvalSessionSource): string {
	const sessionFile = session.getSessionFile?.() ?? undefined;
	const nativeSessionId = session.getSessionId?.();
	return sessionFile
		? `session:${sessionFile}:cwd:${session.cwd}`
		: nativeSessionId
			? `session:${nativeSessionId}:cwd:${session.cwd}`
			: `cwd:${session.cwd}`;
}

/** Reuse labels never authorize sharing mutable evaluator state between native sessions. */
export function scopeEvalSessionKey(key: string, nativeSessionId: string | null | undefined): string {
	return nativeSessionId ? `${key}\0native:${nativeSessionId}` : key;
}
