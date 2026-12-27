import { describe, expect, it } from "bun:test";
import { NativeDialogBroker, serializeHtmlForm } from "../src/local-control/dialogs";
import { parseHtmlForm } from "../src/tools/html-form/parse";

const BINDING = {
	machine: "itcupsserver",
	sessionId: "11111111-1111-4111-8111-111111111111",
	generation: "22222222-2222-4222-8222-222222222222",
};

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
			() => new Promise(resolve => { finishLocal = resolve; }),
		);
		const [pending] = broker.snapshot();
		finishLocal({ kind: "form_submit", data: { note: "local answer" } });
		const outcome = await racePromise;
		expect(outcome.source).toBe("local");

		const lateRemote = broker.resolve(BINDING, pending.id, { kind: "form_submit", data: { note: "web answer" } });
		expect(lateRemote).toEqual({ status: "rejected", reason: "already_answered_locally" });
	});
});
