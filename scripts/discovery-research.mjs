
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Parser from "rss-parser";
import nodemailer from "nodemailer";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const DISCOVERY_FILE = path.join(
  ROOT,
  process.env.DISCOVERY_FILE || "discovery.json"
);

const REPORT_DIR = path.join(ROOT, "reports", "daily");

const GEMINI_MODEL =
  process.env.GEMINI_MODEL || "gemini-2.5-flash";

const REPORT_TO =
  process.env.REPORT_TO || "hiepphamct@gmail.com";

const LANGUAGES = ["en", "es", "fr", "ja", "zh", "vi", "ru"];

const FALLBACK_COVER =
  "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=700&q=80";

const COUNTRIES = ["us", "vn"];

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
  headers: {
    "User-Agent": "Mozilla/5.0 PriceScope Discovery Research"
  }
});

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function cleanString(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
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
    .replace(/\s+(on the app store|apps on google play|on google play)$/i, "")
    .trim();
}

function titlesMatch(a, b) {
  const first = normalizeStoreTitle(a);
  const second = normalizeStoreTitle(b);

  return Boolean(first && second && first === second);
}

function localized(value = "") {
  return Object.fromEntries(
    LANGUAGES.map((language) => [
      language,
      language === "en" ? cleanString(value) : ""
    ])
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

    if (!["https:", "http:"].includes(url.protocol)) {
      return "";
    }

    return url.href;
  } catch {
    return "";
  }
}

function isAppleUrl(value) {
  try {
    const host = new URL(value).hostname;
    return host === "apps.apple.com";
  } catch {
    return false;
  }
}

function isGooglePlayUrl(value) {
  try {
    const host = new URL(value).hostname;
    return host === "play.google.com";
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
    const url = new URL(value);
    return url.searchParams.get("id") || "";
  } catch {
    return "";
  }
}

function decodeHtml(value) {
  return cleanString(value)
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, code) =>
      String.fromCodePoint(Number(code))
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, code) =>
      String.fromCodePoint(parseInt(code, 16))
    );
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
    new RegExp(
      `<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`,
      "i"
    ),
    new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`,
      "i"
    )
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
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
      "Accept-Language": "en-US,en;q=0.9"
    }
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  return {
    html: await response.text(),
    finalUrl: response.url,
    status: response.status
  };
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

  // Also inspect accessible labels.
  const ariaPattern =
    /\baria-label=["']([^"']+)["']/gi;

  let ariaMatch;

  while ((ariaMatch = ariaPattern.exec(html)) !== null) {
    labels.push(decodeHtml(ariaMatch[1]));
  }

  return [...new Set(labels)];
}

function detectStoreAction(labels, platform) {
  const text = labels.join(" | ").toLowerCase();

  if (platform === "ios") {
    if (/\bpre[\s-]?order\b/.test(text)) {
      return "PRE_ORDER";
    }

    if (/\b(get|open|update)\b/.test(text)) {
      return "RELEASED";
    }
  }

  if (platform === "android") {
    if (/\bpre[\s-]?register\b/.test(text)) {
      return "PRE_REGISTER";
    }

    if (/\b(install|open|update)\b/.test(text)) {
      return "RELEASED";
    }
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
    evidence: "",
    checkedAt: new Date().toISOString(),
    error: ""
  };
}

// --------------------------------------------------
// APP STORE CHECK
// --------------------------------------------------

async function appleLookupById(id, country) {
  const url =
    `https://itunes.apple.com/lookup?id=${encodeURIComponent(id)}` +
    `&country=${encodeURIComponent(country)}`;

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

  const results = Array.isArray(data.results)
    ? data.results
    : [];

  return results.find((item) =>
    titlesMatch(item.trackName, title)
  ) || null;
}

