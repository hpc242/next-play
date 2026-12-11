```javascript
  const pattern = /<a\b[^>]*href=["']([^"']*\/store\/apps\/details\?id=[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const href = decodeHtml(match[1]);
    const packageName = extractAndroidPackage(new URL(href, "https://play.google.com").href);
    if (!packageName) continue;
    const context = html.slice(Math.max(0, match.index - 1200), Math.min(html.length, match.index + 1800));
    if (normalizeTitle(stripHtml(context)).includes(normalizeTitle(title))) {
      matches.push({ packageName, url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageName)}` });
    }
  }
  if (!matches.length) {
    const fallbackPattern = /href=["']([^"']*\/store\/apps\/details\?id=([^&"'#]+)[^"']*)["']/gi;
    while ((match = fallbackPattern.exec(html)) !== null) {
      const context = html.slice(Math.max(0, match.index - 1800), Math.min(html.length, match.index + 2200));
      if (normalizeTitle(stripHtml(context)).includes(normalizeTitle(title))) {
        matches.push({ packageName: decodeURIComponent(match[2]), url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(decodeURIComponent(match[2]))}` });
      }
    }
  }
  return matches[0] || null;
}
async function checkGooglePlayStore(game) {
  const result = emptyStoreResult("android");
  try {
    const suppliedUrl = normalizeUrl(game.store_links?.android || game.store_links?.google_play);
    const suppliedPackage = cleanString(game.androidPackage || game.android_package || (isGooglePlayUrl(suppliedUrl) ? extractAndroidPackage(suppliedUrl) : ""));
    let listing = null, matchedCountry = "";
    if (suppliedPackage) {
      for (const country of COUNTRIES) {
        try {
          const url = `https://play.google.com/store/apps/details?id=${encodeURIComponent(suppliedPackage)}&hl=en&gl=${country.toUpperCase()}`;
          const page = await fetchText(url);
          const title = extractMeta(page.html, "og:title");
          if (title && normalizeTitle(title).includes(normalizeTitle(game.title))) {
            listing = { packageName: suppliedPackage, url, html: page.html, title }; matchedCountry = country; break;
          }
        } catch (error) { console.log(`Google Play lookup ${country} failed:`, error.message); }
      }
    }
    if (!listing) {
      for (const country of COUNTRIES) {
        try {
          const found = await searchGooglePlay(game.title, country);
          if (found) {
            const page = await fetchText(`${found.url}&hl=en&gl=${country.toUpperCase()}`);
            listing = { ...found, html: page.html, title: extractMeta(page.html, "og:title") };
            matchedCountry = country; break;
          }
        } catch (error) { console.log(`Google Play search ${country} failed:`, error.message); }
      }
    }
    if (!listing) { result.evidence = "No exact matching Google Play listing found in checked storefronts."; return result; }
    result.listingFound = true; result.title = cleanString(listing.title).replace(/\s*-\s*Apps on Google Play$/i, "");
    result.url = normalizeUrl(listing.url); result.id = listing.packageName; result.country = matchedCountry.toUpperCase();
    const action = detectStoreAction(getInteractiveLabels(listing.html), "android");
    result.status = action;
    result.evidence = action === "PRE_REGISTER" ? "Pre-register text detected on Google Play."
      : action === "RELEASED" ? "Install/Open/Update action detected on Google Play."
      : "Listing matched, but pre-registration/release action could not be confirmed.";
    result.cover = normalizeUrl(extractMeta(listing.html, "og:image"));
    result.releaseDate = extractMeta(listing.html, "releaseDate") || "";
    return result;
  } catch (error) { result.status = "ERROR"; result.error = error.message; result.evidence = "Google Play check failed."; return result; }
}

