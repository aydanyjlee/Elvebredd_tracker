// Keeps ../data/pets/<slug>.json in step with the values on elvebredd.com.
//
// A normal run makes ONE small request: "what's your latest value update?". If we already have it, the
// run ends there. If it's new, only the pets listed in that update are downloaded (usually 50-70 of ~3,460).
// Everything is re-downloaded only once a week, to catch anything the updates don't mention.
//
// Each pet page ships its own history inside server-rendered Next.js RSC chunks; we glue the
// chunks back together, pick out every "{variant,comparisons,history,chart}" block, and save.
//
// Usage:
//   node scrape.js                       # check for an update, download only what changed
//   node scrape.js --fresh               # download every pet
//   node scrape.js --only bat-dragon     # one pet (slug from the URL, e.g. /pets/bat-dragon)
//   node scrape.js --fresh --limit 20    # only the first 20 pets (dev)
//   node scrape.js --index-only          # rebuild data/index.json from disk, no downloads
//
// Output layout (relative to repo root):
//   data/index.json                      list of every pet + valuesUpdatedAt
//   data/pets/<slug>.json                variants + full chart/history for each

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { keepOlderHistory, latestChangeAt, refreshComparisons } from "./updates.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const PETS_DIR = path.join(DATA_DIR, "pets");
const STATE_FILE = path.join(DATA_DIR, ".scrape-state.json");

const BASE = "https://elvebredd.com";
const SITEMAP = `${BASE}/sitemap.xml`;
const LATEST_API = `${BASE}/api/value-updates/latest?game=am&includeChanges=true`;
const CALCULATOR_URL = `${BASE}/adopt-me-calculator`;

const FULL_REFRESH_DAYS = 7;  // re-download everything this often
const MAX_MISSED = 20;        // more update numbers than this to catch up on: download everything instead

const CONCURRENCY = 4;        // parallel pet fetches; stay polite
const RETRY = 3;              // attempts per URL on network error / 5xx
const RETRY_DELAY_MS = 2000;

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const args = parseArgs(process.argv.slice(2));

async function main() {
  await fs.mkdir(PETS_DIR, { recursive: true });
  const pets = await loadPets(); // slug -> saved pet
  let categories = null;         // null = keep the ones already in index.json

  if (args.only) {
    const failed = await downloadPets([args.only], pets);
    if (failed.length) process.exitCode = 1;
  } else if (!args.indexOnly) {
    const state = await loadState();
    const latest = await fetchLatestUpdate(); // throws if the check fails, so nothing is touched until next time
    const isNew = Number(latest.id) > Number(state.lastBatchId);
    const plan = await planDownloads(state, latest, isNew, pets);

    if (plan.all) categories = await fetchCategories().catch((e) => {
      console.log(`(category lookup failed: ${e.message}; keeping the old ones)`);
      return null;
    });
    const failed = await downloadPets(plan.slugs, pets);
    // Most of them failing means the site is down or blocking us, not a few odd pages: leave the state
    // alone so the next run starts over.
    if (failed.length > 5 && failed.length > plan.slugs.length / 2) {
      throw new Error(`${failed.length} of ${plan.slugs.length} downloads failed; will try again next run`);
    }
    if (!args.limit) {
      await writeJson(STATE_FILE, {
        lastBatchId: isNew ? latest.id : state.lastBatchId ?? latest.id,
        lastFullRefresh: plan.all ? new Date().toISOString() : state.lastFullRefresh,
        retry: failed, // tried again next run, whether or not there's a new update
      });
    }
  }

  // Comparisons slide with time even when values don't (a rise 8 days ago is no longer a 7-day rise).
  const now = Date.now();
  let refreshed = 0;
  for (const pet of pets.values()) {
    if (!refreshComparisons(pet, now)) continue;
    await writeJson(petFile(pet.slug), pet);
    refreshed++;
  }
  if (refreshed) console.log(`Refreshed the 7d/30d/1y changes of ${refreshed} pets (no download needed).`);
  await writeIndex([...pets.values()], categories);
}

