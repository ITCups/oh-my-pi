import { HtmlFormDialog, type HtmlFormDialogOptions } from "@oh-my-pi/pi-tui/html-form/dialog";
import { parseHtmlForm } from "@oh-my-pi/pi-tui/html-form/parse";
import { prompt } from "@oh-my-pi/pi-utils";
import ownerActionForm from "../../prompts/tools/completion-owner-action.md" with { type: "text" };
import type { CompletionOwnerAction } from "./types";

// Only the native form's explicit submit callback issues evidence. Serialized tool
// results, normal ask answers and replayed session entries cannot populate this map.
const interactions = new WeakMap<object, CompletionOwnerAction>();

export function ownerActionIdentity(action: CompletionOwnerAction): string {
	if (!action || !["correction", "resume"].includes(action.kind) ||
		[action.scopeId, action.originalTaskId, action.before, action.after, action.explanation]
			.some(value => typeof value !== "string" || !value.trim())) {
		throw new Error("Invalid completion owner action");
	}
	return JSON.stringify([action.kind, action.scopeId, action.originalTaskId, action.before, action.after, action.explanation]);
}

export function consumeOwnerInteraction(result: unknown, action: CompletionOwnerAction): boolean {
	if (!result || typeof result !== "object" || interactions.get(result) !== action) return false;
	interactions.delete(result);
	return true;
}

/** Native host only: never use caller HTML or expose the submit callback as a tool. */
export function createOwnerActionDialog(
	action: CompletionOwnerAction,
	options: Omit<HtmlFormDialogOptions, "onSubmit" | "onCancel" | "onTimeout">,
	settle: (evidence: object | undefined) => void,
): HtmlFormDialog {
	ownerActionIdentity(action);
	// prompt.render is unescaped for Markdown; escape the data before placing it in HTML.
	const escaped = Object.fromEntries(Object.entries(action).map(([key, value]) =>
		[key, value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")]));
	let settled = false;
	const finish = (approved: boolean) => {
		if (settled) return;
		settled = true;
		const evidence = approved ? {} : undefined;
		if (evidence) interactions.set(evidence, action);
		settle(evidence);
	};
	return new HtmlFormDialog(parseHtmlForm(prompt.render(ownerActionForm, escaped)), {
		...options,
		onSubmit: data => finish(data.decision === "approve"),
		onTimeout: () => finish(false),
		onCancel: () => finish(false),
	});
}
