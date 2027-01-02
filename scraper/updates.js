// Pure data logic (no network, no disk). Works out the 7d / 30d / 365d comparisons from the history we
// have saved, so pets that didn't change never need re-downloading just to keep those current.

const DAY = 864e5;
const PERIODS = { "7d": 7, "30d": 30, "365d": 365 };

// Recomputes every variant's comparisons as of `now`. Returns true if any number changed.
export function refreshComparisons(pet, now) {
  let changed = false;
  for (const v of pet.variants) {
    const before = JSON.stringify(v.comparisons);
    v.comparisons = Object.fromEntries(Object.entries(PERIODS).map(([key, days]) => {
      const past = valueKnownAt(v, now - days * DAY);
      // History doesn't reach back that far: keep the starting value Elvebredd last gave us.
      const value = past === undefined ? v.comparisons?.[key]?.value ?? null : past;
      if (value == null || v.currentValue == null) return [key, { value, change: null, percent: null }];
      const change = v.currentValue - value;
      return [key, { value, change, percent: value ? (change / value) * 100 : null }];
    }));
    if (JSON.stringify(v.comparisons) !== before) changed = true;
  }
  return changed;
}

// A variant's value at `ts`: a number, null if it had no value yet, or undefined if we can't tell.
export function valueKnownAt(variant, ts) {
  const { chart, history } = variant;
  if (chart.length) {
    let value = null;
    for (const p of chart) if (p.ts <= ts) value = p.value;
    return value;
  }
  // Newest first. Stop at a gap: a missing update in between would make the answer a guess.
  for (let i = 0; i < history.length; i++) {
    const h = history[i];
    if (Date.parse(h.effectiveAt) <= ts) return h.newValue;
    if (h.previousValue == null) return null; // its very first value came later than ts
    if (history[i + 1] && history[i + 1].newValue !== h.previousValue) return undefined;
  }
  return undefined;
}

// Elvebredd only lists each variant's last 3 updates, so a re-download keeps the older ones we already have.
export function keepOlderHistory(fresh, saved) {
  for (const v of fresh.variants) {
    const old = saved?.variants.find((o) => o.id === v.id);
    if (!old) continue;
    // Match on batch, not id: Elvebredd renumbers its history ids now and then.
    const batches = new Set(v.history.map((h) => h.batchId));
    v.history = [...v.history, ...old.history.filter((h) => !batches.has(h.batchId))]
      .sort((a, b) => Date.parse(b.effectiveAt) - Date.parse(a.effectiveAt));
  }
  return fresh;
}

// When values last changed on Elvebredd (ISO string), for the site's "updated N hours ago".
export function latestChangeAt(pets) {
  let latest = 0;
  for (const p of pets) for (const v of p.variants) {
    const ts = v.history[0] ? Date.parse(v.history[0].effectiveAt) : 0;
    if (ts > latest) latest = ts;
  }
  return latest ? new Date(latest).toISOString() : null;
}
