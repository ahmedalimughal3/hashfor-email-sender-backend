// Draws the score-card PNG shown inside the email, styled like the "Overview" card on hashfor.com:
// slate → sage gradient, soft glow, white ring gauge, translucent stat tiles.
//
// Layout is done by satori (HTML/CSS-like boxes → SVG) and rasterised by resvg. Neither needs system fonts:
//   1. assets/fonts/*.ttf  (PlusJakartaSans-SemiBold/Bold.ttf, Poppins-Regular/Medium/SemiBold.ttf) if present,
//   2. otherwise the same fonts are fetched once from Google Fonts and kept in memory,
//   3. otherwise a system TTF (Arial / DejaVu) is used.
// Logo: assets/logo.png if present, otherwise the logo on hashfor.com, otherwise a "#" mark.
import fs from "node:fs";
import path from "node:path";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";

const ASSETS = path.join(/*turbopackIgnore: true*/ process.cwd(), "assets");

const W = 1200, H = 700; // shown ~528px wide in the email → sharp on retina
const SLATE = "#2f3e46";
const STATUS_DOT = { low: "#f08c78", medium: "#eec878", high: "#aae6be" };
const LOGO_URL = "https://www.hashfor.com/hashfor-Brand-logo.png";
const VERDICT = {
  low: "Invisible to AI search",
  medium: "Found by AI, not recommended",
  high: "AI-ready, a few gaps left",
};
const white = (a) => `rgba(255,255,255,${a})`;
const band = (score) => (score < 50 ? "low" : score < 70 ? "medium" : "high");

// Tiny element builder (what JSX would compile to).
const h = (type, props, ...children) => ({
  type,
  props: { ...props, children: children.flat().filter((c) => c !== null && c !== undefined && c !== false) },
});

// ── fonts & logo (loaded once per process) ─────────────────────────────────────
const once = (fn) => {
  let p;
  return () => (p ??= fn().catch((e) => ((p = undefined), Promise.reject(e))));
};

const WANT = [
  ["Plus Jakarta Sans", 600, "Jakarta", "PlusJakartaSans-SemiBold.ttf"],
  ["Plus Jakarta Sans", 700, "Jakarta", "PlusJakartaSans-Bold.ttf"],
  ["Poppins", 400, "Poppins", "Poppins-Regular.ttf"],
  ["Poppins", 500, "Poppins", "Poppins-Medium.ttf"],
  ["Poppins", 600, "Poppins", "Poppins-SemiBold.ttf"],
];
const SYSTEM_FALLBACK = [
  "/System/Library/Fonts/Supplemental/Arial.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  "/usr/share/fonts/dejavu/DejaVuSans.ttf",
  "C:/Windows/Fonts/arial.ttf",
];

async function googleFont(family, weight) {
  const css = await (
    await fetch(`https://fonts.googleapis.com/css2?family=${family.replace(/ /g, "+")}:wght@${weight}`, {
      signal: AbortSignal.timeout(15000),
    })
  ).text(); // no browser User-Agent → Google serves TTF, which satori can read
  const url = css.match(/src: url\((.+?)\) format\('(opentype|truetype)'\)/)?.[1];
  if (!url) throw new Error(`font not found: ${family} ${weight}`);
  return Buffer.from(await (await fetch(url, { signal: AbortSignal.timeout(15000) })).arrayBuffer());
}

const loadFonts = once(async () => {
  try {
    const data = await Promise.all(
      WANT.map(([family, weight, , file]) => {
        const local = path.join(ASSETS, "fonts", file);
        return fs.existsSync(local) ? fs.readFileSync(local) : googleFont(family, weight);
      }),
    );
    return WANT.map(([, weight, name], i) => ({ name, data: data[i], weight, style: "normal" }));
  } catch (e) {
    const sys = SYSTEM_FALLBACK.find((f) => fs.existsSync(f));
    if (!sys) throw new Error(`no font available for the score card (${e.message})`);
    console.warn(`[scorecard] brand fonts unavailable (${e.message}); using ${sys}`);
    const data = fs.readFileSync(sys);
    return ["Jakarta", "Poppins"].map((name) => ({ name, data, weight: 400, style: "normal" }));
  }
});

