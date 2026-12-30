import { describe, expect, it } from "bun:test";
import { NativeDialogBroker, type RemoteFormSubmitAnswer, serializeHtmlForm } from "../src/local-control/dialogs";
import { parseHtmlForm } from "../src/tools/html-form/parse";

const BINDING = {
	machine: "itcupsserver",
	sessionId: "11111111-1111-4111-8111-111111111111",
	generation: "22222222-2222-4222-8222-222222222222",
};

const IMAGE = { type: "image" as const, data: "aW1hZ2U=", mimeType: "image/png" };

describe("remote form image validation", () => {
	const form = serializeHtmlForm(parseHtmlForm('<form><label>Answer <input name="answer"></label></form>'));

	it.each(["image/png", "image/jpeg", "image/webp", "image/gif"])("preserves %s image blocks", async mimeType => {
		const broker = new NativeDialogBroker(BINDING);
		const outcome = broker.raceWithWinner({ kind: "html_form", form }, () => Promise.withResolvers<never>().promise);
		const answer: RemoteFormSubmitAnswer = {
			kind: "form_submit",
			data: { answer: "chosen" },
			resolvedImages: { answer: [{ ...IMAGE, mimeType }] },
			notes: [{ name: "answer", text: "note", images: [IMAGE] }],
		};
		try {
			const id = broker.snapshot()[0].id;
			expect(broker.resolve(BINDING, id, answer).status).toBe("accepted");
			expect((await outcome).answer).toEqual(answer);
			expect(broker.resolve(BINDING, id, answer).status).toBe("replayed");
			expect(
				broker.resolve(BINDING, id, {
					...answer,
					resolvedImages: { answer: [{ ...IMAGE, data: "ZGlmZmVyZW50", mimeType }] },
				}).status,
			).toBe("rejected");
		} finally {
			broker.close();
		}
	});

	it.each([
		["invalid field MIME", { resolvedImages: { answer: [{ ...IMAGE, mimeType: "image/svg+xml" }] } }],
		["invalid note MIME", { notes: [{ name: "answer", text: "", images: [{ ...IMAGE, mimeType: "text/plain" }] }] }],
		["empty data", { resolvedImages: { answer: [{ ...IMAGE, data: "" }] } }],
		["non-string data", { notes: [{ name: "answer", text: "", images: [{ ...IMAGE, data: 42 }] }] }],
		["invalid base64", { resolvedImages: { answer: [{ ...IMAGE, data: "!!!!" }] } }],
		["unknown image field", { resolvedImages: { missing: [IMAGE] } }],
		["invalid field container", { resolvedImages: [] }],
		["invalid image list", { resolvedImages: { answer: IMAGE } }],
		["null image", { resolvedImages: { answer: [null] } }],
		["invalid note", { notes: [null] }],
		[
			"combined count",
			{
				resolvedImages: { answer: Array.from({ length: 8 }, () => IMAGE) },
				notes: [{ name: "answer", text: "", images: [IMAGE] }],
			},
		],
		["field bytes", { resolvedImages: { answer: [{ ...IMAGE, data: "A".repeat(12 * 1024 * 1024 + 4) }] } }],
		[
			"combined bytes",
			{
				resolvedImages: { answer: [{ ...IMAGE, data: "A".repeat(12 * 1024 * 1024) }] },
				notes: [{ name: "answer", text: "", images: [IMAGE] }],
			},
		],
	] as const)("rejects %s without consuming the dialog", async (_label, payload) => {
		const broker = new NativeDialogBroker(BINDING);
		const outcome = broker.raceWithWinner({ kind: "html_form", form }, () => Promise.withResolvers<never>().promise);
		try {
			const id = broker.snapshot()[0].id;
			const answer = { kind: "form_submit", data: {}, ...payload } as unknown as RemoteFormSubmitAnswer;
			expect(broker.resolve(BINDING, id, answer)).toMatchObject({ status: "rejected" });
			expect(broker.snapshot()[0].id).toBe(id);
			expect(broker.resolve(BINDING, id, { kind: "form_submit", data: { answer: "retry" } }).status).toBe(
				"accepted",
			);
			expect((await outcome).answer).toMatchObject({ data: { answer: "retry" } });
		} finally {
			broker.close();
		}
	});

	it("accepts exactly eight images and 12 MiB of base64 across fields and notes", async () => {
		const broker = new NativeDialogBroker(BINDING);
		const outcome = broker.raceWithWinner({ kind: "html_form", form }, () => Promise.withResolvers<never>().promise);
		const data = "A".repeat((12 * 1024 * 1024) / 8);
		const image = { ...IMAGE, data };
		try {
			expect(
				broker.resolve(BINDING, broker.snapshot()[0].id, {
					kind: "form_submit",
					data: {},
					resolvedImages: { answer: Array.from({ length: 4 }, () => image) },
					notes: [{ name: "answer", text: "", images: Array.from({ length: 4 }, () => image) }],
				}).status,
			).toBe("accepted");
			expect((await outcome).source).toBe("remote");
		} finally {
			broker.close();
		}
	});
});

