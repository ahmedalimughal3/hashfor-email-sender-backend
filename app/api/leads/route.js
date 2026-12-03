import { getLeadFile, leadIndex, saveLeadFile } from "@/lib/store.js";
import { err, handle, json, safeCsvName, summarizeLeads } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Vercel limits request bodies to 4.5 MB.
const MAX_UPLOAD = 4 * 1024 * 1024;

export const GET = handle(async () => {
  const index = Object.entries(await leadIndex()).sort((a, b) => (b[1].modified || 0) - (a[1].modified || 0));
  const texts = await Promise.all(index.map(([name]) => getLeadFile(name)));
  return json(index.map(([name, meta], i) => summarizeLeads(name, texts[i] || "", meta)));
});

export const POST = handle(async (req) => {
  let f = null;
  try {
    f = (await req.formData()).get("file");
  } catch {}
  if (!f || typeof f === "string" || !f.name) return err("Choose a CSV file.");
  if (f.size > MAX_UPLOAD) return err("File too large (4 MB max). Split it into smaller CSVs.", 413);
  const name = safeCsvName(f.name);
  const text = await f.text();
  const info = summarizeLeads(name, text);
  if (info.error) return err(info.error);
  await saveLeadFile(name, text);
  return json({ ...info, size: f.size, modified: Math.floor(Date.now() / 1000) });
});
