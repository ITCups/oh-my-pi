import type { ImageContent } from "@oh-my-pi/pi-ai";
import { isRecord, logger } from "@oh-my-pi/pi-utils";
import { fieldError, type HtmlFormValue } from "../tools/html-form/data";
import { type FormField, type HtmlForm, spansText } from "../tools/html-form/parse";

export interface HostBinding {
	machine: string;
	sessionId: string;
	generation: string;
}

export interface SerializedHtmlForm {
	sections: HtmlForm["sections"];
	fields: HtmlForm["fields"];
	hidden: Array<{ name: string; value: string }>;
	cards: HtmlForm["cards"];
}

export interface RemoteFormSubmitAnswer {
	kind: "form_submit";
	data: Record<string, HtmlFormValue | null>;
	notes?: Array<{
		name: string;
		question?: string;
		option?: string;
		value?: string | boolean;
		unchosen?: boolean;
		text: string;
		attachmentIds?: string[];
		images?: Array<{ type: "image"; data: string; mimeType: string }>;
	}>;
	fieldAttachments?: Record<string, string[]>;
	resolvedImages?: Record<string, Array<{ type: "image"; data: string; mimeType: string }>>;
}

export type DialogSpec =
	| { kind: "select"; title: string; options: string[] }
	| { kind: "confirm"; title: string; message: string }
	| { kind: "input"; title: string; maxLength: number }
	| {
			kind: "ask";
			questions: Array<{
				id: string;
				question: string;
				options: Array<{ label: string; description?: string }>;
				multi?: boolean;
			}>;
	  }
	| {
			kind: "html_form";
			title?: string;
			declinable?: boolean;
			deadlineAtMs?: number;
			form: SerializedHtmlForm;
	  };
export type DialogAnswer =
	| string
	| boolean
	| { kind: "submit"; results: Array<{ id: string; selectedOptions: string[]; customInput?: string }> }
	| RemoteFormSubmitAnswer
	| { kind: "cancel" }
	| { kind: "decline" }
	| { kind: "chat" };
export interface PendingDialog {
	id: string;
	binding: HostBinding;
	spec: DialogSpec;
}
export type Resolution = { status: "accepted" | "replayed" | "rejected"; reason?: string };
export interface DialogOutcome {
	answer: DialogAnswer | undefined;
	source: "local" | "remote" | "cancelled";
}

type Entry = {
	dialog: PendingDialog;
	finish: (answer: DialogAnswer | undefined, remote: boolean) => void;
};

const RECEIPT_LIMIT = 256;
const MAX_SERIALIZED_FORM_BYTES = 160 * 1024;
const MAX_FORM_IMAGES = 8;
const MAX_FORM_IMAGE_BASE64_BYTES = 12 * 1024 * 1024;
const FORM_IMAGE_MIME_TYPES: Record<string, true> = {
	"image/png": true,
	"image/jpeg": true,
	"image/webp": true,
	"image/gif": true,
};

export function serializeHtmlForm(form: HtmlForm): SerializedHtmlForm {
	const serialized: SerializedHtmlForm = {
		sections: structuredClone(form.sections),
		fields: structuredClone(form.fields),
		hidden: Array.from(form.hidden, ([name, value]) => ({ name, value })),
		cards: structuredClone(form.cards),
	};
	if (Buffer.byteLength(JSON.stringify(serialized), "utf8") > MAX_SERIALIZED_FORM_BYTES) {
		throw new Error("Serialized HTML form exceeds 160 KiB snapshot bound");
	}
	return serialized;
}

export function extractFormTitle(form: HtmlForm): string | undefined {
	for (const section of form.sections) {
		if (section.title.length > 0) {
			const text = spansText(section.title).trim();
			if (text) return text.slice(0, 120);
		}
		for (const block of section.blocks) {
			if (block.kind === "text" && block.heading) {
				const text = spansText(block.spans).trim();
				if (text) return text.slice(0, 120);
			}
		}
	}
	return undefined;
}

