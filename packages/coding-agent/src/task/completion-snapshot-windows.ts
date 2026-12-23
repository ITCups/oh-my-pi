import { dlopen, ptr } from "bun:ffi";
import * as path from "node:path";

type AccessCheck = (file: string, directory: boolean) => boolean;
let check: AccessCheck | undefined;

/** Verify the DACL ourselves, never an extension-supplied permission claim. */
export function windowsSnapshotAccess(file: string, directory: boolean): boolean {
	check ??= loadAccessCheck();
	return check(file, directory);
}

function loadAccessCheck(): AccessCheck {
	const kernel = dlopen("kernel32.dll", {
		GetFileAttributesW: { args: ["ptr"], returns: "u32" },
	}).symbols;
	const security = dlopen("advapi32.dll", {
		GetTokenInformation: { args: ["i64", "u32", "ptr", "u32", "ptr"], returns: "i32" },
		GetFileSecurityW: { args: ["ptr", "u32", "ptr", "u32", "ptr"], returns: "i32" },
	}).symbols;
	// TokenUser contains a pointer to a SID inside this buffer. -4 is the
	// GetCurrentProcessToken() pseudo-handle, not an inherited user name.
	const token = Buffer.alloc(256);
	const size = Buffer.alloc(4);
	if (!security.GetTokenInformation(-4n, 1, token, token.length, size)) throw new Error("Snapshot owner unavailable");
	const start = Number(token.readBigUInt64LE()) - ptr(token);
	const end = start + 8 + token[start + 1] * 4;
	if (start < 8 || token[start] !== 1 || end > token.length) throw new Error("Invalid token user");
	const user = token.subarray(start, end);
	const sd = Buffer.alloc(512);
	return (file, directory) => {
		const name = Buffer.from(`${path.toNamespacedPath(file)}\0`, "utf16le");
		const attributes = kernel.GetFileAttributesW(name);
		// Includes INVALID_FILE_ATTRIBUTES, junctions and non-symlink reparse points.
		if (attributes & 0x400 || Boolean(attributes & 0x10) !== directory) return false;
		// OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION. Larger or
		// unavailable descriptors cannot match the supported single-ACE layout.
		if (!security.GetFileSecurityW(name, 5, sd, sd.length, size)) return false;
		const length = size.readUInt32LE();
		const owner = sd.readUInt32LE(4);
		const acl = sd.readUInt32LE(16);
		const ace = acl + 8;
		if (owner < 20 || owner + user.length > length || acl < 20 || ace + 8 + user.length > length) return false;
		return (
			(sd.readUInt16LE(2) & 0x1004) === 0x1004 && // DACL present and protected
			sd.subarray(owner, owner + user.length).equals(user) &&
			sd.readUInt16LE(acl + 4) === 1 &&
			sd.readUInt16LE(ace) === 0 && // ACCESS_ALLOWED_ACE, no inheritance flags
			sd.readUInt16LE(ace + 2) === 8 + user.length &&
			sd.readUInt32LE(ace + 4) === (directory ? 0x1200a9 : 0x120089) && // read + directory traversal only
			sd.subarray(ace + 8, ace + 8 + user.length).equals(user)
		);
	};
}