const loadLogo = once(async () => {
  const local = path.join(ASSETS, "logo.png");
  const buf = fs.existsSync(local)
    ? fs.readFileSync(local)
    : await fetch(LOGO_URL, { signal: AbortSignal.timeout(15000) }).then((r) => {
        if (!r.ok) throw new Error(`logo ${r.status}`);
        return r.arrayBuffer();
      });
  return `data:image/png;base64,${Buffer.from(buf).toString("base64")}`;
});

// ── pieces ────────────────────────────────────────────────────────────────────
const Pill = (style, ...children) =>
  h("div", {
    style: {
      display: "flex", alignItems: "center", borderRadius: 999,
      background: white(0.12), border: `1px solid ${white(0.3)}`, ...style,
    },
  }, ...children);

const Dot = (color) =>
  h("div", { style: { display: "flex", width: 12, height: 12, borderRadius: 6, background: color, marginRight: 12 } });

const Tile = (name, tag, value) =>
  h("div", {
    style: {
      display: "flex", flexDirection: "column", width: 206, height: 168, padding: "16px 18px",
      borderRadius: 18, background: white(0.1), border: `1px solid ${white(0.26)}`,
    },
  },
  h("div", { style: { display: "flex", fontSize: 20, fontWeight: 500, color: white(0.85) } }, name),
  h("div", {
    style: {
      display: "flex", alignSelf: "flex-start", marginTop: 8, padding: "2px 9px", borderRadius: 999,
      background: white(0.18), fontSize: 15, fontWeight: 600, color: white(0.95),
    },
  }, tag),
  h("div", { style: { display: "flex", alignItems: "baseline", marginTop: 4 } },
    h("span", { style: { fontFamily: "Jakarta", fontSize: 46, fontWeight: 700, color: "#fff" } }, String(value)),
    h("span", { style: { fontSize: 18, fontWeight: 600, color: white(0.65), marginLeft: 6 } }, "/100")),
  h("div", { style: { display: "flex", marginTop: "auto", height: 10, borderRadius: 5, background: white(0.22) } },
    h("div", {
      style: { display: "flex", width: `${Math.max(4, value)}%`, height: 10, borderRadius: 5, background: white(0.96) },
    })));

function Ring(score) {
  const size = 300, stroke = 22, r = (size - stroke) / 2, c = 2 * Math.PI * r, mid = size / 2;
  return h("div", { style: { display: "flex", position: "relative", width: size, height: size } },
    h("svg", { width: size, height: size, viewBox: `0 0 ${size} ${size}`, style: { position: "absolute", top: 0, left: 0 } },
      h("circle", { cx: mid, cy: mid, r: r - stroke / 2, fill: "rgba(255,255,255,0.06)" }),
      h("circle", { cx: mid, cy: mid, r, fill: "none", stroke: "rgba(255,255,255,0.18)", strokeWidth: stroke }),
      score > 0 &&
        h("circle", {
          cx: mid, cy: mid, r, fill: "none", stroke: "#ffffff", strokeWidth: stroke, strokeLinecap: "round",
          strokeDasharray: `${(c * score) / 100} ${c}`, transform: `rotate(-90 ${mid} ${mid})`,
        })),
    h("div", {
      style: {
        display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
        width: size, height: size,
      },
    },
    h("div", { style: { display: "flex", fontFamily: "Jakarta", fontSize: 104, fontWeight: 700, lineHeight: 1, color: "#fff" } },
      String(score)),
    h("div", { style: { display: "flex", marginTop: 14, fontSize: 21, fontWeight: 500, color: white(0.85) } },
      "AI visibility score"),
    h("div", { style: { display: "flex", fontSize: 18, color: white(0.62) } }, "out of 100")));
}

const Arrow = () =>
  h("svg", { width: 22, height: 22, viewBox: "0 0 22 22", style: { marginLeft: 14 } },
    h("path", {
      d: "M2 11h17M12 4l7 7-7 7", fill: "none", stroke: SLATE, strokeWidth: 3,
      strokeLinecap: "round", strokeLinejoin: "round",
    }));

/**
 * Renders the score card and returns the PNG as a Buffer.
 * layers = { findability, readability, selectability }
 */