describe("Phase 02 NativeDialogBroker html_form & already_answered_locally", () => {
	it("serializes HtmlForm using array-of-objects without forbidden secret keys", () => {
		const form = parseHtmlForm(`
			<form>
				<input type="hidden" name="token" value="hidden-v" />
				<label>Token field <input type="text" name="secret" required /></label>
				<label>Count <input type="number" name="count" min="1" max="5" required /></label>
			</form>
		`);
		const serialized = serializeHtmlForm(form);
		const json = JSON.stringify(serialized);
		// Ensure "token" and "secret" appear as values, never as JSON object keys
		expect(json).not.toMatch(/"token"\s*:/);
		expect(json).not.toMatch(/"secret"\s*:/);
		expect(serialized.hidden).toEqual([{ name: "token", value: "hidden-v" }]);
	});

	it("validates form_submit via fieldError and rejects invalid answers", async () => {
		const broker = new NativeDialogBroker(BINDING);
		const form = parseHtmlForm(`
			<form>
				<label>Count <input type="number" name="count" min="1" max="5" required /></label>
			</form>
		`);
		const racePromise = broker.raceWithWinner(
			{ kind: "html_form", title: "Pick count", declinable: true, form: serializeHtmlForm(form) },
			() => new Promise(() => {}),
		);
		const [pending] = broker.snapshot();
		expect(pending.spec.kind).toBe("html_form");

		// Invalid value rejected
		const bad = broker.resolve(BINDING, pending.id, { kind: "form_submit", data: { count: 99 } });
		expect(bad.status).toBe("rejected");
		expect(bad.reason).toContain("validation_failed:count");

		// Valid value accepted
		const good = broker.resolve(BINDING, pending.id, { kind: "form_submit", data: { count: 3 } });
		expect(good.status).toBe("accepted");

		const outcome = await racePromise;
		expect(outcome.source).toBe("remote");
		expect(outcome.answer).toMatchObject({ kind: "form_submit", data: { count: 3 } });
	});

	it("returns already_answered_locally when resolved after local dismissal", async () => {
		const broker = new NativeDialogBroker(BINDING);
		const form = parseHtmlForm(`<form><label>Note <input type="text" name="note" /></label></form>`);
		let finishLocal!: (val: { kind: "form_submit"; data: { note: string } }) => void;
		const racePromise = broker.raceWithWinner(
			{ kind: "html_form", form: serializeHtmlForm(form) },
			() =>
				new Promise(resolve => {
					finishLocal = resolve;
				}),
		);
		const [pending] = broker.snapshot();
		finishLocal({ kind: "form_submit", data: { note: "local answer" } });
		const outcome = await racePromise;
		expect(outcome.source).toBe("local");

		const lateRemote = broker.resolve(BINDING, pending.id, { kind: "form_submit", data: { note: "web answer" } });
		expect(lateRemote).toEqual({ status: "rejected", reason: "already_answered_locally" });
	});
});
