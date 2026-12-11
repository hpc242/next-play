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
const LATEST_REPORT_FILE = path.join(ROOT, "reports", "latest.json");
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-2.5-flash-lite";
const REPORT_TO = process.env.REPORT_TO || "hiepphamct@gmail.com";
const LANGUAGES = ["en", "es", "fr", "ja", "zh", "vi", "ru"];
const FALLBACK_COVER = "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=700&q=80";
const COUNTRIES = ["us", "vn"];
const RECENT_RELEASE_DAYS = 30;

// 9 tag thể loại chuẩn — giữ nguyên tiếng Anh
const ALLOWED_TAGS = [
  "Action",
  "RPG",
  "Strategy",
  "Roguelike",
  "Puzzle",
  "Simulation",
  "Adventure",
  "Arcade",
  "Deckbuilding"
];
const DEFAULT_FALLBACK_TAG = "Action";

const SEARCHES = [
  '"upcoming mobile games" iOS Android when:7d',
  '"coming to iOS" mobile game 2026 OR 2027 when:7d',
  '"coming to Android" mobile game 2026 OR 2027 when:7d',
  '"iOS" "Google Play" upcoming games when:7d',
  '"mobile game" "pre-register" iOS Android when:7d',
  '"mobile game" "pre-order" App Store when:7d',
  'site:pocketgamer.com upcoming OR release mobile game when:7d',
  'site:toucharcade.com upcoming OR release iOS game when:7d',
  'site:androidpolice.com upcoming OR release Android game when:7d',
  '"indie game" "iOS" "Android" release date when:7d',
  '"indie" mobile game upcoming OR launch iOS Android when:7d',
  '"premium mobile game" upcoming OR release iOS Android when:7d',
  '"mobile port" "App Store" "Google Play" when:7d',
  '"roguelike" OR "deckbuilder" iOS Android upcoming OR release when:7d'
];

