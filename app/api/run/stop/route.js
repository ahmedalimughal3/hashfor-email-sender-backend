import { getRun as getWorkflowRun } from "workflow/api";
import { getRunWorkflow, setStopFlag } from "@/lib/store.js";
import { currentRun, handle, json, now, runSnapshot } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Stops after the current website. During the pause between emails it stops right away.
export const POST = handle(async () => {
  const RUN = await currentRun();
  if (RUN.running && RUN.id) {
    await setStopFlag(RUN.id);
    const workflowId = await getRunWorkflow(RUN.id);
    if (workflowId && RUN.waiting_until && RUN.waiting_until > now()) {
      try {
        await getWorkflowRun(workflowId).cancel();
      } catch {}
    }
  }
  return json(await runSnapshot());
});
