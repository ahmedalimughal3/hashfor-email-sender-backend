import { loadConfig } from "@/lib/engine.js";
import { renderText } from "@/lib/mailer.js";
import { saveTemplate } from "@/lib/store.js";
import { HttpError, TEMPLATES, body, err, handle, json, sampleContext } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = handle(async (req, { name }) => {
  if (!TEMPLATES.includes(name)) throw new HttpError(404, "Unknown template");
  const data = await body(req);
  const text = `Subject: ${String(data.subject || "").trim()}\n---\n${String(data.body || "").trim()}\n`;
  try {
    await renderText(text, sampleContext(await loadConfig(), name));
  } catch (e) {
    return err(`Template has an error, not saved: ${e.message}`);
  }
  await saveTemplate(name, text);
  return json({ ok: true });
});
