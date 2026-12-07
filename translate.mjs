import fs from "node:fs";

const FILE = "discovery.json";
const API_KEY = process.env.GEMINI_API_KEY;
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

function collectPreserveTerms(d) {
  const terms = new Set(["NextPlay", "Metroidvania", "Android", "iOS", "App Store", "Google Play", "Steam", "IAP"]);
  if (Array.isArray(d.games)) {
    for (const g of d.games) {
      if (g && typeof g.title === "string" && g.title.trim()) {
        terms.add(g.title.trim());
      }
      if (g && typeof g.query === "string" && g.query.trim()) {
        terms.add(g.query.trim());
      }
    }
  }
  return [...terms];
}

async function translateBatch(sourceText, sourceLang, missingLangs, preserveTerms) {
  const targetDesc = missingLangs.map((c) => `"${c}": ${LANG_NAMES[c]}`).join(", ");
  const preserveNote = preserveTerms.length
    ? `Keep these proper nouns, brand names, and game titles untranslated exactly as written: ${preserveTerms.join(", ")}.`
    : "";

  const prompt = [
    `Translate the following short mobile-game storefront text from ${LANG_NAMES[sourceLang] || sourceLang} into: ${targetDesc}.`,
    `Rules:`,
    `- Return ONLY a valid JSON object with keys ${missingLangs.map((c) => `"${c}"`).join(", ")}.`,
    `- Keep UI badges/tags concise and natural for mobile gamers (e.g. UPCOMING -> PRÓXIMO / À VENIR / 近日公開 / 即将推出 / SẮP RA MẮT / СКОРО).`,
    `- Preserve punctuation, symbols (like ✦, ·, ↗), line breaks (\\n), and dates/numbers accurately.`,
    preserveNote,
    ``,
    `Text: ${JSON.stringify(sourceText)}`
  ].filter(Boolean).join("\n");

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(API_KEY)}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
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

async function translateFieldObj(obj, label, preserveTerms) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;

  const srcLang = detectSourceLang(obj);
  if (!srcLang) return;

  const missing = TARGET_LANGS.filter((code) => !isFilled(obj[code]));
  if (missing.length === 0) return;

  console.log(`Translating [${label}] from "${srcLang}" -> [${missing.join(", ")}]`);
  const translated = await translateBatch(obj[srcLang], srcLang, missing, preserveTerms);

  for (const code of missing) {
    if (isFilled(translated[code])) {
      obj[code] = translated[code].trim();
      changed = true;
    }
  }

  await sleep(1000);
}

async function main() {
  const allGameTitles = collectPreserveTerms(doc);

  if (doc.hero) {
    await translateFieldObj(doc.hero.pill, "hero.pill", allGameTitles);
    await translateFieldObj(doc.hero.title, "hero.title", allGameTitles);
    await translateFieldObj(doc.hero.desc, "hero.desc", allGameTitles);
    await translateFieldObj(doc.hero.primaryLabel, "hero.primaryLabel", allGameTitles);
  }

  if (Array.isArray(doc.games)) {
    for (const g of doc.games) {
      if (!g || typeof g !== "object") continue;
      const titleStr = typeof g.title === "string" ? g.title.trim() : "";
      const name = titleStr || g.query || "game";
      const gamePreserve = titleStr ? [titleStr, ...allGameTitles] : allGameTitles;

      await translateFieldObj(g.genre, `${name}.genre`, gamePreserve);
      await translateFieldObj(g.tag, `${name}.tag`, gamePreserve);
      await translateFieldObj(g.releaseDate || g.date, `${name}.date`, gamePreserve);
      await translateFieldObj(g.desc, `${name}.desc`, gamePreserve);
      await translateFieldObj(g.rating, `${name}.rating`, gamePreserve);
    }
  }

  if (changed) {
    fs.writeFileSync(FILE, JSON.stringify(doc, null, 2) + "\n", "utf8");
    console.log("Updated discovery.json");
  } else {
    console.log("No missing translations found.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
