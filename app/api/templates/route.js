import { loadConfig } from "@/lib/engine.js";
import { splitTemplate } from "@/lib/mailer.js";
import { getTemplate } from "@/lib/store.js";
import { TEMPLATES, handle, json } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const b = (await loadConfig()).score_bands;
  const ranges = { low: `below ${b.low_below}`, medium: `${b.low_below}–${b.high_from - 1}`, high: `${b.high_from} and above` };
  const out = {};
  for (const t of TEMPLATES) {
    const [subject, body] = splitTemplate((await getTemplate(t)) || "Subject: \n---\n");
    out[t] = { subject, body: body.replace(/^\n+|\n+$/g, ""), range: ranges[t] };
  }
  return json(out);
});