const parser = new Parser({
  timeout: 20000,
  headers: { "User-Agent": "Mozilla/5.0 PriceScope Discovery Research" }
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cleanString = (value) => (value == null ? "" : String(value).trim());

function getVietnamDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function normalizeTitle(value) {
  return cleanString(value)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function normalizeStoreTitle(value) {
  return normalizeTitle(value)
    .replace(/\s+(on the app store|apps on google play|on google play|mobile|pocket edition)$/i, "")
    .trim();
}

function titlesMatch(a, b) {
  const x = normalizeStoreTitle(a);
  const y = normalizeStoreTitle(b);
  if (!x || !y) return false;
  if (x === y) return true;
  if (x.length >= 5 && y.length >= 5 && (x.includes(y) || y.includes(x))) return true;
  return false;
}

function finalizeTag(candidateTag) {
  const clean = cleanString(candidateTag);
  const found = ALLOWED_TAGS.find((tag) => tag.toLowerCase() === clean.toLowerCase());
  return found || DEFAULT_FALLBACK_TAG;
}

function normalizeGameTag(rawGenre, rawTag) {
  const combined = `${cleanString(rawTag)} ${cleanString(rawGenre)}`.toLowerCase();

  let matched = "";
  if (/\b(deckbuilder|deck-builder|deckbuilding|deck\s*building|card|trading card|tcg)\b/.test(combined)) {
    matched = "Deckbuilding";
  } else if (/\b(roguelike|roguelite)\b/.test(combined)) {
    matched = "Roguelike";
  } else if (/\b(rpg|role[\s-]?playing|action rpg|jrpg|mmorpg)\b/.test(combined)) {
    matched = "RPG";
  } else if (/\b(strategy|tactical|tactics|4x|tower defense|auto battler)\b/.test(combined)) {
    matched = "Strategy";
  } else if (/\b(puzzle|match[\s-]?3|word|logic)\b/.test(combined)) {
    matched = "Puzzle";
  } else if (/\b(simulation|sim|management|tycoon|life sim|city builder)\b/.test(combined)) {
    matched = "Simulation";
  } else if (/\b(adventure|narrative|visual novel|story|mystery)\b/.test(combined)) {
    matched = "Adventure";
  } else if (/\b(arcade|rhythm|runner|casual|pinball)\b/.test(combined)) {
    matched = "Arcade";
  } else if (/\b(fighting|fighter|brawler|action|shooter|fps|tps|slash|platformer|combat|racing|race|driving)\b/.test(combined)) {
    matched = "Action";
  } else {
    for (const allowed of ALLOWED_TAGS) {
      if (combined.includes(allowed.toLowerCase())) {
        matched = allowed;
        break;
      }
    }
  }

  return finalizeTag(matched);
}

function resolveStatusTag(game, apple, google) {
  const appleStatus = apple?.status || "UNKNOWN";
  const googleStatus = google?.status || "UNKNOWN";
  if (appleStatus === "PRE_ORDER" || googleStatus === "PRE_REGISTER") {
    return "PRE-ORDER";
  }
  if (game?.status === "UPCOMING") {
    return "COMING SOON";
  }
  if (appleStatus === "RELEASED" || googleStatus === "RELEASED" || game?.status === "RECENT_RELEASE") {
    return "RELEASED";
  }
  return "COMING SOON";
}

function localized(value = "") {
  return Object.fromEntries(
    LANGUAGES.map((language) => [language, language === "en" ? cleanString(value) : ""])
  );
}

function escapeHtml(value) {
  return cleanString(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function normalizeUrl(value) {
  const raw = cleanString(value);
  if (!raw) return "";
  try {
    const url = new URL(raw);
    return ["https:", "http:"].includes(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

function isAppleUrl(value) {
  try {
    return new URL(value).hostname === "apps.apple.com";
  } catch {
    return false;
  }
}

function isGooglePlayUrl(value) {
  try {
    return new URL(value).hostname === "play.google.com";
  } catch {
    return false;
  }
}

function extractAppleId(value) {
  const match = cleanString(value).match(/\/id(\d+)/i);
  return match ? match[1] : "";
}

function extractAndroidPackage(value) {
  try {
    return new URL(value).searchParams.get("id") || "";
  } catch {
    return "";
  }
}

function decodeHtml(value) {
  return cleanString(value)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function stripHtml(value) {
  return decodeHtml(
    cleanString(value)
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
  );
}

function extractMeta(html, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, "i")
  ];
  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match) return decodeHtml(match[1]);
  }
  return "";
}

async function fetchText(url, timeout = 18000) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    redirect: "follow",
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
  const patterns = [
    /<button\b[^>]*>([\s\S]*?)<\/button>/gi,
    /<a\b[^>]*>([\s\S]*?)<\/a>/gi,
    /<[^>]+\brole=["']button["'][^>]*>([\s\S]*?)<\/[^>]+>/gi
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html)) !== null) {
      const label = stripHtml(match[1]);
      if (label) labels.push(label);
    }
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
  return {
    platform,
    listingFound: false,
    status: "NOT_FOUND",
    title: "",
    url: "",
    id: "",
    country: "",
    releaseDate: "",
    cover: "",
    evidence: "",
    checkedAt: new Date().toISOString(),
    error: ""
  };
}

// STEAM LOOKUP & RATING
async function lookupSteamInfo(title) {
  const empty = { steamAppId: "", cover: "", ratingText: "" };
  const cleanTitle = cleanString(title);
  if (!cleanTitle) return empty;

  try {
    const searchUrl = new URL("https://store.steampowered.com/api/storesearch/");
    searchUrl.searchParams.set("term", cleanTitle);
    searchUrl.searchParams.set("l", "english");
    searchUrl.searchParams.set("cc", "US");

    const res = await fetchText(searchUrl.href);
    const data = JSON.parse(res.html);
    const items = Array.isArray(data?.items) ? data.items : [];
    const matched = items.find((item) => titlesMatch(item.name, cleanTitle)) || items[0];
    if (!matched?.id) return empty;

    const appId = String(matched.id);
    const cover = `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`;

    let ratingText = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const revUrl = `https://store.steampowered.com/appreviews/${encodeURIComponent(appId)}?json=1&language=all&purchase_type=all&num_per_page=0`;
        const revRes = await fetchText(revUrl, 12000);
        const revData = JSON.parse(revRes.html);
        const summary = revData?.query_summary;
        const total = Number(summary?.total_reviews || 0);
        const positive = Number(summary?.total_positive || 0);
        const desc = cleanString(summary?.review_score_desc);

        if (total > 0) {
          const pct = Math.round((positive / total) * 100);
          ratingText = desc ? `Steam: ${pct}% ${desc}` : `Steam: ${pct}% Positive`;
        }
        break;
      } catch (err) {
        console.warn(`[Steam] appreviews ${appId} attempt ${attempt} failed:`, err?.message || err);
        if (attempt < 2) await sleep(1200);
      }
    }

    return { steamAppId: appId, cover, ratingText };
  } catch {
    return empty;
  }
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
  url.searchParams.set("term", title);
  url.searchParams.set("country", country);
  url.searchParams.set("entity", "software");
  url.searchParams.set("limit", "20");
  const response = await fetchText(url.href);
  const data = JSON.parse(response.html);
  const results = Array.isArray(data.results) ? data.results : [];
  return results.find((item) => titlesMatch(item.trackName, title)) || null;
}

async function checkAppleStore(game) {
  const result = emptyStoreResult("ios");
  try {
    const suppliedUrl = normalizeUrl(game.store_links?.ios || game.store_links?.app_store || game.iosStoreUrl);
    const suppliedId = cleanString(
      game.iosAppId || game.ios_app_id || (isAppleUrl(suppliedUrl) ? extractAppleId(suppliedUrl) : "")
    );
    let app = null;
    let matchedCountry = "";
    if (suppliedId) {
      for (const country of COUNTRIES) {
        await sleep(900);
        try {
          const found = await appleLookupById(suppliedId, country);
          if (found && titlesMatch(found.trackName, game.title)) {
            app = found;
            matchedCountry = country;
            break;
          }
        } catch (error) {
          console.log(`Apple lookup ${country} failed:`, error.message);
        }
      }
    }
    if (!app) {
      for (const country of COUNTRIES) {
        await sleep(900);
        try {
          const found = await appleSearchByName(game.title, country);
          if (found) {
            app = found;
            matchedCountry = country;
            break;
          }
        } catch (error) {
          console.log(`Apple search ${country} failed:`, error.message);
        }
      }
    }
    if (!app) {
      result.evidence = "No matching App Store listing found in checked storefronts.";
      return result;
    }
    const listingUrl = normalizeUrl(app.trackViewUrl);
    if (!listingUrl || !isAppleUrl(listingUrl)) {
      result.evidence = "Apple returned a result without a valid official product URL.";
      return result;
    }
    result.listingFound = true;
    result.title = cleanString(app.trackName);
    result.url = listingUrl;
    result.id = cleanString(app.trackId);
    result.country = matchedCountry.toUpperCase();
    result.releaseDate = cleanString(app.releaseDate);
    result.cover = normalizeUrl(app.artworkUrl512 || app.artworkUrl100);

    if (app.isPreorder === true || app.isPreOrder === true) {
      result.status = "PRE_ORDER";
      result.evidence = "Apple API reports this app as a preorder.";
      return result;
    }
    try {
      const page = await fetchText(listingUrl);
      const action = detectStoreAction(getInteractiveLabels(page.html), "ios");
      result.status = action;
      result.evidence =
        action === "PRE_ORDER"
          ? "Pre-Order text detected on the App Store page."
          : action === "RELEASED"
            ? "Get/Open/Update action detected on the App Store page."
            : "Listing matched, but preorder/release action could not be confirmed.";
      result.cover = normalizeUrl(extractMeta(page.html, "og:image")) || result.cover;
      result.pageTitle = extractMeta(page.html, "og:title") || cleanString(app.trackName);
    } catch (error) {
      result.status = "UNKNOWN";
      result.evidence = `Listing found through Apple API, but page inspection failed: ${error.message}`;
    }
    return result;
  } catch (error) {
    result.status = "ERROR";
    result.error = error.message;
    result.evidence = "Apple Store check failed.";
    return result;
  }
}

// GOOGLE PLAY
async function searchGooglePlay(title, country) {
  const url = new URL("https://play.google.com/store/search");
  url.searchParams.set("q", title);
  url.searchParams.set("c", "apps");
  url.searchParams.set("hl", "en");
  url.searchParams.set("gl", country.toUpperCase());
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
      matches.push({
        packageName,
        url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(packageName)}`
      });
    }
  }
  if (!matches.length) {
    const fallbackPattern = /href=["']([^"']*\/store\/apps\/details\?id=([^&"'#]+)[^"']*)["']/gi;
    while ((match = fallbackPattern.exec(html)) !== null) {
      const context = html.slice(Math.max(0, match.index - 1800), Math.min(html.length, match.index + 2200));
      if (normalizeTitle(stripHtml(context)).includes(normalizeTitle(title))) {
        matches.push({
          packageName: decodeURIComponent(match[2]),
          url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(decodeURIComponent(match[2]))}`
        });
      }
    }
  }
  return matches[0] || null;
}

