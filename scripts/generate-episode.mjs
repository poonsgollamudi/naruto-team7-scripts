#!/usr/bin/env node
/**
 * Zero-dependency episode generator for Team 7 VA Scripts.
 *
 * 1. Reads existing episodes from `episodes.js` to avoid repeating premises.
 * 2. Calls the Gemini API to write a 1–2 minute Classic Team 7 comedy script
 *    plus 4 tailored anime storyboard panel prompts.
 * 3. Generates the 4 widescreen (16:9) storyboard images.
 * 4. Saves the dated `.md` script, images, and updates `episodes.js`.
 *
 * Required env:
 *   GEMINI_API_KEY
 * Optional env:
 *   GEMINI_TEXT_MODEL   (default: gemini-2.5-flash)
 *   GEMINI_IMAGE_MODEL  (default: gemini-2.5-flash-image)
 *   EPISODE_DAY_TAG     (default: "Saturday Drop" / "Sunday Drop" / "Special Drop")
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const EPISODES_JS_PATH = path.join(ROOT, "episodes.js");

const API_KEY = process.env.GEMINI_API_KEY;
const TEXT_MODEL = process.env.GEMINI_TEXT_MODEL || "gemini-2.5-flash";
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";
const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

if (!API_KEY) {
  console.error("Missing GEMINI_API_KEY environment variable.");
  process.exit(1);
}

function getTodayDateString() {
  return new Date().toISOString().slice(0, 10);
}

function getDefaultDayTag() {
  if (process.env.EPISODE_DAY_TAG) return process.env.EPISODE_DAY_TAG.trim();
  const day = new Date().getUTCDay();
  if (day === 6) return "Saturday Drop";
  if (day === 0) return "Sunday Drop";
  return "Bonus Drop";
}

function loadExistingEpisodes() {
  if (!fs.existsSync(EPISODES_JS_PATH)) return [];
  const source = fs.readFileSync(EPISODES_JS_PATH, "utf8");
  const sandbox = { window: {} };
  vm.runInNewContext(source, sandbox, { filename: "episodes.js" });
  return Array.isArray(sandbox.window.NARUTO_EPISODES)
    ? sandbox.window.NARUTO_EPISODES
    : [];
}

function sanitizeSlug(raw) {
  return String(raw || "team7-comedy")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "team7-comedy";
}

const REFERENCE_IMAGE_PATHS = [
  path.join(ROOT, "images", "2026-12-25_early-kakashi-impostor", "panel-1-shock.jpg")
];

const CHARACTER_SHEET = `
STRICT CHARACTER DESIGN SHEET (match Classic Naruto Part 1 anime designs AND the attached reference image exactly):
- **Naruto Uzumaki**: 12-year-old boy, spiky bright golden-yellow hair, bright blue eyes, THREE distinct whisker marks on each cheek, blue cloth forehead protector with a metal Konoha leaf swirl plate, orange-and-blue high-collar zip tracksuit with white fluffy collar lining, orange pants, blue shinobi sandals, white pouch on right thigh.
- **Sasuke Uchiha**: 12-year-old boy, spiky jet-black hair framing his face with spiky back and two long cheek-framing bangs, sharp dark onyx eyes, blue forehead protector with metal Konoha leaf plate, dark navy-blue short-sleeve high-collar shirt, white arm warmers, white shorts, dark blue shinobi sandals, bandages on right thigh.
- **Sakura Haruno**: 12-year-old girl, shoulder-length bubblegum-pink hair parted away from her forehead, bright emerald-green eyes, red cloth forehead protector worn on top of her head with metal Konoha leaf plate, sleeveless red qipao-style dress with white trim and white circle crest on front/back, dark navy tight spandex shorts underneath, dark blue shinobi sandals.
- **Kakashi Hatake**: Tall lean adult shinobi, gravity-defying spiky silver-white hair sweeping to the left, dark blue face mask covering nose and mouth, dark blue forehead protector worn tilted low over his LEFT eye (only his relaxed half-lidded right eye visible), dark navy long-sleeve shirt and pants, olive-green Konoha flak jacket with red swirl patch on the left shoulder, fingerless navy gloves, dark blue sandals.
- Art style: Classic early-2000s Naruto (Part 1) TV anime cel-shaded style — crisp black ink outlines, flat-to-soft cel shading, expressive anime comedy reactions, bright sunlit backgrounds. Keep every character's face, hair, outfit, and colors IDENTICAL to the reference image.
`.trim();

function loadReferenceImages(castList = []) {
  const refs = [...REFERENCE_IMAGE_PATHS];
  const hasGuy = castList.some((c) => c.toLowerCase().includes("guy"));
  if (hasGuy) {
    refs.push(
      path.join(ROOT, "images", "2026-12-25_early-kakashi-impostor", "panel-3-guy-arrives.jpg")
    );
  }
  const parts = [];
  for (const imgPath of refs) {
    if (!fs.existsSync(imgPath)) continue;
    const ext = path.extname(imgPath).toLowerCase();
    const mimeType = ext === ".png" ? "image/png" : "image/jpeg";
    parts.push({
      inlineData: {
        mimeType,
        data: fs.readFileSync(imgPath).toString("base64")
      }
    });
  }
  return parts;
}

async function generateScriptPlan(existingEpisodes, dateStr) {
  const recentSummary = existingEpisodes
    .slice(0, 15)
    .map((ep) => `- ${ep.title} (${ep.setting || "Konoha"}; cast: ${(ep.cast || []).join(", ")})`)
    .join("\n") || "(none yet)";

  const systemInstruction = `You are a comedy scriptwriter for Classic Naruto (Part 1) voice-acting sketches.
Write genuinely hilarious, snappy, in-character 1–2 minute scripts (~220–310 spoken words).
Always include all four members of Classic Team 7: Naruto Uzumaki, Sasuke Uchiha, Sakura Haruno, and Kakashi Hatake.
You may optionally include 1–2 canon Naruto-world guests (Might Guy, Rock Lee, Iruka, Shikamaru, Jiraiya, Tsunade, Pakkun, Teuchi of Ichiraku Ramen, Konohamaru, Ino, Choji, etc.).
Stay strictly true to the Naruto world — no modern out-of-world slang.
Format dialogue lines as:
**NAME** *(brief delivery cue)*: spoken line
Format standalone sound/stage cues as:
**[SFX: description]**
End with a punchy comedic button and a "## Performance Notes" section with 2–3 bullet tips.
Place exactly 4 storyboard image placeholders inside the script body on their own lines using the exact tokens:
[[PANEL_1]]
[[PANEL_2]]
[[PANEL_3]]
[[PANEL_4]]`;

  const userPrompt = `Today's date: ${dateStr}.

Existing episodes to AVOID repeating (do NOT reuse their premises, locations, running gags, or exact guest combos):
${recentSummary}

Return a single JSON object matching this exact schema:
{
  "slug": "short-kebab-case-slug",
  "title": "Episode Title",
  "runtime": "1:35 – 1:50",
  "setting": "One concise sentence describing the setting",
  "cast": ["Naruto Uzumaki", "Sasuke Uchiha", "Sakura Haruno", "Kakashi Hatake"],
  "script": "Full script body containing [[PANEL_1]], [[PANEL_2]], [[PANEL_3]], [[PANEL_4]] and ending with ## Performance Notes",
  "panels": [
    {
      "caption": "Panel 1 — Short funny caption",
      "prompt": "Scene description naming Naruto Uzumaki, Sasuke Uchiha, Sakura Haruno, Kakashi Hatake (and any guest) explicitly, focusing on their comedic poses, facial expressions, camera angle, props, and Konoha setting. Explicitly end with: NO text, NO speech bubbles, NO captions."
    },
    { "caption": "Panel 2 — ...", "prompt": "..." },
    { "caption": "Panel 3 — ...", "prompt": "..." },
    { "caption": "Panel 4 — ...", "prompt": "..." }
  ]
}`;

  const url = `${API_BASE}/${TEXT_MODEL}:generateContent?key=${encodeURIComponent(API_KEY)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0.95,
        responseMimeType: "application/json"
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Text generation failed (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error("Gemini text response did not include content.");
  }

  const plan = JSON.parse(rawText);
  if (!plan.title || !plan.script || !Array.isArray(plan.panels) || plan.panels.length !== 4) {
    throw new Error("Generated episode JSON is missing required fields or does not have exactly 4 panels.");
  }
  return plan;
}

function extFromMime(mimeType) {
  if (!mimeType) return "png";
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  if (mimeType.includes("webp")) return "webp";
  return "png";
}

async function generateImage(promptText, referenceParts = []) {
  const fullPrompt = `Generate a widescreen 16:9 anime comedy storyboard panel.

Use the attached reference image(s) strictly for character appearance, facial features, hairstyles, headbands, outfits, colors, and cel-shaded anime art style. DO NOT copy the poses or background of the reference image — draw a completely new scene matching the description below.

${CHARACTER_SHEET}

SCENE TO DRAW:
${promptText}

RULES: NO text, NO speech bubbles, NO captions, NO watermarks, NO subtitles.`;

  // Imagen models use :predict; Gemini image models use :generateContent
  if (IMAGE_MODEL.startsWith("imagen-")) {
    const url = `${API_BASE}/${IMAGE_MODEL}:predict?key=${encodeURIComponent(API_KEY)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instances: [{ prompt: fullPrompt }],
        parameters: { sampleCount: 1, aspectRatio: "16:9" }
      })
    });
    if (!res.ok) {
      throw new Error(`Imagen generation failed (${res.status}): ${await res.text()}`);
    }
    const data = await res.json();
    const pred = data?.predictions?.[0];
    if (!pred?.bytesBase64Encoded) {
      throw new Error("Imagen response did not include image bytes.");
    }
    return {
      buffer: Buffer.from(pred.bytesBase64Encoded, "base64"),
      mimeType: pred.mimeType || "image/png"
    };
  }

  const url = `${API_BASE}/${IMAGE_MODEL}:generateContent?key=${encodeURIComponent(API_KEY)}`;
  const userParts = [...referenceParts, { text: fullPrompt }];
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: userParts }],
      generationConfig: {
        responseModalities: ["IMAGE", "TEXT"],
        imageConfig: { aspectRatio: "16:9" }
      }
    })
  });

  if (!res.ok) {
    throw new Error(`Image generation failed (${res.status}): ${await res.text()}`);
  }

  const data = await res.json();
  const parts = data?.candidates?.[0]?.content?.parts || [];
  const imagePart = parts.find((p) => p.inlineData?.data);
  if (!imagePart) {
    throw new Error("Gemini image response did not contain inline image data.");
  }

  return {
    buffer: Buffer.from(imagePart.inlineData.data, "base64"),
    mimeType: imagePart.inlineData.mimeType || "image/png"
  };
}

function buildMarkdownFile(episode) {
  const castLines = (episode.cast || []).map((c) => `  - **${c}**`).join("\n");
  return `# ${episode.title}

- **Date:** ${episode.date}
- **Estimated Runtime:** ${episode.runtime}
- **Setting:** ${episode.setting}
- **Cast:**
${castLines}

---

${episode.script}
`;
}

function writeEpisodesManifest(episodes) {
  const content = `// Automatically updated by the Team 7 Script Generator.
// Newest episodes go at the top of the array.
window.NARUTO_EPISODES = ${JSON.stringify(episodes, null, 2)};
`;
  // Sanity-check syntax before writing
  vm.runInNewContext(content, { window: {} }, { filename: "episodes.js" });
  fs.writeFileSync(EPISODES_JS_PATH, content, "utf8");
}

async function main() {
  const dateStr = getTodayDateString();
  const dayTag = getDefaultDayTag();
  const existingEpisodes = loadExistingEpisodes();

  console.log(`Generating new episode with ${TEXT_MODEL}...`);
  const plan = await generateScriptPlan(existingEpisodes, dateStr);

  const baseSlug = sanitizeSlug(plan.slug);
  let episodeId = `${dateStr}_${baseSlug}`;
  let suffix = 2;
  const existingIds = new Set(existingEpisodes.map((e) => e.id));
  while (existingIds.has(episodeId)) {
    episodeId = `${dateStr}_${baseSlug}-${suffix++}`;
  }

  const imgDir = path.join(ROOT, "images", episodeId);
  fs.mkdirSync(imgDir, { recursive: true });

  const referenceParts = loadReferenceImages(plan.cast || []);
  console.log(
    `Generating 4 storyboard panels with ${IMAGE_MODEL} (${referenceParts.length} reference image(s))...`
  );
  const generatedImages = await Promise.all(
    plan.panels.map(async (panel, idx) => {
      const { buffer, mimeType } = await generateImage(panel.prompt, referenceParts);
      const ext = extFromMime(mimeType);
      const filename = `panel-${idx + 1}.${ext}`;
      const absPath = path.join(imgDir, filename);
      fs.writeFileSync(absPath, buffer);
      return {
        src: `images/${episodeId}/${filename}`,
        caption: panel.caption || `Panel ${idx + 1}`
      };
    })
  );

  let scriptBody = plan.script;
  generatedImages.forEach((img, idx) => {
    const token = `[[PANEL_${idx + 1}]]`;
    const embed = `![${img.caption}](${img.src})`;
    if (scriptBody.includes(token)) {
      scriptBody = scriptBody.replace(token, embed);
    } else {
      scriptBody = `${embed}\n\n${scriptBody}`;
    }
  });

  const mdFilename = `${episodeId}.md`;
  const newEpisode = {
    id: episodeId,
    date: dateStr,
    dayTag,
    title: plan.title,
    runtime: plan.runtime || "1:30 – 1:50",
    setting: plan.setting || "Konohagakure",
    cast: Array.isArray(plan.cast) ? plan.cast : [
      "Naruto Uzumaki",
      "Sasuke Uchiha",
      "Sakura Haruno",
      "Kakashi Hatake"
    ],
    sourceFile: mdFilename,
    images: generatedImages,
    script: scriptBody.trim()
  };

  fs.writeFileSync(path.join(ROOT, mdFilename), buildMarkdownFile(newEpisode), "utf8");
  writeEpisodesManifest([newEpisode, ...existingEpisodes]);

  console.log(`Published episode "${newEpisode.title}" -> ${mdFilename}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
