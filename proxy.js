import { NextResponse } from "next/server";

// API routes are available without application-level login.
export function proxy() {
  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*"],
};
