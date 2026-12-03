import path from "node:path";
import { fileURLToPath } from "node:url";
import { withWorkflow } from "workflow/next";

const root = path.dirname(fileURLToPath(import.meta.url));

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
