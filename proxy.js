// API protection. The frontend calls this backend with the shared secret API_SECRET in the
// "x-api-key" header; anything else is refused. Workflow's internal routes (/.well-known/workflow/…)
// are excluded below: Vercel signs those itself.
import crypto from "node:crypto";
import { NextResponse } from "next/server";

const same = (a, b) =>
  crypto.timingSafeEqual(crypto.createHash("sha256").update(String(a)).digest(), crypto.createHash("sha256").update(String(b)).digest());

export function proxy(request) {
  const secret = process.env.API_SECRET || "";
  if (!secret) {
    // Any deployed server (Vercel, Railway, `next start`…) must have it; only `next dev` runs without.
    if (process.env.VERCEL || process.env.NODE_ENV === "production") {
      return NextResponse.json({ error: "Backend misconfigured: set API_SECRET." }, { status: 500 });
    }
    return NextResponse.next(); // local development
  }
  const key = request.headers.get("x-api-key") || "";
  if (key && same(key, secret)) return NextResponse.next();
  return NextResponse.json({ error: "Not authorized" }, { status: 401 });
}

export const config = {
  matcher: ["/api/:path*"],
};
