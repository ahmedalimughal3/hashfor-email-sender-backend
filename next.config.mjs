import path from "node:path";
import { fileURLToPath } from "node:url";
import { withWorkflow } from "workflow/next";

const root = path.dirname(fileURLToPath(import.meta.url));

// Off Vercel, Workflow keeps its run state on disk. With STORAGE_DIR (e.g. a Railway volume) put it there,
// next to the app's data, so running campaigns survive a redeploy. Must be set before withWorkflow().
if (!process.env.VERCEL_DEPLOYMENT_ID && process.env.STORAGE_DIR && !process.env.WORKFLOW_TARGET_WORLD) {
  process.env.WORKFLOW_TARGET_WORLD = "local";
  process.env.WORKFLOW_LOCAL_DATA_DIR = path.join(path.resolve(process.env.STORAGE_DIR), "workflow");
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
  turbopack: { root },
  // Native/wasm or dynamically-required server packages: load them from node_modules instead of bundling.
  serverExternalPackages: ["@resvg/resvg-js", "satori", "@gradio/client", "nunjucks", "nodemailer", "csv-parse"],
  // Default settings and email templates are read from disk on first use.
  outputFileTracingIncludes: { "/**": ["./defaults/**/*"] },
};

export default withWorkflow(nextConfig);