function collectSerializedFields(form: SerializedHtmlForm): FormField[] {
	const out: FormField[] = [];
	const seen = new Set<string>();
	const push = (field: FormField) => {
		if (!seen.has(field.name)) {
			seen.add(field.name);
			out.push(field);
		}
	};
	for (const sec of form.sections) {
		for (const block of sec.blocks) {
			if (block.kind === "field") push(block.field);
		}
	}
	for (const field of form.fields) push(field);
	return out;
}

function copySpec(spec: DialogSpec): DialogSpec {
	switch (spec.kind) {
		case "select":
			return { kind: "select", title: spec.title, options: [...spec.options] };
		case "confirm":
			return { kind: "confirm", title: spec.title, message: spec.message };
		case "input":
			return { kind: "input", title: spec.title, maxLength: spec.maxLength };
		case "ask":
			return {
				kind: "ask",
				questions: spec.questions.map(question => ({
					...question,
					options: question.options.map(option => ({ ...option })),
				})),
			};
		case "html_form":
			return {
				kind: "html_form",
				...(spec.title !== undefined ? { title: spec.title } : {}),
				...(spec.declinable !== undefined ? { declinable: spec.declinable } : {}),
				...(spec.deadlineAtMs !== undefined ? { deadlineAtMs: spec.deadlineAtMs } : {}),
				form: structuredClone(spec.form),
			};
		default:
			throw new Error("Unsupported dialog kind");
	}
}

