# GitHub Pages & Multi-Provider Episode Generator Setup

Your repo includes **both** the Team 7 VA Scripts website (with the in-browser Voice Acting Booth) and a cloud-based generator that works with **any** major AI provider.

## Quick Setup (Default: Gemini)

1. Go to **Settings → Secrets and variables → Actions → Secrets**.
2. Add `GEMINI_API_KEY` (from [aistudio.google.com/apikey](https://aistudio.google.com/apikey)).
3. Go to **Settings → Pages** → Branch: `main`, Folder: `/ (root)` → **Save**.
4. Test via **Actions → Generate Weekend Team 7 Episode → Run workflow**.

## Mixing & Matching Providers (No Code Changes)

Set **Variables** under **Settings → Secrets and variables → Actions → Variables**, and add the matching **Secret** key(s):

### Script Writer (`TEXT_PROVIDER`)
| `TEXT_PROVIDER` | Example `TEXT_MODEL` | Secret to Add |
| :--- | :--- | :--- |
| `gemini` *(default)* | `gemini-2.5-pro` or `gemini-2.5-flash` | `GEMINI_API_KEY` |
| `openai` | `gpt-4.1` or `gpt-4o` | `OPENAI_API_KEY` |
| `anthropic` | `claude-sonnet-4-20250514` | `ANTHROPIC_API_KEY` |
| `openai-compatible` | any model ID (OpenRouter, Groq, Grok, DeepSeek, etc.) | `TEXT_API_KEY` + `TEXT_BASE_URL` |

### Storyboard Images (`IMAGE_PROVIDER`)
| `IMAGE_PROVIDER` | Example `IMAGE_MODEL` | Secret to Add |
| :--- | :--- | :--- |
| `gemini` *(default)* | `gemini-3-pro-image-preview` or `gemini-2.5-flash-image` | `GEMINI_API_KEY` |
| `openai` | `gpt-image-1` | `OPENAI_API_KEY` |
| `openai-compatible` | any OpenAI-compatible image model | `IMAGE_API_KEY` + `IMAGE_BASE_URL` |

### Recommended Combos
- **All Gemini (best Naruto consistency):** `gemini-2.5-pro` + `gemini-3-pro-image-preview`
- **Claude Comedy + Gemini Art:** `TEXT_PROVIDER=anthropic`, `IMAGE_PROVIDER=gemini`, `IMAGE_MODEL=gemini-3-pro-image-preview`
- **All OpenAI:** `TEXT_PROVIDER=openai`, `TEXT_MODEL=gpt-4.1`, `IMAGE_PROVIDER=openai`, `IMAGE_MODEL=gpt-image-1`

> Both `gemini-*-image` and OpenAI `gpt-image-1` automatically receive your existing on-model `panel-1-shock.jpg` reference image so Naruto, Sasuke, Sakura, and Kakashi stay consistent!