async function checkAppleStore(game) {
  const result = emptyStoreResult("ios");

  try {
    const suppliedUrl = normalizeUrl(
      game.store_links?.ios ||
      game.store_links?.app_store
    );

    const suppliedId = cleanString(
      game.iosAppId ||
      game.ios_app_id ||
      (isAppleUrl(suppliedUrl)
        ? extractAppleId(suppliedUrl)
        : "")
    );

    let app = null;
    let matchedCountry = "";

    // First try a supplied App Store ID.
    if (suppliedId) {
      for (const country of COUNTRIES) {
        await sleep(3200);

        try {
          const found = await appleLookupById(
            suppliedId,
            country
          );

          if (found && titlesMatch(found.trackName, game.title)) {
            app = found;
            matchedCountry = country;
            break;
          }
        } catch (error) {
          console.log(
            `Apple lookup ${country} failed:`,
            error.message
          );
        }
      }
    }

    // If no valid ID was supplied, search by title.
    if (!app) {
      for (const country of COUNTRIES) {
        await sleep(3200);

        try {
          const found = await appleSearchByName(
            game.title,
            country
          );

          if (found) {
            app = found;
            matchedCountry = country;
            break;
          }
        } catch (error) {
          console.log(
            `Apple search ${country} failed:`,
            error.message
          );
        }
      }
    }

    if (!app) {
      result.evidence =
        "No exact matching App Store listing found in checked storefronts.";
      return result;
    }

    const listingUrl = normalizeUrl(app.trackViewUrl);

    if (!listingUrl || !isAppleUrl(listingUrl)) {
      result.evidence =
        "Apple search returned a result but no valid official product URL.";
      return result;
    }

    result.listingFound = true;
    result.title = cleanString(app.trackName);
    result.url = listingUrl;
    result.id = cleanString(app.trackId);
    result.country = matchedCountry.toUpperCase();

    // Apple may expose preorder metadata in some responses.
    if (
      app.isPreorder === true ||
      app.isPreOrder === true
    ) {
      result.status = "PRE_ORDER";
      result.evidence = "Apple API reports this app as a preorder.";
      result.releaseDate = cleanString(app.releaseDate);
      result.cover = normalizeUrl(app.artworkUrl512 || app.artworkUrl100);
      return result;
    }

    // Inspect the public product page for its interactive CTA.
    try {
      const page = await fetchText(listingUrl);
      const labels = getInteractiveLabels(page.html);

      const action = detectStoreAction(labels, "ios");

      result.status = action;
      result.evidence =
        action === "PRE_ORDER"
          ? "Pre-Order text detected in an interactive element on the App Store page."
          : action === "RELEASED"
            ? "A Get/Open/Update action was detected on the App Store page."
            : "App Store listing matched, but preorder status could not be confirmed from its page.";

      result.cover =
        normalizeUrl(
          extractMeta(page.html, "og:image")
        ) ||
        normalizeUrl(app.artworkUrl512 || app.artworkUrl100);

      result.pageTitle =
        extractMeta(page.html, "og:title") ||
        cleanString(app.trackName);

      result.releaseDate = cleanString(app.releaseDate);
    } catch (error) {
      result.status = "UNKNOWN";
      result.evidence =
        `App Store listing found through Apple's API, but page inspection failed: ${error.message}`;
    }

    return result;
  } catch (error) {
    result.status = "ERROR";
    result.error = error.message;
    result.evidence = "Apple Store check failed.";
    return result;
  }
}

// --------------------------------------------------
// GOOGLE PLAY CHECK
// --------------------------------------------------