function validateHtmlFormSubmit(
	spec: Extract<DialogSpec, { kind: "html_form" }>,
	answer: RemoteFormSubmitAnswer,
): { ok: true; answer: RemoteFormSubmitAnswer } | { ok: false; reason: string } {
	if (!answer.data || typeof answer.data !== "object" || Array.isArray(answer.data)) {
		return { ok: false, reason: "validation_failed:data:must be an object" };
	}
	const fields = collectSerializedFields(spec.form);
	const fieldByName = new Map(fields.map(f => [f.name, f]));
	const cardNames = new Set(spec.form.cards.map(c => c.name).filter(Boolean));
	const hiddenNames = new Set(spec.form.hidden.map(h => h.name));

	for (const key of Object.keys(answer.data)) {
		if (!fieldByName.has(key) && !cardNames.has(key) && !hiddenNames.has(key)) {
			return { ok: false, reason: `validation_failed:${key}:unknown field` };
		}
	}
	const cleanData: Record<string, HtmlFormValue | null> = {};
	for (const field of fields) {
		const rawVal = answer.data[field.name];
		if (field.kind === "choice") {
			const disabledVals = new Set(field.options.filter(o => o.disabled).map(o => o.value));
			if (field.multi) {
				const arr = Array.isArray(rawVal) ? rawVal.map(String) : [];
				if (arr.some(v => disabledVals.has(v))) {
					return { ok: false, reason: `validation_failed:${field.name}:disabled option` };
				}
				const err = fieldError(field, arr);
				if (err) return { ok: false, reason: `validation_failed:${field.name}:${err}` };
				cleanData[field.name] = arr;
			} else {
				const str = typeof rawVal === "string" ? rawVal : "";
				if (str && disabledVals.has(str)) {
					return { ok: false, reason: `validation_failed:${field.name}:disabled option` };
				}
				const err = fieldError(field, str || undefined);
				if (err) return { ok: false, reason: `validation_failed:${field.name}:${err}` };
				if (str) cleanData[field.name] = str;
			}
		} else {
			const str = rawVal == null ? "" : String(rawVal);
			const err = fieldError(field, str);
			if (err) return { ok: false, reason: `validation_failed:${field.name}:${err}` };
			cleanData[field.name] = field.type === "number" && str.trim() !== "" ? Number(str) : str;
		}
	}
	for (const cardName of cardNames) {
		const v = answer.data[cardName];
		if (typeof v === "boolean") cleanData[cardName] = v;
	}
	for (const h of spec.form.hidden) {
		cleanData[h.name] = h.value;
	}

	let imageCount = 0;
	let imageBytes = 0;
	const validateImages = (value: unknown): ImageContent[] | undefined => {
		if (!Array.isArray(value) || imageCount + value.length > MAX_FORM_IMAGES) return undefined;
		const images: ImageContent[] = [];
		for (const image of value) {
			if (
				!isRecord(image) ||
				image.type !== "image" ||
				typeof image.data !== "string" ||
				image.data.length === 0 ||
				typeof image.mimeType !== "string" ||
				!Object.hasOwn(FORM_IMAGE_MIME_TYPES, image.mimeType)
			)
				return undefined;
			imageBytes += Buffer.byteLength(image.data, "utf8");
			if (
				imageBytes > MAX_FORM_IMAGE_BASE64_BYTES ||
				image.data.length % 4 !== 0 ||
				!/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
			)
				return undefined;
			imageCount++;
			images.push({ type: "image", data: image.data, mimeType: image.mimeType });
		}
		return images;
	};
	const resolvedImages: Record<string, ImageContent[]> = {};
	if (answer.resolvedImages !== undefined) {
		if (!isRecord(answer.resolvedImages)) {
			return { ok: false, reason: "validation_failed:resolvedImages:must be an object" };
		}
		for (const [name, value] of Object.entries(answer.resolvedImages)) {
			if (!fieldByName.has(name)) return { ok: false, reason: `validation_failed:${name}:unknown image field` };
			const images = validateImages(value);
			if (!images) return { ok: false, reason: `validation_failed:${name}:invalid or oversized images` };
			Object.defineProperty(resolvedImages, name, { value: images, enumerable: true });
		}
	}
	const notes: NonNullable<RemoteFormSubmitAnswer["notes"]> = [];
	if (answer.notes !== undefined) {
		if (!Array.isArray(answer.notes)) return { ok: false, reason: "validation_failed:notes:must be an array" };
		for (const note of answer.notes) {
			if (
				!isRecord(note) ||
				typeof note.name !== "string" ||
				(!fieldByName.has(note.name) && !cardNames.has(note.name)) ||
				typeof note.text !== "string" ||
				(note.question !== undefined && typeof note.question !== "string") ||
				(note.option !== undefined && typeof note.option !== "string") ||
				(note.value !== undefined && typeof note.value !== "string" && typeof note.value !== "boolean") ||
				(note.unchosen !== undefined && typeof note.unchosen !== "boolean") ||
				(note.attachmentIds !== undefined &&
					(!Array.isArray(note.attachmentIds) || note.attachmentIds.some(id => typeof id !== "string")))
			)
				return { ok: false, reason: "validation_failed:notes:invalid note" };
			const images = note.images === undefined ? undefined : validateImages(note.images);
			if (note.images !== undefined && !images) {
				return { ok: false, reason: "validation_failed:notes:invalid or oversized images" };
			}
			notes.push({
				name: note.name,
				text: note.text,
				...(note.question !== undefined ? { question: note.question } : {}),
				...(note.option !== undefined ? { option: note.option } : {}),
				...(note.value !== undefined ? { value: note.value } : {}),
				...(note.unchosen !== undefined ? { unchosen: note.unchosen } : {}),
				...(note.attachmentIds !== undefined ? { attachmentIds: [...note.attachmentIds] } : {}),
				...(images ? { images } : {}),
			});
		}
	}
	return {
		ok: true,
		answer: {
			kind: "form_submit",
			data: cleanData,
			...(answer.notes !== undefined ? { notes } : {}),
			...(answer.fieldAttachments ? { fieldAttachments: structuredClone(answer.fieldAttachments) } : {}),
			...(answer.resolvedImages !== undefined ? { resolvedImages } : {}),
		},
	};
}

