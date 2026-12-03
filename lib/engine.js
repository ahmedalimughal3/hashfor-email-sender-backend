// Campaign engine shared by the web app (as Vercel Workflow steps, see workflows/campaign.js) and cli.js.
//
// leads CSV → Hashfor audit → pick template by score → score-card image → email → log
//
// A run is split into parts that each fit in one function call:
//   prepareCampaign()  read leads, apply skip rules / limits, check the mailbox login
//   processLead()      audit one website, build its email, send or save it, log it
//   (the 1–3 min wait between emails happens between processLead calls)
import { AuditError, auditWebsite } from "./audit.js";
import { parseLeads } from "./leads.js";
import { Mailer, buildMessage, esc, isAuthError, render, safe } from "./mailer.js";
import { buildScorecard } from "./scorecard.js";
import * as store from "./store.js";

export const LOG_FIELDS = ["time", "email", "website", "business_name", "score", "template", "status", "note", "email_file"];

export const LOGIN_HELP =
  "Email login failed. Check the mailbox address and password in Settings. Gmail and Google Workspace " +
  "need a 16-letter App Password (Google Account → Security → 2-Step Verification → App passwords), " +
  "not your normal password.";

// ── config ─────────────────────────────────────────────────────────────────────
export const loadConfig = store.getConfig;

export function configProblems(cfg) {
  const probs = [];
  const email = String(cfg.sender?.email || "");
  if (email.includes("yourdomain.com") || !email.trim()) probs.push("Sender email is not set (Settings → Sender).");
  if (String(cfg.company?.address || "").includes("Your street")) probs.push("Company address still has the placeholder text.");
  return probs;
}

export function pickTemplate(score, bands) {
  if (score < bands.low_below) return "low";
  if (score < bands.high_from) return "medium";
  return "high";
}

