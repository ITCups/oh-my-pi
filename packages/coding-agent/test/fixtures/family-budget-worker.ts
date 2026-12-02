import type { TaskFamilyAdmission, TaskFamilyContext, TaskNestedBenefit } from "../../src/task/family-budget";
import type { ThreadId } from "../../src/thread/identity";
import { RpcLink, type RpcApi, type RpcFrame, type RpcMethod } from "../../src/thread/rpc";

export type FamilyWorkerApi = {
	admit: RpcMethod<
		[family: TaskFamilyContext, id: string, owner: ThreadId, benefit?: TaskNestedBenefit],
		TaskFamilyAdmission
	>;
	attach: RpcMethod<[family: TaskFamilyContext, id: string, sessionId: string, owner: ThreadId], TaskFamilyContext>;
	finish: RpcMethod<[family: TaskFamilyContext, id: string], void>;
};

const link = new RpcLink<FamilyWorkerApi, RpcApi>(
	{
		send: frame => postMessage(frame),
		listen: handler => {
			const listener = (event: MessageEvent<RpcFrame>): void => handler(event.data);
			addEventListener("message", listener);
			return () => removeEventListener("message", listener);
		},
	},
	{ name: "family-worker-fixture" },
);
link.handle("admit", (family, id, owner, benefit) => family.acquire(id, owner, "task", benefit));
link.handle("attach", (family, id, sessionId, owner) => family.attach(id, sessionId, owner));
link.handle("finish", (family, id) => family.finish(id, "completed"));
postMessage({ ready: true });
