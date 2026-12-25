# GitHub Pages & Automated Episode Generator Setup

Your repo now includes **both** the Team 7 VA Scripts website and the cloud-based episode generator workflow:

- **Website:** `index.html`, `styles.css`, `app.js`, `episodes.js`, `images/`
- **Generator script:** `scripts/generate-episode.mjs` (zero npm dependencies, uses Node 20 built-in `fetch`)
- **GitHub Actions workflow:** `.github/workflows/generate-episode.yml` (runs every **Saturday & Sunday at 14:00 UTC** — 9:00 AM EST / 10:00 AM EDT — plus a manual **Run workflow** button)

## One-Time Setup

### 1. Add your Gemini API key as a GitHub Secret
1. In your GitHub repo, open **Settings → Secrets and variables → Actions**.
2. Click **New repository secret**.
3. Name: `GEMINI_API_KEY`
4. Value: your Gemini API key from Google AI Studio.
5. Click **Add secret**.

### 2. Enable GitHub Pages
1. Open **Settings → Pages**.
2. Under **Build and deployment**, select **Deploy from a branch**.
3. Branch: `main`, Folder: `/ (root)` → **Save**.

### 3. Test it once manually
1. Open the **Actions** tab in your GitHub repo.
2. Select **Generate Weekend Team 7 Episode** in the left sidebar.
3. Click **Run workflow** → **Run workflow**.
4. When it finishes (~1 min), your repo will have a new `.md` script, 4 storyboard images, and an updated `episodes.js` — and GitHub Pages will redeploy automatically!

## Optional Customizations
You can override the default models under **Settings → Secrets and variables → Actions → Variables**:
- `GEMINI_TEXT_MODEL` (default: `gemini-2.5-flash`)
- `GEMINI_IMAGE_MODEL` (default: `gemini-2.5-flash-image`; also supports `imagen-3.0-generate-002`)

> **Tip:** Once GitHub Actions is running, leave the local Antigravity automation disabled so you don't generate duplicate weekend episodes.
