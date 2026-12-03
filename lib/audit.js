// Run a Hashfor audit on a website and compute the same overall score hashfor.com shows.
//
// How hashfor.com does it:
//   1. The audit runs on Hashfor's backend on Hugging Face ("moizshah956/HASHFOR_BACKEND"),
//      two analyses in parallel: /analyze_seo_stream and /analyze_ai_stream.
//   2. The site combines both into 3 layer scores + an overall score (computeLayerScores):
//        Findability   (SEO) = avg(SEO overall, crawlability, rendering, discoverability)        weight 0.3
//        Readability   (AEO) = avg(structured data, answer coverage, answer extractability)      weight 0.3
//        Selectability (GEO) = avg(topical/entity, trust/authority, % of AI engines mentioning)  weight 0.4
//   3. https://www.hashfor.com/api/audits only SAVES finished results, so this calls the backend directly.
// If Hashfor changes its backend, this is the only file that needs updating.
import { Client } from "@gradio/client";
import { getAuditCache, saveAuditCache } from "./store.js";

const HASHFOR_BACKEND_SPACE = "moizshah956/HASHFOR_BACKEND";
const HASHFOR_META_URL = "https://www.hashfor.com/api/audit/meta?url=";

// One audit must finish inside one Vercel function run (Pro: ~13 min, Hobby: ~5 min).
// AUDIT_MAX_MINUTES caps the "timeout" setting accordingly (default 12, set 4 on Hobby).
const AUDIT_MAX_MINUTES = Number(process.env.AUDIT_MAX_MINUTES) || 12;

const LAYER_WEIGHTS = { findability: 0.3, readability: 0.3, selectability: 0.4 };
const LAYER_METRICS = {
  findability: ["crawlability", "rendering_accessibility", "discoverability"],
  readability: ["structured_data", "answer_coverage", "answer_extractability"],
  selectability: ["topical_semantic_entity", "trust_evidence_authority"],
};
const SEVERITY_RANK = { critical: 0, high: 1, medium: 2, low: 3 };

export class AuditError extends Error {}

// ── score maths (port of hashfor.com's computeLayerScores) ──────────────────────
const num = (v) => {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const f = Number(v);
  return Number.isFinite(f) ? f : null;
};
const clamp = (v) => {
  const n = num(v);
  return n === null ? 0 : Math.min(100, Math.max(0, Math.round(n)));
};
const avg = (values) => {
  const nums = values.map(num).filter((n) => n !== null);
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
};

export function computeScores(ai, seo) {
  ai ||= {};
  seo ||= {};
  const cats = ai.category_scores || {};
  const metric = (name) => cats[`${name}_score`];
  let fallback = num(ai.ai_readiness_score);
  if (fallback === null) fallback = num(seo.overall_score) || 0;
  const brandPct = num(ai.actual_ai_visibility?.cross_engine_summary?.brand_mention_visibility?.mentioned_in_engine_pct);
  const raw = {
    findability: avg([seo.overall_score, ...LAYER_METRICS.findability.map(metric)]),
    readability: avg(LAYER_METRICS.readability.map(metric)),
    selectability: avg([...LAYER_METRICS.selectability.map(metric), brandPct]),
  };
  const out = {};
  for (const k of Object.keys(LAYER_WEIGHTS)) out[k] = clamp(raw[k] ?? fallback);
  out.overall = clamp(Object.entries(LAYER_WEIGHTS).reduce((s, [k, w]) => s + out[k] * w, 0));
  return out;
}

// ── issues (counted on the score card) ─────────────────────────────────────────
const cleanTitle = (t) => {
  t = String(t || "").replace(/\s*\(Parameter\s*\d+\)/g, "").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

function layerFor(metric) {
  const m = String(metric || "").replace("_score", "");
  for (const [layer, names] of Object.entries(LAYER_METRICS)) {
    if (names.some((n) => m.startsWith(n.split("_")[0]))) return layer;
  }
  return "selectability";
}

export function buildIssues(ai, seo) {
  const items = [], seen = new Set();
  for (const [src, entries] of [["ai", ai?.issues || []], ["seo", seo?.issues || []]]) {
    for (const e of entries) {
      const title = cleanTitle(e.title || e.issue);
      if (!title || seen.has(title.toLowerCase())) continue;
      seen.add(title.toLowerCase());
      const fix = e.recommended_fix || e.recommendation || e.explanation || e.message || "";
      items.push({
        title,
        fix: fix ? String(fix).trim().replace(/\.+$/, "") + "." : "",
        detail: String(e.explanation || e.message || "").trim(),
        severity: String(e.severity || "medium").toLowerCase(),
        layer: src === "ai" ? layerFor(e.metric) : "findability",
      });
    }
  }
  return items.sort((a, b) => (SEVERITY_RANK[a.severity] ?? 4) - (SEVERITY_RANK[b.severity] ?? 4));
}

function buildStrengths(ai, seo) {
  return [...(ai?.strengths || []), ...(seo?.strengths || [])]
    .map((s) => (s && typeof s === "object" ? s.title : s))
    .filter(Boolean)
    .map(cleanTitle)
    .slice(0, 6);
}

// ── backend calls ──────────────────────────────────────────────────────────────
function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([
    promise,
    new Promise((_, rej) => (t = setTimeout(() => rej(new AuditError(`${what} timed out`)), ms))),
  ]).finally(() => clearTimeout(t));
}