async function checkGooglePlayStore(game) {
  const result = emptyStoreResult("android");
  try {
    const suppliedUrl = normalizeUrl(game.store_links?.android || game.store_links?.google_play || game.googlePlayUrl);
    const suppliedPackage = cleanString(
      game.androidPackage || game.android_package || (isGooglePlayUrl(suppliedUrl) ? extractAndroidPackage(suppliedUrl) : "")
    );
    let listing = null;
    let matchedCountry = "";
    if (suppliedPackage) {
      for (const country of COUNTRIES) {
        try {
          const url = `https://play.google.com/store/apps/details?id=${encodeURIComponent(suppliedPackage)}&hl=en&gl=${country.toUpperCase()}`;
          const page = await fetchText(url);
          const title = extractMeta(page.html, "og:title");
          if (title && normalizeTitle(title).includes(normalizeTitle(game.title))) {
            listing = { packageName: suppliedPackage, url, html: page.html, title };
            matchedCountry = country;
            break;
          }
        } catch (error) {
          console.log(`Google Play lookup ${country} failed:`, error.message);
        }
      }
    }
    if (!listing) {
      for (const country of COUNTRIES) {
        try {
          const found = await searchGooglePlay(game.title, country);
          if (found) {
            const page = await fetchText(`${found.url}&hl=en&gl=${country.toUpperCase()}`);
            listing = { ...found, html: page.html, title: extractMeta(page.html, "og:title") };
            matchedCountry = country;
            break;
          }
        } catch (error) {
          console.log(`Google Play search ${country} failed:`, error.message);
        }
      }
    }
    if (!listing) {
      result.evidence = "No matching Google Play listing found in checked storefronts.";
      return result;
    }
    result.listingFound = true;
    result.title = cleanString(listing.title).replace(/\s*-\s*Apps on Google Play$/i, "");
    result.url = normalizeUrl(listing.url);
    result.id = listing.packageName;
    result.country = matchedCountry.toUpperCase();
    const action = detectStoreAction(getInteractiveLabels(listing.html), "android");
    result.status = action;
    result.evidence =
      action === "PRE_REGISTER"
        ? "Pre-register text detected on Google Play."
        : action === "RELEASED"
          ? "Install/Open/Update action detected on Google Play."
          : "Listing matched, but pre-registration/release action could not be confirmed.";
    result.cover = normalizeUrl(extractMeta(listing.html, "og:image"));
    result.releaseDate = extractMeta(listing.html, "releaseDate") || "";
    return result;
  } catch (error) {
    result.status = "ERROR";
    result.error = error.message;
    result.evidence = "Google Play check failed.";
    return result;
  }
}