// Decides which pets to download: none, the ones in the new update(s), or all of them.
async function planDownloads(state, latest, isNew, pets) {
  const age = Date.now() - Date.parse(state.lastFullRefresh ?? 0);
  const missed = isNew ? Number(latest.id) - Number(state.lastBatchId) - 1 : 0;
  const why = args.fresh ? "--fresh"
    : !state.lastBatchId || !pets.size ? "first run"
    : missed > MAX_MISSED ? `${missed} updates behind`
    : !(age < FULL_REFRESH_DAYS * 864e5) ? "weekly refresh"
    : null;
  if (why) {
    const slugs = await fetchSlugs();
    console.log(`Downloading every pet (${why}): ${slugs.length}`);
    return { all: true, slugs: args.limit ? slugs.slice(0, args.limit) : slugs };
  }

  const slugs = new Set(state.retry);
  if (!isNew) {
    console.log(`No new values (latest update is still #${state.lastBatchId}).`);
    return { all: false, slugs: [...slugs] };
  }

  // Updates published since our last check. Numbers are shared with Elvebredd's other games, so some are blank.
  const changedIds = new Set(latest.changes.map((c) => c.petId));
  for (let id = Number(state.lastBatchId) + 1; id < Number(latest.id); id++) {
    for (const petId of changedPetIds(await fetchText(`${BASE}/value-updates/${id}`))) changedIds.add(petId);
  }
  // Only *which* pets changed is used: the list leaves out most potion variants' new values.
  const slugById = new Map([...pets.values()].map((p) => [p.petId, p.slug]));
  let unknown = 0;
  for (const id of changedIds) slugById.has(id) ? slugs.add(slugById.get(id)) : unknown++;
  if (unknown) { // new pets: find their pages in the sitemap
    for (const slug of await fetchSlugs()) if (!pets.has(slug)) slugs.add(slug);
  }
  console.log(`New values: update #${latest.id}, ${slugs.size} pets to download.`);
  return { all: false, slugs: [...slugs] };
}

// Downloads and saves the given pets, updating `pets`. Returns the slugs that failed.
async function downloadPets(slugs, pets) {
  const failed = [];
  await inBatches(slugs, CONCURRENCY, async (slug) => {
    try {
      const pet = keepOlderHistory(await scrapePet(slug), pets.get(slug));
      await writeJson(petFile(slug), pet);
      pets.set(slug, pet);
      process.stdout.write(".");
    } catch (err) {
      failed.push({ slug, error: err.message });
      process.stdout.write("x");
    }
  });
  if (slugs.length) console.log(`\nDownloaded ${slugs.length - failed.length}, failed ${failed.length}`);
  for (const f of failed.slice(0, 20)) console.log(`  ${f.slug}: ${f.error}`);
  return failed.map((f) => f.slug);
}

// { lastBatchId, lastFullRefresh, retry }
async function loadState() {
  const state = await readJson(STATE_FILE, {});
  if ("lastBatchId" in state) return state;
  // Older versions kept one { batchId, scrapedAt } per pet: carry on from the furthest-behind one.
  const entries = Object.values(state);
  if (!entries.length || entries.some((e) => !e.batchId)) return { lastBatchId: null, lastFullRefresh: null, retry: [] };
  return {
    lastBatchId: String(Math.min(...entries.map((e) => Number(e.batchId)))),
    lastFullRefresh: entries.map((e) => e.scrapedAt).sort()[0],
    retry: [],
  };
}

async function loadPets() {
  const pets = new Map();
  for (const file of await fs.readdir(PETS_DIR)) {
    if (!file.endsWith(".json")) continue;
    const pet = await readJson(path.join(PETS_DIR, file), null);
    if (pet?.variants) pets.set(pet.slug, pet);
  }
  return pets;
}

const petFile = (slug) => path.join(PETS_DIR, `${slug}.json`);

async function fetchSlugs() {
  const sitemap = await fetchText(SITEMAP);
  const slugs = [...sitemap.matchAll(/<loc>https:\/\/elvebredd\.com\/pets\/([a-z0-9-]+)<\/loc>/g)].map((m) => m[1]);
  if (!slugs.length) throw new Error("no pets found in the sitemap");
  return slugs;
}

