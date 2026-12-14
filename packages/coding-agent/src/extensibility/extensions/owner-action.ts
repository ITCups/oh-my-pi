import type { DialogVim } from "../../ui/composer/vim-editor";
import { HtmlFormModel, type HtmlFormCallbacks } from "../../ui/forms/html-form";
import { parseHtmlForm } from "../../tools/html-form/parse";
import { prompt } from "@oh-my-pi/pi-utils";
import ownerActionForm from "../../prompts/tools/completion-owner-action.md" with { type: "text" };
import type { CompletionOwnerAction } from "./types";

// Only the native form's explicit submit callback issues evidence. Serialized tool
// results, normal ask answers and replayed session entries cannot populate this map.
const interactions = new WeakMap<object, CompletionOwnerAction>();
const timeouts = new WeakMap<object, CompletionOwnerAction>();

const MAX_PREVIEW_CHARS = 1200;
const MAX_PREVIEW_LINES = 16;

function formatOwnerPreview(value: string): string {
	let formatted = value;
	try {
		formatted = JSON.stringify(JSON.parse(value), null, 2);
	} catch {
		// Keep raw text when not JSON.
	}
	const lines = formatted.split("\n");
	if (lines.length <= MAX_PREVIEW_LINES && formatted.length <= MAX_PREVIEW_CHARS) return formatted;
	const kept: string[] = [];
	let chars = 0;
	for (const line of lines) {
		if (kept.length >= MAX_PREVIEW_LINES) break;
		const remaining = MAX_PREVIEW_CHARS - chars;
		if (remaining <= 0) break;
		if (line.length > remaining) {
			kept.push(`${line.slice(0, remaining)}…`);
			chars = MAX_PREVIEW_CHARS;
			break;
		}
		kept.push(line);
		chars += line.length + 1;
	}
	return `${kept.join("\n")}\n… (${value.length} chars total; full payload bound by approval signature)`;
}

export function ownerActionIdentity(action: CompletionOwnerAction): string {
	if (
		!action ||
		!["correction", "resume"].includes(action.kind) ||
		[action.scopeId, action.originalTaskId, action.before, action.after, action.explanation].some(
			value => typeof value !== "string" || !value.trim(),
		)
	) {
		throw new Error("Invalid completion owner action");
	}
	return JSON.stringify([
		action.kind,
		action.scopeId,
		action.originalTaskId,
		action.before,
		action.after,
		action.explanation,
	]);
}

export function consumeOwnerInteraction(result: unknown, action: CompletionOwnerAction): boolean {
	if (!result || typeof result !== "object" || interactions.get(result) !== action) return false;
	interactions.delete(result);
	return true;
}

export function consumeOwnerTimeout(result: unknown, action: CompletionOwnerAction): boolean {
	if (!result || typeof result !== "object" || timeouts.get(result) !== action) return false;
	timeouts.delete(result);
	return true;
}

/** Host-only presentation options; completion evidence callbacks cannot be replaced. */
export interface OwnerActionDialogOptions extends Pick<HtmlFormCallbacks, "claimKeys" | "releaseKeys"> {
	focused?: boolean;
	native?: () => boolean;
	vim?: DialogVim;
}

/** Native host only: mount with HtmlFormDialog({ model }); cancel on abort/unmount. */
export function createOwnerActionDialog(
	action: CompletionOwnerAction,
	options: OwnerActionDialogOptions,
	settle: (evidence: object | undefined) => void,
): HtmlFormModel {
	ownerActionIdentity(action);
	// prompt.render is unescaped for Markdown; escape the data before placing it in HTML.
	// Cap rendered before/after previews to avoid repaint stalls on multi-KB JSON payloads
	// while keeping ownerActionIdentity and the signed audit entry bound to the full action.
	const display: Record<keyof CompletionOwnerAction, string> = {
		...action,
		before: formatOwnerPreview(action.before),
		after: formatOwnerPreview(action.after),
	};
	const escaped: Record<keyof CompletionOwnerAction, string> = { ...display };
	for (const key of Object.keys(escaped) as Array<keyof CompletionOwnerAction>) {
		escaped[key] = escaped[key]
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}
	let settled = false;
	const finish = (outcome: "approved" | "rejected" | "timed_out") => {
		if (settled) return;
		settled = true;
		if (outcome === "approved") {
			const evidence = {};
			interactions.set(evidence, action);
			settle(evidence);
			return;
		}
		if (outcome === "timed_out") {
			const marker = {};
			timeouts.set(marker, action);
			settle(marker);
			return;
		}
		settle(undefined);
	};
	return new HtmlFormModel(
		parseHtmlForm(prompt.render(ownerActionForm, escaped)),
		{
			claimKeys: options.claimKeys,
			releaseKeys: options.releaseKeys,
			onSubmit: result => finish(result.data.decision === "approve" ? "approved" : "rejected"),
			onTimeout: () => finish("timed_out"),
			onCancel: () => finish("rejected"),
		},
		{ focused: options.focused, native: options.native, vim: options.vim, submitSingleField: false },
	);
}