export function host(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// ── log ────────────────────────────────────────────────────────────────────────
// Times are stored in the app's time zone (APP_TIMEZONE, e.g. "Asia/Karachi"; Vercel's servers run in UTC),
// so "sent today" and the daily limit follow your day.
const TZ = process.env.APP_TIMEZONE || undefined;
const pad = (n) => String(n).padStart(2, "0");
function localParts(d = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  return p;
}
const localIso = (d) => {
  const p = localParts(d);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
};

export const readLog = store.readLog;

export async function writeLog(row) {
  const full = Object.fromEntries(LOG_FIELDS.map((k) => [k, String(k === "time" ? localIso() : row[k] ?? "")]));
  await store.appendLog(full);
  return full;
}

export async function blockedSet() {
  return new Set((await store.getDnc()).split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter((l) => l && !l.startsWith("#")));
}

export async function contacted() {
  const sent = (await readLog()).filter((r) => r.status === "sent");
  return { emails: new Set(sent.map((r) => r.email.toLowerCase())), hosts: new Set(sent.map((r) => host(r.website))) };
}

export async function sentToday() {
  const today = localIso().slice(0, 10);
  return (await readLog()).filter((r) => r.status === "sent" && r.time.startsWith(today)).length;
}

// ── building one email ─────────────────────────────────────────────────────────
export function buildContext(cfg, business, domain, website, lead, audit) {
  const companySite = cfg.company.website;
  const first = lead.contact_name ? lead.contact_name.trim().split(/\s+/)[0] : "";
  const replyTo = cfg.sender.reply_to || cfg.sender.email;
  const replyLink =
    "mailto:" + replyTo +
    "?subject=" + encodeURIComponent(`YES - free fix plan for ${domain}`) +
    "&body=" + encodeURIComponent("YES, please send the free fix plan.");
  return {
    greeting: first ? `Hi ${first}` : `Hi ${business} team`,
    business_name: business, contact_name: lead.contact_name || "", first_name: first,
    website, domain, city: lead.city || "", category: (lead.category || "").toLowerCase(),
    score: audit.score, findability: audit.findability, readability: audit.readability,
    selectability: audit.selectability, seo_score: audit.seo_score,
    top_issues: audit.issues, issue_count: audit.issues.length, pages_analyzed: audit.pages_analyzed,
    sender_name: cfg.sender.name, company_name: cfg.company.name,
    company_website: companySite,
    company_website_display: companySite.split("//").pop().replace(/\/+$/, ""),
    company_address: String(cfg.company.address || "").trim(),
    reply_link: replyLink,
    cta_button: safe(
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0 0;">' +
        '<tr><td style="border-radius:999px;background:#2f3e46;">' +
        `<a href="${esc(replyLink)}" style="display:inline-block;padding:13px 28px;border-radius:999px;` +
        "font-family:Poppins,'Avenir Next','Helvetica Neue',Arial,sans-serif;font-size:15px;" +
        'font-weight:600;color:#ffffff;text-decoration:none;">Get my free fix plan &rarr;</a>' +
        "</td></tr></table>",
    ),
    score_image: "",
  };
}

/** Simple score table, used only if the picture can't be drawn. */
function scoreTable(audit) {
  const row = (label, v) =>
    `<tr><td style="padding:6px 0;color:#2f3e46;">${label}</td><td align="right" style="padding:6px 0;color:#354f52;"><b>${v}/100</b></td></tr>`;
  return safe(
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" ' +
      'style="border:1px solid #e5e7eb;border-radius:12px;padding:14px 18px;font-size:14px;">' +
      row("Overall AI visibility", audit.score) + row("Findability (SEO)", audit.findability) +
      row("Readability (AEO)", audit.readability) + row("Selectability (GEO)", audit.selectability) + "</table>",
  );
}

/** Returns { msg, subject, template, viewable } — viewable has the image inlined for the app's preview. */
export async function buildEmail(cfg, to, business, domain, website, lead, audit, { onWarn } = {}) {
  const s = cfg.sending;
  const template = pickTemplate(audit.score, cfg.score_bands);
  const ctx = buildContext(cfg, business, domain, website, lead, audit);
  let image = null;
  if (s.score_image !== false) {
    try {
      const png = await buildScorecard(
        business, domain, audit.score,
        { findability: audit.findability, readability: audit.readability, selectability: audit.selectability },
        audit.issues.length, cfg.company.name,
      );
      image = { png, filename: `${domain}.png` };
      ctx.score_image = safe(
        `<a href="${esc(ctx.reply_link)}" style="text-decoration:none;">` +
          '<img src="cid:scorecard" width="528" style="display:block;width:100%;max-width:528px;' +
          `height:auto;border:0;" alt="${esc(business)}: AI visibility score ${audit.score}/100"></a>`,
      );
    } catch (e) {
      onWarn?.(`Score picture failed (${e.message}); using a score table instead.`);
      ctx.score_image = scoreTable(audit);
    }
  }
  const [subject, body] = await render(template, ctx);
  const msg = buildMessage(cfg.sender, to, subject, body, image);
  const viewable = image ? body.replace("cid:scorecard", "data:image/png;base64," + image.png.toString("base64")) : body;
  return { msg, subject, template, viewable };
}

/** Saves the email as a standalone HTML file; returns its stored path (kept in the log). */
export async function saveCopy(domain, to, subject, viewable, status) {
  const p = localParts();
  const stamp = `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}`;
  const name = `${stamp}_${domain.toLowerCase().replace(/[^a-z0-9.-]/g, "_")}.html`;
  return store.saveEmailCopy(name, `<!-- to: ${esc(to)} | subject: ${esc(subject)} | status: ${status} -->\n` + viewable);
}

// ── a whole run ────────────────────────────────────────────────────────────────
export const emptyStats = () => ({ sent: 0, previewed: 0, failed: 0, skipped: 0, total: 0 });
export const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));

/** Connects to the mailbox (or throws a readable error). */
export async function openMailer() {
  const mailer = new Mailer(await store.getSmtp());
  try {
    await mailer.connect();
  } catch (e) {
    mailer.close();
    throw new Error(isAuthError(e) ? LOGIN_HELP : `Couldn't connect to the mailbox: ${e.message}`);
  }
  return mailer;
}

