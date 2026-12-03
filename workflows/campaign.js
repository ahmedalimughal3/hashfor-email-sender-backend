// A campaign run as a durable Vercel Workflow: it keeps going for hours, across many short function calls,
// even after the browser is closed. Each lead is one step (audit + email); the 1–3 minute pause between
// emails is a workflow sleep, which costs nothing while it waits.
//
// Steps never retry on their own (maxRetries = 0): a retried "send" step could email a lead twice.
import { sleep } from "workflow";

export async function campaign(input) {
  "use workflow";
  let prep;
  try {
    prep = await prepareStep(input);
  } catch (e) {
    await finishStep(input.id, null, e.message);
    return;
  }
  let stats = prep.stats;
  try {
    for (let n = 1; n <= prep.queue.length; n++) {
      if (await stoppedStep(input.id)) {
        await finishStep(input.id, stats, null, "Stopped. Leads not reached yet can be processed in a later run.");
        return;
      }
      const r = await leadStep(input, prep.cfg, prep.queue[n - 1], n, stats);
      stats = r.stats;
      if (r.wait && n < prep.queue.length) {
        await waitingStep(input.id, r.wait);
        await sleep(`${r.wait}s`);
        if (await stoppedStep(input.id)) {
          await finishStep(input.id, stats, null, "Stopped during the wait between emails.");
          return;
        }
      }
    }
  } catch (e) {
    await finishStep(input.id, stats, e.message);
    return;
  }
  await finishStep(input.id, stats);
}

// ── steps (full Node.js access) ────────────────────────────────────────────────
async function prepareStep(input) {
  "use step";
  const { prepareCampaign } = await import("../lib/engine.js");
  const { leadFile, runEmitter } = await import("../lib/server.js");
  const { emit, flush } = await runEmitter(input.id);
  try {
    const sources = [];
    for (const name of input.files) sources.push(await leadFile(name));
    return await prepareCampaign(sources, input.opts, emit);
  } finally {
    await flush();
  }
}
prepareStep.maxRetries = 0;

async function leadStep(input, cfg, lead, n, stats) {
  "use step";
  const { countOutcome, processLead } = await import("../lib/engine.js");
  const { runEmitter } = await import("../lib/server.js");
  const { emit, flush } = await runEmitter(input.id);
  try {
    const { outcome, wait } = await processLead(cfg, lead, n, input.opts, emit);
    return { stats: countOutcome({ ...stats }, outcome), wait };
  } finally {
    await flush();
  }
}
leadStep.maxRetries = 0;

async function waitingStep(id, seconds) {
  "use step";
  const { runEmitter } = await import("../lib/server.js");
  const { emit, flush } = await runEmitter(id);
  emit({ type: "waiting", seconds, until: Date.now() / 1000 + seconds });
  await flush();
}
waitingStep.maxRetries = 2;

async function stoppedStep(id) {
  "use step";
  const { stopRequested } = await import("../lib/store.js");
  return stopRequested(id);
}
stoppedStep.maxRetries = 2;

async function finishStep(id, stats, error = null, note = null) {
  "use step";
  const { runEmitter, now } = await import("../lib/server.js");
  const { saveRun } = await import("../lib/store.js");
  const { run, emit, flush, mine } = await runEmitter(id);
  if (note) emit({ type: "log", level: "warn", text: note });
  if (error) emit({ type: "log", level: "error", text: error });
  if (stats) emit({ type: "done", stats });
  await flush();
  if (!mine) return;
  Object.assign(run, { running: false, finished_at: now(), waiting_until: null, error: error || run.error || null });
  await saveRun(run);
}
finishStep.maxRetries = 2;
