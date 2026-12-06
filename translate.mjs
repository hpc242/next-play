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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let changed = false;

async function translateFieldObj(obj, label) {
  if (!obj || typeof obj !== "object") return;
  const source = obj.en;
  if (!source) return;

  for (const [code, langName] of Object.entries(TARGET_LANGS)) {
    if (!obj[code]) {
      const prompt = [
        `Translate the following short game UI/store text into natural, concise ${langName}.`,
        `Keep game titles, proper nouns, dates/numbers, and gaming terms unchanged or natural in gaming context (e.g., Roguelike, Deckbuilder, Action RPG, Steam).`,
        `Return ONLY the translated string with no quotes or extra explanation.`,
        `Source: ${source}`
      ].join("\n");

      const res = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: prompt
      });

      const out = res.text?.trim();
      if (out) {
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