function buildResearchPrompt(articles, reportDate) {
  const articleText = articles
    .map(
      (article, index) =>
        `${index + 1}. ${article.title}\nSource: ${article.source}\nPublished: ${article.published || "Unknown"}\nURL: ${article.link}\nSummary: ${article.summary}`
    )
    .join("\n\n");
  return `
You are researching a broad international catalog of MOBILE VIDEO GAMES (including indie games, mobile ports, and upcoming releases) for iOS and Android from the provided news articles.

REPORT DATE: ${reportDate}
RECENT RELEASE WINDOW: Already-released mobile games must be within the last ${RECENT_RELEASE_DAYS} days of ${reportDate}.

IMPORTANT REPORTING BEHAVIOR:
- Extract distinct mobile game candidates mentioned in the articles (upcoming or released within the last ${RECENT_RELEASE_DAYS} days) so the human reviewer can see both kept and excluded games in the review table.
- Exclude games that were already released more than ${RECENT_RELEASE_DAYS} days ago or pure PC/console-only games with zero mention or evidence of iOS/Android.
- Keep "title" in its original English name without translating it.
- For "tag", choose the single closest category from: ${ALLOWED_TAGS.join(", ")}.

Return ONLY valid JSON, no markdown fences, in this exact shape:
{
  "games": [
    {
      "title": "Official English game title",
      "platforms": ["iOS", "Android"],
      "status": "UPCOMING or RECENT_RELEASE or OLD_RELEASE or UNCERTAIN",
      "releaseDate": "YYYY-MM-DD or window or Unknown",
      "genre": "Short genre description",
      "tag": "One of: ${ALLOWED_TAGS.join(" / ")}",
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
      "verification": "Explain mobile eligibility and release date evidence."
    }
  ]
}

ARTICLES:
${articleText}
`;
}

function extractJson(textValue) {
  const text = cleanString(textValue)
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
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
  match = text.match(
    /\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2}),?\s+(20\d{2})\b/i
  );
  if (match) {
    const date = new Date(`${match[1]} ${match[2]}, ${match[3]} UTC`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  match = text.match(
    /\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(20\d{2})\b/i
  );
  if (match) {
    const date = new Date(`${match[2]} ${match[1]}, ${match[3]} UTC`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function parseAnyDate(value) {
  const text = cleanString(value);
  if (!text) return null;
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})T/);
  if (isoMatch) {
    const d = new Date(Date.UTC(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3])));
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return parseFullDate(text);
}

function getReleaseDecision(game, apple, google, reportDate) {
  const report = new Date(`${reportDate}T00:00:00Z`);
  const cutoff = new Date(report.getTime() - RECENT_RELEASE_DAYS * 86400000);

  const appleStatus = apple?.status || "UNKNOWN";
  const googleStatus = google?.status || "UNKNOWN";

  if (appleStatus === "PRE_ORDER" || googleStatus === "PRE_REGISTER") {
    return { keep: true, reason: "Official store indicates active Pre-Order or Pre-Register." };
  }

  const storeDate = parseAnyDate(apple?.releaseDate) || parseAnyDate(google?.releaseDate);
  const aiDate = parseAnyDate(game.releaseDate);
  const effectiveDate = storeDate || aiDate;

  if (effectiveDate) {
    if (effectiveDate > report) {
      return { keep: true, reason: `Scheduled future release (${effectiveDate.toISOString().slice(0, 10)}).` };
    }
    if (effectiveDate >= cutoff) {
      return {
        keep: true,
        reason: `Released within last ${RECENT_RELEASE_DAYS} days (${effectiveDate.toISOString().slice(0, 10)}).`
      };
    }
    return {
      keep: false,
      reason: `Excluded: release date (${effectiveDate.toISOString().slice(0, 10)}) is older than ${RECENT_RELEASE_DAYS} days.`
    };
  }

  if (appleStatus === "RELEASED" || googleStatus === "RELEASED") {
    return {
      keep: false,
      reason: "Excluded: store shows RELEASED without a confirmed release date in the last 30 days."
    };
  }

  const yearMatch = cleanString(game.releaseDate).match(/\b(20\d{2})\b/);
  const futureYear = yearMatch ? Number(yearMatch[1]) > report.getUTCFullYear() : false;
  if (game.status === "UPCOMING" || futureYear) {
    return { keep: true, reason: "Kept: confirmed upcoming announcement with no prior store release." };
  }

  return {
    keep: false,
    reason: "Excluded: release date/status is uncertain and no active pre-order listing was found."
  };
}

