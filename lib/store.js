// Where everything lives: settings, mailbox login, templates, do-not-contact list, sent log, lead files,
// audit cache (30 days), the live campaign run and saved copies of every email.
//
// Two storage options, picked automatically:
//   BLOB_READ_WRITE_TOKEN set  → a private Vercel Blob store (works on Vercel, Railway, anywhere).
//   otherwise                  → files in STORAGE_DIR (default backend/.local-data). On Railway, attach a
//                                Volume and set STORAGE_DIR to its mount path, or data is lost on redeploy.
//                                Not possible on Vercel (no persistent disk): there, a Blob store is required.
//
// Defaults for the first start (config + templates) ship in backend/defaults/.
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { del, get, list, put } from "@vercel/blob";

export const DEFAULTS = path.join(/*turbopackIgnore: true*/ process.cwd(), "defaults");
export const STORAGE_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || path.join(process.cwd(), ".local-data"));
export const AUDIT_CACHE_DAYS = 30;

// ── drivers: text files by path ────────────────────────────────────────────────
const fileDriver = {
  name: "disk",
  file: (p) => path.join(STORAGE_DIR, p),
  async read(p) {
    const f = this.file(p);
    return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null;
  },
  async write(p, text) {
    const f = this.file(p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`; // write-then-rename: readers never see half a file
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, f);
  },
  async remove(p) {
    fs.rmSync(this.file(p), { force: true });
  },
  /** [{ name, size, modified }] of the files directly in folder `dir` */
  async list(dir) {
    const d = this.file(dir);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).filter((n) => !n.endsWith(".tmp")).map((name) => {
      const st = fs.statSync(path.join(d, name));
      return { name, size: st.size, modified: Math.floor(st.mtimeMs / 1000) };
    });
  },
  async append(p, line) {
    const f = this.file(p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.appendFileSync(f, line);
  },
};

const blobDriver = {
  name: "blob",
  async read(p) {
    const res = await get(p, { access: "private", useCache: false });
    if (!res || res.statusCode !== 200) return null;
    return new Response(res.stream).text();
  },
  async write(p, text) {
    await put(p, text, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: contentType(p) });
  },
  async remove(p) {
    await del(p).catch(() => {});
  },
  async list(dir) {
    const out = [];
    let cursor;
    do {
      const page = await list({ prefix: dir.replace(/\/?$/, "/"), cursor, limit: 1000 });
      for (const b of page.blobs) {
        out.push({ name: b.pathname.slice(dir.length + 1), size: b.size, modified: Math.floor(new Date(b.uploadedAt).getTime() / 1000) });
      }
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out.filter((b) => b.name && !b.name.includes("/"));
  },
  // Blob has no append: read, add, write back. Only the campaign (one step at a time) appends.
  async append(p, line) {
    await this.write(p, ((await this.read(p)) || "") + line);
  },
};

function contentType(p) {
  if (p.endsWith(".html")) return "text/html; charset=utf-8";
  if (p.endsWith(".json")) return "application/json";
  if (p.endsWith(".csv")) return "text/csv; charset=utf-8";
  return "text/plain; charset=utf-8";
}

function driver() {
  if (process.env.BLOB_READ_WRITE_TOKEN) return blobDriver;
  if (process.env.VERCEL) {
    throw new Error("Storage not connected: add a private Vercel Blob store to the backend project (Vercel → Storage → Blob), which sets BLOB_READ_WRITE_TOKEN.");
  }
  return fileDriver;
}
export const storageKind = () => driver().name;

const readJSON = async (p) => {
  const t = await driver().read(p);
  return t == null ? null : JSON.parse(t);
};
const writeJSON = (p, v) => driver().write(p, JSON.stringify(v));

// ── settings ───────────────────────────────────────────────────────────────────
export async function getConfig() {
  return (await readJSON("config.json")) ?? YAML.parse(fs.readFileSync(path.join(DEFAULTS, "config.yaml"), "utf8"));
}
export const saveConfig = (cfg) => writeJSON("config.json", cfg);

/** Mailbox login saved in the app; values saved here win over the SMTP_* environment variables. */
export async function getSmtp() {
  const saved = (await readJSON("smtp.json")) || {};
  const out = {};
  for (const k of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD"]) out[k] = saved[k] || process.env[k] || "";
  return out;
}
export async function saveSmtp(updates) {
  await writeJSON("smtp.json", { ...((await readJSON("smtp.json")) || {}), ...updates });
}

export async function getDnc() {
  return (await driver().read("do_not_contact.txt")) || "";
}
export const saveDnc = (text) => driver().write("do_not_contact.txt", text);

// ── templates ──────────────────────────────────────────────────────────────────
export async function getTemplate(name) {
  const saved = await driver().read(`templates/${name}.html`);
  if (saved != null) return saved;
  const file = path.join(DEFAULTS, "templates", `${name}.html`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}
export const saveTemplate = (name, text) => driver().write(`templates/${name}.html`, text);

// ── sent log (one JSON row per line, oldest first) ─────────────────────────────
export async function readLog() {
  const text = (await driver().read("sent_log.jsonl")) || "";
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
export const appendLog = (row) => driver().append("sent_log.jsonl", JSON.stringify(row) + "\n");

// ── lead files ─────────────────────────────────────────────────────────────────
/** { name: { size, modified } } */
export async function leadIndex() {
  const files = (await driver().list("leads")).filter((f) => f.name.toLowerCase().endsWith(".csv"));
  return Object.fromEntries(files.map((f) => [f.name, { size: f.size, modified: f.modified }]));
}
export const getLeadFile = (name) => driver().read(`leads/${name}`);
export const saveLeadFile = (name, text) => driver().write(`leads/${name}`, text);
export const deleteLeadFile = (name) => driver().remove(`leads/${name}`);

// ── audit cache (30 days) ──────────────────────────────────────────────────────
export async function getAuditCache(host) {
  const e = await readJSON(`audits/${host}.json`);
  if (!e?.saved_at || Date.now() - e.saved_at > AUDIT_CACHE_DAYS * 86400e3) return null;
  return e.raw;
}
export const saveAuditCache = (host, raw, savedAt = Date.now()) => writeJSON(`audits/${host}.json`, { saved_at: savedAt, raw });

// ── campaign run ───────────────────────────────────────────────────────────────
export const getRun = async () => (await readJSON("run/current.json")) || { running: false };
export const saveRun = (run) => writeJSON("run/current.json", run);
export const setRunWorkflow = (runId, workflowId) => driver().write(`run/${runId}.workflow`, workflowId);
export const getRunWorkflow = (runId) => driver().read(`run/${runId}.workflow`);
export const setStopFlag = (runId) => driver().write(`run/${runId}.stop`, "1");
export const stopRequested = async (runId) => Boolean(await driver().read(`run/${runId}.stop`));

// ── saved email copies ─────────────────────────────────────────────────────────
export async function saveEmailCopy(name, html) {
  const p = `emails/${name}`;
  await driver().write(p, html);
  return p;
}
export const readEmailCopy = (p) => driver().read(`emails/${path.posix.basename(p)}`);