function buildResearchPrompt(articles, reportDate) {
  const articleText = articles.map((article, index) =>
    `${index + 1}. ${article.title}\nSource: ${article.source}\nPublished: ${article.published || "Unknown"}\nURL: ${article.link}\nSummary: ${article.summary}`
  ).join("\n\n");
  return `
You are researching a broad international catalog of MOBILE VIDEO GAMES for iOS and Android.

REPORT DATE: ${reportDate}
RECENT RELEASE WINDOW: A game that has already launched on iOS or Android is eligible only if its actual mobile release date is within the last ${RECENT_RELEASE_DAYS} days (including today).

SCOPE:
- Include games for iPhone/iPad (iOS) and Android phones/tablets.
- Include every genre and business model: premium, free-to-play, gacha, subscription, ad-supported, indie, AAA, casual, strategy, RPG, roguelike, puzzle, simulation, etc.
- Do not filter by personal taste, monetization, price, or genre.
- Exclude PC/console-only games unless there is credible evidence of a mobile version.

ELIGIBILITY — FOLLOW CAREFULLY:
1. UPCOMING / NOT YET RELEASED:
   - Include a mobile game if its iOS or Android release is still in the future, announced, planned, or awaiting a confirmed mobile launch.
   - The announcement article may be old. Do NOT reject a game just because its article was published more than 30 days ago. The 30-day rule applies ONLY to games that have already released.
   - Distinguish mobile launch dates from PC/console release dates.
2. ALREADY RELEASED:
   - Include only if the actual iOS or Android release date is known and falls between ${reportDate} and 30 days before ${reportDate}.
   - Exclude games released more than 30 days before the report date, even if an article about them was published recently.
   - Do not use the article publication date as the game release date.
3. UNCERTAIN:
   - Do not invent a release date, year, platform, store listing, app ID, package ID, or URL.
   - If a game plausibly has an upcoming mobile launch but the exact date is unknown, it may be included with releaseDate "Unknown" and a clear explanation.
   - If you cannot establish that an already released game is within the 30-day window, do not present it as a recent release.

RESEARCH QUALITY:
- Prefer official developer/publisher announcements, official store listings, and reputable mobile gaming publications.
- Verify that each candidate is a distinct game and is actually relevant to iOS or Android.
- Do not confuse similarly named games, DLC, expansions, ports, or sequels.
- Avoid duplicate articles about the same game.
- Be broad and international; do not focus only on one country.
- Include a useful source URL for every candidate.
- Include store URLs only when they are official and exact.

Return ONLY valid JSON, no markdown fences, in this exact shape:
{
  "games": [
    {
      "title": "Official game title",
      "platforms": ["iOS", "Android"],
      "status": "UPCOMING or RECENT_RELEASE",
      "releaseDate": "YYYY-MM-DD or a clearly stated window or Unknown",
      "genre": "Short genre description",
      "monetization": "Premium / Free-to-play / Ads / Subscription / Unknown",
      "description": "One or two factual sentences",
      "sourceTitle": "Article or announcement title",
      "sourceUrl": "https://...",
      "iosStoreUrl": "Official App Store URL or empty",
      "googlePlayUrl": "Official Google Play URL or empty",
      "iosAppId": "Exact numeric ID or empty",
      "androidPackage": "Exact package name or empty",
      "coverUrl": "Official cover image URL or empty",
      "confidence": "High / Medium / Low",
      "verification": "Explain the evidence for mobile eligibility and timing. For released games, state the actual mobile release date and why it is within 30 days."
    }
  ]
}

ARTICLES:
${articleText}
`;
}

function extractJson(textValue) {
  const text = cleanString(textValue).replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Gemini did not return a JSON object.");
  return JSON.parse(text.slice(start, end + 1));
}