function normalizeAnswer(
	spec: DialogSpec,
	answer: DialogAnswer,
	trustedLocal = false,
): { answer?: DialogAnswer; reason?: string } {
	if (typeof answer === "object" && answer !== null && answer.kind === "cancel") {
		return { answer: { kind: "cancel" } };
	}
	switch (spec.kind) {
		case "select":
			return typeof answer === "string" && spec.options.includes(answer) ? { answer } : {};
		case "confirm":
			return typeof answer === "boolean" ? { answer } : {};
		case "input":
			return typeof answer === "string" && (trustedLocal || answer.length <= spec.maxLength) ? { answer } : {};
		case "html_form": {
			if (typeof answer !== "object" || answer === null) return {};
			if (answer.kind === "chat") return { answer: { kind: "chat" } };
			if (answer.kind === "decline") {
				return spec.declinable ? { answer: { kind: "decline" } } : { reason: "not declinable" };
			}
			if (answer.kind === "form_submit") {
				if (trustedLocal) return { answer };
				const checked = validateHtmlFormSubmit(spec, answer);
				return checked.ok ? { answer: checked.answer } : { reason: checked.reason };
			}
			return {};
		}
		case "ask": {
			if (typeof answer !== "object" || answer === null) return {};
			if (answer.kind === "chat") return { answer: { kind: "chat" } };
			if (
				answer.kind !== "submit" ||
				!Array.isArray(answer.results) ||
				answer.results.length !== spec.questions.length
			)
				return {};
			const byId = new Map(answer.results.map(result => [result?.id, result]));
			if (
				byId.size !== spec.questions.length ||
				new Set(spec.questions.map(question => question.id)).size !== spec.questions.length
			)
				return {};
			const results: Array<{ id: string; selectedOptions: string[]; customInput?: string }> = [];
			for (const question of spec.questions) {
				const result = byId.get(question.id);
				if (
					!result ||
					!Array.isArray(result.selectedOptions) ||
					(!question.multi && result.selectedOptions.length > 1) ||
					new Set(result.selectedOptions).size !== result.selectedOptions.length ||
					result.selectedOptions.some(
						label => typeof label !== "string" || !question.options.some(option => option.label === label),
					) ||
					(result.customInput !== undefined &&
						(typeof result.customInput !== "string" || (!trustedLocal && result.customInput.length > 4096)))
				)
					return {};
				results.push({
					id: question.id,
					selectedOptions: [...result.selectedOptions],
					...(result.customInput === undefined ? {} : { customInput: result.customInput }),
				});
			}
			return { answer: { kind: "submit", results } };
		}
	}
}

function answerFingerprint(answer: DialogAnswer): string {
	return new Bun.CryptoHasher("sha256").update(JSON.stringify(answer)).digest("hex");
}

export class NativeDialogBroker {
	readonly binding: HostBinding;
	readonly #pending = new Map<string, Entry>();
	readonly #receipts = new Map<string, { spec: DialogSpec; fingerprint: string }>();
	readonly #localSettled = new Set<string>();
	readonly #listeners = new Set<(pending: PendingDialog[]) => void>();
	#closed = false;

	constructor(binding: HostBinding) {
		this.binding = Object.freeze({ ...binding });
	}