// Kiểm tra các game đã có trong discovery.json nhưng chưa có ngày phát hành rõ ràng
function hasMissingReleaseDate(entry) {
  const enDate = cleanString(entry?.date?.en || entry?.releaseDate?.en || "");
  if (!enDate) return true;
  return /\b(tba|unknown|coming soon)\b/i.test(enDate) && !/\b20\d{2}\b/.test(enDate);
}

// Kiểm tra các game đã có trong discovery.json nhưng còn thiếu link store
function hasMissingStoreLinks(entry) {
  const hasIos = Boolean(cleanString(entry?.iosStoreUrl || entry?.appStoreUrl));
  const hasAndroid = Boolean(cleanString(entry?.googlePlayUrl || entry?.storeUrl));
  return !hasIos || !hasAndroid;
}

function formatDateField(existingEnDate, newDateStr) {
  const cleanNew = cleanString(newDateStr);
  if (!cleanNew) return "";
  const suffixMatch = cleanString(existingEnDate).match(/(\([^)]+\))\s*$/);
  return suffixMatch ? `${cleanNew} ${suffixMatch[1]}` : cleanNew;
}

// Cập nhật ngày phát hành còn thiếu và điền bổ sung link Store/Pre-Order còn thiếu cho game đã có sẵn
async function refreshExistingEntries(existingList) {
  let updatedDatesCount = 0;
  let updatedLinksCount = 0;

  for (const item of existingList) {
    if (!item || typeof item !== "object") continue;
    const needDate = hasMissingReleaseDate(item);
    const needLinks = hasMissingStoreLinks(item);
    if (!needDate && !needLinks) continue;

    const title = cleanString(item.title || item.query);
    if (!title) continue;

    const [apple, google] = await Promise.all([
      checkAppleStore({
        title,
        iosAppId: item.iosAppId,
        iosStoreUrl: item.iosStoreUrl || item.appStoreUrl
      }),
      checkGooglePlayStore({
        title,
        androidPackage: item.androidPackage,
        googlePlayUrl: item.googlePlayUrl || item.storeUrl
      })
    ]);

    let itemModified = false;

    if (needDate) {
      const foundDate = parseAnyDate(apple?.releaseDate) || parseAnyDate(google?.releaseDate);
      if (foundDate) {
        const formatted = formatDateField(item.date?.en, foundDate.toISOString().slice(0, 10));
        if (formatted) {
          item.date = localized(formatted);
          updatedDatesCount++;
          itemModified = true;
          console.log(`Updated release date for existing game [${title}] -> ${formatted}`);
        }
      }
    }

    if (needLinks) {
      const foundIosUrl = apple?.listingFound ? normalizeUrl(apple?.url) : "";
      const foundAndroidUrl = google?.listingFound ? normalizeUrl(google?.url) : "";

      if (foundIosUrl && !cleanString(item.iosStoreUrl)) {
        item.iosStoreUrl = foundIosUrl;
        item.appStoreUrl = foundIosUrl;
        if (apple?.id) item.iosAppId = cleanString(apple.id);
        itemModified = true;
        updatedLinksCount++;
        console.log(`Added App Store link for existing game [${title}] -> ${foundIosUrl}`);
      }

      if (foundAndroidUrl && !cleanString(item.googlePlayUrl)) {
        item.googlePlayUrl = foundAndroidUrl;
        if (!cleanString(item.storeUrl)) item.storeUrl = foundAndroidUrl;
        if (google?.id) item.androidPackage = cleanString(google.id);
        itemModified = true;
        updatedLinksCount++;
        console.log(`Added Google Play link for existing game [${title}] -> ${foundAndroidUrl}`);
      }

      const hasAnyLinkNow = Boolean(
        cleanString(item.iosStoreUrl || item.appStoreUrl) ||
          cleanString(item.googlePlayUrl || item.storeUrl)
      );
      if (hasAnyLinkNow && item.linkStatus && typeof item.linkStatus === "object") {
        if (!cleanString(item.linkStatus.en) || /no store link/i.test(item.linkStatus.en)) {
          item.linkStatus.en = "Available";
          itemModified = true;
        }
      }
    }

    if (itemModified) {
      await sleep(500);
    }
  }

  return { updatedDatesCount, updatedLinksCount };
}