function parseFullDate(value) {
  const text = cleanString(value);
  if (!text) return null;
  let match = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (match) {
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  match = text.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2}),?\s+(20\d{2})\b/i);
  if (match) {
    const date = new Date(`${match[1]} ${match[2]}, ${match[3]} UTC`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  match = text.match(/\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(20\d{2})\b/i);
  if (match) {
    const date = new Date(`${match[2]} ${match[1]}, ${match[3]} UTC`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function getReleaseDecision(game, apple, google, reportDate) {
  const report = new Date(`${reportDate}T00:00:00Z`);
  const cutoff = new Date(report.getTime() - RECENT_RELEASE_DAYS * 86400000);
  const appleStatus = apple?.status || "UNKNOWN";
  const googleStatus = google?.status || "UNKNOWN";
  const preorder = appleStatus === "PRE_ORDER" || googleStatus === "PRE_REGISTER";
  if (preorder) return { keep: true, reason: "Official store indicates preorder or pre-registration." };

  const releaseDate = parseFullDate(game.releaseDate);
  if (releaseDate) {
    if (releaseDate > report) return { keep: true, reason: "Upcoming mobile release date is in the future." };
    if (releaseDate >= cutoff) return { keep: true, reason: "Mobile release date is within the last 30 days." };
    if (appleStatus === "RELEASED" || googleStatus === "RELEASED") {
      return { keep: false, reason: "Excluded: store indicates released, but the stated release date is more than 30 days old." };
    }
  }
  if (appleStatus === "RELEASED" || googleStatus === "RELEASED") {
    return { keep: false, reason: "Excluded: store indicates released, but no reliable full mobile release date proves it is within 30 days." };
  }
  if (game.status === "UPCOMING") {
    return { keep: true, reason: "Research identifies an upcoming mobile release; store status is not confirmed as released." };
  }
  return { keep: true, reason: "Timing is uncertain; retained for human review rather than assumed to be an old release." };
}

function makeDiscoveryEntry(game, apple, google) {
  const iosUrl = normalizeUrl(game.iosStoreUrl) || (apple?.status !== "NOT_FOUND" ? normalizeUrl(apple?.url) : "");
  const androidUrl = normalizeUrl(game.googlePlayUrl) || (google?.status !== "NOT_FOUND" ? normalizeUrl(google?.url) : "");
  const iosId = cleanString(game.iosAppId) || extractAppleId(iosUrl);
  const androidPackage = cleanString(game.androidPackage) || extractAndroidPackage(androidUrl);
  const cover = normalizeUrl(game.coverUrl) || normalizeUrl(apple?.cover) || normalizeUrl(google?.cover) || FALLBACK_COVER;
  const dateText = cleanString(game.releaseDate) || "Release date TBA";
  const statusTag = game.status === "RECENT_RELEASE" ? "NEW RELEASE" : "COMING SOON";
  const platformText = (Array.isArray(game.platforms) ? game.platforms : []).join(" · ");
  const date = platformText ? `${dateText} (${platformText})` : dateText;
  return {
    title: cleanString(game.title),
    genre: localized(game.genre || "Mobile game"),
    tag: localized(statusTag),
    date: localized(date),
    cover,
    fallbackCover: FALLBACK_COVER,
    rating: localized(""),
    steamAppId: "",
    iosAppId: iosId,
    androidPackage,
    query: cleanString(game.title),
    storeUrl: "",
    iosStoreUrl: iosUrl,
    googlePlayUrl: androidUrl,
    appStoreUrl: iosUrl,
    isHero: false
  };
}

```javascript
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Parser from "rss-parser";
import nodemailer from "nodemailer";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const DISCOVERY_FILE = path.join(ROOT, process.env.DISCOVERY_FILE || "discovery.json");
const REPORT_DIR = path.join(ROOT, "reports", "daily");
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const REPORT_TO = process.env.REPORT_TO || "hiepphamct@gmail.com";
const LANGUAGES = ["en", "es", "fr", "ja", "zh", "vi", "ru"];
const FALLBACK_COVER = "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=700&q=80";
const COUNTRIES = ["us", "vn"];
const RECENT_RELEASE_DAYS = 30;
const SEARCHES = [
  '"upcoming mobile games" iOS Android',
  '"coming to iOS" mobile game 2027',
  '"coming to Android" mobile game 2027',
  '"iOS" "Google Play" upcoming games',
  '"mobile game" "pre-register" iOS Android',
  '"mobile game" "pre-order" App Store',
  '"upcoming iPhone games" 2027',
  '"upcoming Android games" 2027',
  'site:pocketgamer.com upcoming mobile games',
  'site:toucharcade.com upcoming iOS games',
  'site:androidpolice.com upcoming Android games',
  '"indie game" "iOS" "Android" mobile release',
  '"premium mobile game" upcoming iOS Android',
  '"mobile port" "App Store" "Google Play" upcoming'
];

const parser = new Parser({
  timeout: 20000,
  headers: { "User-Agent": "Mozilla/5.0 PriceScope Discovery Research" }
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanString = (value) => value == null ? "" : String(value).trim();

function getVietnamDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date());
}

function normalizeTitle(value) {
  return cleanString(value).normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[’']/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
function normalizeStoreTitle(value) {
  return normalizeTitle(value).replace(/\s+(on the app store|apps on google play|on google play)$/i, "").trim();
}
function titlesMatch(a, b) {
  const x = normalizeStoreTitle(a), y = normalizeStoreTitle(b);
  return Boolean(x && y && x === y);
}
function localized(value = "") {
  return Object.fromEntries(LANGUAGES.map((language) => [language, language === "en" ? cleanString(value) : ""]));
}
function escapeHtml(value) {
  return cleanString(value).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}
function normalizeUrl(value) {
  const raw = cleanString(value);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return ["https:", "http:"].includes(url.protocol) ? url.href : "";
  } catch { return ""; }
}
function isAppleUrl(value) {
  try { return new URL(value).hostname === "apps.apple.com"; } catch { return false; }
}
function isGooglePlayUrl(value) {
  try { return new URL(value).hostname === "play.google.com"; } catch { return false; }
}
function extractAppleId(value) {
  const match = cleanString(value).match(/\/id(\d+)/i);
  return match ? match[1] : "";
}
function extractAndroidPackage(value) {
  try { return new URL(value).searchParams.get("id") || ""; } catch { return ""; }
}
function decodeHtml(value) {
  return cleanString(value).replace(/&amp;/g, "&").replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'").replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function stripHtml(value) {
  return decodeHtml(cleanString(value).replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " "));
}
function extractMeta(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, "i")
  ];
  for (const pattern of patterns) { const match = html.match(pattern); if (match) return decodeHtml(match[1]); }
  return "";
}
async function fetchText(url, timeout = 18000) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeout), redirect: "follow",
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9"
    }
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return { html: await response.text(), finalUrl: response.url, status: response.status };
}
function getInteractiveLabels(html) {
  const labels = [];
  const patterns = [/<button\b[^>]*>([\s\S]*?)<\/button>/gi, /<a\b[^>]*>([\s\S]*?)<\/a>/gi,
    /<[^>]+\brole=["']button["'][^>]*>([\s\S]*?)<\/[^>]+>/gi];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html)) !== null) { const label = stripHtml(match[1]); if (label) labels.push(label); }
  }
  const ariaPattern = /\baria-label=["']([^"']+)["']/gi;
  let match;
  while ((match = ariaPattern.exec(html)) !== null) labels.push(decodeHtml(match[1]));
  return [...new Set(labels)];
}
function detectStoreAction(labels, platform) {
  const text = labels.join(" | ").toLowerCase();
  if (platform === "ios") {
    if (/\bpre[\s-]?order\b/.test(text)) return "PRE_ORDER";
    if (/\b(get|open|update)\b/.test(text)) return "RELEASED";
  } else {
    if (/\bpre[\s-]?register\b/.test(text)) return "PRE_REGISTER";
    if (/\b(install|open|update)\b/.test(text)) return "RELEASED";
  }
  return "UNKNOWN";
}
function emptyStoreResult(platform) {
  return { platform, listingFound: false, status: "NOT_FOUND", title: "", url: "", id: "", country: "", evidence: "", checkedAt: new Date().toISOString(), error: "" };
}

// APP STORE
async function appleLookupById(id, country) {
  const url = `https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}&country=${encodeURIComponent(country)}`;
  const response = await fetchText(url);
  const data = JSON.parse(response.html);
  return data.results?.[0] || null;
}
async function appleSearchByName(title, country) {
  const url = new URL("https://itunes.apple.com/search");
  url.searchParams.set("term", title); url.searchParams.set("country", country);
  url.searchParams.set("entity", "software"); url.searchParams.set("limit", "20");
  const response = await fetchText(url.href);
  const data = JSON.parse(response.html);
  const results = Array.isArray(data.results) ? data.results : [];
  return results.find((item) => titlesMatch(item.trackName, title)) || null;
}
async function checkAppleStore(game) {
  const result = emptyStoreResult("ios");
  try {
    const suppliedUrl = normalizeUrl(game.store_links?.ios || game.store_links?.app_store);
    const suppliedId = cleanString(game.iosAppId || game.ios_app_id || (isAppleUrl(suppliedUrl) ? extractAppleId(suppliedUrl) : ""));
    let app = null, matchedCountry = "";
    if (suppliedId) {
      for (const country of COUNTRIES) {
        await sleep(900);
        try {
          const found = await appleLookupById(suppliedId, country);
          if (found && titlesMatch(found.trackName, game.title)) { app = found; matchedCountry = country; break; }
        } catch (error) { console.log(`Apple lookup ${country} failed:`, error.message); }
      }
    }
    if (!app) {
      for (const country of COUNTRIES) {
        await sleep(900);
        try {
          const found = await appleSearchByName(game.title, country);
          if (found) { app = found; matchedCountry = country; break; }
        } catch (error) { console.log(`Apple search ${country} failed:`, error.message); }
      }
    }
    if (!app) { result.evidence = "No exact matching App Store listing found in checked storefronts."; return result; }
    const listingUrl = normalizeUrl(app.trackViewUrl);
    if (!listingUrl || !isAppleUrl(listingUrl)) { result.evidence = "Apple returned a result without a valid official product URL."; return result; }
    result.listingFound = true; result.title = cleanString(app.trackName); result.url = listingUrl;
    result.id = cleanString(app.trackId); result.country = matchedCountry.toUpperCase();
    if (app.isPreorder === true || app.isPreOrder === true) {
      result.status = "PRE_ORDER"; result.evidence = "Apple API reports this app as a preorder.";
      result.releaseDate = cleanString(app.releaseDate); result.cover = normalizeUrl(app.artworkUrl512 || app.artworkUrl100);
      return result;
    }
    try {
      const page = await fetchText(listingUrl);
      const action = detectStoreAction(getInteractiveLabels(page.html), "ios");
      result.status = action;
      result.evidence = action === "PRE_ORDER" ? "Pre-Order text detected on the App Store page."
        : action === "RELEASED" ? "Get/Open/Update action detected on the App Store page."
        : "Listing matched, but preorder/release action could not be confirmed.";
      result.cover = normalizeUrl(extractMeta(page.html, "og:image")) || normalizeUrl(app.artworkUrl512 || app.artworkUrl100);
      result.pageTitle = extractMeta(page.html, "og:title") || cleanString(app.trackName);
      result.releaseDate = cleanString(app.releaseDate);
    } catch (error) {
      result.status = "UNKNOWN"; result.evidence = `Listing found through Apple API, but page inspection failed: ${error.message}`;
    }
    return result;
  } catch (error) { result.status = "ERROR"; result.error = error.message; result.evidence = "Apple Store check failed."; return result; }
}

// GOOGLE PLAY
async function searchGooglePlay(title, country) {
  const url = new URL("https://play.google.com/store/search");
  url.searchParams.set("q", title); url.searchParams.set("c", "apps");
  url.searchParams.set("hl", "en"); url.searchParams.set("gl", country.toUpperCase());
  const { html } = await fetchText(url.href);
  const matches = [];
  const pattern = /<a\b[^>]*href=["']([^"']*\/store\/apps\/details\?id=[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    const href = decodeHtml(match[1]);
    const packageName = extractAndroidPackage(new URL(href, "https://play.google.com").href);
    if (!packageName) continue;
    const context = html.slice(Math.max(0, match.index - 1200), Math.min(html.length, match.index + 1800));
    if (normalizeTitle(stripHtml(context)).includes(normalizeTitle(title))) {
      matches.push({ packageName, url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageName)}` });
    }
  }
  if (!matches.length) {
    const fallbackPattern = /href=["']([^"']*\/store\/apps\/details\?id=([^&"'#]+)[^"']*)["']/gi;
    while ((match = fallbackPattern.exec(html)) !== null) {
      const context = html.slice(Math.max(0, match.index - 1800), Math.min(html.length, match.index + 2200));
      if (normalizeTitle(stripHtml(context)).includes(normalizeTitle(title))) {
        matches.push({ packageName: decodeURIComponent(match[2]), url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(decodeURIComponent(match[2]))}` });
      }
    }
  }
  return matches[0] || null;
}
async function checkGooglePlayStore(game) {
  const result = emptyStoreResult("android");
  try {
    const suppliedUrl = normalizeUrl(game.store_links?.android || game.store_links?.google_play);
    const suppliedPackage = cleanString(game.androidPackage || game.android_package || (isGooglePlayUrl(suppliedUrl) ? extractAndroidPackage(suppliedUrl) : ""));
    let listing = null, matchedCountry = "";
    if (suppliedPackage) {
      for (const country of COUNTRIES) {
        try {
          const url = `https://play.google.com/store/apps/details?id=${encodeURIComponent(suppliedPackage)}&hl=en&gl=${country.toUpperCase()}`;
          const page = await fetchText(url);
          const title = extractMeta(page.html, "og:title");
          if (title && normalizeTitle(title).includes(normalizeTitle(game.title))) {
            listing = { packageName: suppliedPackage, url, html: page.html, title }; matchedCountry = country; break;
          }
        } catch (error) { console.log(`Google Play lookup ${country} failed:`, error.message); }
      }
    }
    if (!listing) {
      for (const country of COUNTRIES) {
        try {
          const found = await searchGooglePlay(game.title, country);
          if (found) {
            const page = await fetchText(`${found.url}&hl=en&gl=${country.toUpperCase()}`);
            listing = { ...found, html: page.html, title: extractMeta(page.html, "og:title") };
            matchedCountry = country; break;
          }
        } catch (error) { console.log(`Google Play search ${country} failed:`, error.message); }
      }
    }
    if (!listing) { result.evidence = "No exact matching Google Play listing found in checked storefronts."; return result; }
    result.listingFound = true; result.title = cleanString(listing.title).replace(/\s*-\s*Apps on Google Play$/i, "");
    result.url = normalizeUrl(listing.url); result.id = listing.packageName; result.country = matchedCountry.toUpperCase();
    const action = detectStoreAction(getInteractiveLabels(listing.html), "android");
    result.status = action;
    result.evidence = action === "PRE_REGISTER" ? "Pre-register text detected on Google Play."
      : action === "RELEASED" ? "Install/Open/Update action detected on Google Play."
      : "Listing matched, but pre-registration/release action could not be confirmed.";
    result.cover = normalizeUrl(extractMeta(listing.html, "og:image"));
    result.releaseDate = extractMeta(listing.html, "releaseDate") || "";
    return result;
  } catch (error) { result.status = "ERROR"; result.error = error.message; result.evidence = "Google Play check failed."; return result; }
}
function buildResearchPrompt(articles, reportDate) {
  const articleText = articles.map((article, index) =>
    `${index + 1}. ${article.title}\nSource: ${article.source}\nPublished: ${article.published || "Unknown"}\nURL: ${article.link}\nSummary: ${article.summary}`
  ).join("\n\n");
  return `
You are researching a broad international catalog of MOBILE VIDEO GAMES for iOS and Android.

REPORT DATE: ${reportDate}
RECENT RELEASE WINDOW: A game that has already launched on iOS or Android is eligible only if its actual mobile release date is within the last ${RECENT_RELEASE_DAYS} days (including today).

SCOPE:
- Include games for iPhone/iPad (iOS) and Android phones/tablets.
- Include every genre and business model: premium, free-to-play, gacha, subscription, ad-supported, indie, AAA, casual, strategy, RPG, roguelike, puzzle, simulation, etc.
- Do not filter by personal taste, monetization, price, or genre.
- Exclude PC/console-only games unless there is credible evidence of a mobile version.

ELIGIBILITY — FOLLOW CAREFULLY:
1. UPCOMING / NOT YET RELEASED:
   - Include a mobile game if its iOS or Android release is still in the future, announced, planned, or awaiting a confirmed mobile launch.
   - The announcement article may be old. Do NOT reject a game just because its article was published more than 30 days ago. The 30-day rule applies ONLY to games that have already released.
   - Distinguish mobile launch dates from PC/console release dates.
2. ALREADY RELEASED:
   - Include only if the actual iOS or Android release date is known and falls between ${reportDate} and 30 days before ${reportDate}.
   - Exclude games released more than 30 days before the report date, even if an article about them was published recently.
   - Do not use the article publication date as the game release date.
3. UNCERTAIN:
   - Do not invent a release date, year, platform, store listing, app ID, package ID, or URL.
   - If a game plausibly has an upcoming mobile launch but the exact date is unknown, it may be included with releaseDate "Unknown" and a clear explanation.
   - If you cannot establish that an already released game is within the 30-day window, do not present it as a recent release.

RESEARCH QUALITY:
- Prefer official developer/publisher announcements, official store listings, and reputable mobile gaming publications.
- Verify that each candidate is a distinct game and is actually relevant to iOS or Android.
- Do not confuse similarly named games, DLC, expansions, ports, or sequels.
- Avoid duplicate articles about the same game.
- Be broad and international; do not focus only on one country.
- Include a useful source URL for every candidate.
- Include store URLs only when they are official and exact.

Return ONLY valid JSON, no markdown fences, in this exact shape:
{
  "games": [
    {
      "title": "Official game title",
      "platforms": ["iOS", "Android"],
      "status": "UPCOMING or RECENT_RELEASE",
      "releaseDate": "YYYY-MM-DD or a clearly stated window or Unknown",
      "genre": "Short genre description",
      "monetization": "Premium / Free-to-play / Ads / Subscription / Unknown",
      "description": "One or two factual sentences",
      "sourceTitle": "Article or announcement title",
      "sourceUrl": "https://...",
      "iosStoreUrl": "Official App Store URL or empty",
      "googlePlayUrl": "Official Google Play URL or empty",
      "iosAppId": "Exact numeric ID or empty",
      "androidPackage": "Exact package name or empty",
      "coverUrl": "Official cover image URL or empty",
      "confidence": "High / Medium / Low",
      "verification": "Explain the evidence for mobile eligibility and timing. For released games, state the actual mobile release date and why it is within 30 days."
    }
  ]
}

ARTICLES:
${articleText}
`;
}

