import { contacted, host } from "@/lib/engine.js";
import { parseLeads } from "@/lib/leads.js";
import { deleteLeadFile } from "@/lib/store.js";
import { err, handle, json, leadFile } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async (req, params) => {
  const { name, text } = await leadFile(params.name);
  let parsed;
  try {
    parsed = parseLeads(text);
  } catch (e) {
    return err(e.message);
  }
  const { leads, problems } = parsed;
  const done = await contacted();
  const reasons = {};
  for (const pr of problems) {
    const r = pr.split(": ").slice(1).join(": ") || pr;
    reasons[r] = (reasons[r] || 0) + 1;
  }
  return json({
    name, usable: leads.length, skipped: problems.length, reasons,
    leads: leads.map((l) => ({
      business: l.business_name, email: l.email, website: l.website, domain: host(l.website),
      category: l.category, city: l.city,
      contacted: done.emails.has(l.email) || done.hosts.has(host(l.website)),
    })),
  });
});

export const DELETE = handle(async (req, params) => {
  const { name } = await leadFile(params.name);
  await deleteLeadFile(name);
  return json({ ok: true });
});
