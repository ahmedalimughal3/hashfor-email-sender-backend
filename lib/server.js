// Helpers shared by the route handlers in app/api and the campaign workflow.
import { NextResponse } from "next/server";
import { getRun as getWorkflowRun } from "workflow/api";
import { buildContext, configProblems, loadConfig } from "./engine.js";
import { LeadFileError, parseLeads } from "./leads.js";
import * as store from "./store.js";

export const TEMPLATES = ["low", "medium", "high"];

// ── responses & errors ─────────────────────────────────────────────────────────
export class HttpError extends Error {
  constructor(code, msg) {
    super(msg);
    this.code = code;
  }
}

export const json = (data, status = 200) => NextResponse.json(data, { status });
export const err = (msg, code = 400) => json({ error: msg }, code);

/** Wraps a route handler: thrown HttpErrors become JSON errors, others a 500. Awaits Next's async params. */
export const handle = (fn) => async (req, ctx) => {
  try {
    const params = ctx?.params ? await ctx.params : {};
    return await fn(req, params);
  } catch (e) {
    const code = e instanceof HttpError ? e.code : e.status || 500;
    if (code >= 500) console.error(e);
    return err(e.message || "Server error", code);
  }
};

/** Parses a JSON body; an empty or invalid body counts as {}. */
export async function body(req) {
  try {
    const data = await req.json();
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

export const mailboxReady = (env) => Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD);

// ── lead files ─────────────────────────────────────────────────────────────────
export function safeCsvName(name) {
  const base = String(name || "").split(/[\\/]/).pop().replace(/[^A-Za-z0-9._ -]/g, "_").trim() || "leads.csv";
  return base.toLowerCase().endsWith(".csv") ? base : base + ".csv";
}

/** Returns { name, text } of a stored lead file, or throws 404. */
export async function leadFile(name) {
  const safeName = safeCsvName(name);
  const text = await store.getLeadFile(safeName);
  if (text == null) throw new HttpError(404, "Lead file not found");
  return { name: safeName, text };
}

export function summarizeLeads(name, text, meta = {}) {
  try {
    const { leads, problems } = parseLeads(text);
    return { name, usable: leads.length, skipped: problems.length, modified: meta.modified, size: meta.size };
  } catch (e) {
    return { name, error: e instanceof LeadFileError ? `${name}: ${e.message}` : e.message, usable: 0, skipped: 0 };
  }
}

// ── settings ───────────────────────────────────────────────────────────────────
export async function settingsPayload() {
  const [cfg, env, dnc] = await Promise.all([loadConfig(), store.getSmtp(), store.getDnc()]);
  return {
    config: cfg,
    smtp: { host: env.SMTP_HOST || "", port: env.SMTP_PORT || "587", user: env.SMTP_USER || "", password_set: Boolean(env.SMTP_PASSWORD) },
    dnc: dnc.split(/\r?\n/).filter((l) => !l.startsWith("#")).join("\n").trim(),
    problems: configProblems(cfg),
  };
}

// ── template samples ───────────────────────────────────────────────────────────
export function sampleAudit(name) {
  const [score, f, r, s] = { low: [34, 52, 28, 22], medium: [62, 74, 58, 55], high: [81, 88, 79, 77] }[name];
  return {
    website: "https://www.brightsmiledental.com", score, findability: f, readability: r, selectability: s,
    seo_score: f, pages_analyzed: 12, issues: Array.from({ length: 9 }, (_, i) => ({ title: `Issue ${i}`, fix: "", severity: "medium" })),
    strengths: [], business_name: "", from_cache: true,
  };
}

export const sampleContext = (cfg, name) =>
  buildContext(cfg, "Bright Smile Dental", "brightsmiledental.com", "https://www.brightsmiledental.com",
    { city: "Miami", category: "Dentist" }, sampleAudit(name));

// ── campaign run state (kept in Redis, updated by the workflow's steps) ────────
export const now = () => Date.now() / 1000;
const STAGE_LABEL = { auditing: "Auditing", audited: "Scored", sending: "Sending", sent: "Sent", previewed: "Preview saved", failed: "Failed" };
const MAX_LOG = 400;

/** Applies one engine event to the run object. */
export function applyEvent(RUN, e) {
  const t = e.type;
  if (t === "log") RUN.log.push({ time: now(), level: e.level, text: e.text });
  else if (t === "start") {
    RUN.total = e.total;
    RUN.leads = e.leads.map((l) => ({ ...l, stage: "queued" }));
  } else if (t === "lead") {
    const idx = e.index - 1;
    if (RUN.leads[idx]) {
      const { type, index, ...rest } = e;
      Object.assign(RUN.leads[idx], rest);
    }
    RUN.current = idx;
    RUN.waiting_until = null;
    const detail =
      (e.score != null && e.stage === "audited" ? ` · ${e.score}/100 → ${e.template}` : "") +
      (e.note && e.stage === "failed" ? ` · ${e.note}` : "");
    RUN.log.push({ time: now(), level: e.stage === "failed" ? "error" : "info", text: `${STAGE_LABEL[e.stage] || e.stage}: ${e.domain}${detail}` });
  } else if (t === "waiting") RUN.waiting_until = e.until;
  else if (t === "done") RUN.stats = e.stats;
  if (RUN.log.length > MAX_LOG) RUN.log = RUN.log.slice(-MAX_LOG);
}

/**
 * Loads the run with this id and returns { run, emit, flush }: emit applies an event and saves it
 * (in order, in the background); flush waits for the saves. Events for an older run are ignored.
 */
export async function runEmitter(id) {
  const RUN = await store.getRun();
  const mine = RUN.id === id;
  let chain = Promise.resolve();
  const emit = (e) => {
    if (!mine) return;
    applyEvent(RUN, e);
    const snapshot = JSON.parse(JSON.stringify(RUN));
    chain = chain.then(() => store.saveRun(snapshot)).catch((er) => console.error("saving run state:", er));
  };
  return { run: RUN, emit, flush: () => chain, mine };
}

/**
 * Reads the run. If it says "running" but its workflow has ended (stopped, crashed, cancelled),
 * marks it finished, so a stuck run never blocks new ones.
 */
export async function currentRun() {
  const RUN = await store.getRun();
  if (!RUN.running || !RUN.id) return RUN;
  let status;
  try {
    const workflowId = await store.getRunWorkflow(RUN.id);
    if (!workflowId) {
      // start() never returned a workflow (crashed in between): give up after a minute
      if (now() - (RUN.started_at || 0) < 60) return RUN;
      status = "failed";
    } else status = await getWorkflowRun(workflowId).status;
  } catch {
    return RUN;
  }
  if (!["completed", "failed", "cancelled"].includes(status)) return RUN;
  const latest = await store.getRun(); // the last step may have just finished it
  if (!latest.running || latest.id !== RUN.id) return latest;
  latest.running = false;
  latest.finished_at = now();
  if (status === "cancelled") {
    latest.log.push({ time: now(), level: "warn", text: latest.waiting_until ? "Stopped during the wait between emails." : "Stopped." });
  } else if (status === "failed" && !latest.error) {
    latest.error = "The run stopped unexpectedly. Check the backend's Workflows tab in Vercel for details.";
    latest.log.push({ time: now(), level: "error", text: latest.error });
  }
  latest.waiting_until = null;
  await store.saveRun(latest);
  return latest;
}

export async function runSnapshot(brief = false) {
  const RUN = await currentRun();
  const snap = { ...RUN, stopping: Boolean(RUN.running && RUN.id && (await store.stopRequested(RUN.id))) };
  if (brief) {
    delete snap.leads;
    delete snap.log;
  } else {
    snap.leads = RUN.leads || [];
    snap.log = (RUN.log || []).slice(-200);
  }
  return snap;
}