/**
 * Reads the leads and decides what to process. sources = [{ name, text }] (CSV contents).
 * opts = { mode: "preview"|"test"|"send", testTo, limit, refresh }.
 * Returns { cfg, queue, stats }. Throws Error for setup problems (wrong password, missing sender…).
 */
export async function prepareCampaign(sources, opts, emit = () => {}) {
  const cfg = await loadConfig();
  const mode = opts.mode || "preview";
  const sending = mode === "send" || mode === "test";
  const stats = emptyStats();
  const say = (text, level = "info") => emit({ type: "log", level, text });

  if (mode === "test" && !opts.testTo) throw new Error("Enter the address the test emails should go to.");
  if (sending) {
    const probs = configProblems(cfg);
    if (probs.length) throw new Error(probs.join(" "));
  }

  let leads = [];
  for (const { name, text } of sources) {
    const { leads: found, problems } = parseLeads(text);
    say(`${name}: ${found.length} usable leads` + (problems.length ? `, ${problems.length} rows skipped` : ""));
    const reasons = {};
    for (const pr of problems) {
      const r = pr.split(": ").slice(1).join(": ") || pr;
      reasons[r] = (reasons[r] || 0) + 1;
    }
    for (const [reason, n] of Object.entries(reasons)) say(`${n} × ${reason}`, "muted");
    leads = leads.concat(found);
  }

  const done = await contacted();
  const blocked = await blockedSet();
  let queue = [];
  for (const lead of leads) {
    if (blocked.has(lead.email) || blocked.has(host(lead.website)) || blocked.has(lead.email.split("@").pop())) {
      say(`Skipped ${lead.email}: on do-not-contact list`, "muted");
      stats.skipped++;
      continue;
    }
    if (mode === "send" && cfg.sending.skip_already_contacted &&
        (done.emails.has(lead.email) || done.hosts.has(host(lead.website)))) {
      say(`Skipped ${lead.email}: already contacted`, "muted");
      stats.skipped++;
      continue;
    }
    queue.push(lead);
  }
  if (opts.limit) queue = queue.slice(0, opts.limit);
  if (mode === "send") {
    const room = Math.max(0, cfg.sending.daily_limit - (await sentToday()));
    if (queue.length > room) {
      say(`Daily limit reached soon: sending ${room} now. Run again tomorrow for the rest.`, "warn");
      queue = queue.slice(0, room);
    }
  }

  stats.total = queue.length;
  emit({
    type: "start", mode, total: queue.length,
    leads: queue.map((l) => ({ email: l.email, domain: host(l.website), business: l.business_name })),
  });
  if (!queue.length) say("Nothing to process.", "warn");
  else if (sending) (await openMailer()).close(); // a wrong password stops the run before any audit is wasted
  return { cfg, queue, stats };
}

/**
 * Audits one lead and sends (or saves) its email. n is 1-based.
 * Returns { outcome: "sent"|"previewed"|"failed", wait } — wait = seconds to pause before the next email.
 * `mailer` is optional: one is opened (and closed) here when needed.
 */