/** Streams one analysis and returns its final `result` payload. */
async function finalResult(job) {
  let result = null;
  for await (const msg of job) {
    if (msg.type === "status" && msg.stage === "error") {
      throw new AuditError(msg.message || "Hashfor analysis failed");
    }
    if (msg.type !== "data") continue;
    const data = Array.isArray(msg.data) ? msg.data[0] : msg.data;
    if (!data || typeof data !== "object") continue;
    if (data.type === "error") throw new AuditError(data.message || "Hashfor analysis failed");
    if (data.type === "result") {
      const res = data.data || {};
      if (res.status === "error") throw new AuditError(res.message || "Hashfor analysis failed");
      result = res;
      break;
    }
  }
  if (!result) throw new AuditError("Hashfor analysis finished without a result");
  return result;
}

async function runBackend(url, maxPages, timeoutMs) {
  const token = process.env.HF_TOKEN || undefined;
  // "status" events are needed to notice backend errors (otherwise a failed job just ends silently)
  const client = await Client.connect(HASHFOR_BACKEND_SPACE, { ...(token ? { token } : {}), events: ["data", "status"] });
  const seoJob = client.submit("/analyze_seo_stream", { url, max_pages: maxPages, max_concurrent: 1, use_ai: true });
  const aiJob = client.submit("/analyze_ai_stream", {
    url, max_pages: maxPages, max_concurrent: 3, use_ai: true, measure_observed: true,
  });
  try {
    const [seo, ai] = await withTimeout(Promise.all([finalResult(seoJob), finalResult(aiJob)]), timeoutMs, "Audit");
    return { ai, seo };
  } catch (e) {
    for (const j of [seoJob, aiJob]) j.cancel?.().catch?.(() => {});
    throw e;
  } finally {
    client.close?.();
  }
}

async function lookupBusinessName(url) {
  try {
    const r = await fetch(HASHFOR_META_URL + encodeURIComponent(url), {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(15000),
    });
    return (await r.json())?.businessName || "";
  } catch {
    return "";
  }
}

function cacheKey(url) {
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {}
  return host.toLowerCase().replace(/[^a-z0-9.-]/g, "_");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Audits a website (or reads the 30-day cache) and returns
 * { website, score, findability, readability, selectability, seo_score, pages_analyzed,
 *   issues, strengths, business_name, from_cache }
 */
export async function auditWebsite(url, { maxPages = 20, timeoutMinutes = 15, retries = 1, useCache = true } = {}) {
  const key = cacheKey(url);
  timeoutMinutes = Math.min(timeoutMinutes, AUDIT_MAX_MINUTES);
  let raw = useCache ? await getAuditCache(key) : null; // cache entries expire after 30 days
  const fromCache = raw !== null;
  if (raw === null) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const { ai, seo } = await runBackend(url, maxPages, timeoutMinutes * 60e3);
        raw = { ai, seo, business_name: await lookupBusinessName(url) };
        break;
      } catch (e) { // network, quota, timeout, backend error
        lastErr = e;
        if (attempt < retries) await sleep(10e3 * (attempt + 1));
      }
    }
    if (raw === null) throw new AuditError(lastErr?.message || String(lastErr));
    await saveAuditCache(key, raw);
  }

  const { ai, seo } = raw;
  const s = computeScores(ai, seo);
  return {
    website: url,
    score: s.overall,
    findability: s.findability,
    readability: s.readability,
    selectability: s.selectability,
    seo_score: clamp(seo?.overall_score),
    pages_analyzed: Math.max(Number(ai?.pages_analyzed) || 0, Number(seo?.pages_analyzed) || 0),
    issues: buildIssues(ai, seo),
    strengths: buildStrengths(ai, seo),
    business_name: raw.business_name || "",
    from_cache: fromCache,
  };
}
