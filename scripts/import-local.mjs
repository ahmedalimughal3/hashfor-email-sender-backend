#!/usr/bin/env node
// One-time import of the data the old app kept (in the project folder) into the backend's storage:
// the Vercel Blob store when BLOB_READ_WRITE_TOKEN is set, otherwise STORAGE_DIR.
//
//   cd backend && vercel env pull .env.local && npm run import-local -- ..
//
// The argument is the old app folder (default: the parent folder). Imports, if present:
//   config.yaml (or defaults/config.yaml), templates/*.html, .env (SMTP_* only), data/sent_log.csv,
//   data/do_not_contact.txt, data/audits/*.json, leads/*.csv, output/emails/*.html
// Safe to run twice except for the log: it asks before importing the log when the database already has one.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import YAML from "yaml";
import { parse } from "csv-parse/sync";
import * as store from "../lib/store.js";

const src = path.resolve(process.argv[2] || "..");
const p = (...a) => path.join(src, ...a);
const exists = (f) => fs.existsSync(f);
const say = (s) => console.log("  " + s);
console.log(`Importing from ${src} into ${store.storageKind() === "blob" ? "Vercel Blob" : store.STORAGE_DIR}\n`);

const cfgFile = [p("config.yaml"), p("backend", "defaults", "config.yaml")].find(exists);
if (cfgFile) {
  await store.saveConfig(YAML.parse(fs.readFileSync(cfgFile, "utf8")));
  say(`settings ← ${path.relative(src, cfgFile)}`);
}

const tplDir = [p("templates"), p("backend", "defaults", "templates")].find(exists);
if (tplDir) {
  for (const f of fs.readdirSync(tplDir).filter((f) => f.endsWith(".html"))) {
    await store.saveTemplate(f.replace(/\.html$/, ""), fs.readFileSync(path.join(tplDir, f), "utf8"));
  }
  say(`templates ← ${path.relative(src, tplDir)}/`);
}

if (exists(p(".env"))) {
  const env = {};
  for (const line of fs.readFileSync(p(".env"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(SMTP_[A-Z]+)\s*=\s*(.*?)\s*$/);
    if (m && m[2]) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  if (Object.keys(env).length) {
    await store.saveSmtp(env);
    say(`mailbox login ← .env (${Object.keys(env).join(", ")})`);
  }
}

if (exists(p("data", "do_not_contact.txt"))) {
  await store.saveDnc(fs.readFileSync(p("data", "do_not_contact.txt"), "utf8"));
  say("do-not-contact list ← data/do_not_contact.txt");
}

let audits = 0;
if (exists(p("data", "audits"))) {
  for (const f of fs.readdirSync(p("data", "audits")).filter((f) => f.endsWith(".json"))) {
    const file = p("data", "audits", f);
    if (Date.now() - fs.statSync(file).mtimeMs > store.AUDIT_CACHE_DAYS * 86400e3) continue;
    await store.saveAuditCache(f.replace(/\.json$/, ""), JSON.parse(fs.readFileSync(file, "utf8")), fs.statSync(file).mtimeMs);
    audits++;
  }
  say(`${audits} cached audits ← data/audits/`);
}

if (exists(p("leads"))) {
  const files = fs.readdirSync(p("leads")).filter((f) => f.toLowerCase().endsWith(".csv"));
  for (const f of files) await store.saveLeadFile(f, fs.readFileSync(p("leads", f), "utf8"));
  say(`${files.length} lead files ← leads/`);
}

// saved email copies first, so log rows can point at them
const copies = {};
if (exists(p("output", "emails"))) {
  const files = fs.readdirSync(p("output", "emails")).filter((f) => f.endsWith(".html"));
  for (const f of files) copies[`output/emails/${f}`] = await store.saveEmailCopy(f, fs.readFileSync(p("output", "emails", f), "utf8"));
  say(`${files.length} saved emails ← output/emails/`);
}

if (exists(p("data", "sent_log.csv"))) {
  const rows = parse(fs.readFileSync(p("data", "sent_log.csv"), "utf8"), { columns: true, skip_empty_lines: true, relax_column_count: true });
  let go = true;
  if ((await store.readLog()).length) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    go = /^y/i.test(await rl.question("  The database already has a sent log. Append the old one anyway? (y/N) "));
    rl.close();
  }
  if (go) {
    for (const r of rows) await store.appendLog({ ...r, email_file: r.email_file ? copies[r.email_file] || "" : "" });
    say(`${rows.length} log rows ← data/sent_log.csv`);
  }
}
console.log("\nDone.");
