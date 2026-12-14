import { describe, expect, it } from "bun:test";
import { type Component, TUI } from "@oh-my-pi/pi-tui";
import { VirtualTerminal } from "./virtual-terminal";

class CounterLine implements Component {
	label = "initial";
	renders = 0;

	render(_width: number): string[] {
		this.renders++;
		return [this.label];
	}

	invalidate(): void {}
}

describe("TUI detached render pause", () => {
	it("suppresses rendering while detached and performs a full repaint on attach", async () => {
		const term = new VirtualTerminal(80, 24);
		const tui = new TUI(term);
		const comp = new CounterLine();
		tui.addChild(comp);
		tui.start();
		await new Promise(r => setTimeout(r, 40));
		const initialRenders = comp.renders;
		expect(initialRenders).toBeGreaterThan(0);

		tui.setDetached(true);
		expect(tui.detached).toBe(true);
		comp.label = "updated-while-detached";
		tui.requestRender();
		tui.requestRender(true);
		tui.renderNow();
		await new Promise(r => setTimeout(r, 50));
		expect(comp.renders).toBe(initialRenders);

		tui.setDetached(false);
		expect(tui.detached).toBe(false);
		await new Promise(r => setTimeout(r, 50));
		expect(comp.renders).toBeGreaterThan(initialRenders);
		tui.stop();
	});
});
