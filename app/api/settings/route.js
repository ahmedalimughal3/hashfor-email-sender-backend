import { loadConfig } from "@/lib/engine.js";
import { saveConfig, saveDnc, saveSmtp } from "@/lib/store.js";
import { body, err, handle, json, settingsPayload } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async () => json(await settingsPayload()));

export const POST = handle(async (req) => {
  const data = await body(req);
  const cfg = await loadConfig();
  for (const section of ["sender", "company", "score_bands", "audit", "sending"]) {
    if (data[section] && typeof data[section] === "object") cfg[section] = { ...(cfg[section] || {}), ...data[section] };
  }
  const toInt = (v) => {
    const n = Number(v);
    if (!Number.isInteger(n)) throw new Error("nan");
    return n;
  };
  const b = cfg.score_bands;
  try {
    b.low_below = toInt(b.low_below);
    b.high_from = toInt(b.high_from);
    for (const k of ["daily_limit", "delay_seconds_min", "delay_seconds_max"]) cfg.sending[k] = toInt(cfg.sending[k]);
    for (const k of ["max_pages", "timeout_minutes", "retries"]) cfg.audit[k] = toInt(cfg.audit[k]);
  } catch {
    return err("Numbers only in the limits and score fields.");
  }
  if (!(b.low_below > 0 && b.low_below < b.high_from && b.high_from <= 100)) return err("Score cutoffs must satisfy 0 < low < high ≤ 100.");
  if (cfg.sending.delay_seconds_min > cfg.sending.delay_seconds_max) return err("Minimum wait can't be longer than maximum wait.");
  await saveConfig(cfg);

  const smtp = data.smtp || {};
  const upd = {};
  for (const [k, key] of [["host", "SMTP_HOST"], ["port", "SMTP_PORT"], ["user", "SMTP_USER"]]) {
    if (k in smtp) upd[key] = String(smtp[k]).trim();
  }
  if (smtp.password) upd.SMTP_PASSWORD = String(smtp.password).replace(/\s+/g, "");
  if (Object.keys(upd).length) await saveSmtp(upd);

  if ("dnc" in data) {
    const lines = String(data.dnc).split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean);
    await saveDnc("# One per line: email addresses, domains or websites that must never be emailed.\n" + lines.join("\n") + "\n");
  }
  return json(await settingsPayload());
});
