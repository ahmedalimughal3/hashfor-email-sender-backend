import { LOGIN_HELP } from "@/lib/engine.js";
import { createTransport, isAuthError, smtpSettings } from "@/lib/mailer.js";
import { getSmtp } from "@/lib/store.js";
import { body, err, handle, json } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = handle(async (req) => {
  const env = await getSmtp();
  const data = await body(req);
  const s = smtpSettings({
    SMTP_HOST: data.host || env.SMTP_HOST,
    SMTP_PORT: String(data.port || env.SMTP_PORT || 587),
    SMTP_USER: data.user || env.SMTP_USER,
    SMTP_PASSWORD: String(data.password || "").replace(/\s+/g, "") || env.SMTP_PASSWORD,
  });
  if (!(s.host && s.user && s.password)) return err("Fill in server, email and password first.");
  const t = createTransport(s, { timeout: 20000 });
  try {
    await t.verify();
  } catch (e) {
    return err(isAuthError(e) ? LOGIN_HELP : `Couldn't reach ${s.host}:${s.port} (${e.message})`);
  } finally {
    t.close();
  }
  return json({ ok: true, message: `Connected and logged in as ${s.user}.` });
});