function makeDiscoveryEntry(game, apple, google, steam) {
  const iosUrl = normalizeUrl(game.iosStoreUrl) || (apple?.status !== "NOT_FOUND" ? normalizeUrl(apple?.url) : "");
  const androidUrl = normalizeUrl(game.googlePlayUrl) || (google?.status !== "NOT_FOUND" ? normalizeUrl(google?.url) : "");
  const iosId = cleanString(game.iosAppId) || extractAppleId(iosUrl);
  const androidPackage = cleanString(game.androidPackage) || extractAndroidPackage(androidUrl);
  const steamAppId = cleanString(game.steamAppId) || steam?.steamAppId || "";
  const cover =
    normalizeUrl(steam?.cover) ||
    normalizeUrl(game.coverUrl) ||
    normalizeUrl(apple?.cover) ||
    normalizeUrl(google?.cover) ||
    FALLBACK_COVER;
  const dateText = cleanString(game.releaseDate) || "Release date TBA";
  const normalizedTag = normalizeGameTag(game.genre, game.tag);
  const statusTag = resolveStatusTag(game, apple, google);
  const platformText = (Array.isArray(game.platforms) ? game.platforms : []).join(" · ");
  const date = platformText ? `${dateText} (${platformText})` : dateText;
  const hasAnyLink = Boolean(iosUrl || androidUrl);

  return {
    title: cleanString(game.title),
    genre: localized(game.genre || normalizedTag),
    tag: localized(statusTag),
    genreTag: normalizedTag,
    date: localized(date),
    cover,
    fallbackCover: FALLBACK_COVER,
    rating: localized(steam?.ratingText || ""),
    steamAppId,
    iosAppId: iosId,
    androidPackage,
    query: cleanString(game.title),
    storeUrl: androidUrl,
    iosStoreUrl: iosUrl,
    googlePlayUrl: androidUrl,
    appStoreUrl: iosUrl,
    linkStatus: localized(hasAnyLink ? "Available" : "No store link yet"),
    isHero: false
  };
}

function buildJsonReport(reportDate, reportRows, eligibleEntries, refreshedStats = {}) {
  const keptCount = reportRows.filter((row) => row.decision?.keep).length;
  const excludedCount = reportRows.length - keptCount;
  const appleFoundCount = reportRows.filter((row) => row.apple?.listingFound).length;
  const googleFoundCount = reportRows.filter((row) => row.google?.listingFound).length;
  const refreshedDates = Number(refreshedStats.updatedDatesCount || 0);
  const refreshedLinks = Number(refreshedStats.updatedLinksCount || 0);

  return {
    reportDate,
    generatedAt: new Date().toISOString(),
    summary: {
      totalCandidates: reportRows.length,
      kept: keptCount,
      excluded: excludedCount,
      eligibleJsonCount: eligibleEntries.length,
      refreshedExistingDates: refreshedDates,
      refreshedExistingLinks: refreshedLinks,
      appleFound: appleFoundCount,
      googleFound: googleFoundCount
    },
    eligibleDiscoveryJson: eligibleEntries,
    items: reportRows.map(({ game, apple, google, steam, decision }) => ({
      title: cleanString(game.title),
      platforms: Array.isArray(game.platforms) ? game.platforms : [],
      aiStatus: cleanString(game.status),
      releaseDate: cleanString(game.releaseDate),
      genre: cleanString(game.genre),
      normalizedTag: normalizeGameTag(game.genre, game.tag),
      statusTag: resolveStatusTag(game, apple, google),
      monetization: cleanString(game.monetization),
      confidence: cleanString(game.confidence),
      steamRating: cleanString(steam?.ratingText),
      sourceTitle: cleanString(game.sourceTitle),
      sourceUrl: normalizeUrl(game.sourceUrl),
      decision: {
        keep: Boolean(decision?.keep),
        reason: cleanString(decision?.reason)
      },
      apple: {
        listingFound: Boolean(apple?.listingFound),
        status: cleanString(apple?.status),
        id: cleanString(apple?.id),
        country: cleanString(apple?.country),
        url: normalizeUrl(apple?.url),
        releaseDate: cleanString(apple?.releaseDate),
        evidence: cleanString(apple?.evidence)
      },
      google: {
        listingFound: Boolean(google?.listingFound),
        status: cleanString(google?.status),
        id: cleanString(google?.id),
        country: cleanString(google?.country),
        url: normalizeUrl(google?.url),
        releaseDate: cleanString(google?.releaseDate),
        evidence: cleanString(google?.evidence)
      }
    }))
  };
}

async function fetchArticles() {
  const articles = [];
  const seenUrls = new Set();

  for (const query of SEARCHES) {
    try {
      const rssUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
      const feed = await parser.parseURL(rssUrl);
      for (const item of (feed.items || []).slice(0, 8)) {
        const link = normalizeUrl(item.link);
        if (!link || seenUrls.has(link)) continue;
        seenUrls.add(link);
        articles.push({
          title: cleanString(item.title),
          source: cleanString(item.creator || feed.title || "Google News"),
          published: cleanString(item.pubDate || item.isoDate),
          link,
          summary: stripHtml(item.contentSnippet || item.content || "")
        });
      }
      await sleep(500);
    } catch (err) {
      console.warn(`RSS fetch failed for query [${query}]:`, err.message);
    }
  }
  return articles;
}

