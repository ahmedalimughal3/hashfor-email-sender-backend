// Unknown /api/... paths answer with JSON (the UI reads the "error" field).
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const notFound = () => Response.json({ error: "Not found" }, { status: 404 });
export { notFound as GET, notFound as POST, notFound as PUT, notFound as DELETE, notFound as PATCH };
