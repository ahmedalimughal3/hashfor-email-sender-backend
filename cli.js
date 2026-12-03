#!/usr/bin/env node
// Hashfor Email Sender (command line). The same engine powers the web app: npm start
//
//   node cli.js leads/my_leads.csv                      preview only: audits and saves the emails, sends nothing
//   node cli.js leads/my_leads.csv --test-to me@x.com   send every email to YOU instead of the lead
//   node cli.js leads/my_leads.csv --send               really send to the leads
// Options: --limit 10 (only the first 10 leads), --refresh (re-audit even if audited in the last 30 days)
//
// Uses the same database and file storage as the deployed app: put the backend's environment variables in
// backend/.env.local first (`vercel env pull .env.local` in this folder does that).
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

// lib/store.js reads the default config/templates relative to the working directory: switch to backend/
// (lead-file paths given on the command line stay relative to where you ran the command).
const startDir = process.cwd();
process.chdir(path.dirname(fileURLToPath(import.meta.url)));
const { Stopper, runCampaign } = await import("./lib/engine.js");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    send: { type: "boolean", default: false },
    "test-to": { type: "string" },
    limit: { type: "string", default: "0" },
    refresh: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help || !positionals.length) {
  console.log(`Usage: node cli.js <leads.csv>... [--test-to you@x.com | --send] [--limit N] [--refresh]`);
  process.exit(positionals.length ? 0 : 1);
}

function printEvent(e) {
  if (e.type === "log") console.log((e.level === "muted" ? "   " : "") + e.text);
  else if (e.type === "start") console.log(`\nMode: ${e.mode.toUpperCase()} · ${e.total} lead(s) to process\n`);
  else if (e.type === "lead") {
    const head = `[${e.index}] ${e.domain} (${e.email})`;
    if (e.stage === "auditing") console.log(`${head}\n   auditing…`);
    else if (e.stage === "audited") console.log(`   score ${e.score}/100 → ${e.template} template (${e.note || ""})`);
    else if (e.stage === "previewed") console.log("   preview saved (Sent emails page)");
    else if (e.stage === "sent") console.log(`   ✉ sent to ${e.to}`);
    else if (e.stage === "failed") console.log(`   FAILED: ${e.note || ""}`);
  } else if (e.type === "waiting") console.log(`   waiting ${e.seconds}s before next email…`);
  else if (e.type === "done") {
    const s = e.stats;
    console.log(`\nDone. sent: ${s.sent} · previewed: ${s.previewed} · failed: ${s.failed} · skipped: ${s.skipped}`);
  }
}

const stop = new Stopper();
process.on("SIGINT", () => {
  if (stop.stopped) process.exit(130);
  console.log("\nStopping after the current website… (Ctrl+C again to quit now)");
  stop.stop();
});

const mode = values.send ? "send" : values["test-to"] ? "test" : "preview";
try {
  const sources = positionals.map((p) => ({ name: path.basename(p), text: fs.readFileSync(path.resolve(startDir, p), "utf8") }));
  await runCampaign(sources, { mode, testTo: values["test-to"] || "", limit: parseInt(values.limit, 10) || 0, refresh: values.refresh }, printEvent, stop);
} catch (e) {
  console.error(`\n${e.message}`);
  process.exit(1);
}