async function generateResearchWithFallback(ai, prompt) {
  const primary = GEMINI_MODEL;
  const fallback = GEMINI_FALLBACK_MODEL;
  const models = fallback && fallback !== primary ? [primary, fallback] : [primary];

  for (const model of models) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        return await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            temperature: 0.2,
            responseMimeType: "application/json"
          }
        });
      } catch (err) {
        const status = err?.status ?? err?.code ?? 0;
        const msg = String(err?.message || "");
        const retriable =
          status === 503 ||
          status === 429 ||
          status >= 500 ||
          msg.includes("503") ||
          msg.includes("UNAVAILABLE") ||
          msg.includes("high demand");
        console.warn(`[Gemini] ${model} attempt ${attempt} failed:`, status || msg);
        if (!retriable || attempt === 2) break;
        await sleep(2500 * attempt);
      }
    }
  }
  return null;
}

async function sendReportEmail(reportDate, reportRows, eligibleEntries, jsonReport) {
  const smtpUser =
    process.env.SMTP_USER ||
    process.env.MAIL_USER ||
    process.env.EMAIL_USER ||
    process.env.GMAIL_USER;

  const smtpPass =
    process.env.SMTP_PASS ||
    process.env.MAIL_PASS ||
    process.env.EMAIL_PASS ||
    process.env.GMAIL_APP_PASSWORD ||
    process.env.SMTP_PASSWORD;

  if (!smtpUser || !smtpPass) {
    console.warn("Missing SMTP credentials in environment variables. Skipping email report.");
    return;
  }

  const smtpHost = process.env.SMTP_HOST || "smtp.gmail.com";
  const smtpPort = Number(process.env.SMTP_PORT || 465);

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: {
      user: smtpUser,
      pass: smtpPass
    }
  });

  const eligibleJsonString = JSON.stringify(eligibleEntries, null, 2);

  const rowsHtml = reportRows
    .map(({ game, apple, google, steam, decision }) => {
      const statusBadge = decision.keep
        ? `<span style="color:#16a34a;font-weight:bold;">KEPT</span>`
        : `<span style="color:#dc2626;font-weight:bold;">EXCLUDED</span>`;

      const normalizedTag = normalizeGameTag(game.genre, game.tag);
      const statusTag = resolveStatusTag(game, apple, google);

      const iosInfo = apple?.listingFound
        ? `<a href="${escapeHtml(apple.url)}">${escapeHtml(apple.status)}</a> (${escapeHtml(apple.country)})`
        : escapeHtml(apple?.status || "NOT_FOUND");

      const androidInfo = google?.listingFound
        ? `<a href="${escapeHtml(google.url)}">${escapeHtml(google.status)}</a> (${escapeHtml(google.country)})`
        : escapeHtml(google?.status || "NOT_FOUND");

      const sourceLink = game.sourceUrl
        ? `<br><a href="${escapeHtml(game.sourceUrl)}">${escapeHtml(game.sourceTitle || "Source")}</a>`
        : "";

      const steamInfo = steam?.ratingText
        ? `<br><small style="color:#2563eb;">${escapeHtml(steam.ratingText)}</small>`
        : "";

      return `
      <tr>
        <td style="padding:8px;border:1px solid #ddd;">
          <strong>${escapeHtml(game.title)}</strong><br>
          <small>${escapeHtml(game.genre || "")} · Tag: <b>${escapeHtml(normalizedTag)}</b> · Status: <b>${escapeHtml(statusTag)}</b> · ${escapeHtml(game.monetization || "")}</small>
          ${steamInfo}
          ${sourceLink}
        </td>
        <td style="padding:8px;border:1px solid #ddd;">${escapeHtml(game.status)}<br><small>${escapeHtml(game.releaseDate || "Unknown")}</small></td>
        <td style="padding:8px;border:1px solid #ddd;">${iosInfo}</td>
        <td style="padding:8px;border:1px solid #ddd;">${androidInfo}</td>
        <td style="padding:8px;border:1px solid #ddd;">${statusBadge}<br><small>${escapeHtml(decision.reason)}</small></td>
      </tr>
    `;
    })
    .join("");

  const htmlBody = `
    <div style="font-family:sans-serif;line-height:1.5;color:#222;">
      <h2>PriceScope Discovery Report — ${escapeHtml(reportDate)}</h2>
      <p>
        All games listed in table (KEPT + EXCLUDED): <strong>${reportRows.length}</strong> |
        Eligible new games in JSON below: <strong>${eligibleEntries.length}</strong> |
        Refreshed existing dates: <strong>${jsonReport.summary.refreshedExistingDates}</strong> |
        Refreshed existing links: <strong>${jsonReport.summary.refreshedExistingLinks}</strong>
      </p>
      <table style="border-collapse:collapse;width:100%;font-size:13px;">
        <thead>
          <tr style="background:#f3f4f6;text-align:left;">
            <th style="padding:8px;border:1px solid #ddd;">Game</th>
            <th style="padding:8px;border:1px solid #ddd;">AI Status / Date</th>
            <th style="padding:8px;border:1px solid #ddd;">App Store</th>
            <th style="padding:8px;border:1px solid #ddd;">Google Play</th>
            <th style="padding:8px;border:1px solid #ddd;">Decision</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml || `<tr><td colspan="5" style="padding:8px;border:1px solid #ddd;">No candidates found today.</td></tr>`}
        </tbody>
      </table>

      <h3 style="margin-top:24px;">JSON chỉ gồm ${eligibleEntries.length} game mới đủ điều kiện (copy dán vào discovery.json)</h3>
      <pre style="background:#f9fafb;padding:12px;border:1px solid #e5e7eb;overflow:auto;font-size:12px;">${escapeHtml(eligibleJsonString)}</pre>
    </div>
  `;

  await transporter.sendMail({
    from: `"PriceScope Discovery" <${smtpUser}>`,
    to: REPORT_TO,
    subject: `PriceScope Discovery Report — ${reportDate} (${eligibleEntries.length} eligible)`,
    html: htmlBody,
    attachments: [
      {
        filename: `discovery-report-${reportDate}.json`,
        content: JSON.stringify(jsonReport, null, 2),
        contentType: "application/json"
      }
    ]
  });
}

