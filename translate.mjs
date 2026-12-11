import fs from "node:fs";

const FILE = process.env.DISCOVERY_FILE || "discovery.json";
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const TARGET_LANGS = ["en", "es", "fr", "ja", "zh", "vi", "ru"];
const LANG_NAMES = {
  en: "English",
  es: "Spanish",
  fr: "French",
  ja: "Japanese",
  zh: "Simplified Chinese",
  vi: "Vietnamese",
  ru: "Russian"
};

const FIXED_ENGLISH_TAGS = new Set([
  "action",
  "rpg",
  "strategy",
  "roguelike",
  "puzzle",
  "simulation",
  "adventure",
  "arcade",
  "deckbuilding"
]);

const STATUS_GLOSSARY = {
  "COMING SOON": {
    en: "COMING SOON",
    es: "PRÓXIMAMENTE",
    fr: "BIENTÔT DISPONIBLE",
    ja: "近日配信予定",
    zh: "即将推出",
    vi: "Sắp ra mắt",
    ru: "СКОРО"
  },
  "UPCOMING": {
    en: "COMING SOON",
    es: "PRÓXIMAMENTE",
    fr: "BIENTÔT DISPONIBLE",
    ja: "近日配信予定",
    zh: "即将推出",
    vi: "Sắp ra mắt",
    ru: "СКОРО"
  },
  "RELEASED": {
    en: "RELEASED",
    es: "LANZADO",
    fr: "DISPONIBLE",
    ja: "配信中",
    zh: "已上线",
    vi: "Đã ra mắt",
    ru: "ВЫШЕЛ"
  },
  "PRE-ORDER": {
    en: "PRE-ORDER",
    es: "RESERVA",
    fr: "PRÉCOMMANDE",
    ja: "予約注文",
    zh: "预订",
    vi: "Đặt trước",
    ru: "ПРЕДЗАКАЗ"
  },
  "PRE_ORDER": {
    en: "PRE-ORDER",
    es: "RESERVA",
    fr: "PRÉCOMMANDE",
    ja: "予約注文",
    zh: "预订",
    vi: "Đặt trước",
    ru: "ПРЕДЗАКАЗ"
  }
};

if (!API_KEY) {
  console.error("Missing GEMINI_API_KEY");
  process.exit(1);
}

const raw = fs.readFileSync(FILE, "utf8");
const doc = JSON.parse(raw);

let changed = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isFilled(v) {
  return typeof v === "string" && v.trim() !== "";
}

function detectSourceLang(obj) {
  if (isFilled(obj.en)) return "en";
  if (isFilled(obj.vi)) return "vi";
  for (const k of Object.keys(obj)) {
    if (isFilled(obj[k])) return k;
  }
  return null;
}

function getGamesList(data) {
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.games)) return data.games;
  return [];
}

function collectPreserveTerms(games) {
  const terms = new Set([
    "NextPlay",
    "PriceScope",
    "Action",
    "RPG",
    "Strategy",
    "Roguelike",
    "Puzzle",
    "Simulation",
    "Adventure",
    "Arcade",
    "Deckbuilding",
    "Android",
    "iOS",
    "App Store",
    "Google Play",
    "Steam",
    "IAP"
  ]);
  for (const g of games) {
    if (g && typeof g.title === "string" && g.title.trim()) {
      terms.add(g.title.trim());
    }
    if (g && typeof g.query === "string" && g.query.trim()) {
      terms.add(g.query.trim());
    }
  }
  return [...terms];
}