// Pet ids listed on an update's page; empty if that update belongs to another game.
function changedPetIds(html) {
  return [...joinRscChunks(html).matchAll(/"variantId":"\d+","petId":(\d+)/g)].map((m) => Number(m[1]));
}

// Fetches the calculator page once and extracts {petName: category} from its RSC payload.
// Elvebredd puts category data (`categoryn`) only on the calculator page, not on per-pet pages.
async function fetchCategories() {
  const html = await fetchText(CALCULATOR_URL);
  const payload = joinRscChunks(html);
  const map = {};
  // Walk every object that has "categoryn" and "name"; pets live there as flat {name, type, categoryn, rvalue, ...}.
  let from = 0;
  while (true) {
    const idx = payload.indexOf('"categoryn":"', from);
    if (idx === -1) break;
    const start = findWrappingObjectStart(payload, idx);
    const end = start === -1 ? -1 : matchBraces(payload, start);
    if (start === -1 || end === -1) { from = idx + 1; continue; }
    try {
      const obj = JSON.parse(payload.slice(start, end + 1));
      if (obj?.name && obj?.categoryn) map[obj.name] = obj.categoryn;
    } catch { /* skip */ }
    from = end + 1;
  }
  console.log(`Categories loaded for ${Object.keys(map).length} items.`);
  return map;
}

async function scrapePet(slug) {
  const html = await fetchText(`${BASE}/pets/${slug}`);
  const payload = joinRscChunks(html);
  const variants = extractVariants(payload);
  if (!variants.length) throw new Error("no variant data found in page");

  // The default (variantCode 0) is the canonical entry; pull pet-level fields from it.
  const defaultVariant = variants.find((v) => v.variant.variantCode === 0) || variants[0];
  const base = defaultVariant.variant;

  return {
    slug,
    petId: base.petId,
    name: base.name,
    image: base.image,
    itemType: base.itemType,
    scrapedAt: new Date().toISOString(),
    variants: variants.map((v) => ({
      id: v.variant.id,
      variantCode: v.variant.variantCode,
      mutation: v.variant.mutation,
      label: v.variant.label,
      currentValue: num(v.variant.currentValue),
      comparisons: normalizeComparisons(v.comparisons),
      chart: (v.chart || []).map(([ts, value, batchId]) => ({
        ts, // epoch ms
        value,
        batchId: String(batchId),
      })),
      history: (v.history || []).map((h) => ({
        id: String(h.id),
        batchId: String(h.batchId),
        previousValue: num(h.previousValue),
        newValue: num(h.newValue),
        change: num(h.change),
        effectiveAt: h.effectiveAt,
      })),
    })),
  };
}

// ---- parsing helpers --------------------------------------------------

function joinRscChunks(html) {
  let payload = "";
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) {
    try { payload += JSON.parse('"' + m[1] + '"'); } catch { /* skip bad chunk */ }
  }
  return payload;
}

// Extracts every object that looks like { variant:{...}, comparisons:{...}, history:[...], chart:[...] }.
// Anchors on "variant":{ and walks back to the containing { then forward with a brace matcher.
function extractVariants(payload) {
  const out = [];
  const seenIds = new Set();
  let from = 0;
  while (true) {
    const idx = payload.indexOf('"variant":{', from);
    if (idx === -1) break;
    const start = findWrappingObjectStart(payload, idx);
    const end = start === -1 ? -1 : matchBraces(payload, start);
    if (start === -1 || end === -1) { from = idx + 1; continue; }
    const chunk = payload.slice(start, end + 1);
    try {
      const obj = JSON.parse(chunk);
      if (obj?.variant?.id && !seenIds.has(obj.variant.id)) {
        seenIds.add(obj.variant.id);
        out.push(obj);
      }
    } catch { /* not valid JSON — the "variant" string lived in some other context */ }
    from = end + 1;
  }
  return out;
}