async function main() {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error("Missing GEMINI_API_KEY or GOOGLE_API_KEY");
  }

  const reportDate = getVietnamDate();

  let existingRaw = null;
  let existingList = [];
  let existingTitles = new Set();
  let refreshedStats = { updatedDatesCount: 0, updatedLinksCount: 0 };

  try {
    existingRaw = JSON.parse(await fs.readFile(DISCOVERY_FILE, "utf8"));
    existingList = Array.isArray(existingRaw) ? existingRaw : existingRaw?.games || [];
    existingTitles = new Set(existingList.map((g) => normalizeTitle(g?.title)).filter(Boolean));
    refreshedStats = await refreshExistingEntries(existingList);
    if (refreshedStats.updatedDatesCount > 0 || refreshedStats.updatedLinksCount > 0) {
      await fs.writeFile(DISCOVERY_FILE, JSON.stringify(existingRaw, null, 2) + "\n", "utf8");
    }
  } catch {
    // Ignore if discovery.json does not exist yet
  }

  const articles = await fetchArticles();
  console.log(`Fetched ${articles.length} unique articles.`);

  if (!articles.length) {
    const emptyReport = buildJsonReport(reportDate, [], [], refreshedStats);
    await fs.mkdir(REPORT_DIR, { recursive: true });
    await fs.writeFile(path.join(REPORT_DIR, `${reportDate}.json`), JSON.stringify(emptyReport, null, 2), "utf8");
    await fs.writeFile(LATEST_REPORT_FILE, JSON.stringify(emptyReport, null, 2), "utf8");
    await sendReportEmail(reportDate, [], [], emptyReport);
    return;
  }

  const ai = new GoogleGenAI({ apiKey });
  const prompt = buildResearchPrompt(articles.slice(0, 60), reportDate);
  const response = await generateResearchWithFallback(ai, prompt);

  let candidates = [];
  if (response?.text) {
    try {
      const parsed = extractJson(response.text);
      candidates = Array.isArray(parsed?.games) ? parsed.games : [];
    } catch (err) {
      console.warn("[Gemini] Failed to parse research JSON, continuing with empty candidate list:", err?.message || err);
    }
  } else {
    console.warn("[Gemini] All attempts returned empty/unavailable; continuing to report existing refreshes.");
  }

  console.log(`AI extracted ${candidates.length} mobile game candidates.`);

  const reportRows = [];
  const eligibleEntries = [];

  for (const game of candidates) {
    const title = cleanString(game?.title);
    if (!title) continue;

    // Đã có trong discovery.json thì không thêm lại vào danh sách game mới
    if (existingTitles.has(normalizeTitle(title))) {
      continue;
    }

    const [apple, google, steam] = await Promise.all([
      checkAppleStore(game),
      checkGooglePlayStore(game),
      lookupSteamInfo(title)
    ]);

    const decision = getReleaseDecision(game, apple, google, reportDate);
    reportRows.push({ game, apple, google, steam, decision });

    if (decision.keep) {
      eligibleEntries.push(makeDiscoveryEntry(game, apple, google, steam));
    }
  }

  const jsonReport = buildJsonReport(reportDate, reportRows, eligibleEntries, refreshedStats);
  await fs.mkdir(REPORT_DIR, { recursive: true });
  await fs.writeFile(path.join(REPORT_DIR, `${reportDate}.json`), JSON.stringify(jsonReport, null, 2), "utf8");
  await fs.writeFile(LATEST_REPORT_FILE, JSON.stringify(jsonReport, null, 2), "utf8");
  await sendReportEmail(reportDate, reportRows, eligibleEntries, jsonReport);
  console.log(
    `Completed report for ${reportDate}. Eligible new games: ${eligibleEntries.length}, refreshed dates: ${refreshedStats.updatedDatesCount}, refreshed links: ${refreshedStats.updatedLinksCount}`
  );
}

main().catch((err) => {
  console.error("Discovery script failed:", err);
  process.exit(1);
});
