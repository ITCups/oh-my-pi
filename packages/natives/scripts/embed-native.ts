import * as fs from "node:fs/promises";
import * as path from "node:path";
import packageJson from "../package.json" with { type: "json" };
import {
	containsLegacyVersionSentinel,
	containsVersionStamp,
	VERSION_STAMP_MAGIC,
} from "../native/version-sentinel.js";

const defaultNativeDir = path.join(import.meta.dir, "../native");

/**
 * zstd level for embedded addons. Each addon is its own frame with no
 * container header or timestamp, so identical addon bytes always embed
 * identically and consecutive binaries differ only where the addon did.
 */
export const EMBEDDED_ADDON_ZSTD_LEVEL = 19;

/** Platform/architecture pair whose addon a standalone binary embeds. */
export interface NativeEmbedTarget {
	readonly platform: string;
	readonly arch: string;
}

/** Inputs for {@link embeddedAddonFiles}. */
export interface EmbedOptions extends NativeEmbedTarget {
	/** Directory holding the built `pi_natives.*.node` addons; defaults to this package's `native/`. */
	readonly nativeDir?: string;
	/** Release the embedded addon must be stamped with; defaults to this package's version. */
	readonly version?: string;
	/**
	 * N-API export names that must be present in the addon binary. When omitted,
	 * extracted from `nativeBindings.<symbol>` references in `<nativeDir>/index.js`
	 * if that file exists.
	 */
	readonly requiredExports?: readonly string[];
}

/** Extract generated `nativeBindings.<symbol>` export names from `native/index.js`. */
async function resolveRequiredExports(dir: string, explicit?: readonly string[]): Promise<readonly string[]> {
	if (explicit !== undefined) return explicit;
	const indexPath = path.join(dir, "index.js");
	let source: string;
	try {
		source = await fs.readFile(indexPath, "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	const symbols = new Set<string>();
	for (const match of source.matchAll(/nativeBindings\.([A-Za-z0-9_]+)/g)) {
		if (match[1]) symbols.add(match[1]);
	}
	return [...symbols];
}

/** Return any required N-API export symbols absent as NUL-terminated ASCII strings in `bytes`. */
export function findMissingAddonExports(bytes: Uint8Array, requiredExports: readonly string[]): string[] {
	const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const missing: string[] = [];
	for (const symbol of requiredExports) {
		if (!buffer.includes(Buffer.from(`${symbol}\0`, "ascii"))) {
			missing.push(symbol);
		}
	}
	return missing;
}

/**
 * Build the in-memory `Bun.build({ files })` overrides that embed one target's
 * addon into a standalone binary: its `<addon>.node.zst` zstd frame and a
 * replacement for the checked-in null `native/embedded-addon.js` manifest that
 * points at it. Output is a pure function of the addon bytes (no timestamps, no
 * container), which keeps release-to-release binary patches small.
 *
 * Nothing is written to disk. Bun.build shares the runtime's directory cache
 * and never re-reads it on a miss, so a process that imported omp-natives before
 * writing the frame cannot resolve it; in-memory files bypass that lookup.
 *
 * @throws when the target's addon is missing, or when it lacks the
 * `@oh-my-pi/pi-natives@<version>` version stamp and legacy sentinel.
 */
export async function embeddedAddonFiles({
	platform,
	arch,
	nativeDir = defaultNativeDir,
	version = packageJson.version,
	requiredExports,
}: EmbedOptions): Promise<Record<string, string | Uint8Array>> {
	const platformTag = `${platform}-${arch}`;
	const filename = `pi_natives.${platformTag}.node`;

	// Override keys must equal the bundler's symlink-resolved module paths.
	const dir = await fs.realpath(nativeDir);
	const addonPath = path.join(dir, filename);
	let bytes: Buffer;
	try {
		bytes = await fs.readFile(addonPath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		throw new Error(`No native addon found for ${platformTag}: expected ${addonPath}`);
	}
	// Pre-stamp addons (npm releases and main builds before the stamp slot)
	// identify their release by the legacy export, which the loader accepts.
	if (!containsVersionStamp(bytes, version) && !containsLegacyVersionSentinel(bytes, version)) {
		throw new Error(
			`Native addon ${addonPath} does not carry the @oh-my-pi/pi-natives@${version} version stamp ` +
				`\`${VERSION_STAMP_MAGIC}${version}\`. Rebuild it (installs stamp automatically), run ` +
				`\`bun scripts/stamp-native-version.ts ${addonPath}\`, or fetch @oh-my-pi/pi-natives-${platformTag}@${version} before embedding.`,
		);
	}

	const expectedExports = await resolveRequiredExports(dir, requiredExports);
	if (expectedExports.length > 0) {
		const missing = findMissingAddonExports(bytes, expectedExports);
		if (missing.length > 0) {
			const preview = missing.slice(0, 8).join(", ");
			const extra = missing.length > 8 ? ` (+${missing.length - 8} more)` : "";
			throw new Error(
				`Native addon ${addonPath} carries version ${version} but is missing ${missing.length} required export(s): ${preview}${extra}. ` +
					`Rebuild the native addon for ${platformTag} instead of restamping a stale binary.`,
			);
		}
	}

	const frame = await Bun.zstdCompress(bytes, { level: EMBEDDED_ADDON_ZSTD_LEVEL });
	const hash = Bun.hash.xxHash64(bytes).toString(16).padStart(16, "0");
	const manifest = `import zstdPath from ${JSON.stringify(`./${filename}.zst`)} with { type: "file" };

export const embeddedAddon = {
	platformTag: ${JSON.stringify(platformTag)},
	version: ${JSON.stringify(version)},
	file: { filename: ${JSON.stringify(filename)}, size: ${bytes.length}, hash: ${JSON.stringify(hash)}, zstdPath },
};
`;

	return {
		[path.join(dir, `${filename}.zst`)]: frame,
		[path.join(dir, "embedded-addon.js")]: manifest,
	};
}