function findWrappingObjectStart(text, pos) {
  let depth = 0;
  for (let i = pos - 1; i >= 0; i--) {
    const c = text[i];
    if (c === "}") depth++;
    else if (c === "{") {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

function matchBraces(text, start) {
  const open = text[start];
  const close = open === "{" ? "}" : "]";
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (esc) { esc = false; continue; }
    if (inStr) {
      if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return i; }
  }
  return -1;
}

function normalizeComparisons(cmp) {
  if (!cmp) return {};
  const out = {};
  for (const [k, v] of Object.entries(cmp)) {
    out[k] = v ? { value: num(v.value), change: num(v.change), percent: v.percent } : null;
  }
  return out;
}

function num(x) {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

// ---- fetch / batching -------------------------------------------------

// Cloudflare fingerprints Node's TLS/HTTP2 stack and returns 403 even with the right headers,
// so every fetch goes through curl, whose fingerprint it accepts. curl ships with Windows 10+
// and every GitHub Actions runner, so there's nothing extra to install.
async function fetchText(url) {
  for (let attempt = 1; attempt <= RETRY; attempt++) {
    try {
      const { status, body } = await curl(url);
      if (status === 429 || (status >= 500 && status < 600)) throw new Error(`HTTP ${status}`);
      if (status !== 200) throw new Error(`HTTP ${status}`);
      return body;
    } catch (err) {
      if (attempt === RETRY) throw err;
      await sleep(RETRY_DELAY_MS * attempt);
    }
  }
  throw new Error("unreachable");
}

// The latest value update: { id, changes: [{ petId, ... }] }.
async function fetchLatestUpdate() {
  const data = JSON.parse(await fetchText(LATEST_API));
  if (!data?.ok || !data.batch?.id || !data.changes?.length) throw new Error("unexpected reply to the update check");
  return { id: String(data.batch.id), changes: data.changes };
}

// Returns { status, body }. Prints "HTTPSTATUS:<code>" on its own line at the end
// so we can read the status reliably even when the body is HTML.
function curl(url) {
  return new Promise((resolve, reject) => {
    const args = [
      "-sS",                // silent but show errors
      "--compressed",       // accept gzip
      "--max-time", "30",
      "-H", `User-Agent: ${UA}`,
      "-H", "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "-H", "Accept-Language: en-US,en;q=0.9",
      "-H", "Sec-Fetch-Dest: document",
      "-H", "Sec-Fetch-Mode: navigate",
      "-H", "Sec-Fetch-Site: none",
      "-H", "Upgrade-Insecure-Requests: 1",
      "-w", "\nHTTPSTATUS:%{http_code}",
      url,
    ];
    const child = spawn("curl", args, { windowsHide: true });
    const chunks = [];
    const errs = [];
    child.stdout.on("data", (b) => chunks.push(b));
    child.stderr.on("data", (b) => errs.push(b));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`curl exit ${code}: ${Buffer.concat(errs).toString()}`));
      const out = Buffer.concat(chunks).toString("utf8");
      const m = out.match(/\nHTTPSTATUS:(\d+)$/);
      if (!m) return reject(new Error("no status line in curl output"));
      resolve({ status: Number(m[1]), body: out.slice(0, m.index) });
    });
  });
}

