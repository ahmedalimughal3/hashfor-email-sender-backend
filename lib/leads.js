// Read lead CSVs (Google Maps exports, scraper exports, hand-made lists).
import { parse } from "csv-parse/sync";

// Column names we recognise (compared lower-case, ignoring spaces/underscores/dashes/dots).
const EMAIL_COLS = ["email", "emails", "emailaddress", "mail", "contactemail", "email1", "businessemail"];
const WEBSITE_COLS = ["website", "websiteurl", "site", "url", "domain", "web", "homepage", "webpage"];
const NAME_COLS = ["businessname", "name", "title", "company", "companyname", "business", "placename"];
const CONTACT_COLS = ["contactname", "firstname", "owner", "ownername", "contact"];
const CITY_COLS = ["city", "town", "locality"];
const CATEGORY_COLS = ["category", "categories", "type", "industry", "maincategory"];

const EMAIL_RE = /[A-Za-z0-9._+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

// Websites that are not the business's own site (can't be audited meaningfully).
const NOT_OWN_SITE = [
  "facebook.com", "instagram.com", "linkedin.com", "twitter.com", "x.com", "tiktok.com",
  "youtube.com", "google.com", "goo.gl", "g.page", "business.site", "wa.me", "whatsapp.com",
  "yelp.com", "tripadvisor.", "booking.com", "linktr.ee", "maps.app.goo.gl",
];

/** Thrown when a file lacks the email/website columns. */
export class LeadFileError extends Error {}

const norm = (h) => String(h || "").toLowerCase().replace(/[\s_\-./]/g, "");

export function cleanWebsite(raw) {
  raw = String(raw || "").trim().replace(/^"+|"+$/g, "").trim();
  if (!raw) return "";
  raw = raw.split(/\s+/)[0].replace(/[,;]+$/, "");
  if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw;
  let host = "";
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return "";
  }
  if (!host || !host.includes(".")) return "";
  if (NOT_OWN_SITE.some((bad) => host.includes(bad))) return "";
  return `https://${host}`; // audit the homepage, drop tracking params like ?utm_source=gmb
}

export function firstEmail(raw) {
  // scraped exports sometimes contain URL-encoded text such as "%20info@site.com"
  const m = String(raw || "").replace(/%[0-9A-Fa-f]{2}/g, " ").match(EMAIL_RE);
  return m ? m[0].toLowerCase() : "";
}

function detectDelimiter(sample) {
  const firstLine = sample.split(/\r?\n/)[0] || "";
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 1 ? counts[0][0] : ",";
}

/** Parses CSV text → { leads, problems }. Throws LeadFileError if the needed columns are missing. */
export function parseLeads(csvText) {
  const text = String(csvText).replace(/^\ufeff/, "");
  const rows = parse(text, {
    delimiter: detectDelimiter(text.slice(0, 4096)),
    relax_column_count: true,
    relax_quotes: true,
    skip_empty_lines: true,
  });
  const header = rows.shift() || [];
  const headers = {};
  header.forEach((h, i) => {
    if (!(norm(h) in headers)) headers[norm(h)] = i;
  });
  const col = (list) => {
    const hit = list.find((w) => w in headers);
    return hit === undefined ? null : headers[hit];
  };
  const emailCol = col(EMAIL_COLS);
  const siteCol = col(WEBSITE_COLS);
  if (emailCol === null || siteCol === null) {
    throw new LeadFileError(
      `Couldn't find the needed columns. Found: ${header.join(", ")}. ` +
        "Need one email column (e.g. 'email') and one website column (e.g. 'website'). Rename them in the CSV and try again.",
    );
  }
  const nameCol = col(NAME_COLS), contactCol = col(CONTACT_COLS), cityCol = col(CITY_COLS), catCol = col(CATEGORY_COLS);
  const cell = (r, c) => (c === null ? "" : String(r[c] ?? "").trim());

  const leads = [], problems = [], seen = new Set();
  rows.forEach((r, i) => {
    const row = i + 2; // row 1 is the header
    const email = firstEmail(r[emailCol]);
    const website = cleanWebsite(r[siteCol]);
    if (!email) return problems.push(`row ${row}: no valid email, skipped`);
    if (!website) return problems.push(`row ${row} (${email}): no usable website, skipped`);
    if (seen.has(email)) return problems.push(`row ${row} (${email}): duplicate in this file, skipped`);
    seen.add(email);
    leads.push({
      row, email, website,
      business_name: cell(r, nameCol), contact_name: cell(r, contactCol),
      city: cell(r, cityCol), category: cell(r, catCol),
    });
  });
  return { leads, problems };
}
