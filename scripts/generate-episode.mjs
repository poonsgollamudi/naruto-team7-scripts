#!/usr/bin/env node
/**
 * Zero-dependency, multi-provider episode generator for Team 7 VA Scripts.
 *
 * Mix and match ANY text provider/model for the script and ANY image provider/model
 * for the 4 storyboard panels — just by setting environment variables.
 *
 * TEXT PROVIDERS (TEXT_PROVIDER, default: "gemini"):
 *   - "gemini"            (TEXT_API_KEY or GEMINI_API_KEY; default: gemini-2.5-flash)
 *   - "openai"            (TEXT_API_KEY or OPENAI_API_KEY; default: gpt-4.1)
 *   - "anthropic"         (TEXT_API_KEY or ANTHROPIC_API_KEY; default: claude-sonnet-4-20250514)
 *   - "openai-compatible" (TEXT_API_KEY + TEXT_BASE_URL + TEXT_MODEL; OpenRouter, Groq, Grok, DeepSeek, etc.)
 *
 * IMAGE PROVIDERS (IMAGE_PROVIDER, default: "gemini"):
 *   - "gemini"            (IMAGE_API_KEY or GEMINI_API_KEY; default: gemini-2.5-flash-image; supports reference images & imagen-*)
 *   - "openai"            (IMAGE_API_KEY or OPENAI_API_KEY; default: gpt-image-1; uses /images/edits with reference images)
 *   - "openai-compatible" (IMAGE_API_KEY + IMAGE_BASE_URL + IMAGE_MODEL; calls /images/generations)
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const EPISODES_JS_PATH = path.join(ROOT, "episodes.js");

const TEXT_PROVIDER = (process.env.TEXT_PROVIDER || "gemini").toLowerCase().trim();
const IMAGE_PROVIDER = (process.env.IMAGE_PROVIDER || "gemini").toLowerCase().trim();

const DEFAULT_TEXT_MODELS = {
  gemini: "gemini-2.5-flash",
  openai: "gpt-4.1",
  anthropic: "claude-sonnet-4-20250514",
  "openai-compatible": "gpt-4.1"
};

const DEFAULT_IMAGE_MODELS = {
  gemini: "gemini-2.5-flash-image",
  openai: "gpt-image-1",
  "openai-compatible": "gpt-image-1"
};

const TEXT_MODEL =
  process.env.TEXT_MODEL ||
  (TEXT_PROVIDER === "gemini" ? process.env.GEMINI_TEXT_MODEL : "") ||
  DEFAULT_TEXT_MODELS[TEXT_PROVIDER] ||
  "gemini-2.5-flash";

const IMAGE_MODEL =
  process.env.IMAGE_MODEL ||
  (IMAGE_PROVIDER === "gemini" ? process.env.GEMINI_IMAGE_MODEL : "") ||
  DEFAULT_IMAGE_MODELS[IMAGE_PROVIDER] ||
  "gemini-2.5-flash-image";

const TEXT_BASE_URL = (process.env.TEXT_BASE_URL || "").replace(/\/+$/, "");
const IMAGE_BASE_URL = (process.env.IMAGE_BASE_URL || "").replace(/\/+$/, "");

function resolveApiKey(kind, provider) {
  const direct = kind === "text" ? process.env.TEXT_API_KEY : process.env.IMAGE_API_KEY;
  if (direct) return direct;
  if (provider === "gemini") return process.env.GEMINI_API_KEY || "";
  if (provider === "openai") return process.env.OPENAI_API_KEY || "";
  if (provider === "anthropic") return process.env.ANTHROPIC_API_KEY || "";
  return process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY || "";
}

const TEXT_API_KEY = resolveApiKey("text", TEXT_PROVIDER);
const IMAGE_API_KEY = resolveApiKey("image", IMAGE_PROVIDER);

if (!TEXT_API_KEY) {
  console.error(
    `Missing API key for TEXT_PROVIDER="${TEXT_PROVIDER}". Set TEXT_API_KEY or the provider secret (GEMINI_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY).`
  );
  process.exit(1);
}
if (!IMAGE_API_KEY) {
  console.error(
    `Missing API key for IMAGE_PROVIDER="${IMAGE_PROVIDER}". Set IMAGE_API_KEY or the provider secret (GEMINI_API_KEY / OPENAI_API_KEY).`
  );
  process.exit(1);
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

function loadReferenceFiles(castList = []) {
  const refs = [...REFERENCE_IMAGE_PATHS];
  if (castList.some((c) => c.toLowerCase().includes("guy"))) {
    refs.push(
      path.join(ROOT, "images", "2026-12-25_early-kakashi-impostor", "panel-3-guy-arrives.jpg")
    );
  }
  const files = [];
  for (const imgPath of refs) {
    if (!fs.existsSync(imgPath)) continue;
    const ext = path.extname(imgPath).toLowerCase();
    const mimeType = ext === ".png" ? "image/png" : "image/jpeg";
    const buffer = fs.readFileSync(imgPath);
    files.push({
      filename: path.basename(imgPath),
      mimeType,
      buffer,
      base64: buffer.toString("base64")
    });
  }
  return files;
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
  return (
    String(raw || "team7-comedy")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "team7-comedy"
  );
}

function extFromMime(mimeType) {
  if (!mimeType) return "png";
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  if (mimeType.includes("webp")) return "webp";
  return "png";
}

function parseJsonResponse(rawText) {
  const trimmed = String(rawText || "").trim();
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) return JSON.parse(fenced[1].trim());
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error(`Could not parse JSON from model response:\n${trimmed.slice(0, 500)}`);
  }
}

/* ---------------- TEXT PROVIDERS ---------------- */

