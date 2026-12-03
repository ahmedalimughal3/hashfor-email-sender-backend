import { loadConfig } from "@/lib/engine.js";
import { renderText, safe } from "@/lib/mailer.js";
import { buildScorecard } from "@/lib/scorecard.js";
import { HttpError, TEMPLATES, body, err, handle, json, sampleAudit, sampleContext } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = handle(async (req, { name }) => {
  if (!TEMPLATES.includes(name)) throw new HttpError(404, "Unknown template");
  const data = await body(req);
  const cfg = await loadConfig();
  const audit = sampleAudit(name);
  const ctx = sampleContext(cfg, name);
  try {
    const png = await buildScorecard("Bright Smile Dental", "brightsmiledental.com",
      audit.score, { findability: audit.findability, readability: audit.readability, selectability: audit.selectability },
      audit.issues.length, cfg.company.name);
    const uri = "data:image/png;base64," + png.toString("base64");
    ctx.score_image = safe(`<img src="${uri}" width="528" style="display:block;width:100%;max-width:528px;height:auto;border:0;" alt="score card">`);
  } catch (e) {
    ctx.score_image = safe(`<p style="color:#a15c07">Score picture unavailable: ${e.message}</p>`);
  }
  try {
    const [subject, html] = await renderText(`Subject: ${data.subject || ""}\n---\n${data.body || ""}`, ctx);
    return json({ subject, html, score: audit.score });
  } catch (e) {
    return err(e.message);
  }
});
