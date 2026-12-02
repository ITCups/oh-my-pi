import type { NativeIdleController, NativeIdleTiming } from "../../src/local-control/idle-controller";
import { ManualNativeIdleTiming } from "./native-idle-timing";

/**
 * Private-process proof entry point, not a CLI/runtime option.
 * Supply the real controller constructor from the verified source and inject the
 * returned controller into the isolated host proof. Retain the real eligibility
 * callbacks, boot clock, connector, observation and broker.
 *
 * The driver advances 30_000 ms at a time while yielding for real host/connector
 * work. It must observe real eligibility before accumulating time. A stale ACK,
 * attendance, infrastructure work or a continuity change must still reset proof.
 * No prompt is submitted by this fixture. It does not launch or stop a process.
 */
export function composeNativeIdleHost(RealController: typeof NativeIdleController) {
	const timing = new ManualNativeIdleTiming();
	let constructed = false;
	class HostIdleController extends RealController {
		constructor(_productionTiming: NativeIdleTiming) {
			if (constructed) throw new Error("Proof composition permits exactly one native idle owner");
			super(timing);
			constructed = true;
		}
	}
	return { Controller: HostIdleController, timing, installed: () => constructed };
}