export async function processLead(cfg, lead, n, opts, emit = () => {}, mailer = null) {
  const mode = opts.mode || "preview";
  const sending = mode === "send" || mode === "test";
  const a = cfg.audit, s = cfg.sending;
  const say = (text, level = "info") => emit({ type: "log", level, text });
  const domain = host(lead.website);
  const base = { type: "lead", index: n, email: lead.email, domain };

  emit({ ...base, stage: "auditing" });
  const t0 = Date.now();
  let audit;
  try {
    audit = await auditWebsite(lead.website, {
      maxPages: a.max_pages, timeoutMinutes: a.timeout_minutes, retries: a.retries, useCache: !opts.refresh,
    });
  } catch (e) {
    if (!(e instanceof AuditError)) e = new AuditError(e.message);
    await writeLog({ email: lead.email, website: lead.website, business_name: lead.business_name, status: "audit_failed", note: e.message.slice(0, 300) });
    emit({ ...base, stage: "failed", note: `Audit failed: ${e.message}` });
    return { outcome: "failed", wait: 0 };
  }
  const took = audit.from_cache ? "cached" : `${Math.round((Date.now() - t0) / 1000)}s`;
  const business = lead.business_name || audit.business_name ||
    domain.split(".")[0].replace(/^./, (c) => c.toUpperCase());
  const to = mode === "test" ? opts.testTo : lead.email;
  const { msg, subject, template, viewable } = await buildEmail(
    cfg, to, business, domain, lead.website,
    { contact_name: lead.contact_name, city: lead.city, category: lead.category }, audit,
    { onWarn: (t) => say(t, "warn") },
  );
  emit({ ...base, stage: "audited", score: audit.score, template, note: `audit ${took}` });
  const row = { email: lead.email, website: lead.website, business_name: business, score: audit.score, template };

  if (!sending) {
    const copy = await saveCopy(domain, lead.email, subject, viewable, "previewed");
    await writeLog({ ...row, status: "previewed", email_file: copy });
    emit({ ...base, stage: "previewed", score: audit.score, template, subject });
    return { outcome: "previewed", wait: 0 };
  }

  emit({ ...base, stage: "sending", score: audit.score, template });
  const own = !mailer;
  try {
    if (own) mailer = await openMailer();
    await mailer.send(msg);
  } catch (e) {
    await writeLog({ ...row, status: "send_failed", note: e.message.slice(0, 300) });
    emit({ ...base, stage: "failed", score: audit.score, template, note: `Send failed: ${e.message}` });
    return { outcome: "failed", wait: 0 };
  } finally {
    if (own) mailer?.close();
  }
  const status = mode === "send" ? "sent" : "test_sent";
  let copy = "";
  try {
    copy = await saveCopy(domain, to, subject, viewable, status);
  } catch (e) {
    say(`Email sent, but its copy couldn't be saved: ${e.message}`, "warn");
  }
  await writeLog({ ...row, status, note: mode === "send" ? "" : `test copy to ${to}`, email_file: copy });
  emit({ ...base, stage: "sent", score: audit.score, template, subject, to });
  return { outcome: "sent", wait: randInt(s.delay_seconds_min, s.delay_seconds_max) };
}

export function countOutcome(stats, outcome) {
  if (outcome === "sent") stats.sent++;
  else if (outcome === "previewed") stats.previewed++;
  else stats.failed++;
  return stats;
}

// ── running a whole campaign in one process (used by cli.js) ───────────────────
/** Stop signal: stop() ends the run after the current lead (or right away during a wait). */
export class Stopper {
  stopped = false;
  #wake = null;
  stop() {
    this.stopped = true;
    this.#wake?.();
  }
  /** Waits ms; resolves true if stopped meanwhile. */
  wait(ms) {
    if (this.stopped) return Promise.resolve(true);
    return new Promise((resolve) => {
      const t = setTimeout(() => ((this.#wake = null), resolve(false)), ms);
      this.#wake = () => (clearTimeout(t), (this.#wake = null), resolve(true));
    });
  }
}

export async function runCampaign(sources, opts, emit = () => {}, stop = new Stopper()) {
  const { cfg, queue, stats } = await prepareCampaign(sources, opts, emit);
  const sending = opts.mode === "send" || opts.mode === "test";
  const mailer = sending && queue.length ? await openMailer() : null;
  try {
    for (let n = 1; n <= queue.length; n++) {
      if (stop.stopped) {
        emit({ type: "log", level: "warn", text: "Stopped. Leads not reached yet can be processed in a later run." });
        break;
      }
      const { outcome, wait } = await processLead(cfg, queue[n - 1], n, opts, emit, mailer);
      countOutcome(stats, outcome);
      if (wait && n < queue.length && !stop.stopped) {
        emit({ type: "waiting", seconds: wait, until: Date.now() / 1000 + wait });
        if (await stop.wait(wait * 1000)) {
          emit({ type: "log", level: "warn", text: "Stopped during the wait between emails." });
          break;
        }
      }
    }
  } finally {
    mailer?.close();
  }
  emit({ type: "done", stats });
  return stats;
}
