import fs from "fs";
import { GoogleGenAI } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const filePath = "./discovery.json";
const doc = JSON.parse(fs.readFileSync(filePath, "utf8"));

const TARGET_LANGS = {
  es: "Spanish",
  fr: "French",
  ja: "Japanese",
  zh: "Simplified Chinese",
  vi: "Vietnamese",
  ru: "Russian"
};

const BASE_PRESERVE_TERMS = [
  "Blasphemous 2",
  "Blasphemous",
  "Steam",
  "iOS",
  "Android",
  "Metroidvania",
  "Roguelike",
  "Deckbuilder",
  "Action RPG"
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let changed = false;

function restorePreservedTerms(source, translated, preserveList) {
  let result = translated;
  for (const term of preserveList) {
    if (!term) continue;
    if (source.includes(term) && !result.includes(term)) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escaped, "gi");
      result = result.replace(regex, term);
    }
  }
  return result;
}

async function translateFieldObj(obj, label, extraPreserve = []) {
  if (!obj || typeof obj !== "object") return;
  const source = obj.en;
  if (!source) return;

  const preserveList = [...new Set([...extraPreserve, ...BASE_PRESERVE_TERMS].filter(Boolean))];

  for (const [code, langName] of Object.entries(TARGET_LANGS)) {
    if (!obj[code]) {
      const prompt = [
        `Translate the following short game UI/store text into natural, concise ${langName}.`,
        `STRICT RULE: Do NOT translate game titles, proper nouns, store/platform names, or genre terms.`,
        `Always keep exact spelling and casing for: ${preserveList.join(", ")}.`,
        `Never translate "Blasphemous" literally or "Steam" into "Hơi nước" or any non-English word.`,
        `Keep dates/numbers accurate.`,
        `Return ONLY the translated string with no quotes or extra explanation.`,
        `Source: ${source}`
      ].join("\n");

      const res = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: prompt
      });

      let out = res.text?.trim();
      if (out) {
        out = restorePreservedTerms(source, out, preserveList);
        obj[code] = out;
        changed = true;
        console.log(`[${label}] -> ${code}: OK`);
      }
      await sleep(4000);
    }
  }
}

const allGameTitles = Array.isArray(doc.games)
  ? doc.games.map((g) => (typeof g.title === "string" ? g.title.trim() : "")).filter(Boolean)
  : [];

if (doc.hero) {
  await translateFieldObj(doc.hero.pill, "hero.pill", allGameTitles);
  await translateFieldObj(doc.hero.desc, "hero.desc", allGameTitles);
  await translateFieldObj(doc.hero.primaryLabel, "hero.primaryLabel", allGameTitles);
}

if (Array.isArray(doc.games)) {
  for (const g of doc.games) {
    const titleStr = typeof g.title === "string" ? g.title.trim() : "";
    const name = titleStr || g.query || "game";
    const gamePreserve = titleStr ? [titleStr, ...allGameTitles] : allGameTitles;

    // Không dịch g.title để giữ nguyên tên game
    await translateFieldObj(g.genre, `${name}.genre`, gamePreserve);
    await translateFieldObj(g.tag, `${name}.tag`, gamePreserve);
    await translateFieldObj(g.date, `${name}.date`, gamePreserve);
    await translateFieldObj(g.rating, `${name}.rating`, gamePreserve);
  }
}

if (changed) {
  doc.updatedAt = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(filePath, JSON.stringify(doc, null, 2) + "\n", "utf8");
  console.log("Đã cập nhật bản dịch cho discovery.json.");
} else {
  console.log("Không có trường nào cần dịch thêm.");
}