async function searchGooglePlay(title, country) {
  const url = new URL("https://play.google.com/store/search");

  url.searchParams.set("q", title);
  url.searchParams.set("c", "apps");
  url.searchParams.set("hl", "en");
  url.searchParams.set("gl", country.toUpperCase());

  const response = await fetchText(url.href);

  const html = response.html;
  const matches = [];
  const pattern =
    /<a\b[^>]*href=["']([^"']*\/store\/apps\/details\?id=[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;

  let match;

  while ((match = pattern.exec(html)) !== null) {
    const href = decodeHtml(match[1]);
    const packageName = extractAndroidPackage(
      new URL(href, "https://play.google.com").href
    );

    if (!packageName) continue;

    const context = html.slice(
      Math.max(0, match.index - 1200),
      Math.min(html.length, match.index + 1800)
    );

    const text = stripHtml(context);

    if (
      normalizeTitle(text).includes(normalizeTitle(title))
    ) {
      matches.push({
        packageName,
        url:
          `https://play.google.com/store/apps/details?id=` +
          encodeURIComponent(packageName)
      });
    }
  }

  // Fallback: inspect package links with their nearby page context.
  if (matches.length === 0) {
    const fallbackPattern =
      /href=["']([^"']*\/store\/apps\/details\?id=([^&"'#]+)[^"']*)["']/gi;

    while ((match = fallbackPattern.exec(html)) !== null) {
      const context = html.slice(
        Math.max(0, match.index - 1800),
        Math.min(html.length, match.index + 2200)
      );

      if (
        normalizeTitle(stripHtml(context))
          .includes(normalizeTitle(title))
      ) {
        matches.push({
          packageName: decodeURIComponent(match[2]),
          url:
            `https://play.google.com/store/apps/details?id=` +
            encodeURIComponent(decodeURIComponent(match[2]))
        });
      }
    }
  }

  return matches[0] || null;
}

async function inspectGooglePlayPage(url, expectedTitle, country) {
  const page = await fetchText(url);

  const html = page.html;

  const pageTitle =
    extractMeta(html, "og:title") ||
    (() => {
      const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      return match ? stripHtml(match[1]) : "";
    })();

  if (!titlesMatch(pageTitle, expectedTitle)) {
    return {
      listingFound: false,
      status: "NOT_FOUND",
      title: pageTitle,
      url,
      country,
      evidence:
        `Google Play page title did not exactly match "${expectedTitle}".`
    };
  }

  const labels = getInteractiveLabels(html);
  const action = detectStoreAction(labels, "android");

  return {
    listingFound: true,
    status: action,
    title: pageTitle,
    url,
    country,
    cover: normalizeUrl(extractMeta(html, "og:image")),
    evidence:
      action === "PRE_REGISTER"
        ? "Pre-register text detected in an interactive element on the Google Play page."
        : action === "RELEASED"
          ? "Install/Open/Update action detected on the Google Play page."
          : "Google Play listing matched, but pre-registration status could not be confirmed."
  };
}

async function checkGooglePlay(game) {
  const result = emptyStoreResult("android");

  try {
    const suppliedUrl = normalizeUrl(
      game.store_links?.android ||
      game.store_links?.google_play
    );

    const suppliedPackage = cleanString(
      game.androidPackage ||
      game.android_package ||
      (isGooglePlayUrl(suppliedUrl)
        ? extractAndroidPackage(suppliedUrl)
        : "")
    );

    let listing = null;
    let matchedCountry = "";

    // If we already know the package, inspect that exact listing.
    if (suppliedPackage) {
      for (const country of COUNTRIES) {
        const url =
          `https://play.google.com/store/apps/details?id=` +
          encodeURIComponent(suppliedPackage) +
          `&hl=en&gl=${country.toUpperCase()}`;

        try {
          const inspected = await inspectGooglePlayPage(
            url,
            game.title,
            country.toUpperCase()
          );

          if (inspected.listingFound) {
            listing = {
              ...inspected,
              packageName: suppliedPackage
            };
            matchedCountry = country;
            break;
          }
        } catch (error) {
          console.log(
            `Google Play direct check ${country} failed:`,
            error.message
          );
        }
      }
    }

    // If package is unknown or supplied package did not match,
    // search Google Play independently by game title.
    if (!listing) {
      for (const country of COUNTRIES) {
        try {
          const found = await searchGooglePlay(
            game.title,
            country
          );

          if (!found) continue;

          const inspected = await inspectGooglePlayPage(
            found.url + `&hl=en&gl=${country.toUpperCase()}`,
            game.title,
            country.toUpperCase()
          );

          if (inspected.listingFound) {
            listing = {
              ...inspected,
              packageName: found.packageName
            };
            matchedCountry = country;
            break;
          }
        } catch (error) {
          console.log(
            `Google Play search ${country} failed:`,
            error.message
          );
        }
      }
    }

    if (!listing) {
      result.evidence =
        "No exact matching Google Play listing could be confirmed in checked storefronts.";
      return result;
    }

    result.listingFound = true;
    result.status = listing.status;
    result.title = listing.title;
    result.id = listing.packageName;
    result.url = listing.url;
    result.country = matchedCountry.toUpperCase();
    result.cover = listing.cover || "";
    result.evidence = listing.evidence;

    return result;
  } catch (error) {
    result.status = "ERROR";
    result.error = error.message;
    result.evidence = "Google Play check failed.";
    return result;
  }
}

// --------------------------------------------------
// COMBINED STORE CHECK
// --------------------------------------------------

async function verifyStoreListings(game) {
  console.log(`Checking stores for: ${game.title}`);

  // Check both platforms independently.
  const [ios, android] = await Promise.all([
    checkAppleStore(game),
    checkGooglePlay(game)
  ]);

  return {
    ios,
    android,
    checkedAt: new Date().toISOString()
  };
}

// --------------------------------------------------
// BUILD DISCOVERY JSON
// --------------------------------------------------

function buildDiscoveryJson(game) {
  const title = cleanString(game.title);

  const genres = Array.isArray(game.genres)
    ? game.genres.map(cleanString).filter(Boolean)
    : [];

  const genreText = genres.join(" · ");

  const storeCheck = game.store_verification || {};

  const ios = storeCheck.ios || {};
  const android = storeCheck.android || {};

  // Only use URLs from matching official store listings.
  const iosUrl =
    ios.listingFound && isAppleUrl(ios.url)
      ? normalizeUrl(ios.url)
      : "";

  const androidUrl =
    android.listingFound && isGooglePlayUrl(android.url)
      ? normalizeUrl(android.url)
      : "";

  let tagText = "COMING SOON";

  const iosPreorder = ios.status === "PRE_ORDER";
  const androidPreregister = android.status === "PRE_REGISTER";

  if (iosPreorder && androidPreregister) {
    tagText = "PRE-ORDER · PRE-REGISTER";
  } else if (iosPreorder) {
    tagText = "PRE-ORDER";
  } else if (androidPreregister) {
    tagText = "PRE-REGISTER";
  } else if (
    ios.status === "RELEASED" ||
    android.status === "RELEASED"
  ) {
    tagText = "OUT ON MOBILE";
  } else {
    const status = cleanString(game.status).toLowerCase();

    if (status.includes("early access")) {
      tagText = "EARLY ACCESS";
    } else if (
      status.includes("watchlist") ||
      status.includes("tba") ||
      status.includes("unconfirmed")
    ) {
      tagText = "WATCHLIST";
    }
  }

  const releaseDate = cleanString(game.release_date);

  const dateText =
    !releaseDate || releaseDate.toLowerCase() === "unknown"
      ? ""
      : releaseDate;

  const ratingText = cleanString(
    game.rating_summary || game.rating || ""
  );

  const steamAppId = cleanString(
    game.steamAppId || game.steam_app_id
  );

  const iosAppId = cleanString(
    ios.id || game.iosAppId || game.ios_app_id
  );

  const androidPackage = cleanString(
    android.id ||
    game.androidPackage ||
    game.android_package
  );

  const cover =
    normalizeUrl(game.cover || game.cover_url) ||
    normalizeUrl(ios.cover) ||
    normalizeUrl(android.cover);

  // storeUrl is a single-URL compatibility field.
  // If both stores exist, keep both dedicated fields
  // and leave storeUrl empty.
  let storeUrl = "";

  if (iosUrl && !androidUrl) {
    storeUrl = iosUrl;
  } else if (androidUrl && !iosUrl) {
    storeUrl = androidUrl;
  }

  return {
    title,
    genre: localized(genreText),
    tag: localized(tagText),
    date: localized(dateText),
    cover,
    fallbackCover: FALLBACK_COVER,
    rating: localized(ratingText),
    steamAppId,
    iosAppId,
    androidPackage,
    query: title,
    storeUrl,
    iosStoreUrl: iosUrl,
    googlePlayUrl: androidUrl,
    appStoreUrl: iosUrl,
    isHero: false
  };
}

// --------------------------------------------------
// LOAD EXISTING CATALOG
// --------------------------------------------------

async function loadExistingGames() {
  const raw = await fs.readFile(DISCOVERY_FILE, "utf8");
  const data = JSON.parse(raw);

  const games = Array.isArray(data)
    ? data
    : Array.isArray(data.games)
      ? data.games
      : [];

  return {
    data,
    games,
    titles: new Set(
      games
        .map((game) => normalizeTitle(game?.title))
        .filter(Boolean)
    )
  };
}

// --------------------------------------------------
// COLLECT NEWS
// --------------------------------------------------

async function collectArticles() {
  const allArticles = [];
  const seen = new Set();

  for (const query of SEARCHES) {
    const feedUrl =
      "https://news.google.com/rss/search?q=" +
      encodeURIComponent(query) +
      "&hl=en-US&gl=US&ceid=US:en";

    try {
      const feed = await parser.parseURL(feedUrl);

      for (const item of feed.items || []) {
        const title = cleanString(item.title);
        const link = cleanString(item.link);

        if (!title || !link) continue;

        const key = normalizeTitle(title) + "|" + link;

        if (seen.has(key)) continue;
        seen.add(key);

        allArticles.push({
          title,
          link,
          source: cleanString(
            item.source?.title || item.creator || ""
          ),
          published: cleanString(
            item.isoDate || item.pubDate || ""
          ),
          snippet: cleanString(
            item.contentSnippet ||
            item.content ||
            item.summary ||
            ""
          ).slice(0, 1200)
        });
      }
    } catch (error) {
      console.error(
        `RSS search failed for "${query}":`,
        error.message
      );
    }
  }

  return allArticles;
}

// --------------------------------------------------
// GEMINI RESEARCH
// --------------------------------------------------

function extractJson(text) {
  const cleaned = cleanString(text)
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "");

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");

    if (start < 0 || end <= start) {
      throw new Error("Gemini did not return valid JSON.");
    }

    return JSON.parse(cleaned.slice(start, end + 1));
  }
}