export async function buildScorecard(business, domain, score, layers, issueCount, brand = "Hashfor") {
  const b = band(score);
  const [fonts, logo] = await Promise.all([loadFonts(), loadLogo().catch(() => null)]);
  const title = business || domain;
  const titleSize = title.length > 26 ? 40 : title.length > 21 ? 44 : 52;

  const tree = h("div", { style: { display: "flex", width: W, height: H, padding: 14, background: "#ffffff" } },
    h("div", {
      style: {
        display: "flex", flexDirection: "column", position: "relative", width: W - 28, height: H - 28, boxSizing: "border-box",
        padding: 52, borderRadius: 28, overflow: "hidden", color: "#fff", fontFamily: "Poppins",
        backgroundImage: "linear-gradient(135deg, #2f3e46 0%, #52796f 52%, #84a98c 100%)",
        boxShadow: "0 8px 22px rgba(53,79,82,0.35)",
      },
    },
    // soft light glow (top-right)
    h("div", {
      style: {
        display: "flex", position: "absolute", top: -380, right: -260, width: 900, height: 720, borderRadius: 9999,
        backgroundImage: "radial-gradient(circle, rgba(255,255,255,0.13) 0%, rgba(255,255,255,0) 70%)",
      },
    }),
    // header: logo + wordmark · report chip
    h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between" } },
      h("div", { style: { display: "flex", alignItems: "center" } },
        h("div", {
          style: {
            display: "flex", alignItems: "center", justifyContent: "center", width: 48, height: 48,
            borderRadius: 13, background: "#ffffff",
          },
        },
        logo
          ? h("img", { src: logo, width: 38, height: 38 })
          : h("span", { style: { fontFamily: "Jakarta", fontSize: 30, fontWeight: 700, color: SLATE } }, "#")),
        h("span", { style: { marginLeft: 14, fontFamily: "Jakarta", fontSize: 30, fontWeight: 600, letterSpacing: 1 } },
          String(brand).toUpperCase())),
      Pill({ padding: "8px 22px", fontSize: 18, fontWeight: 600, letterSpacing: 2.2, color: white(0.9) },
        "AI VISIBILITY AUDIT")),
    // body
    h("div", { style: { display: "flex", justifyContent: "space-between", marginTop: 30 } },
      h("div", { style: { display: "flex", flexDirection: "column", width: 664 } },
        h("div", {
          style: {
            display: "flex", fontFamily: "Jakarta", fontSize: titleSize, fontWeight: 600, lineHeight: 1.15,
            maxWidth: 664, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis",
          },
        }, title),
        h("div", { style: { display: "flex", marginTop: 6, fontSize: 24, color: white(0.75) } }, domain),
        Pill({ alignSelf: "flex-start", marginTop: 18, padding: "8px 22px 8px 18px", fontSize: 21, fontWeight: 500 },
          Dot(STATUS_DOT[b]), VERDICT[b]),
        h("div", { style: { display: "flex", gap: 14, marginTop: 22 } },
          Tile("Findability", "SEO", layers.findability),
          Tile("Readability", "AEO", layers.readability),
          Tile("Selectability", "GEO", layers.selectability))),
      h("div", { style: { display: "flex", alignItems: "center", marginRight: 8 } }, Ring(score))),
    // footer: findings · CTA pill
    h("div", {
      style: {
        display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: "auto",
        paddingTop: 22, borderTop: `1px solid ${white(0.2)}`,
      },
    },
    h("div", { style: { display: "flex", alignItems: "center", fontSize: 22, fontWeight: 500, color: white(0.95) } },
      Dot(STATUS_DOT[b]), issueCount ? `${issueCount} fixable issues found` : "Your free fix plan is ready"),
    h("div", {
      style: {
        display: "flex", alignItems: "center", padding: "12px 30px", borderRadius: 999,
        background: "#ffffff", color: SLATE, fontSize: 22, fontWeight: 600,
      },
    }, "Reply YES for your free fix plan", Arrow()))));

  const svg = await satori(tree, { width: W, height: H, fonts });
  return new Resvg(svg, { fitTo: { mode: "width", value: W }, font: { loadSystemFonts: false } }).render().asPng();
}