	snapshot(): PendingDialog[] {
		return Array.from(this.#pending.values(), ({ dialog }) => ({
			id: dialog.id,
			binding: { ...dialog.binding },
			spec: copySpec(dialog.spec),
		}));
	}

	subscribe(listener: (pending: PendingDialog[]) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	#notify(): void {
		for (const listener of this.#listeners) {
			try {
				listener(this.snapshot());
			} catch {
				// Observer failures must not turn a failed view into a host-process crash.
				logger.warn("Native-control dialog observer failed");
			}
		}
	}

	resolve(binding: HostBinding, id: string, answer: DialogAnswer): Resolution {
		if (
			binding.machine !== this.binding.machine ||
			binding.sessionId !== this.binding.sessionId ||
			binding.generation !== this.binding.generation
		) {
			return { status: "rejected", reason: "binding mismatch" };
		}
		const entry = this.#pending.get(id);
		if (!entry) {
			const receipt = this.#receipts.get(id);
			if (receipt) {
				const checked = normalizeAnswer(receipt.spec, answer);
				if (checked.answer !== undefined && answerFingerprint(checked.answer) === receipt.fingerprint)
					return { status: "replayed" };
				return { status: "rejected", reason: "stale or conflicting answer" };
			}
			if (this.#localSettled.has(id)) {
				return { status: "rejected", reason: "already_answered_locally" };
			}
			return { status: "rejected", reason: "already_answered_locally" };
		}
		const checked = normalizeAnswer(entry.dialog.spec, answer);
		if (checked.answer === undefined) {
			return { status: "rejected", reason: checked.reason || "invalid answer" };
		}
		entry.finish(checked.answer, true);
		return { status: "accepted" };
	}

	race(
		spec: DialogSpec,
		local: (signal: AbortSignal) => Promise<DialogAnswer | undefined>,
		signal?: AbortSignal,
	): Promise<DialogAnswer | undefined> {
		return this.raceWithWinner(spec, local, signal).then(outcome => outcome.answer);
	}

	raceWithWinner(
		spec: DialogSpec,
		local: (signal: AbortSignal) => Promise<DialogAnswer | undefined>,
		signal?: AbortSignal,
	): Promise<DialogOutcome> {
		if (this.#closed || signal?.aborted) return Promise.resolve({ answer: undefined, source: "cancelled" });
		const dialog: PendingDialog = { id: crypto.randomUUID(), binding: this.binding, spec: copySpec(spec) };
		const controller = new AbortController();
		const { promise, resolve, reject } = Promise.withResolvers<DialogOutcome>();
		const cleanup = () => {
			this.#pending.delete(dialog.id);
			signal?.removeEventListener("abort", cancel);
		};
		const finish = (answer: DialogAnswer | undefined, remote: boolean) => {
			if (!this.#pending.has(dialog.id)) return;
			cleanup();
			if (remote && answer !== undefined) {
				this.#receipts.set(dialog.id, { spec: dialog.spec, fingerprint: answerFingerprint(answer) });
				if (this.#receipts.size > RECEIPT_LIMIT) {
					const oldest = this.#receipts.keys().next().value;
					if (oldest !== undefined) this.#receipts.delete(oldest);
				}
			} else if (!remote) {
				this.#localSettled.add(dialog.id);
				if (this.#localSettled.size > RECEIPT_LIMIT) {
					const oldest = this.#localSettled.values().next().value;
					if (oldest !== undefined) this.#localSettled.delete(oldest);
				}
			}
			if (remote || answer === undefined) controller.abort();
			resolve({ answer, source: remote ? "remote" : answer === undefined ? "cancelled" : "local" });
			this.#notify();
		};
		const fail = (error: unknown) => {
			if (!this.#pending.has(dialog.id)) return;
			cleanup();
			controller.abort();
			reject(error);
			this.#notify();
		};
		const cancel = () => finish(undefined, false);
		this.#pending.set(dialog.id, { dialog, finish });
		signal?.addEventListener("abort", cancel, { once: true });
		this.#notify();
		if (!this.#pending.has(dialog.id)) return promise;
		try {
			Promise.resolve(local(controller.signal)).then(answer => {
				if (!this.#pending.has(dialog.id)) return;
				if (answer === undefined) {
					finish(undefined, false);
					return;
				}
				const checked = normalizeAnswer(dialog.spec, answer, true);
				if (checked.answer === undefined) fail(new Error("Invalid local dialog answer"));
				else finish(checked.answer, false);
			}, fail);
		} catch (error) {
			fail(error);
		}
		return promise;
	}

	cancelPending(): void {
		for (const entry of Array.from(this.#pending.values())) entry.finish(undefined, false);
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.cancelPending();
		this.#receipts.clear();
	}
}
