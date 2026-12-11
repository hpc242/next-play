import fs from "node:fs";

const FILE = process.env.DISCOVERY_FILE || "discovery.json";
const API_KEY = process.env.GEMINI_API_KEY;
const MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const TARGET_LANGS = ["en", "es", "fr", "ja", "zh", "vi", "ru"];
const REQUEST_DELAY_MS = Number(process.env.TRANSLATE_DELAY_MS || 4500);
const LANG_NAMES = {
  en: "English",
  es: "Spanish",
  fr: "French",
  ja: "Japanese",
  zh: "Simplified Chinese",
  vi: "Vietnamese",
  ru: "Russian"
};

// 9 tag game: KHÔNG dịch, giữ nguyên tiếng Anh ở mọi ngôn ngữ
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

function saveProgress() {
  fs.writeFileSync(FILE, JSON.stringify(doc, null, 2) + "\n", "utf8");
}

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

function parseRetryDelayMs(errText) {
  const match = errText.match(/retry in\s+([0-9.]+)s/i) || errText.match(/"retryDelay":\s*"(\d+)s"/i);
  if (!match) return 46000;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds * 1000) + 1500 : 46000;
}

// Dịch 1 object nhiều field cùng lúc để tiết kiệm số request/phút
async function translateObjectMap(fieldsMap, preserveTerms, attempt = 1) {
  // fieldsMap dạng: { genre: { srcLang, srcVal, missing: ["es","vi",...] }, date: { ... } }
  const fieldNames = Object.keys(fieldsMap);
  const allMissing = [...new Set(fieldNames.flatMap((k) => fieldsMap[k].missing))];
  if (allMissing.length === 0) return {};

  const targetDesc = allMissing.map((c) => `"${c}": ${LANG_NAMES[c]}`).join(", ");
  const preserveNote = preserveTerms.length
    ? `Never translate these exact game titles, brand names, or genre tags (keep them verbatim in English): ${preserveTerms.join(", ")}.`
    : "";

  const payload = {};
  for (const k of fieldNames) {
    payload[k] = {
      sourceLang: fieldsMap[k].srcLang,
      text: fieldsMap[k].srcVal,
      missingLangs: fieldsMap[k].missing
    };
  }

  const prompt = [
    `Translate the following mobile-game storefront fields into: ${targetDesc}.`,
    `Rules:`,
    `- Return ONLY a valid JSON object keyed by field name (${fieldNames.map((k) => `"${k}"`).join(", ")}), where each value is an object containing only its requested "missingLangs" keys.`,
    `- Use natural gaming terminology (for example, "Deckbuilding" / "Deckbuilder" in Vietnamese is "Xây dựng bộ bài", never literal boat/ship terms).`,
    `- Keep game titles, store names, and the 9 genre tags (Action, RPG, Strategy, Roguelike, Puzzle, Simulation, Adventure, Arcade, Deckbuilding) untouched in English.`,
    `- Preserve numbers, dates, parentheses, and separators (like ·).`,
    preserveNote,
    ``,
    `Input: ${JSON.stringify(payload)}`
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

  if (res.status === 429 && attempt <= 3) {
    const errText = await res.text();
    const waitMs = parseRetryDelayMs(errText);
    console.warn(`Rate limit 429 hit (attempt ${attempt}/3). Waiting ${Math.round(waitMs / 1000)}s before retry...`);
    if (changed) saveProgress();
    await sleep(waitMs);
    return translateObjectMap(fieldsMap, preserveTerms, attempt + 1);
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API ${res.status}: ${errText}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  return JSON.parse(text);
}

// Xử lý các trường có quy tắc đặc biệt trước (9 tag game giữ nguyên tiếng Anh, hoặc trạng thái chuẩn)
function applyPreRules(obj, { lockFixedEnglish = false, statusGlossary = false } = {}) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  const srcLang = detectSourceLang(obj);
  if (!srcLang) return false;

  const srcVal = obj[srcLang].trim();
  const missing = TARGET_LANGS.filter((code) => !isFilled(obj[code]));
  if (missing.length === 0) return true;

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
    return true;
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
      return TARGET_LANGS.every((code) => isFilled(obj[code]));
    }
  }

  return false;
}

async function translateGroup(groupEntries, groupLabel, preserveTerms) {
  // groupEntries: mảng { key, obj, lockFixedEnglish, statusGlossary }
  const pendingMap = {};
  const objByKey = {};

  for (const item of groupEntries) {
    const { key, obj, lockFixedEnglish, statusGlossary } = item;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;

    const handled = applyPreRules(obj, { lockFixedEnglish, statusGlossary });
    if (handled) continue;

    const srcLang = detectSourceLang(obj);
    if (!srcLang) continue;

    const missing = TARGET_LANGS.filter((code) => !isFilled(obj[code]));
    if (missing.length === 0) continue;

    pendingMap[key] = {
      srcLang,
      srcVal: obj[srcLang].trim(),
      missing
    };
    objByKey[key] = obj;
  }

  const keysToTranslate = Object.keys(pendingMap);
  if (keysToTranslate.length === 0) return;

  console.log(`Translating [${groupLabel}] fields: [${keysToTranslate.join(", ")}]`);
  const result = await translateObjectMap(pendingMap, preserveTerms);

  for (const key of keysToTranslate) {
    const targetObj = objByKey[key];
    const missing = pendingMap[key].missing;
    const fieldResult = result?.[key];
    if (!fieldResult || typeof fieldResult !== "object") continue;

    for (const code of missing) {
      if (isFilled(fieldResult[code])) {
        targetObj[code] = fieldResult[code].trim();
        changed = true;
      }
    }
  }

  saveProgress();
  await sleep(REQUEST_DELAY_MS);
}

async function main() {
  const games = getGamesList(doc);
  const preserveTerms = collectPreserveTerms(games);

  if (!Array.isArray(doc) && doc.hero) {
    await translateGroup(
      [
        { key: "pill", obj: doc.hero.pill },
        { key: "title", obj: doc.hero.title },
        { key: "desc", obj: doc.hero.desc },
        { key: "primaryLabel", obj: doc.hero.primaryLabel }
      ],
      "hero",
      preserveTerms
    );
  }

  for (const g of games) {
    if (!g || typeof g !== "object") continue;
    const titleStr = typeof g.title === "string" ? g.title.trim() : "";
    const name = titleStr || g.query || "game";
    const gamePreserve = titleStr ? [titleStr, ...preserveTerms] : preserveTerms;

    await translateGroup(
      [
        { key: "genre", obj: g.genre },
        { key: "tag", obj: g.tag, lockFixedEnglish: true, statusGlossary: true },
        { key: "date", obj: g.date },
        { key: "releaseDate", obj: g.releaseDate },
        { key: "desc", obj: g.desc },
        { key: "rating", obj: g.rating },
        { key: "linkStatus", obj: g.linkStatus }
      ],
      name,
      gamePreserve
    );
  }

  if (changed) {
    saveProgress();
    console.log(`Updated ${FILE}`);
  } else {
    console.log("No missing translations found.");
  }
}

main().catch((err) => {
  if (changed) {
    try {
      saveProgress();
      console.log(`Saved partial progress to ${FILE} before exiting.`);
    } catch {}
  }
  console.error(err);
  process.exit(1);
});