function extractJson(textValue) {
  const text = cleanString(textValue).replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Gemini did not return a JSON object.");
  return JSON.parse(text.slice(start, end + 1));
}

function parseFullDate(value) {
  const text = cleanString(value);
  if (!text) return null;
  let match = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (match) {
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  match = text.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2}),?\s+(20\d{2})\b/i);
  if (match) {
    const date = new Date(`${match[1]} ${match[2]}, ${match[3]} UTC`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  match = text.match(/\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(20\d{2})\b/i);
  if (match) {
    const date = new Date(`${match[2]} ${match[1]}, ${match[3]} UTC`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function getReleaseDecision(game, apple, google, reportDate) {
  const report = new Date(`${reportDate}T00:00:00Z`);
  const cutoff = new Date(report.getTime() - RECENT_RELEASE_DAYS * 86400000);
  const appleStatus = apple?.status || "UNKNOWN";
  const googleStatus = google?.status || "UNKNOWN";
  const preorder = appleStatus === "PRE_ORDER" || googleStatus === "PRE_REGISTER";
  if (preorder) return { keep: true, reason: "Official store indicates preorder or pre-registration." };

  const releaseDate = parseFullDate(game.releaseDate);
  if (releaseDate) {
    if (releaseDate > report) return { keep: true, reason: "Upcoming mobile release date is in the future." };
    if (releaseDate >= cutoff) return { keep: true, reason: "Mobile release date is within the last 30 days." };
    if (appleStatus === "RELEASED" || googleStatus === "RELEASED") {
      return { keep: false, reason: "Excluded: store indicates released, but the stated release date is more than 30 days old." };
    }
  }
  if (appleStatus === "RELEASED" || googleStatus === "RELEASED") {
    return { keep: false, reason: "Excluded: store indicates released, but no reliable full mobile release date proves it is within 30 days." };
  }
  if (game.status === "UPCOMING") {
    return { keep: true, reason: "Research identifies an upcoming mobile release; store status is not confirmed as released." };
  }
  return { keep: true, reason: "Timing is uncertain; retained for human review rather than assumed to be an old release." };
}

function makeDiscoveryEntry(game, apple, google) {
  const iosUrl = normalizeUrl(game.iosStoreUrl) || (apple?.status !== "NOT_FOUND" ? normalizeUrl(apple?.url) : "");
  const androidUrl = normalizeUrl(game.googlePlayUrl) || (google?.status !== "NOT_FOUND" ? normalizeUrl(google?.url) : "");
  const iosId = cleanString(game.iosAppId) || extractAppleId(iosUrl);
  const androidPackage = cleanString(game.androidPackage) || extractAndroidPackage(androidUrl);
  const cover = normalizeUrl(game.coverUrl) || normalizeUrl(apple?.cover) || normalizeUrl(google?.cover) || FALLBACK_COVER;
  const dateText = cleanString(game.releaseDate) || "Release date TBA";
  const statusTag = game.status === "RECENT_RELEASE" ? "NEW RELEASE" : "COMING SOON";
  const platformText = (Array.isArray(game.platforms) ? game.platforms : []).join(" · ");
  const date = platformText ? `${dateText} (${platformText})` : dateText;
  return {
    title: cleanString(game.title),
    genre: localized(game.genre || "Mobile game"),
    tag: localized(statusTag),
    date: localized(date),
    cover,
    fallbackCover: FALLBACK_COVER,
    rating: localized(""),
    steamAppId: "",
    iosAppId: iosId,
    androidPackage,
    query: cleanString(game.title),
    storeUrl: "",
    iosStoreUrl: iosUrl,
    googlePlayUrl: androidUrl,
    appStoreUrl: iosUrl,
    isHero: false
  };
}
function buildEmailHtml(report) {
  const gameRows = report.games.map((game, index) => {
    const stores = [
      game.apple.status !== "NOT_FOUND" ? `iOS: ${game.apple.status}` : "iOS: not found",
      game.google.status !== "NOT_FOUND" ? `Android: ${game.google.status}` : "Android: not found"
    ].join(" · ");
    return `
      <tr>
        <td style="padding:14px;border-bottom:1px solid #ddd;vertical-align:top">
          <strong>${index + 1}. ${escapeHtml(game.title)}</strong><br>
          <span style="color:#555">${escapeHtml(game.research.status)} · ${escapeHtml(game.research.releaseDate || "Unknown")}</span><br>
          <span style="color:#555">${escapeHtml(game.research.genre || "Mobile game")} · ${escapeHtml(game.research.monetization || "Unknown")}</span><br>
          <span style="color:#555">${escapeHtml(stores)}</span><br>
          <p>${escapeHtml(game.research.description || "")}</p>
          <p><strong>Release check:</strong> ${escapeHtml(game.releaseDecision.reason)}</p>
          <p><strong>Verification:</strong> ${escapeHtml(game.research.verification || "")}</p>
          <p><a href="${escapeHtml(game.research.sourceUrl || "#")}">Research source</a></p>
          ${game.apple.url ? `<p><a href="${escapeHtml(game.apple.url)}">App Store listing</a></p>` : ""}
          ${game.google.url ? `<p><a href="${escapeHtml(game.google.url)}">Google Play listing</a></p>` : ""}
        </td>
      </tr>`;
  }).join("");

  const rejectedRows = report.rejected.map((item) => `
    <tr>
      <td style="padding:10px;border-bottom:1px solid #ddd">
        <strong>${escapeHtml(item.title)}</strong><br>
        ${escapeHtml(item.reason)}
      </td>
    </tr>`).join("");

  return `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:Arial,sans-serif;line-height:1.5;color:#222;max-width:850px;margin:auto;padding:20px">
  <h1>PriceScope — Daily Mobile Game Discovery</h1>
  <p><strong>Report date:</strong> ${escapeHtml(report.date)}</p>
  <p><strong>New candidates:</strong> ${report.games.length}</p>
  <p><strong>Excluded by release-date filter:</strong> ${report.rejected.length}</p>
  <p style="color:#555">Scope: iOS and Android · All genres and monetization models · Upcoming games plus mobile releases from the last 30 days.</p>
  <h2>Proposed discovery candidates</h2>
  ${report.games.length ? `<table style="width:100%;border-collapse:collapse">${gameRows}</table>` : "<p>No qualifying candidates found today.</p>"}
  <h2>Excluded candidates</h2>
  ${report.rejected.length ? `<table style="width:100%;border-collapse:collapse">${rejectedRows}</table>` : "<p>No candidates excluded by the release-date filter.</p>"}
  <h2>Review notes</h2>
  <ul>
    <li>This is a research proposal. No game has been added to discovery.json automatically.</li>
    <li>Upcoming games are not rejected merely because their announcement articles are old.</li>
    <li>Released games must have a reliable mobile release date within the last 30 days.</li>
    <li>Store checks cover the US and Vietnam storefronts. A missing listing does not prove that a game is unavailable worldwide.</li>
    <li>Please verify candidates and JSON entries before manually publishing them.</li>
  </ul>
</body>
</html>`;
}

async function collectArticles() {
  const collected = [];
  const seen = new Set();

  for (const query of SEARCHES) {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
    try {
      const feed = await parser.parseURL(url);
      for (const item of feed.items || []) {
        const link = normalizeUrl(item.link);
        const title = cleanString(item.title);
        if (!link || !title) continue;
        const key = normalizeTitle(title);
        if (seen.has(key)) continue;
        seen.add(key);

        collected.push({
          title,
          link,
          source: cleanString(item.creator || item.source?.title || item.author || "Google News"),
          published: cleanString(item.isoDate || item.pubDate || ""),
          summary: stripHtml(item.contentSnippet || item.content || item.summary || "").slice(0, 900)
        });
      }
    } catch (error) {
      console.log(`RSS query failed: ${query}`, error.message);
    }
  }

  collected.sort((a, b) => {
    const dateA = Date.parse(a.published) || 0;
    const dateB = Date.parse(b.published) || 0;
    return dateB - dateA;
  });

  console.log(`Collected ${collected.length} unique RSS articles.`);
  return collected.slice(0, 120);
}

async function researchWithGemini(articles, reportDate) {
  if (!process.env.GEMINI_API_KEY) throw new Error("Missing GEMINI_API_KEY secret.");

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const prompt = buildResearchPrompt(articles, reportDate);

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: prompt,
    config: {
      temperature: 0.2,
      responseMimeType: "application/json"
    }
  });

  const parsed = extractJson(response.text || "");
  return Array.isArray(parsed.games) ? parsed.games : [];
}

async function verifyCandidate(game) {
  const [apple, google] = await Promise.all([
    checkAppleStore(game),
    checkGooglePlayStore(game)
  ]);
  return { apple, google };
}

async function saveReportFiles(report) {
  await fs.mkdir(REPORT_DIR, { recursive: true });

  const dateStamp = report.date;
  const jsonPath = path.join(REPORT_DIR, `discovery-report-${dateStamp}.json`);
  const htmlPath = path.join(REPORT_DIR, `discovery-report-${dateStamp}.html`);

  const reportJson = {
    reportDate: report.date,
    generatedAt: new Date().toISOString(),
    candidateCount: report.games.length,
    excludedCount: report.rejected.length,
    candidates: report.games.map((item) => ({
      research: item.research,
      storeChecks: { ios: item.apple, android: item.google },
      releaseDecision: item.releaseDecision,
      proposedDiscoveryEntry: item.entry
    })),
    excluded: report.rejected
  };

  await fs.writeFile(jsonPath, JSON.stringify(reportJson, null, 2), "utf8");
  await fs.writeFile(htmlPath, buildEmailHtml(report), "utf8");

  return { jsonPath, htmlPath };
}

async function sendEmail(report, files) {
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!user || !pass) throw new Error("Missing SMTP_USER or SMTP_PASS secret.");

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: { user, pass }
  });

  await transporter.sendMail({
    from: `"PriceScope Discovery" <${user}>`,
    to: REPORT_TO,
    subject: `PriceScope Discovery — ${report.date} — ${report.games.length} candidates`,
    html: buildEmailHtml(report),
    attachments: [
      {
        filename: path.basename(files.jsonPath),
        path: files.jsonPath,
        contentType: "application/json"
      }
    ]
  });

  console.log(`Report email sent to ${REPORT_TO}.`);
}

