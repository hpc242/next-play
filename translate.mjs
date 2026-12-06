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

const PRESERVE_TERMS = [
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

function restorePreservedTerms(source, translated) {
  let result = translated;
  for (const term of PRESERVE_TERMS) {
    if (source.includes(term) && !result.includes(term)) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escaped, "gi");
      result = result.replace(regex, term);
    }
  }
  return result;
}

async function translateFieldObj(obj, label) {
  if (!obj || typeof obj !== "object") return;
  const source = obj.en;
  if (!source) return;

  for (const [code, langName] of Object.entries(TARGET_LANGS)) {
    if (!obj[code]) {
      const prompt = [
        `Translate the following short game UI/store text into natural, concise ${langName}.`,
        `STRICT RULE: Do NOT translate game titles, proper nouns, store/platform names, or genre terms.`,
        `Always keep exact spelling and casing for: ${PRESERVE_TERMS.join(", ")}.`,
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
        out = restorePreservedTerms(source, out);
        obj[code] = out;
        changed = true;
        console.log(`[${label}] -> ${code}: OK`);
      }
      await sleep(4000);
    }
  }
}

if (doc.hero) {
  await translateFieldObj(doc.hero.pill, "hero.pill");
  await translateFieldObj(doc.hero.desc, "hero.desc");
  await translateFieldObj(doc.hero.primaryLabel, "hero.primaryLabel");
}

if (Array.isArray(doc.games)) {
  for (const g of doc.games) {
    const name = g.title || g.query || "game";
    await translateFieldObj(g.genre, `${name}.genre`);
    await translateFieldObj(g.tag, `${name}.tag`);
    await translateFieldObj(g.date, `${name}.date`);
    await translateFieldObj(g.rating, `${name}.rating`);
  }
}

if (changed) {
  doc.updatedAt = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(filePath, JSON.stringify(doc, null, 2) + "\n", "utf8");
  console.log("Đã cập nhật bản dịch cho discovery.json.");
} else {
  console.log("Không có trường nào cần dịch thêm.");
}
