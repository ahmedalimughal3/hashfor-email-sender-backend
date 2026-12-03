import { readLog } from "@/lib/engine.js";
import { readEmailCopy } from "@/lib/store.js";
import { HttpError, handle } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req, params) => {
  const i = Number(params.i);
  const rows = await readLog();
  if (!Number.isInteger(i) || i < 0 || i >= rows.length || !rows[i].email_file) throw new HttpError(404, "No saved copy of this email.");
  const html = await readEmailCopy(rows[i].email_file);
  if (html == null) throw new HttpError(404, "Saved copy is missing.");
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
});
