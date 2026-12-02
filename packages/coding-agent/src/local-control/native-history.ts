import { AsyncLocalStorage } from "node:async_hooks";

const ownershipScope = new AsyncLocalStorage<boolean>();

/** Only explicitly enrolled interactive session construction opts in; subprocesses inherit no JS scope. */
export function nativeHistoryOwnershipRequired(): boolean {
	return ownershipScope.getStore() === true;
}

export function withNativeHistoryOwnership<T>(work: () => T, enabled = true): T {
	return ownershipScope.run(enabled, work);
}