async function main() {
  const reportDate = getVietnamDate();
  console.log(`Starting PriceScope Discovery research for ${reportDate}.`);
  console.log(`Gemini model: ${GEMINI_MODEL}`);

  const discovery = JSON.parse(await fs.readFile(DISCOVERY_FILE, "utf8"));
  const existingTitles = new Set(
    (Array.isArray(discovery.games) ? discovery.games : []).map((game) => normalizeTitle(game.title))
  );

  const articles = await collectArticles();
  if (!articles.length) throw new Error("No RSS articles were collected. Cannot run discovery research.");

  const researchedGames = await researchWithGemini(articles, reportDate);
  console.log(`Gemini returned ${researchedGames.length} candidates.`);

  const candidates = [];
  const rejected = [];
  const seenCandidates = new Set();

  for (const rawGame of researchedGames) {
    const title = cleanString(rawGame.title);
    if (!title) continue;

    const key = normalizeTitle(title);
    if (existingTitles.has(key)) {
      console.log(`Skipping existing discovery game: ${title}`);
      continue;
    }
    if (seenCandidates.has(key)) continue;
    seenCandidates.add(key);

    const game = {
      ...rawGame,
      title,
      releaseDate: cleanString(rawGame.releaseDate),
      status: cleanString(rawGame.status).toUpperCase(),
      platforms: Array.isArray(rawGame.platforms) ? rawGame.platforms : []
    };

    const { apple, google } = await verifyCandidate(game);
    const releaseDecision = getReleaseDecision(game, apple, google, reportDate);

    if (!releaseDecision.keep) {
      rejected.push({
        title,
        releaseDate: game.releaseDate || "Unknown",
        appleStatus: apple.status,
        googleStatus: google.status,
        reason: releaseDecision.reason,
        sourceUrl: normalizeUrl(game.sourceUrl)
      });
      console.log(`Excluded ${title}: ${releaseDecision.reason}`);
      continue;
    }

    candidates.push({
      research: game,
      apple,
      google,
      releaseDecision,
      entry: makeDiscoveryEntry(game, apple, google)
    });

    console.log(`Accepted candidate: ${title}`);
  }

  const report = {
    date: reportDate,
    games: candidates,
    rejected
  };

  const files = await saveReportFiles(report);
  await sendEmail(report, files);

  console.log(`Research complete. Candidates: ${candidates.length}; excluded: ${rejected.length}.`);
  console.log(`JSON report: ${files.jsonPath}`);
  console.log(`HTML report: ${files.htmlPath}`);
}

main().catch((error) => {
  console.error("Discovery research failed:", error);
  process.exitCode = 1;
});