async function callTextModel(systemInstruction, userPrompt) {
  if (TEXT_PROVIDER === "gemini") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${TEXT_MODEL}:generateContent?key=${encodeURIComponent(TEXT_API_KEY)}`;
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
    if (!res.ok) throw new Error(`Gemini text failed (${res.status}): ${await res.text()}`);
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  }

  if (TEXT_PROVIDER === "anthropic") {
    const base = TEXT_BASE_URL || "https://api.anthropic.com";
    const res = await fetch(`${base}/v1/messages`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": TEXT_API_KEY,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: TEXT_MODEL,
        max_tokens: 2500,
        temperature: 0.95,
        system: systemInstruction,
        messages: [{ role: "user", content: userPrompt }]
      })
    });
    if (!res.ok) throw new Error(`Anthropic text failed (${res.status}): ${await res.text()}`);
    const data = await res.json();
    return (data?.content || []).map((c) => c.text || "").join("\n");
  }

  // OpenAI or any OpenAI-compatible endpoint
  const base =
    TEXT_PROVIDER === "openai"
      ? TEXT_BASE_URL || "https://api.openai.com/v1"
      : TEXT_BASE_URL;
  if (!base) {
    throw new Error(`TEXT_BASE_URL is required when TEXT_PROVIDER="${TEXT_PROVIDER}".`);
  }
  const payload = {
    model: TEXT_MODEL,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: systemInstruction },
      { role: "user", content: userPrompt }
    ]
  };
  // Some newer OpenAI / reasoning models only accept the default temperature (1),
  // so omit it unless TEXT_TEMPERATURE is explicitly set.
  if (process.env.TEXT_TEMPERATURE !== undefined && process.env.TEXT_TEMPERATURE !== "") {
    payload.temperature = Number(process.env.TEXT_TEMPERATURE);
  }
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${TEXT_API_KEY}`
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`${TEXT_PROVIDER} text failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  return data?.choices?.[0]?.message?.content || "";
}

async function generateScriptPlan(existingEpisodes, dateStr) {
  const recentSummary =
    existingEpisodes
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
[[PANEL_4]]
Return ONLY valid JSON with no extra commentary.`;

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

  const rawText = await callTextModel(systemInstruction, userPrompt);
  const plan = parseJsonResponse(rawText);
  if (!plan.title || !plan.script || !Array.isArray(plan.panels) || plan.panels.length !== 4) {
    throw new Error("Generated episode JSON is missing required fields or does not have exactly 4 panels.");
  }
  return plan;
}

