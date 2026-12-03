import { configProblems, loadConfig, readLog, sentToday } from "@/lib/engine.js";
import { getSmtp, getTemplate, leadIndex } from "@/lib/store.js";
import { TEMPLATES, handle, json, mailboxReady, runSnapshot } from "@/lib/server.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const [cfg, env, log, files, today, run, tpls] = await Promise.all([
    loadConfig(), getSmtp(), readLog(), leadIndex(), sentToday(), runSnapshot(true), Promise.all(TEMPLATES.map(getTemplate)),
  ]);
  const sent = log.filter((r) => r.status === "sent");
  const scores = sent.filter((r) => /^\d+$/.test(r.score)).map((r) => +r.score);
  const fileCount = Object.keys(files).length;
  return json({
    sent_total: sent.length,
    sent_today: today,
    daily_limit: cfg.sending.daily_limit,
    avg_score: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    by_template: Object.fromEntries(TEMPLATES.map((t) => [t, sent.filter((r) => r.template === t).length])),
    previewed: log.filter((r) => r.status === "previewed").length,
    tests: log.filter((r) => r.status === "test_sent").length,
    failed: log.filter((r) => r.status === "audit_failed" || r.status === "send_failed").length,
    lead_files: fileCount,
    checks: [
      { key: "mailbox", label: "Mailbox connected", ok: mailboxReady(env) },
      { key: "sender", label: "Sender details filled in", ok: !configProblems(cfg).length },
      { key: "leads", label: "Leads uploaded", ok: fileCount > 0 },
      { key: "templates", label: "Email templates ready", ok: tpls.every((t) => t != null) },
    ],
    sender: cfg.sender.email,
    run,
  });
});