async function researchCandidates(articles, existingTitles) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("Missing GEMINI_API_KEY secret.");
  }

  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY
  });

  const articleInput = articles.slice(0, 100).map((article, index) => ({
    id: index + 1,
    title: article.title,
    source: article.source,
    published: article.published,
    snippet: article.snippet,
    url: article.link
  }));

  const prompt = `
You are researching upcoming and recently released MOBILE VIDEO GAMES.

The catalog covers ALL kinds of mobile games:
- Premium, free-to-play, gacha, subscription, ads and in-app purchases.
- Indie, AAA, casual, strategy, RPG, action, simulation and every other genre.
- iOS and Android.

Do not filter games according to personal taste or monetization model.

IMPORTANT RULES:
1. Only include games with evidence that they are available or planned for iOS or Android.
2. Do not assume a PC or console game will receive a mobile version.
3. Exclude games whose normalized titles match this existing catalog:
${JSON.stringify([...existingTitles])}
4. Do not include a game just because an article mentions mobile gaming generally.
5. Do not invent release dates, store links, app IDs, Android package names, ratings, developers or publishers.
6. Store links in this stage are leads only. They will be checked independently by the script.
7. Do not claim preorder or pre-registration is active unless the supplied evidence explicitly supports it.
8. Clearly distinguish confirmed information from estimates and rumors.
9. If a field is unknown, use an empty string or "Unknown".
10. If a game is already released, identify it as released rather than upcoming.
11. Use supplied article URLs as sources. Do not fabricate source URLs.
12. Do not return existing catalog titles under a different spelling.

Return ONLY valid JSON in this structure:

{
  "candidates": [
    {
      "title": "Game title",
      "developer": "Developer or Unknown",
      "publisher": "Publisher or Unknown",
      "platforms": ["iOS", "Android"],
      "status": "Upcoming / Released / Early Access / Pre-order / Pre-registration / Watchlist",
      "release_date": "Exact date or release window, otherwise Unknown",
      "date_confidence": "Confirmed / Estimated / Rumored / Unknown",
      "genres": ["Genre 1", "Genre 2"],
      "gameplay": "Short factual gameplay description",
      "monetization": "Premium / Free-to-play / Ads / IAP / Subscription / Unknown",
      "offline_online": "Offline / Online / Both / Unknown",
      "multiplayer": "Single-player / Multiplayer / Both / Unknown",
      "languages": ["Known languages, if supported by evidence"],
      "rating_summary": "",
      "cover": "",
      "steamAppId": "",
      "iosAppId": "",
      "androidPackage": "",
      "store_links": {
        "ios": "",
        "android": ""
      },
      "description": "Why this game is worth tracking",
      "verification": "What is confirmed and what remains uncertain",
      "confidence": "High / Medium / Low",
      "sources": [
        {
          "title": "Source title",
          "url": "Exact supplied article URL"
        }
      ]
    }
  ]
}

Only return candidates supported by the supplied articles.
If there are no valid candidates, return {"candidates":[]}.

Articles:
${JSON.stringify(articleInput, null, 2)}
`;

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: prompt
  });

  const responseText =
    typeof response.text === "function"
      ? response.text()
      : response.text;

  const parsed = extractJson(responseText || "{}");

  if (!Array.isArray(parsed.candidates)) {
    throw new Error("Gemini response is missing candidates array.");
  }

  return parsed.candidates;
}

