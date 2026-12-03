// Where everything lives (Vercel has no persistent disk).
//
//   Upstash Redis  → settings, mailbox login, templates, do-not-contact list, sent log, lead files,
//                    audit cache (30 days) and the live campaign run.
//   Vercel Blob    → saved copies of every email (HTML with the score card inlined), private.
//
// Defaults for the first start (config + templates) ship in backend/defaults/.
// Local development without those services: data goes to backend/.local-data/ instead (never on Vercel).
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { Redis } from "@upstash/redis";
import { get, put } from "@vercel/blob";

const P = "hes:"; // key prefix, so the database can be shared with other apps
export const DEFAULTS = path.join(/*turbopackIgnore: true*/ process.cwd(), "defaults");
export const AUDIT_CACHE_DAYS = 30;

const LOCAL = path.join(/*turbopackIgnore: true*/ process.cwd(), ".local-data");
const localAllowed = () => !process.env.VERCEL;

let client;
export function redis() {
  if (client) return client;
  // Vercel's Upstash integration sets KV_REST_API_*; a direct Upstash database sets UPSTASH_REDIS_REST_*.
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (url && token) return (client = new Redis({ url, token, automaticDeserialization: false }));
  if (localAllowed()) return (client = (globalThis.__hesLocalRedis ??= localRedis()));
  throw new Error("Database not connected: add Upstash Redis to the backend project (Vercel → Storage), which sets KV_REST_API_URL and KV_REST_API_TOKEN.");
}

/** The few Redis commands this app uses, kept in a JSON file (local development only). */
function localRedis() {
  const file = path.join(LOCAL, "db.json");
  const db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const save = () => {
    fs.mkdirSync(LOCAL, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(db));
  };
  const live = (k) => {
    const e = db[k];
    if (e && e.exp && e.exp < Date.now()) delete db[k];
    return db[k]?.v;
  };
  const put = (k, v, exp) => {
    db[k] = { v, ...(exp ? { exp } : {}) };
    save();
  };
  return {
    get: async (k) => live(k) ?? null,
    set: async (k, v, o) => put(k, String(v), o?.ex ? Date.now() + o.ex * 1000 : 0),
    del: async (k) => (delete db[k], save()),
    lrange: async (k) => live(k) || [],
    rpush: async (k, v) => put(k, [...(live(k) || []), v]),
    hgetall: async (k) => live(k) || null,
    hset: async (k, obj) => put(k, { ...(live(k) || {}), ...obj }),
    hdel: async (k, f) => {
      const h = { ...(live(k) || {}) };
      delete h[f];
      put(k, h);
    },
  };
}

const getJSON = async (key) => {
  const v = await redis().get(P + key);
  return v == null ? null : JSON.parse(v);
};
const setJSON = (key, value, opts) => redis().set(P + key, JSON.stringify(value), opts);

// ── settings ───────────────────────────────────────────────────────────────────
export async function getConfig() {
  return (await getJSON("config")) ?? YAML.parse(fs.readFileSync(path.join(DEFAULTS, "config.yaml"), "utf8"));
}
export const saveConfig = (cfg) => setJSON("config", cfg);

/** Mailbox login saved in the app; values saved here win over the SMTP_* environment variables. */
export async function getSmtp() {
  const saved = (await getJSON("smtp")) || {};
  const out = {};
  for (const k of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD"]) out[k] = saved[k] || process.env[k] || "";
  return out;
}
export async function saveSmtp(updates) {
  await setJSON("smtp", { ...((await getJSON("smtp")) || {}), ...updates });
}

export async function getDnc() {
  return (await redis().get(P + "dnc")) || "";
}
export const saveDnc = (text) => redis().set(P + "dnc", text);

// ── templates ──────────────────────────────────────────────────────────────────
export async function getTemplate(name) {
  const saved = await redis().get(P + "template:" + name);
  if (saved != null) return saved;
  const file = path.join(DEFAULTS, "templates", `${name}.html`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}
export const saveTemplate = (name, text) => redis().set(P + "template:" + name, text);

// ── sent log (one JSON row per entry, oldest first) ────────────────────────────
export async function readLog() {
  return (await redis().lrange(P + "log", 0, -1)).map((r) => JSON.parse(r));
}
export const appendLog = (row) => redis().rpush(P + "log", JSON.stringify(row));

// ── lead files ─────────────────────────────────────────────────────────────────
/** { name: { size, modified } } */
export async function leadIndex() {
  const h = (await redis().hgetall(P + "leads")) || {};
  return Object.fromEntries(Object.entries(h).map(([k, v]) => [k, typeof v === "string" ? JSON.parse(v) : v]));
}
export async function getLeadFile(name) {
  return redis().get(P + "leadfile:" + name);
}
export async function saveLeadFile(name, text) {
  await redis().set(P + "leadfile:" + name, text);
  await redis().hset(P + "leads", { [name]: JSON.stringify({ size: Buffer.byteLength(text), modified: Math.floor(Date.now() / 1000) }) });
}
export async function deleteLeadFile(name) {
  await redis().del(P + "leadfile:" + name);
  await redis().hdel(P + "leads", name);
}

// ── audit cache ────────────────────────────────────────────────────────────────
export const getAuditCache = (host) => getJSON("audit:" + host);
export const saveAuditCache = (host, raw) => setJSON("audit:" + host, raw, { ex: AUDIT_CACHE_DAYS * 86400 });

// ── campaign run ───────────────────────────────────────────────────────────────
export const getRun = async () => (await getJSON("run")) || { running: false };
export const saveRun = (run) => setJSON("run", run);
export const setRunWorkflow = (runId, workflowId) => redis().set(P + "wf:" + runId, workflowId, { ex: 30 * 86400 });
export const getRunWorkflow = (runId) => redis().get(P + "wf:" + runId);
export const setStopFlag = (runId) => redis().set(P + "stop:" + runId, "1", { ex: 7 * 86400 });
export const stopRequested = async (runId) => Boolean(await redis().get(P + "stop:" + runId));

// ── saved email copies (Vercel Blob, private) ──────────────────────────────────
/** true → use Vercel Blob; false → local folder (development only). */
function useBlob() {
  if (process.env.BLOB_READ_WRITE_TOKEN) return true;
  if (localAllowed()) return false;
  throw new Error("File storage not connected: add a private Vercel Blob store to the backend project (Vercel → Storage), which sets BLOB_READ_WRITE_TOKEN.");
}
export async function saveEmailCopy(name, html) {
  if (!useBlob()) {
    fs.mkdirSync(path.join(LOCAL, "emails"), { recursive: true });
    fs.writeFileSync(path.join(LOCAL, "emails", name), html);
    return `emails/${name}`;
  }
  const res = await put(`emails/${name}`, html, {
    access: "private", contentType: "text/html; charset=utf-8", addRandomSuffix: false, allowOverwrite: true,
  });
  return res.pathname;
}
export async function readEmailCopy(pathname) {
  if (!useBlob()) {
    const file = path.join(LOCAL, "emails", path.basename(pathname));
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
  }
  const res = await get(pathname, { access: "private" });
  if (!res || res.statusCode !== 200) return null;
  return new Response(res.stream).text();
}