/* ---------------- IMAGE PROVIDERS ---------------- */

async function generateImage(promptText, referenceFiles = []) {
  const fullPrompt = `Generate a widescreen 16:9 anime comedy storyboard panel.

Use the attached reference image(s) strictly for character appearance, facial features, hairstyles, headbands, outfits, colors, and cel-shaded anime art style. DO NOT copy the poses or background of the reference image — draw a completely new scene matching the description below.

${CHARACTER_SHEET}

SCENE TO DRAW:
${promptText}

RULES: NO text, NO speech bubbles, NO captions, NO watermarks, NO subtitles.`;

  if (IMAGE_PROVIDER === "gemini") {
    const apiBase = "https://generativelanguage.googleapis.com/v1beta/models";
    if (IMAGE_MODEL.startsWith("imagen-")) {
      const url = `${apiBase}/${IMAGE_MODEL}:predict?key=${encodeURIComponent(IMAGE_API_KEY)}`;
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instances: [{ prompt: fullPrompt }],
          parameters: { sampleCount: 1, aspectRatio: "16:9" }
        })
      });
      if (!res.ok) throw new Error(`Imagen failed (${res.status}): ${await res.text()}`);
      const data = await res.json();
      const pred = data?.predictions?.[0];
      if (!pred?.bytesBase64Encoded) throw new Error("Imagen response missing bytes.");
      return {
        buffer: Buffer.from(pred.bytesBase64Encoded, "base64"),
        mimeType: pred.mimeType || "image/png"
      };
    }

    const url = `${apiBase}/${IMAGE_MODEL}:generateContent?key=${encodeURIComponent(IMAGE_API_KEY)}`;
    const refParts = referenceFiles.map((f) => ({
      inlineData: { mimeType: f.mimeType, data: f.base64 }
    }));
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [...refParts, { text: fullPrompt }] }],
        generationConfig: {
          responseModalities: ["IMAGE", "TEXT"],
          imageConfig: { aspectRatio: "16:9" }
        }
      })
    });
    if (!res.ok) throw new Error(`Gemini image failed (${res.status}): ${await res.text()}`);
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const imagePart = parts.find((p) => p.inlineData?.data);
    if (!imagePart) throw new Error("Gemini image response did not contain inline image data.");
    return {
      buffer: Buffer.from(imagePart.inlineData.data, "base64"),
      mimeType: imagePart.inlineData.mimeType || "image/png"
    };
  }

  // OpenAI or OpenAI-compatible image endpoint
  const base =
    IMAGE_PROVIDER === "openai"
      ? IMAGE_BASE_URL || "https://api.openai.com/v1"
      : IMAGE_BASE_URL;
  if (!base) {
    throw new Error(`IMAGE_BASE_URL is required when IMAGE_PROVIDER="${IMAGE_PROVIDER}".`);
  }

  // Use /images/edits with reference images for OpenAI gpt-image-* models
  if (IMAGE_PROVIDER === "openai" && IMAGE_MODEL.startsWith("gpt-image-") && referenceFiles.length) {
    const form = new FormData();
    form.append("model", IMAGE_MODEL);
    form.append("prompt", fullPrompt);
    form.append("size", "1536x1024");
    for (const ref of referenceFiles) {
      form.append("image[]", new Blob([ref.buffer], { type: ref.mimeType }), ref.filename);
    }
    const res = await fetch(`${base}/images/edits`, {
      method: "POST",
      headers: { Authorization: `Bearer ${IMAGE_API_KEY}` },
      body: form
    });
    if (!res.ok) throw new Error(`OpenAI image edit failed (${res.status}): ${await res.text()}`);
    const data = await res.json();
    const item = data?.data?.[0];
    if (item?.b64_json) {
      return { buffer: Buffer.from(item.b64_json, "base64"), mimeType: "image/png" };
    }
    if (item?.url) {
      const imgRes = await fetch(item.url);
      return { buffer: Buffer.from(await imgRes.arrayBuffer()), mimeType: imgRes.headers.get("content-type") || "image/png" };
    }
    throw new Error("OpenAI image edit response missing image data.");
  }

  const size = IMAGE_MODEL.startsWith("gpt-image-") ? "1536x1024" : "1792x1024";
  const body = {
    model: IMAGE_MODEL,
    prompt: fullPrompt,
    n: 1,
    size
  };
  if (!IMAGE_MODEL.startsWith("gpt-image-")) {
    body.response_format = "b64_json";
  }

  const res = await fetch(`${base}/images/generations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${IMAGE_API_KEY}`
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`${IMAGE_PROVIDER} image failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  const item = data?.data?.[0];
  if (item?.b64_json) {
    return { buffer: Buffer.from(item.b64_json, "base64"), mimeType: "image/png" };
  }
  if (item?.url) {
    const imgRes = await fetch(item.url);
    return { buffer: Buffer.from(await imgRes.arrayBuffer()), mimeType: imgRes.headers.get("content-type") || "image/png" };
  }
  throw new Error(`${IMAGE_PROVIDER} image response missing image data.`);
}

/* ---------------- OUTPUT WRITERS ---------------- */

function compressToWebpIfAvailable(inputPath, quality = 80, maxWidth = 1280) {
  const dir = path.dirname(inputPath);
  const stem = path.basename(inputPath, path.extname(inputPath));
  const webpPath = path.join(dir, `${stem}.webp`);
  try {
    execFileSync(
      "cwebp",
      ["-quiet", "-q", String(quality), "-resize", String(maxWidth), "0", inputPath, "-o", webpPath],
      { stdio: "ignore" }
    );
    if (fs.existsSync(webpPath) && fs.statSync(webpPath).size > 0) {
      const before = fs.statSync(inputPath).size;
      const after = fs.statSync(webpPath).size;
      if (after < before) {
        fs.unlinkSync(inputPath);
        console.log(
          `Compressed ${path.basename(inputPath)} -> ${path.basename(webpPath)} (${Math.round(before / 1024)}KB -> ${Math.round(after / 1024)}KB)`
        );
        return webpPath;
      }
      fs.unlinkSync(webpPath);
    }
  } catch (_) {
    // cwebp not installed locally — keep original image
  }
  return inputPath;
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
  vm.runInNewContext(content, { window: {} }, { filename: "episodes.js" });
  fs.writeFileSync(EPISODES_JS_PATH, content, "utf8");
}

async function main() {
  const dateStr = getTodayDateString();
  const dayTag = getDefaultDayTag();
  const existingEpisodes = loadExistingEpisodes();

  console.log(`Text:  ${TEXT_PROVIDER} / ${TEXT_MODEL}`);
  console.log(`Image: ${IMAGE_PROVIDER} / ${IMAGE_MODEL}`);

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

  const referenceFiles = loadReferenceFiles(plan.cast || []);
  console.log(`Generating 4 storyboard panels (${referenceFiles.length} reference image(s))...`);
  const generatedImages = await Promise.all(
    plan.panels.map(async (panel, idx) => {
      const { buffer, mimeType } = await generateImage(panel.prompt, referenceFiles);
      const ext = extFromMime(mimeType);
      const rawFilename = `panel-${idx + 1}.${ext}`;
      const rawPath = path.join(imgDir, rawFilename);
      fs.writeFileSync(rawPath, buffer);
      const finalPath = compressToWebpIfAvailable(rawPath);
      const filename = path.basename(finalPath);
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
    cast: Array.isArray(plan.cast)
      ? plan.cast
      : ["Naruto Uzumaki", "Sasuke Uchiha", "Sakura Haruno", "Kakashi Hatake"],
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
