import type { DialogVim } from "../../ui/composer/vim-editor";
import { HtmlFormModel, type HtmlFormCallbacks } from "../../ui/forms/html-form";
import { parseHtmlForm } from "../../tools/html-form/parse";
import { prompt } from "@oh-my-pi/pi-utils";
import ownerActionForm from "../../prompts/tools/completion-owner-action.md" with { type: "text" };
import type { CompletionOwnerAction } from "./types";

// Only the native form's explicit submit callback issues evidence. Serialized tool
// results, normal ask answers and replayed session entries cannot populate this map.
const interactions = new WeakMap<object, CompletionOwnerAction>();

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
	const escaped: Record<keyof CompletionOwnerAction, string> = { ...action };
	for (const key of Object.keys(escaped) as Array<keyof CompletionOwnerAction>) {
		escaped[key] = escaped[key]
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}
	let settled = false;
	const finish = (approved: boolean) => {
		if (settled) return;
		settled = true;
		const evidence = approved ? {} : undefined;
		if (evidence) interactions.set(evidence, action);
		settle(evidence);
	};
	return new HtmlFormModel(
		parseHtmlForm(prompt.render(ownerActionForm, escaped)),
		{
			claimKeys: options.claimKeys,
			releaseKeys: options.releaseKeys,
			onSubmit: result => finish(result.data.decision === "approve"),
			onTimeout: () => finish(false),
			onCancel: () => finish(false),
		},
		{ focused: options.focused, native: options.native, vim: options.vim, submitSingleField: false },
	);
}