// --------------------------------------------------
// FILTER DUPLICATES AND CHECK STORES
// --------------------------------------------------

async function prepareCandidates(rawCandidates, existingTitles) {
  const seen = new Set(existingTitles);
  const result = [];

  for (const game of rawCandidates) {
    const title = cleanString(game.title);
    const normalized = normalizeTitle(title);

    if (!title || !normalized || seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);

    const normalizedGame = {
      ...game,
      title,
      genres: Array.isArray(game.genres)
        ? game.genres
        : [],
      store_links: {
        ios: normalizeUrl(game.store_links?.ios),
        android: normalizeUrl(game.store_links?.android)
      }
    };

    // Verify both stores independently.
    normalizedGame.store_verification =
      await verifyStoreListings(normalizedGame);

    normalizedGame.suggested_discovery_json =
      buildDiscoveryJson(normalizedGame);

    result.push(normalizedGame);

    console.log(
      `Store results for ${title}:`,
      JSON.stringify(normalizedGame.store_verification)
    );
  }

  return result;
}

// --------------------------------------------------
// EMAIL REPORT
// --------------------------------------------------

function createEmailHtml(report) {
  const candidateSections = report.candidates.map((game, index) => {
    const json = JSON.stringify(
      game.suggested_discovery_json,
      null,
      2
    );

    const sources = (game.sources || [])
      .map((source) => {
        const url = normalizeUrl(source.url);
        if (!url) return "";

        return `<li><a href="${escapeHtml(url)}">${escapeHtml(
          source.title || url
        )}</a></li>`;
      })
      .filter(Boolean)
      .join("");

    const ios = game.store_verification?.ios || {};
    const android = game.store_verification?.android || {};

    const iosLink = ios.listingFound
      ? `<a href="${escapeHtml(ios.url)}">Open App Store listing</a>`
      : "No confirmed App Store listing";

    const androidLink = android.listingFound
      ? `<a href="${escapeHtml(android.url)}">Open Google Play listing</a>`
      : "No confirmed Google Play listing";

    const iosStatus = `
      <p>
        <b>App Store:</b>
        ${escapeHtml(ios.status || "UNKNOWN")}
        (${escapeHtml(ios.country || "No country")})
        <br>${iosLink}
        <br><small>${escapeHtml(ios.evidence || "")}</small>
      </p>
    `;

    const androidStatus = `
      <p>
        <b>Google Play:</b>
        ${escapeHtml(android.status || "UNKNOWN")}
        (${escapeHtml(android.country || "No country")})
        <br>${androidLink}
        <br><small>${escapeHtml(android.evidence || "")}</small>
      </p>
    `;

    return `
      <section style="border:1px solid #ddd;padding:16px;margin:20px 0;border-radius:8px">
        <h2>${index + 1}. ${escapeHtml(game.title)}</h2>

        <p><b>Developer:</b> ${escapeHtml(game.developer || "Unknown")}</p>
        <p><b>Publisher:</b> ${escapeHtml(game.publisher || "Unknown")}</p>
        <p><b>Platforms:</b> ${escapeHtml((game.platforms || []).join(", ") || "Unknown")}</p>
        <p><b>Status from research:</b> ${escapeHtml(game.status || "Unknown")}</p>
        <p><b>Release:</b> ${escapeHtml(game.release_date || "Unknown")}</p>
        <p><b>Release confidence:</b> ${escapeHtml(game.date_confidence || "Unknown")}</p>
        <p><b>Genres:</b> ${escapeHtml((game.genres || []).join(" · "))}</p>
        <p><b>Gameplay:</b> ${escapeHtml(game.gameplay || "Unknown")}</p>
        <p><b>Monetization:</b> ${escapeHtml(game.monetization || "Unknown")}</p>
        <p><b>Offline / Online:</b> ${escapeHtml(game.offline_online || "Unknown")}</p>
        <p><b>Multiplayer:</b> ${escapeHtml(game.multiplayer || "Unknown")}</p>
        <p><b>Languages:</b> ${escapeHtml((game.languages || []).join(", ") || "Unknown")}</p>
        <p><b>Rating:</b> ${escapeHtml(game.rating_summary || "Not verified")}</p>

        <h3>Direct store verification</h3>
        ${iosStatus}
        ${androidStatus}

        <p><b>Why track it:</b> ${escapeHtml(game.description || "")}</p>
        <p><b>Research verification:</b> ${escapeHtml(game.verification || "")}</p>
        <p><b>Confidence:</b> ${escapeHtml(game.confidence || "Unknown")}</p>

        <p><b>Sources:</b></p>
        <ul>${sources || "<li>No source links supplied</li>"}</ul>

        <h3>Suggested discovery.json entry</h3>
        <p>Copy this object into the games array after reviewing it.</p>
        <pre style="white-space:pre-wrap;overflow-wrap:anywhere;background:#f5f5f5;padding:12px;border-radius:6px">${escapeHtml(json)}</pre>
      </section>
    `;
  }).join("");

  const articleList = report.articles.slice(0, 40).map((article) => `
    <li>
      <a href="${escapeHtml(article.link)}">${escapeHtml(article.title)}</a>
      <small> — ${escapeHtml(article.source || "")}</small>
    </li>
  `).join("");

  return `
    <div style="font-family:Arial,sans-serif;line-height:1.6;color:#222;max-width:900px;margin:auto">
      <h1>PriceScope — Daily Mobile Game Discovery</h1>
      <p><b>Date:</b> ${escapeHtml(report.date)}</p>
      <p><b>New candidates:</b> ${report.candidates.length}</p>
      <p><b>Collected articles:</b> ${report.articles.length}</p>

      <p>
        This is a research report, not an automatic publication.
        Review every candidate and its store links before adding it to discovery.json.
      </p>

      ${
        candidateSections ||
        "<p>No new candidates passed the current duplicate and research checks.</p>"
      }

      <hr>
      <h2>Collected news articles</h2>
      <ul>${articleList}</ul>
    </div>
  `;
}

