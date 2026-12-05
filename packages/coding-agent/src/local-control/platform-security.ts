import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";

export interface BrokerNativeApi {
	native(action: string, ...args: string[]): unknown;
	fence(file: string, action: string, fields?: object): unknown;
}

export function brokerNative(): BrokerNativeApi {
	const api =
		process.platform === "win32"
			? process.env.ATLAS_WINDOWS_BROKER_API || process.env.ATLAS_BROKER_API
			: process.env.ATLAS_BROKER_API;
	if (!api || !path.isAbsolute(api))
		throw new Error("Explicit terminal broker API required");
	return createRequire(import.meta.url)(api) as BrokerNativeApi;
}

export function windowsNative(): BrokerNativeApi {
	const api = process.env.ATLAS_WINDOWS_BROKER_API;
	if (process.platform !== "win32" || !api || !path.isAbsolute(api))
		throw new Error("Explicit Windows broker API required");
	return createRequire(import.meta.url)(api) as BrokerNativeApi;
}

export function privatePath(path: string, kind: "file" | "directory"): void {
	const stat = fs.lstatSync(path);
	if (stat.isSymbolicLink() || (kind === "file" ? !stat.isFile() : !stat.isDirectory()))
		throw new Error("Unsafe private path kind");
	if (process.platform === "win32") windowsNative().native("private", path);
	else if (stat.uid !== process.getuid?.() || stat.mode & 0o077) throw new Error("Private path must be owner-only");
}