async function translateBatch(sourceText, sourceLang, missingLangs, preserveTerms) {
  const targetDesc = missingLangs.map((c) => `"${c}": ${LANG_NAMES[c]}`).join(", ");
  const preserveNote = preserveTerms.length
    ? `Never translate these exact game titles, brand names, or genre tags (keep them verbatim in English): ${preserveTerms.join(", ")}.`
    : "";

  const prompt = [
    `Translate the following short mobile-game storefront text from ${LANG_NAMES[sourceLang] || sourceLang} into: ${targetDesc}.`,
    `Rules:`,
    `- Return ONLY a valid JSON object with keys ${missingLangs.map((c) => `"${c}"`).join(", ")}.`,
    `- Use natural gaming terminology (for example, "Deckbuilding" / "Deckbuilder" in Vietnamese is "Xây dựng bộ bài", never literal boat/ship terms).`,
    `- Keep game titles, store names, and any of the 9 genre tags (Action, RPG, Strategy, Roguelike, Puzzle, Simulation, Adventure, Arcade, Deckbuilding) untouched in English.`,
    `- Preserve punctuation, symbols (like ✦, ·, ↗), line breaks (\\n), and dates/numbers accurately.`,
    preserveNote,
    ``,
    `Text: ${JSON.stringify(sourceText)}`
  ].filter(Boolean).join("\n");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent?key=${encodeURIComponent(API_KEY)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.15,
        responseMimeType: "application/json"
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API ${res.status}: ${errText}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  return JSON.parse(text);
}

async function translateFieldObj(obj, label, preserveTerms, { lockFixedEnglish = false, statusGlossary = false } = {}) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;

  const srcLang = detectSourceLang(obj);
  if (!srcLang) return;

  const srcVal = obj[srcLang].trim();
  const missing = TARGET_LANGS.filter((code) => !isFilled(obj[code]));
  if (missing.length === 0) return;

  if (lockFixedEnglish && FIXED_ENGLISH_TAGS.has(srcVal.toLowerCase())) {
    const exactTag = [...FIXED_ENGLISH_TAGS].find((t) => t === srcVal.toLowerCase());
    const finalTag = exactTag
      ? (exactTag === "rpg" ? "RPG" : exactTag[0].toUpperCase() + exactTag.slice(1))
      : srcVal;

    if (obj.en !== finalTag) {
      obj.en = finalTag;
      changed = true;
    }
    for (const code of missing) {
      obj[code] = finalTag;
      changed = true;
    }
    return;
  }

  if (statusGlossary) {
    const entry = STATUS_GLOSSARY[srcVal.toUpperCase()];
    if (entry) {
      for (const code of missing) {
        if (entry[code]) {
          obj[code] = entry[code];
          changed = true;
        }
      }
      return;
    }
  }

  console.log(`Translating [${label}] from "${srcLang}" -> [${missing.join(", ")}]`);
  const translated = await translateBatch(srcVal, srcLang, missing, preserveTerms);

  for (const code of missing) {
    if (isFilled(translated[code])) {
      obj[code] = translated[code].trim();
      changed = true;
    }
  }

  await sleep(800);
}

async function main() {
  const games = getGamesList(doc);
  const preserveTerms = collectPreserveTerms(games);

  if (!Array.isArray(doc) && doc.hero) {
    await translateFieldObj(doc.hero.pill, "hero.pill", preserveTerms);
    await translateFieldObj(doc.hero.title, "hero.title", preserveTerms);
    await translateFieldObj(doc.hero.desc, "hero.desc", preserveTerms);
    await translateFieldObj(doc.hero.primaryLabel, "hero.primaryLabel", preserveTerms);
  }

  for (const g of games) {
    if (!g || typeof g !== "object") continue;
    const titleStr = typeof g.title === "string" ? g.title.trim() : "";
    const name = titleStr || g.query || "game";
    const gamePreserve = titleStr ? [titleStr, ...preserveTerms] : preserveTerms;

    await translateFieldObj(g.genre, `${name}.genre`, gamePreserve);
    await translateFieldObj(g.tag, `${name}.tag`, gamePreserve, {
      lockFixedEnglish: true,
      statusGlossary: true
    });
    await translateFieldObj(g.date, `${name}.date`, gamePreserve);
    await translateFieldObj(g.releaseDate, `${name}.releaseDate`, gamePreserve);
    await translateFieldObj(g.desc, `${name}.desc`, gamePreserve);
    await translateFieldObj(g.rating, `${name}.rating`, gamePreserve);
    await translateFieldObj(g.linkStatus, `${name}.linkStatus`, gamePreserve);
  }

  if (changed) {
    fs.writeFileSync(FILE, JSON.stringify(doc, null, 2) + "\n", "utf8");
    console.log(`Updated ${FILE}`);
  } else {
    console.log("No missing translations found.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