async function inBatches(items, size, worker) {
  let i = 0;
  const runners = Array.from({ length: size }, async () => {
    while (i < items.length) {
      const my = i++;
      await worker(items[my]);
    }
  });
  await Promise.all(runners);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---- output -----------------------------------------------------------

// Builds the compact list the site loads. Left untouched if nothing in it changed, so runs without news
// don't create a commit. `categories` is { petName: category }, or null to keep the saved ones.
async function writeIndex(allPets, categories) {
  const file = path.join(DATA_DIR, "index.json");
  const old = await readJson(file, { pets: [] });
  if (!categories || !Object.keys(categories).length) categories = Object.fromEntries(old.pets.map((p) => [p.name, p.category]));
  const pets = [];
  const dayAgo = Date.now() - 864e5;
  for (const pet of allPets) {
    const def = pet.variants?.find((v) => v.variantCode === 0) || pet.variants?.[0];
    const byLabel = (label) => pet.variants?.find((v) => v.label === label);
    const flyRide = byLabel("default fly ride"); // only pets have potion variants

    pets.push({
      slug: pet.slug,
      name: pet.name,
      type: pet.itemType ?? null, // pets | eggs | vehicles | pet wear | food | toys | strollers | gifts | stickers | other
      image: pet.image,
      category: categories?.[pet.name] || null,
      ...potionValues(def, byLabel("neon no potion"), byLabel("mega no potion"), dayAgo),
      lastScrapedAt: pet.scrapedAt,
      // Same fields again with Fly Ride potions, for the site's "No potion" switch.
      ...(flyRide && { fr: potionValues(flyRide, byLabel("neon fly ride"), byLabel("mega fly ride"), dayAgo) }),
    });
  }
  pets.sort((a, b) => a.name.localeCompare(b.name));
  const valuesUpdatedAt = latestChangeAt(allPets);
  if (old.valuesUpdatedAt === valuesUpdatedAt && JSON.stringify(old.pets) === JSON.stringify(pets)) return;
  await writeIndexJson(file, { generatedAt: new Date().toISOString(), valuesUpdatedAt, count: pets.length, pets });
}

// The site's numbers for one potion state: `base` gives Value and its changes over time,
// neon and mega only their current value.
function potionValues(base, neon, mega, dayAgo) {
  const value1dAgo = valueAt(base, dayAgo);
  const change1d = (base?.currentValue != null && value1dAgo != null) ? round(base.currentValue - value1dAgo, 4) : null;
  const change1dPct = (change1d != null && value1dAgo) ? (change1d / value1dAgo) * 100 : null;
  const { "7d": week, "30d": month, "365d": year } = base?.comparisons || {};
  return {
    currentValue: base?.currentValue ?? null,
    neonValue: neon?.currentValue ?? null,
    megaValue: mega?.currentValue ?? null,
    value1dAgo,
    change1d,
    change1dPct: round(change1dPct, 2),
    value7dAgo: week?.value ?? null,
    change7dAbs: round(week?.change, 4),
    change7d: round(week?.percent, 2),     // % change (back-compat)
    change30d: round(month?.percent, 2),
    change365d: round(year?.percent, 2),
    change30dAbs: round(month?.change, 4), // value change (Movers tab)
    change365dAbs: round(year?.change, 4),
  };
}

// A variant's value at time `ts` (epoch ms), or its oldest known value if it's newer than that.
function valueAt(variant, ts) {
  const chart = variant?.chart || [];
  if (chart.length) {
    let value = chart[0].value;
    for (const p of chart) if (p.ts <= ts) value = p.value;
    return value;
  }
  // Elvebredd only ships the chart for the default variant. For the others, step back through the
  // recent updates (newest first). It lists just the last 3, which is plenty for 1 day but not for longer.
  const history = variant?.history || [];
  if (!history.length) return null;
  let value = variant.currentValue;
  for (const h of history) if (Date.parse(h.effectiveAt) > ts) value = h.previousValue ?? h.newValue;
  return value;
}

// Round to `dp` decimals; keeps null/undefined as null. Percentages only show 1 decimal in the UI,
// so carrying 15 digits just makes index.json bigger for the site to download.
function round(x, dp) {
  if (x == null || !Number.isFinite(x)) return x ?? null;
  const m = 10 ** dp;
  return Math.round(x * m) / m;
}

// index.json is fetched by every visitor, so write it compactly: one pet per line.
// That's ~30% smaller than pretty-printing and still gives line-by-line git diffs.
async function writeIndexJson(file, { generatedAt, valuesUpdatedAt, count, pets }) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const rows = pets.map((p) => JSON.stringify(p)).join(",\n");
  await fs.writeFile(file, `{"generatedAt":${JSON.stringify(generatedAt)},"valuesUpdatedAt":${JSON.stringify(valuesUpdatedAt)},"count":${count},"pets":[\n${rows}\n]}\n`);
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch { return fallback; }
}

async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2) + "\n");
}

function parseArgs(argv) {
  const out = { fresh: false, only: null, limit: null, indexOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--fresh") out.fresh = true;
    else if (a === "--only") out.only = argv[++i];
    else if (a === "--limit") out.limit = Number(argv[++i]);
    else if (a === "--index-only") out.indexOnly = true;
  }
  return out;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
