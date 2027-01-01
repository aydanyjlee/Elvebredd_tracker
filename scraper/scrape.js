// Scrapes full value history for every pet on elvebredd.com into ../data/pets/<slug>.json.
// Each pet page ships its own history inside server-rendered Next.js RSC chunks; we glue the
// chunks back together, pick out every "{variant,comparisons,history,chart}" block, and save.
//
// Usage:
//   node scrape.js                       # incremental: skip pets whose latest batch hasn't moved
//   node scrape.js --fresh               # ignore cached batch ids, rescrape everything
//   node scrape.js --only bat-dragon     # one pet (slug from the URL, e.g. /pets/bat-dragon)
//   node scrape.js --limit 20            # scrape only the first 20 pets (dev)
//
// Output layout (relative to repo root):
//   data/index.json                      list of every pet + lastUpdated
//   data/pets/<slug>.json                variants + full chart/history for each

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const PETS_DIR = path.join(DATA_DIR, "pets");
const STATE_FILE = path.join(DATA_DIR, ".scrape-state.json");

const BASE = "https://elvebredd.com";
const SITEMAP = `${BASE}/sitemap.xml`;
const LATEST_API = `${BASE}/api/value-updates/latest?game=am&includeChanges=false`;
const CALCULATOR_URL = `${BASE}/adopt-me-calculator`;

const CONCURRENCY = 4;        // parallel pet fetches; stay polite
const RETRY = 3;              // attempts per URL on network error / 5xx
const RETRY_DELAY_MS = 2000;

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const args = parseArgs(process.argv.slice(2));

async function main() {
  await fs.mkdir(PETS_DIR, { recursive: true });

  // Categories only live on the calculator page (not on per-pet pages), so we grab them once per run.
  const categories = await fetchCategories().catch((e) => {
    console.log(`(category lookup failed: ${e.message}; rows will show "—")`);
    return {};
  });

  if (args.indexOnly) {
    console.log("Index-only: rebuilding data/index.json from existing data/pets/*.json");
    await writeIndex(categories);
    console.log("Done.");
    return;
  }

  const state = args.fresh ? {} : await readJson(STATE_FILE, {});
  const latestBatch = await fetchLatestBatch();
  if (latestBatch) console.log(`Latest Elvebredd batch: #${latestBatch.id} (${latestBatch.changeCount} changes)`);

  let slugs;
  if (args.only) {
    slugs = [args.only];
  } else {
    const sitemap = await fetchText(SITEMAP);
    slugs = [...sitemap.matchAll(/<loc>https:\/\/elvebredd\.com\/pets\/([a-z0-9-]+)<\/loc>/g)]
      .map((m) => m[1]);
    if (args.limit) slugs = slugs.slice(0, args.limit);
  }
  console.log(`Pets to consider: ${slugs.length}`);

  const results = { ok: 0, skipped: 0, failed: [] };
  await inBatches(slugs, CONCURRENCY, async (slug) => {
    // Incremental skip: same latest batch as last time? nothing to do.
    if (latestBatch && state[slug]?.batchId === latestBatch.id && !args.fresh) {
      results.skipped++;
      return;
    }
    try {
      const pet = await scrapePet(slug);
      await writeJson(path.join(PETS_DIR, `${slug}.json`), pet);
      state[slug] = { batchId: latestBatch?.id || null, scrapedAt: new Date().toISOString() };
      results.ok++;
      process.stdout.write(".");
    } catch (err) {
      results.failed.push({ slug, error: err.message });
      process.stdout.write("x");
    }
  });
  process.stdout.write("\n");

  await writeJson(STATE_FILE, state);
  await writeIndex(categories);

  console.log(`Done: ${results.ok} scraped, ${results.skipped} unchanged (skipped), ${results.failed.length} failed`);
  if (results.failed.length) {
    console.log("Failures:");
    for (const f of results.failed.slice(0, 20)) console.log(`  ${f.slug}: ${f.error}`);
    if (results.failed.length > 20) console.log(`  ... and ${results.failed.length - 20} more`);
  }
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

async function fetchLatestBatch() {
  try {
    const { status, body } = await curl(LATEST_API);
    if (status !== 200) return null;
    const data = JSON.parse(body);
    if (!data?.ok || !data?.batch?.id) return null;
    return {
      id: String(data.batch.id),
      effectiveAt: data.batch.effectiveAt,
      changeCount: data.batch.changeCount,
    };
  } catch {
    return null;
  }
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

async function writeIndex(categories) {
  // Build a compact index from the files we actually have on disk, so re-runs of
  // --only or --limit don't wipe out previously scraped entries.
  const files = await fs.readdir(PETS_DIR).catch(() => []);
  const pets = [];
  const now = Date.now();
  const dayAgo = now - 864e5;
  for (const file of files) {
    if (!file.endsWith(".json")) continue;
    try {
      const pet = JSON.parse(await fs.readFile(path.join(PETS_DIR, file), "utf8"));
      const def = pet.variants?.find((v) => v.variantCode === 0) || pet.variants?.[0];
      const byLabel = (label) => pet.variants?.find((v) => v.label === label);
      const flyRide = byLabel("default fly ride"); // only pets have potion variants

      pets.push({
        slug: pet.slug,
        name: pet.name,
        type: pet.itemType ?? null, // pets | eggs | vehicles | pet wear | food | toys | strollers | gifts | stickers | other
        image: pet.image,
        category: categories?.[pet.name] || null,
        ...sheetValues(def, byLabel("neon no potion"), byLabel("mega no potion"), dayAgo),
        change30d: round(def?.comparisons?.["30d"]?.percent, 2),
        change365d: round(def?.comparisons?.["365d"]?.percent, 2),
        change30dAbs: round(def?.comparisons?.["30d"]?.change, 4),   // value change (Movers tab)
        change365dAbs: round(def?.comparisons?.["365d"]?.change, 4),
        lastScrapedAt: pet.scrapedAt,
        // Same fields again with Fly Ride potions, for the Sheet tab's "No potion" switch.
        ...(flyRide && { fr: sheetValues(flyRide, byLabel("neon fly ride"), byLabel("mega fly ride"), dayAgo) }),
      });
    } catch { /* skip broken file */ }
  }
  pets.sort((a, b) => a.name.localeCompare(b.name));
  await writeIndexJson(path.join(DATA_DIR, "index.json"), {
    generatedAt: new Date().toISOString(),
    count: pets.length,
    pets,
  });
}

// The Sheet tab's numbers for one potion state: `base` gives Value and its 1D/7D history,
// neon and mega only their current value.
function sheetValues(base, neon, mega, dayAgo) {
  const value1dAgo = valueAt(base, dayAgo);
  const change1d = (base?.currentValue != null && value1dAgo != null) ? round(base.currentValue - value1dAgo, 4) : null;
  const change1dPct = (change1d != null && value1dAgo) ? (change1d / value1dAgo) * 100 : null;
  const week = base?.comparisons?.["7d"];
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
async function writeIndexJson(file, { generatedAt, count, pets }) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const rows = pets.map((p) => JSON.stringify(p)).join(",\n");
  await fs.writeFile(file, `{"generatedAt":${JSON.stringify(generatedAt)},"count":${count},"pets":[\n${rows}\n]}\n`);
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
