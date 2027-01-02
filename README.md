# Elvebredd Scraper + Value Tracker

A "stock-analyzer" style site for Adopt Me pet values. The scraper pulls the full value history for every pet from [elvebredd.com](https://elvebredd.com) into JSON, and a static frontend reads those JSON files. Everything runs on GitHub — Pages for the site, Actions for the scheduled scraper, Git itself for the historical data.

## What's in this repo

```
Elvebredd_Scraper/
├── Code.gs                      Google Apps Script tracker (unchanged)
├── HourlyTrigger.gs             Optional Google timer that starts the hourly check on time
├── scraper/
│   ├── scrape.js                Node.js scraper — downloads the pets that changed, saves JSON
│   ├── updates.js               Works out the 7d / 30d / 1y changes from saved history
│   └── package.json
├── data/                        Scraped output (committed by GitHub Actions)
│   ├── index.json               List of all pets + current values
│   └── pets/<slug>.json         Full chart + history per pet, all variants
├── web/                         Static frontend served by GitHub Pages
│   └── index.html               Pet list with search + sort
├── .github/workflows/
│   └── scrape.yml               Checks for new values every hour and commits any changes
└── .gitignore
```

## How it works

1. **GitHub Actions** fires every hour (cron in `scrape.yml`) and makes one small request: "what's your latest value update?" If there's nothing new, it stops there. If there is, it downloads only the pets in that update. Every pet is re-downloaded once a week as a safety net (`FULL_REFRESH_DAYS` in `scrape.js`).
2. The runner clones the repo, runs `node scrape.js`, and commits any changed JSON files in `data/` back to `main`.
3. **GitHub Pages** redeploys automatically on every push to `main`, so the site always has the latest data.
4. **The frontend** is pure static HTML/JS — it `fetch`es `data/index.json` at load time. No backend, no database.
5. **Git history itself** becomes your audit trail: `git log data/pets/rainbow-dragon.json` shows every batch where that pet changed.

**Why no ScraperAPI?** Elvebredd uses Cloudflare, which blocks both by IP (Google Apps Script's) and by TLS fingerprint (Node.js's). The scraper sidesteps this by shelling out to `curl` — curl's TLS handshake looks like a browser's to Cloudflare, and it's pre-installed on Windows 10+ and every GitHub Actions runner, so there's nothing extra to install. ScraperAPI is only needed from Google Apps Script, whose server IPs are blanket-blocked regardless of fingerprint.

## Prerequisites

- **Node.js 20 or newer** → <https://nodejs.org>
- **Git for Windows** → <https://git-scm.com/download/win>
- **A GitHub account** → <https://github.com/signup>
- **curl** → already installed on Windows 10+ and macOS; the scraper calls it internally to bypass Cloudflare

Verify after install:

```powershell
node --version
```

```powershell
git --version
```

Both should print a version number.

## Step 1 — Test the scraper locally

Before pushing anywhere, make sure it runs on your machine.

```powershell
cd "C:\Aydan_important\Robotics_Programming\Personal Projects\Elvebredd_Scraper\scraper"
```

```powershell
node scrape.js --only rainbow-dragon
```

Expected output:

```
.
Downloaded 1, failed 0
```

A new file should exist at `data/pets/rainbow-dragon.json` with the full chart.

Now scrape a small sample to confirm concurrency works:

```powershell
node scrape.js --fresh --limit 20
```

If anything fails with HTTP 403, your IP is Cloudflare-flagged for some reason — test with a different network. If it's HTTP 429, lower `CONCURRENCY` at the top of `scrape.js`.

## Step 2 — Preview the frontend locally

From the repo root:

```powershell
cd "C:\Aydan_important\Robotics_Programming\Personal Projects\Elvebredd_Scraper"
```

```powershell
python -m http.server 8000
```

Open <http://localhost:8000/web/> in your browser. You should see the pets you scraped in step 1. (If you only have one pet in `data/`, run `node scraper/scrape.js --fresh --limit 50` first.)

## Step 3 — Create a GitHub repo

Sign in to GitHub and create a new **public** repository (public = unlimited free Actions minutes, and GitHub Pages works without a paid plan).

- Name it something like `elvebredd-tracker`
- **Do not** initialise with README/`.gitignore`/license — we already have them
- Click **Create repository**

Copy the HTTPS URL it gives you, e.g. `https://github.com/YOUR_USERNAME/elvebredd-tracker.git`.

## Step 4 — Push the code

Still in the repo root:

```powershell
git init -b main
```

```powershell
git add .
```

```powershell
git commit -m "Initial commit: scraper, workflow, demo frontend"
```

```powershell
git remote add origin https://github.com/YOUR_USERNAME/elvebredd-tracker.git
```

```powershell
git push -u origin main
```

Git will open a browser window the first time to sign you in to GitHub. After that, refresh your repo page on GitHub and you should see all the files.

## Step 5 — Allow Actions to commit back

The scheduled scraper needs to push `data/` changes back to the repo. This is a one-time setting.

1. Go to your repo on GitHub → **Settings** → **Actions** → **General**
2. Scroll to **Workflow permissions**
3. Select **Read and write permissions**
4. Click **Save**

Without this, the workflow runs but `git push` returns HTTP 403.

## Step 6 — Run the scraper on GitHub

1. Go to your repo → **Actions** tab
2. If prompted, click **I understand my workflows, go ahead and enable them**
3. Click **Scrape Elvebredd** in the left sidebar
4. Click **Run workflow** → **Run workflow** (the green button)

Watch the run. On the first full scrape (~3,444 pets, 4-way concurrency, ~0.3s each) expect **5–10 minutes**. When it finishes, your repo will have a new commit from `elvebredd-bot` containing all the pet JSON files.

After this first run, the cron schedule (`7 * * * *` — every hour, 7 minutes past) takes over automatically. Later runs make a single request unless there are new values.

**GitHub often starts scheduled runs hours late.** For checks that really happen every hour, set up `HourlyTrigger.gs`; the steps are at the top of that file.

## Step 7 — Turn on GitHub Pages

1. Go to your repo → **Settings** → **Pages**
2. Under **Build and deployment** → **Source**, pick **Deploy from a branch**
3. **Branch**: `main` · **Folder**: `/ (root)` · click **Save**
4. Wait ~1 minute. The page refreshes and shows: `Your site is live at https://YOUR_USERNAME.github.io/elvebredd-tracker/`

Your site will be at `https://YOUR_USERNAME.github.io/elvebredd-tracker/web/` (since the frontend lives in the `web/` folder). To drop the `/web/` from the URL, either:
- Move `web/index.html` to the repo root, or
- Change **Folder** in Pages settings to `/web` (then the URL becomes just `/elvebredd-tracker/`), or
- Add a redirect `index.html` at the root.

## Step 8 — Verify end to end

1. Visit your Pages URL
2. You should see a searchable list of pets with current values and 7d / 30d / 1y % changes
3. Open one pet's JSON directly: `https://YOUR_USERNAME.github.io/elvebredd-tracker/data/pets/rainbow-dragon.json`
4. You should see the full `chart` array (one point per value update, back to the item's creation)

## Working on the site

Whenever you edit anything in `web/`:

```powershell
git add web
```

```powershell
git commit -m "ui: whatever you changed"
```

```powershell
git push
```

Pages redeploys within ~30 seconds.

For scraper changes, bump `CONCURRENCY` or add new fields, then push `scraper/` the same way. The next scheduled run uses the new code.

## Useful one-off commands

Force a full rescrape of every pet (ignores the cache):

```powershell
node scraper\scrape.js --fresh
```

Scrape just one pet by slug (the thing after `/pets/` in the URL):

```powershell
node scraper\scrape.js --only shadow-dragon
```

Run the workflow manually without waiting for cron: **Actions** tab → **Scrape Elvebredd** → **Run workflow**. Tick the `fresh` input if you want a full rescrape.

## Common problems

| Symptom | Fix |
|---|---|
| `HTTP 403` from the scraper locally | Your IP may be Cloudflare-flagged. Try a different network, or VPN off. (The scraper already uses `curl` to work around Cloudflare's TLS fingerprinting of Node's fetch.) |
| `curl exit 127` or `curl: command not found` | curl isn't on your PATH. On Windows 10+ it's built in; otherwise install it from <https://curl.se/windows/>. |
| `HTTP 429` (rate limited) | Lower `CONCURRENCY` in `scrape.js` from 4 to 2. |
| Workflow runs but pushes nothing | Step 5 wasn't done. Set **Read and write permissions** in Actions settings. |
| Pages shows 404 | Wait 2 minutes after first enabling; or check the URL has `/web/` in it. |
| `index.json` not found | No pets scraped yet. Run the workflow manually (Step 6). |
| Chart is empty for a variant | Elvebredd only ships the chart for the default variant in SSR; for others you'd fetch `/pets/<slug>?variant=<id>` separately (extension for later). |

## Next things to build

The data you now have is everything a stock-trading dashboard needs. Easy wins:

- **Pet detail page** (`web/pet.html?slug=…`) with a line chart using [Chart.js](https://www.chartjs.org/) — read `data/pets/<slug>.json` and plot the `chart` array.
- **Movers leaderboard** — biggest 24h / 7d / 30d gainers and losers, computed from `comparisons` in `index.json`.
- **Watchlist** — store pet slugs in `localStorage`, show their current price + sparkline.
- **Volatility score** — standard deviation of pct changes in each pet's `chart` over the last 30/90 days.
- **Correlation matrix** — which pets move together. Compute once per day in the Actions job, save to `data/analytics.json`.
- **Alerts** — the Action can diff the new `index.json` against the committed one and, on big moves, send a Discord/webhook ping.

## When to leave GitHub

GitHub Pages + Actions handles everything above. Move to **Vercel** or **Cloudflare Pages** only when you need:

- **User accounts / saved watchlists per user** → serverless functions + a database (Vercel + Supabase is a common pair)
- **Real-time updates** → websockets
- **Server-side rendering for SEO** on a per-pet basis

Both Vercel and Cloudflare deploy directly from this same repo, so migration is just adding a config file.
