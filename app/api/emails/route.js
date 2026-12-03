import { host, readLog } from "@/lib/engine.js";
import { handle, json } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const out = (await readLog()).map((r, i) => ({
    id: i,
    ...Object.fromEntries(["time", "email", "website", "business_name", "score", "template", "status", "note"].map((k) => [k, r[k] || ""])),
    domain: host(r.website || ""),
    has_copy: Boolean(r.email_file),
  }));
  return json(out.reverse());
});