async function sendEmail(report) {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    throw new Error("Missing SMTP_USER or SMTP_PASS secret.");
  }

  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });

  const html = createEmailHtml(report);

  await transporter.sendMail({
    from: `"PriceScope Discovery" <${process.env.SMTP_USER}>`,
    to: REPORT_TO,
    subject:
      `PriceScope Daily Discovery — ${report.date} (${report.candidates.length} candidates)`,
    html,
    attachments: [
      {
        filename: `discovery-report-${report.date}.json`,
        content: JSON.stringify(report, null, 2),
        contentType: "application/json"
      }
    ]
  });

  console.log(`Report email sent to ${REPORT_TO}`);
}

// --------------------------------------------------
// MAIN
// --------------------------------------------------

async function main() {
  console.log("Starting daily mobile game research...");

  await fs.mkdir(REPORT_DIR, { recursive: true });

  const { titles: existingTitles } =
    await loadExistingGames();

  console.log(
    `Existing catalog titles: ${existingTitles.size}`
  );

  const articles = await collectArticles();

  console.log(
    `Collected ${articles.length} unique articles.`
  );

  let candidates = [];
  let researchError = "";

  try {
    const rawCandidates = await researchCandidates(
      articles,
      existingTitles
    );

    candidates = await prepareCandidates(
      rawCandidates,
      existingTitles
    );
  } catch (error) {
    researchError = error.message;

    console.error(
      "Candidate research failed:",
      researchError
    );
  }

  const date = new Date().toISOString().slice(0, 10);

  const report = {
    date,
    generatedAt: new Date().toISOString(),
    model: GEMINI_MODEL,
    existingCatalogCount: existingTitles.size,
    articleCount: articles.length,
    candidateCount: candidates.length,
    storeCheckCountries: COUNTRIES.map((country) =>
      country.toUpperCase()
    ),
    researchError,
    notes: [
      "This report does not modify discovery.json.",
      "Candidates must be reviewed before being added to the catalog.",
      "App Store and Google Play are checked independently.",
      "Store checks inspect public pages and may return UNKNOWN if the page cannot be reliably inspected.",
      "Store availability and preorder status may differ by country.",
      "A confirmed listing does not automatically mean preorder is active.",
      "Unknown or unverified fields are left empty or marked Unknown.",
      "Suggested JSON objects are designed for insertion into the games array.",
      "storeUrl is left empty when both store links are available; use the two dedicated fields."
    ],
    candidates,
    articles
  };

  const jsonPath = path.join(
    REPORT_DIR,
    `${date}.json`
  );

  const htmlPath = path.join(
    REPORT_DIR,
    `${date}.html`
  );

  await fs.writeFile(
    jsonPath,
    JSON.stringify(report, null, 2),
    "utf8"
  );

  await fs.writeFile(
    htmlPath,
    createEmailHtml(report),
    "utf8"
  );

  console.log(`Saved report: ${jsonPath}`);

  await sendEmail(report);

  console.log("Daily research completed.");
}

main().catch((error) => {
  console.error(
    "Fatal discovery research error:",
    error
  );

  process.exitCode = 1;
});
