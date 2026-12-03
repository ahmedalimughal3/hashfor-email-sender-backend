import crypto from "node:crypto";
import { start } from "workflow/api";
import { configProblems, loadConfig } from "@/lib/engine.js";
import { getSmtp, saveRun, setRunWorkflow } from "@/lib/store.js";
import { body, currentRun, err, handle, json, leadFile, mailboxReady, now, runSnapshot } from "@/lib/server.js";
import { campaign } from "@/workflows/campaign.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async () => json(await runSnapshot()));

export const POST = handle(async (req) => {
  if ((await currentRun()).running) return err("A run is already in progress.");
  const data = await body(req);
  if (!data.file) return err("Choose a lead file.");
  const { name } = await leadFile(data.file);
  const mode = data.mode || "preview";
  if (!["preview", "test", "send"].includes(mode)) return err("Unknown mode.");
  const opts = { mode, testTo: String(data.test_to || "").trim(), limit: parseInt(data.limit, 10) || 0, refresh: Boolean(data.refresh) };
  if (mode === "test" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(opts.testTo)) return err("Enter a valid email address to receive the test emails.");
  if (mode !== "preview") {
    const probs = configProblems(await loadConfig());
    if (!mailboxReady(await getSmtp())) probs.push("Connect your mailbox first (Settings → Mailbox).");
    if (probs.length) return err(probs.join(" "));
  }
  const id = crypto.randomUUID();
  const RUN = {
    id, running: true, mode, file: name, started_at: now(), total: 0, leads: [], log: [], current: null,
    waiting_until: null, stats: null, error: null, test_to: opts.testTo,
  };
  await saveRun(RUN);
  try {
    // Runs in the background as a durable workflow; the UI polls GET /api/run.
    const wf = await start(campaign, [{ id, files: [name], opts }]);
    await setRunWorkflow(id, wf.runId);
  } catch (e) {
    await saveRun({ ...RUN, running: false, finished_at: now(), error: `Couldn't start the run: ${e.message}` });
    return err(`Couldn't start the run: ${e.message}`, 500);
  }
  return json(await runSnapshot());
});
