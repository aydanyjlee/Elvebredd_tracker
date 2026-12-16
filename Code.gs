/**
 * Adopt Me value tracker -> Google Sheets
 *
 * elvebredd.com — checkElvebreddUpdate runs every few hours and calls scrapeElvebreddPetsOnly
 * only when Elvebredd publishes a new value update. ONE download fills all of these:
 *   "Elve Pets"      + "Elve History"
 *   "Elve Eggs"      + "Elve Eggs History"       (and the same for Vehicles, Pet Wear,
 *   Food, Others, Gifts, Strollers, Toys)
 * amvgg.com (scrapeAmvggPets):
 *   "AMVGG Pets"     + "AMVGG History"
 *
 * Each run stores today's values in the history tab (last 7 days kept) and
 * rewrites the main tab with 1-day and 7-day trends.
 * Every refresh puts each tab's 1-day movers on top (rises, then drops, then stable).
 * The sort buttons / "🐾 Pet Values" menu re-sort whichever value tab you're on.
 */

// ===== CONFIG =====
var HISTORY_DAYS = 7; // how many previous days of values to keep
var SCRAPER_API_KEY = "2164dbc5db3135baec2e9106d2690f15";

var ELVEBREDD_URL = "https://elvebredd.com/adopt-me-calculator";
var AMV_URL = "https://amvgg.com/calculator";

// amvgg.com shows values in different units (the ⚙️ "Value Mode" setting on the site):
//   "ridepot"  = how many Ride-A-Pet Potions the pet is worth (default on your screen)
//   "frost"    = how many Frost Dragons the pet is worth
//   "baseless" = the site's raw number
var AMV_VALUE_MODE = "ridepot";

// Demand shown as fire emojis on the AMVGG tab
var DEMAND_FIRE = { Low: "🔥", Medium: "🔥🔥", High: "🔥🔥🔥" };

// decimals: how many decimal places to round values to (0 = whole numbers, null = don't round)
// extraHeaders: the columns between "Value" and the trend columns
var SOURCES = {
  ELVEBREDD: {
    sheetName: "Elve Pets",
    historyName: "Elve History",
    oldNames: ["Pets", "Pets History"], // renamed automatically if found
    extraHeaders: ["Neon Value", "Mega Value", "Category"],
    decimals: 2,
    seedFromSheet: true // first run reuses the values the old script left on the tab
  },
  AMV: {
    sheetName: "AMVGG Pets",
    historyName: "AMVGG History",
    oldNames: ["AMV Pets", "AMV History"],
    extraHeaders: ["Neon Value", "Mega Value", "Demand"],
    decimals: 2
  }
};

// Elvebredd item categories: the site's "type" -> tab name.
// Each gets "<tab>" for values and "<tab> History" for history.
var ELVE_CATEGORIES = [
  { type: "eggs",      sheetName: "Elve Eggs" },
  { type: "vehicles",  sheetName: "Elve Vehicles" },
  { type: "pet wear",  sheetName: "Elve Pet Wear" },
  { type: "food",      sheetName: "Elve Food" },
  { type: "other",     sheetName: "Elve Others" },
  { type: "gifts",     sheetName: "Elve Gifts" },
  { type: "strollers", sheetName: "Elve Strollers" },
  { type: "toys",      sheetName: "Elve Toys" }
];
ELVE_CATEGORIES.forEach(function (cat) {
  cat.historyName = cat.sheetName + " History";
  cat.extraHeaders = ["Rarity"];
  cat.decimals = 2;
});

// Every value tab, for the sort buttons and tab renaming
var ALL_SOURCES = [SOURCES.ELVEBREDD, SOURCES.AMV].concat(ELVE_CATEGORIES);

// Every daily refresh sorts every tab with DEFAULT_SORT ("MOVERS_1D" = anything that went up or
// down in the last day goes to the top: biggest rises first, then biggest drops, then stable, then new).
// Set ALWAYS_USE_DEFAULT_SORT to false to let each tab keep the last sort button you pressed instead.
var DEFAULT_SORT = "MOVERS_1D";
var ALWAYS_USE_DEFAULT_SORT = true;

var SORT_OPTIONS = {
  MOVERS_1D: { label: "1-day movers on top", column: "CHANGE_1D", movers: true },
  RISE_1D: { label: "Risers on top (1 day)", column: "CHANGE_1D", ascending: false },
  DROP_1D: { label: "Drops on top (1 day)", column: "CHANGE_1D", ascending: true },
  RISE_7D: { label: "Risers on top (7 days)", column: "CHANGE_7D", ascending: false },
  DROP_7D: { label: "Drops on top (7 days)", column: "CHANGE_7D", ascending: true },
  VALUE:   { label: "Highest value first", column: "VALUE", ascending: false },
  NAME:    { label: "Name A → Z", column: "NAME", ascending: true }
};


// =====================================================================
// MAIN — one function per site (point a daily trigger at each)
// =====================================================================

// Downloads elvebredd once and updates the pets tab plus every category tab.
// Runs whenever you call it (menu refresh); the update checker below decides when to call it automatically.
// The result is shown in cell M2 of the Elve Pets tab (green = worked, red = failed).
function scrapeElvebreddPetsOnly() {
  var src = SOURCES.ELVEBREDD;
  try {
    var htmlCode = fetchElvebreddHtml_();
    if (!htmlCode) {
      return writeScrapeStatus_(src, false, "Couldn't download elvebredd.com (direct download and all ScraperAPI attempts failed). Check your ScraperAPI credits.");
    }

    var byType = extractElvebreddItems_(htmlCode);
    if (!(byType.pets || []).length) {
      return writeScrapeStatus_(src, false, "Downloaded the page but found no pet values. The site's layout may have changed.");
    }
    var count = updateValueSheet_(src, byType.pets);

    var problems = [];
    ELVE_CATEGORIES.forEach(function (cat) {
      try {
        var n = updateValueSheet_(cat, byType[cat.type] || []);
        if (!n) problems.push(cat.sheetName + " (no data found)");
        count += n;
      } catch (err) {
        Logger.log("Failed to update '" + cat.sheetName + "': " + err);
        problems.push(cat.sheetName + " (" + err.message + ")");
      }
    });

    PropertiesService.getDocumentProperties().setProperty("ELVE_LAST_SCRAPE", String(Date.now()));
    if (problems.length) {
      writeScrapeStatus_(src, false, "Pets updated, but these tabs failed: " + problems.join(", "));
    } else {
      writeScrapeStatus_(src, true, "Updated " + count + " items across all Elve tabs.");
    }
    return count;
  } catch (err) {
    writeScrapeStatus_(src, false, "Script error: " + err.message);
    throw err; // so the run also shows as failed in Executions
  }
}

// Shows the last scrape's result in M1:M2 of a tab: green if it worked, red if it failed.
// Always returns 0 for failures so callers can "return writeScrapeStatus_(...)".
var STATUS_COLUMN = 13; // column M, just right of "Last Updated", so sorting never moves it

function writeScrapeStatus_(src, ok, message) {
  Logger.log((ok ? "SCRAPE OK: " : "SCRAPE FAILED: ") + message);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(src.sheetName) || ss.insertSheet(src.sheetName);
    var time = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd HH:mm");
    var usage = getScraperApiUsage_();
    var credits = usage ? " · ScraperAPI credits used: " + usage : "";
    var text = ok
      ? "✅ Scrape OK · " + time + " · " + message + credits
      : "❌ Scrape FAILED · " + time + " · " + message + credits + " (see Extensions > Apps Script > Executions)";

    sheet.getRange(1, STATUS_COLUMN).setValue("Scrape Status").setFontWeight("bold");
    sheet.getRange(2, STATUS_COLUMN)
      .setValue(text)
      .setFontWeight("bold")
      .setFontColor(ok ? "#274e13" : "#990000")
      .setBackground(ok ? "#b7e1cd" : "#f4c7c3");
    sheet.setColumnWidth(STATUS_COLUMN, 420);
  } catch (err) {
    Logger.log("Couldn't write the scrape status: " + err);
  }
  return 0;
}

// ---------------------------------------------------------------------
// UPDATE CHECKER
// Elvebredd's "11h Value Updates" badge comes from a tiny API that returns the latest
// value-update batch. Every CHECK_EVERY_HOURS this asks that API for the batch number and
// only runs the full scrape when the number is new, so each value update is scraped once.
// Cloudflare blocks Google's servers, so the check goes through ScraperAPI's cheapest
// (standard, 1 credit) proxy. ScraperAPI doesn't charge for failed requests.
// ---------------------------------------------------------------------
var ELVE_UPDATE_API = "https://elvebredd.com/api/value-updates/latest?game=am&includeChanges=false";
var CHECK_EVERY_HOURS = 2;      // 1, 2, 4, 6, 8 or 12. Each check costs 1 credit: every 2h ≈ 360 credits/month
var CHECK_VIA_SCRAPERAPI = true; // false = only try the free direct check (blocked from Google right now)
var BACKUP_SCRAPE_HOURS = 24;   // if the check fails, still scrape once this many hours have passed

function checkElvebreddUpdate() {
  var props = PropertiesService.getDocumentProperties();
  var lastBatch = props.getProperty("ELVE_LAST_BATCH");
  var lastScrape = Number(props.getProperty("ELVE_LAST_SCRAPE") || 0);
  var hoursSinceScrape = (Date.now() - lastScrape) / 36e5;

  var batch = fetchLatestElveBatch_();
  if (!batch) {
    if (hoursSinceScrape >= BACKUP_SCRAPE_HOURS) {
      Logger.log("Couldn't check for updates and the last scrape was " +
                 (lastScrape ? Math.floor(hoursSinceScrape) + "h ago" : "never recorded") +
                 ", so scraping anyway as a backup.");
      scrapeElvebreddPetsOnly();
    }
    return;
  }

  var hoursAgo = (Date.now() - Date.parse(batch.effectiveAt)) / 36e5;
  Logger.log("Latest Elvebredd value update: #" + batch.id + " (" + Math.floor(hoursAgo) + "h ago, " +
             batch.changeCount + " changes). Last scraped: #" + (lastBatch || "none") + ".");

  if (batch.id === lastBatch) {
    Logger.log("No new value update, skipping the scrape.");
    return;
  }

  Logger.log("New value update found, scraping now...");
  if (scrapeElvebreddPetsOnly() > 0) {
    props.setProperty("ELVE_LAST_BATCH", batch.id);
  }
}

// Returns { id, effectiveAt, changeCount } or null if the API couldn't be read.
// Tries for free first, then ScraperAPI's standard (1 credit) proxy only — never premium.
function fetchLatestElveBatch_() {
  try {
    var response = UrlFetchApp.fetch(ELVE_UPDATE_API, {'muteHttpExceptions': true, 'method': 'get'});
    var batch = response.getResponseCode() === 200 ? parseBatch_(response.getContentText()) : null;
    if (batch) {
      Logger.log("Update check worked directly (free).");
      return batch;
    }
    Logger.log("Free update check blocked (HTTP " + response.getResponseCode() + ").");
  } catch (err) {
    Logger.log("Free update check failed: " + err);
  }

  if (!CHECK_VIA_SCRAPERAPI) return null;
  var text = fetchViaScraperApi_(ELVE_UPDATE_API, function (t) { return !!parseBatch_(t); }, [SCRAPER_TIERS[0]]);
  return text ? parseBatch_(text) : null;
}

function parseBatch_(text) {
  try {
    var data = JSON.parse(text);
    if (!data.ok || !data.batch || !data.batch.id) return null;
    return { id: String(data.batch.id), effectiveAt: data.batch.effectiveAt, changeCount: data.batch.changeCount };
  } catch (err) {
    return null;
  }
}

// Run this ONCE from the editor (and again if you change CHECK_EVERY_HOURS):
// checks for Elvebredd updates every CHECK_EVERY_HOURS hours and removes the old
// once-a-day Elvebredd trigger (the checker replaces it).
function setupHourlyUpdateChecker() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === "scrapeElvebreddPetsOnly" || fn === "checkElvebreddUpdate") {
      ScriptApp.deleteTrigger(t);
      Logger.log("Removed old trigger: " + fn);
    }
  });
  ScriptApp.newTrigger("checkElvebreddUpdate").timeBased().everyHours(CHECK_EVERY_HOURS).create();
  Logger.log("Trigger created: checkElvebreddUpdate will run every " + CHECK_EVERY_HOURS + " hour(s).");
}

// The result is shown in cell M2 of the AMVGG Pets tab
function scrapeAmvggPets() {
  var src = SOURCES.AMV;
  try {
    var htmlCode = fetchAmvHtml_();
    if (!htmlCode) {
      return writeScrapeStatus_(src, false, "Couldn't download amvgg.com (direct download and all ScraperAPI attempts failed).");
    }
    var pets = extractAmvPets_(htmlCode);
    if (!pets.length) {
      return writeScrapeStatus_(src, false, "Downloaded the page but found no pet values. The site's layout may have changed.");
    }
    var count = updateValueSheet_(src, pets);
    writeScrapeStatus_(src, true, "Updated " + count + " pets.");
    return count;
  } catch (err) {
    writeScrapeStatus_(src, false, "Script error: " + err.message);
    throw err;
  }
}

// Run this ONCE from the editor to make scrapeAmvggPets run every day
function setupDailyAmvTrigger() {
  var exists = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === "scrapeAmvggPets";
  });
  if (exists) {
    Logger.log("A daily trigger for scrapeAmvggPets already exists.");
    return;
  }
  ScriptApp.newTrigger("scrapeAmvggPets").timeBased().everyDays(1).atHour(9).create();
  Logger.log("Daily trigger created: scrapeAmvggPets will run every day around 9am.");
}

// Renames tabs from older versions of this script (e.g. "Pets" -> "Elve Pets"),
// carrying over the saved sort so nothing is lost
function migrateTabNames_(ss) {
  var props = PropertiesService.getDocumentProperties();
  ALL_SOURCES.forEach(function (src) {
    if (!src.oldNames) return;
    [src.sheetName, src.historyName].forEach(function (newName, i) {
      var oldName = src.oldNames[i];
      var oldSheet = ss.getSheetByName(oldName);
      if (!oldSheet || ss.getSheetByName(newName)) return;
      oldSheet.setName(newName);
      var oldSort = props.getProperty("PET_SORT_" + oldName);
      if (oldSort) props.setProperty("PET_SORT_" + newName, oldSort);
      Logger.log("Renamed tab '" + oldName + "' to '" + newName + "'.");
    });
  });
}

// Writes one value tab + its history tab from a list of [{name, value, extras}, ...]
function updateValueSheet_(src, items) {
  if (items.length === 0) {
    Logger.log("No data found for '" + src.sheetName + "', leaving it unchanged.");
    return 0;
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  migrateTabNames_(ss);
  var sheet = ss.getSheetByName(src.sheetName) || ss.insertSheet(src.sheetName);

  items.forEach(function (item) {
    item.value = roundValue_(item.value, src.decimals);
    item.extras = item.extras.map(function (v) { return roundValue_(v, src.decimals); });
  });

  // Load the last 7 days of values and pick the days to compare against
  var tz = ss.getSpreadsheetTimeZone();
  var now = new Date();
  var todayKey = Utilities.formatDate(now, tz, "yyyy-MM-dd");
  var cutoffKey = shiftDateKey_(todayKey, -HISTORY_DAYS);
  var history = loadHistory_(ss, src, sheet, todayKey);

  var pastKeys = history.dates.filter(function (k) { return k >= cutoffKey && k < todayKey; }).sort();
  var dayKey = pastKeys.length ? pastKeys[pastKeys.length - 1] : null; // most recent day before today
  var weekKey = pastKeys.length ? pastKeys[0] : null;                   // oldest day kept (7 days ago once history is full)

  // Build rows with 1-day and 7-day trends
  var timeString = Utilities.formatDate(now, tz, "yyyy-MM-dd HH:mm");
  var rows = items.map(function (item) {
    var past = history.values[item.name] || {};
    var day = compareValues_(item.value, dayKey, past, src.decimals);
    var week = compareValues_(item.value, weekKey, past, src.decimals);
    return [item.name, item.value].concat(item.extras, [
      day.previous, day.change, day.trend,
      week.previous, week.change, week.trend,
      timeString]);
  });

  // Save today's values to the history tab (anything older than 7 days is dropped)
  items.forEach(function (item) {
    history.values[item.name] = history.values[item.name] || {};
    history.values[item.name][todayKey] = item.value;
  });
  history.dates.push(todayKey);
  saveHistory_(ss, src.historyName, history, cutoffKey);

  // Sort (1-day movers on top by default), then write the value tab
  sortRows_(rows, columnsFor_(src), sortKeyFor_(sheet));
  writeValueSheet_(sheet, src, rows, dayKey, weekKey);

  Logger.log("Wrote " + rows.length + " items to '" + src.sheetName + "'. 1D compared to " +
             dayKey + ", 7D compared to " + weekKey + ".");
  return rows.length;
}

// Column positions for a tab (pet tabs have 3 extra columns, item tabs have 1)
function columnsFor_(src) {
  var n = 2 + src.extraHeaders.length; // Name + Value + extras
  return { NAME: 1, VALUE: 2, CHANGE_1D: n + 2, CHANGE_7D: n + 5, WIDTH: n + 7 };
}


// =====================================================================
// SORT MENU / BUTTONS (they sort whichever value tab is open)
// =====================================================================
function onOpen() {
  migrateTabNames_(SpreadsheetApp.getActiveSpreadsheet());
  SpreadsheetApp.getUi().createMenu("🐾 Pet Values")
    .addItem("⭐ 1-day movers on top (rises, then drops)", "sortMovers1D")
    .addItem("⭐ Put 1-day movers on top in ALL tabs", "sortAllTabsByMovers")
    .addSeparator()
    .addItem("🟢 Risers on top, drops at bottom (1 day)", "sortRisers1D")
    .addItem("🔴 Drops on top, risers at bottom (1 day)", "sortDrops1D")
    .addSeparator()
    .addItem("🟢 Risers on top, drops at bottom (7 days)", "sortRisers7D")
    .addItem("🔴 Drops on top, risers at bottom (7 days)", "sortDrops7D")
    .addSeparator()
    .addItem("💰 Highest value first", "sortByValue")
    .addItem("🔤 Name A → Z", "sortByName")
    .addSeparator()
    .addItem("🔄 Refresh all Elvebredd tabs now", "refreshPetValues")
    .addItem("🔄 Refresh AMV values now", "refreshAmvValues")
    .addToUi();
}

function sortMovers1D() { setSort_("MOVERS_1D"); }
function sortRisers1D() { setSort_("RISE_1D"); }
function sortDrops1D()  { setSort_("DROP_1D"); }
function sortRisers7D() { setSort_("RISE_7D"); }
function sortDrops7D()  { setSort_("DROP_7D"); }
function sortByValue()  { setSort_("VALUE"); }
function sortByName()   { setSort_("NAME"); }

function refreshPetValues() { refreshWithToast_("Elvebredd", scrapeElvebreddPetsOnly); }
function refreshAmvValues() { refreshWithToast_("AMVGG", scrapeAmvggPets); }

function refreshWithToast_(siteName, scrapeFn) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.toast("Fetching latest " + siteName + " values…", "🐾 Pet Values", 120);
  var count = scrapeFn();
  ss.toast(count ? "Updated " + count + " " + siteName + " items."
                 : "Refresh failed. Check Extensions > Apps Script > Executions for the log.",
           "🐾 Pet Values", 10);
}

function setSort_(key) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  migrateTabNames_(ss);
  var sheet = getActiveValueSheet_(ss);
  PropertiesService.getDocumentProperties().setProperty(sortPropertyKey_(sheet), key);
  applySort_(sheet, key);
  var note = (ALWAYS_USE_DEFAULT_SORT && key !== DEFAULT_SORT)
    ? " The daily refresh will put 1-day movers back on top."
    : " Daily refreshes will keep this order.";
  ss.toast("Sorted '" + sheet.getName() + "': " + SORT_OPTIONS[key].label + "." + note, "🐾 Pet Values", 5);
}

// Sorts every value tab right now (1-day movers on top), without waiting for the next refresh
function sortAllTabsByMovers() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  migrateTabNames_(ss);
  var props = PropertiesService.getDocumentProperties();
  ALL_SOURCES.forEach(function (src) {
    var sheet = ss.getSheetByName(src.sheetName);
    if (!sheet) return;
    props.setProperty(sortPropertyKey_(sheet), "MOVERS_1D");
    applySort_(sheet, "MOVERS_1D");
  });
  ss.toast("Every tab now has its 1-day movers on top.", "🐾 Pet Values", 5);
}

function sourceForSheet_(sheet) {
  var name = sheet ? sheet.getName() : "";
  return ALL_SOURCES.filter(function (src) { return src.sheetName === name; })[0] || null;
}

// The value tab you're looking at, or the Elve Pets tab if you're on some other tab
function getActiveValueSheet_(ss) {
  var active = ss.getActiveSheet();
  return sourceForSheet_(active) ? active : ss.getSheetByName(SOURCES.ELVEBREDD.sheetName);
}

function sortPropertyKey_(sheet) {
  return "PET_SORT_" + sheet.getName();
}

// Which sort the daily refresh uses for this tab
function sortKeyFor_(sheet) {
  if (ALWAYS_USE_DEFAULT_SORT) return DEFAULT_SORT;
  var props = PropertiesService.getDocumentProperties();
  var key = props.getProperty(sortPropertyKey_(sheet));
  if (!key && sheet.getName() === SOURCES.ELVEBREDD.sheetName) key = props.getProperty("PET_SORT"); // older version
  return SORT_OPTIONS[key] ? key : DEFAULT_SORT;
}

// Re-sorts the rows already on a tab
function applySort_(sheet, key) {
  var src = sourceForSheet_(sheet);
  var lastRow = sheet.getLastRow();
  if (!src || lastRow < 3) return;

  var cols = columnsFor_(src);
  var range = sheet.getRange(2, 1, lastRow - 1, cols.WIDTH);
  var rows = sortRows_(range.getValues(), cols, key);
  range.setValues(rows);
  colorRows_(sheet, cols, rows);
}

// Sorts row arrays in place. Tie-breakers: higher value first, then name.
// Blank cells (new items with no trend yet) always end up at the bottom.
function sortRows_(rows, cols, key) {
  var opt = SORT_OPTIONS[key];
  var col = cols[opt.column] - 1;
  var isBlank = function (v) { return v === "" || v === null || v === undefined; };

  // MOVERS: risers (biggest first), then drops (biggest first), then stable, then new
  var moverGroup = function (v) { return isBlank(v) ? 3 : v > 0 ? 0 : v < 0 ? 1 : 2; };

  function compareMain(a, b) {
    var x = a[col], y = b[col];
    if (opt.movers) {
      var gx = moverGroup(x), gy = moverGroup(y);
      if (gx !== gy) return gx - gy;
      if (gx === 0) return y - x;
      if (gx === 1) return x - y;
      return 0;
    }
    if (isBlank(x) || isBlank(y)) return isBlank(x) - isBlank(y);
    if (opt.column === "NAME") return String(x).localeCompare(String(y));
    return opt.ascending ? x - y : y - x;
  }

  return rows.sort(function (a, b) {
    return compareMain(a, b) ||
           (b[cols.VALUE - 1] - a[cols.VALUE - 1]) ||
           String(a[0]).localeCompare(String(b[0]));
  });
}


// =====================================================================
// FETCHING
// =====================================================================

// Tries elvebredd directly first (free); ScraperAPI is only used if that gets blocked
function fetchElvebreddHtml_() {
  Logger.log("Fetching " + ELVEBREDD_URL + " directly...");
  try {
    var response = UrlFetchApp.fetch(ELVEBREDD_URL, {'muteHttpExceptions': true, 'method': 'get'});
    Logger.log("Response Code: " + response.getResponseCode());
    if (response.getResponseCode() === 200 && hasElvePets_(response.getContentText())) {
      Logger.log("Direct fetch worked, no ScraperAPI credits used.");
      return response.getContentText();
    }
  } catch (err) {
    Logger.log("Direct fetch failed: " + err);
  }
  Logger.log("Direct fetch didn't return item data, falling back to ScraperAPI...");
  return fetchViaScraperApi_(ELVEBREDD_URL, hasElvePets_);
}

function hasElvePets_(text) {
  return /\\?"type\\?":\\?"pets\\?"/.test(text);
}

// amvgg.com doesn't need a proxy; ScraperAPI is only used if Google gets blocked
function fetchAmvHtml_() {
  Logger.log("Fetching " + AMV_URL + " directly...");
  var response = UrlFetchApp.fetch(AMV_URL, {'muteHttpExceptions': true, 'method': 'get'});
  var responseCode = response.getResponseCode();
  Logger.log("Response Code: " + responseCode);

  if (responseCode === 200 && response.getContentText().indexOf("regularValue") !== -1) {
    return response.getContentText();
  }
  Logger.log("Direct fetch didn't return pet data, falling back to ScraperAPI...");
  return fetchViaScraperApi_(AMV_URL, function (text) { return text.indexOf("regularValue") !== -1; });
}

// ScraperAPI proxy tiers, cheapest first. ScraperAPI only charges for successful requests.
var SCRAPER_TIERS = [
  { name: "standard (1 credit)",         param: "" },
  { name: "premium (10 credits)",        param: "&premium=true" },
  { name: "ultra premium (30 credits)",  param: "&ultra_premium=true" }
];

// Tries each tier in turn until one returns a page that passes looksValid (e.g. actually has pet data,
// not a Cloudflare block page). Returns the text, or null if every tier failed.
function fetchViaScraperApi_(targetUrl, looksValid, tiers) {
  tiers = tiers || SCRAPER_TIERS;

  for (var i = 0; i < tiers.length; i++) {
    var apiUrl = "http://api.scraperapi.com?api_key=" + SCRAPER_API_KEY +
                 "&url=" + encodeURIComponent(targetUrl) + tiers[i].param;
    Logger.log("ScraperAPI attempt " + (i + 1) + " of " + tiers.length + ": " + tiers[i].name + "...");

    try {
      var response = UrlFetchApp.fetch(apiUrl, {'muteHttpExceptions': true, 'method': 'get'});
      var responseCode = response.getResponseCode();
      var text = response.getContentText();
      Logger.log("Response Code: " + responseCode);

      if (responseCode === 200 && (!looksValid || looksValid(text))) {
        Logger.log("Received successfully with the " + tiers[i].name + " proxy.");
        return text;
      }
      Logger.log("Attempt failed. " + (responseCode === 200 ? "Page didn't contain the expected data." :
                                       "Message: " + text.substring(0, 200)));
    } catch (err) {
      Logger.log("Attempt failed: " + err);
    }
    if (i < tiers.length - 1) Utilities.sleep(5000); // Pause 5 seconds before the next proxy
  }

  Logger.log("All ScraperAPI attempts failed. Please verify your ScraperAPI dashboard credits.");
  return null;
}

// "412 / 1000" credits used this month, or "" if ScraperAPI's account page can't be read (checking it is free)
function getScraperApiUsage_() {
  try {
    var response = UrlFetchApp.fetch("https://api.scraperapi.com/account?api_key=" + SCRAPER_API_KEY,
                                     {'muteHttpExceptions': true, 'method': 'get'});
    if (response.getResponseCode() !== 200) return "";
    var data = JSON.parse(response.getContentText());
    if (data.requestCount === undefined) return "";
    return data.requestCount + (data.requestLimit ? " / " + data.requestLimit : "");
  } catch (err) {
    return "";
  }
}


// =====================================================================
// PARSING — items are {name, value, extras: [...]} where extras fill the extraHeaders columns
// =====================================================================

// Collects items, skipping duplicates and items without a usable value
function itemCollector_() {
  var items = [];
  var seen = {};
  return {
    items: items,
    add: function (name, value, extras) {
      if (!name || seen[name] || typeof value !== "number" || isNaN(value)) return;
      seen[name] = true;
      items.push({ name: String(name), value: value, extras: extras });
    }
  };
}

function capitalize_(text) {
  text = String(text || "");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Returns { pets: [...], eggs: [...], vehicles: [...], "pet wear": [...], ... } keyed by elvebredd's "type"
function extractElvebreddItems_(htmlCode) {
  var wanted = { pets: true };
  ELVE_CATEGORIES.forEach(function (cat) { wanted[cat.type] = true; });

  var collectors = {};
  function add(type, name, value, extras) {
    if (!wanted[type]) return;
    collectors[type] = collectors[type] || itemCollector_();
    collectors[type].add(name, value, extras);
  }

  // FAST PATH: Extract Next.js JSON block directly
  var nextDataMatch = htmlCode.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/);

  if (nextDataMatch && nextDataMatch[1]) {
    try {
      Logger.log("Found __NEXT_DATA__ block! Parsing JSON directly...");
      var items = findItemsArray(JSON.parse(nextDataMatch[1]));

      if (items && items.length > 0) {
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          var itemType = item.type ? item.type.toLowerCase() : "";
          if (itemType === "pet") itemType = "pets";

          if (itemType === "pets" || item.nvalue !== undefined || item["nvalue - nopotion"] !== undefined) {
            add("pets", item.name,
                parseFloat(item.rvalue || item["rvalue - nopotion"] || 0),
                [parseFloat(item.nvalue || item["nvalue - nopotion"] || 0),
                 parseFloat(item.mvalue || item["mvalue - nopotion"] || 0),
                 item.categoryn || "Pets"]);
          } else {
            add(itemType, item.name,
                parseFloat(item.value !== undefined ? item.value : item.rvalue),
                [capitalize_(item.rarity)]);
          }
        }
      }
    } catch (jsonErr) {
      Logger.log("JSON parse fallback: " + jsonErr.toString());
    }
  }

  // SAFE FALLBACK: Chunked regex (isolates individual items)
  if (!collectors.pets) {
    Logger.log("Running safe chunked regex fallback...");

    var itemBlocks = htmlCode.match(/\{[^{}]*\\"type\\":\\"[^\\"]+\\"[^{}]*\}/g) || [];

    for (var b = 0; b < itemBlocks.length; b++) {
      var block = itemBlocks[b];

      var type = block.match(/\\"type\\":\\"([^\\"]+)\\"/)[1];
      var nameMatch = block.match(/\\"name\\":\\"([^\\"]+)\\"/);
      if (!wanted[type] || !nameMatch) continue;

      if (type === "pets") {
        var rvalMatch = block.match(/\\"rvalue(?: - nopotion)?\\":([0-9.]+)/);
        var nvalMatch = block.match(/\\"nvalue(?: - nopotion)?\\":([0-9.]+)/);
        var mvalMatch = block.match(/\\"mvalue(?: - nopotion)?\\":([0-9.]+)/);
        var catMatch  = block.match(/\\"categoryn\\":\\"([^\\"]+)\\"/);
        if (rvalMatch) {
          add("pets", nameMatch[1], parseFloat(rvalMatch[1]),
              [nvalMatch ? parseFloat(nvalMatch[1]) : "N/A",
               mvalMatch ? parseFloat(mvalMatch[1]) : "N/A",
               catMatch ? catMatch[1] : "Pets"]);
        }
      } else {
        // Most items use "value", eggs use "rvalue"
        var valMatch = block.match(/\\"r?value\\":([0-9.]+)/);
        var rarityMatch = block.match(/\\"rarity\\":\\"([^\\"]+)\\"/);
        if (valMatch) {
          add(type, nameMatch[1], parseFloat(valMatch[1]), [capitalize_(rarityMatch ? rarityMatch[1] : "")]);
        }
      }
    }
  }

  var result = {};
  for (var t in collectors) {
    result[t] = collectors[t].items;
    Logger.log("Elvebredd '" + t + "': " + result[t].length + " items");
  }
  return result;
}

// Helper function to locate items array inside JSON tree
function findItemsArray(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) {
    if (obj.length > 0 && obj[0] && (obj[0].name || obj[0].rvalue)) return obj;
    for (var i = 0; i < obj.length; i++) {
      var res = findItemsArray(obj[i]);
      if (res) return res;
    }
  } else {
    for (var key in obj) {
      if (obj.hasOwnProperty(key)) {
        if (key === 'items' && Array.isArray(obj[key])) return obj[key];
        var res = findItemsArray(obj[key]);
        if (res) return res;
      }
    }
  }
  return null;
}

// amvgg.com embeds every item in the page as Next.js "self.__next_f.push([1, "..."])" chunks.
// Pets are the items with regularValue / neonValue / megaValue; other items only have "value".
function extractAmvPets_(htmlCode) {
  // 1. Glue the escaped chunks back together into plain text
  var payload = "";
  var chunkRegex = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
  var m;
  while ((m = chunkRegex.exec(htmlCode)) !== null) {
    try { payload += JSON.parse('"' + m[1] + '"'); } catch (e) { /* skip unreadable chunk */ }
  }

  // 2. Every item is a flat {...} object with a "name"
  var items = [];
  (payload.match(/\{[^{}]*"name":"[^{}]*\}/g) || []).forEach(function (text) {
    try { items.push(JSON.parse(text)); } catch (e) { /* not an item */ }
  });
  Logger.log("Found " + items.length + " items on amvgg.com.");

  // 3. Work out the unit to convert into (matches the site's Value Mode setting)
  var divisor = 1;
  var unitItem = { ridepot: "Ride-A-Pet Potion", frost: "Frost Dragon" }[AMV_VALUE_MODE];
  if (unitItem) {
    var match = items.filter(function (it) { return it.name === unitItem; })[0];
    var unitValue = match ? parseFloat(match.regularValue || match.value) : NaN;
    if (unitValue > 0) {
      divisor = unitValue;
    } else {
      Logger.log("Couldn't find the value of '" + unitItem + "', showing raw values instead.");
    }
  }
  function convert(v) {
    var n = parseFloat(v);
    return isNaN(n) ? "N/A" : n / divisor;
  }

  // 4. Keep pets only
  var collector = itemCollector_();
  items.forEach(function (it) {
    if (it.regularValue === undefined) return;
    collector.add(it.name, convert(it.regularValue),
                  [convert(it.neonValue), convert(it.megaValue), DEMAND_FIRE[it.regularDemand] || it.regularDemand || ""]);
  });
  return collector.items;
}


// =====================================================================
// HISTORY (history tabs: one row per item, one column per day)
// =====================================================================

// Returns { dates: ["2026-09-28", ...], values: { itemName: { "2026-09-28": 12.5, ... } } }
function loadHistory_(ss, src, valueSheet, todayKey) {
  var history = { dates: [], values: {} };
  var tz = ss.getSpreadsheetTimeZone();
  var histSheet = ss.getSheetByName(src.historyName);

  if (!histSheet) {
    return src.seedFromSheet ? seedHistoryFromPetsSheet_(valueSheet, todayKey, tz, history) : history;
  }

  var lastRow = histSheet.getLastRow();
  var lastCol = histSheet.getLastColumn();
  if (lastRow < 1 || lastCol < 2) return history;

  var data = histSheet.getRange(1, 1, lastRow, lastCol).getValues();
  var keys = data[0].map(function (header) { return toDateKey_(header, tz); });
  for (var c = 1; c < keys.length; c++) {
    if (keys[c]) history.dates.push(keys[c]);
  }

  for (var r = 1; r < data.length; r++) {
    var name = String(data[r][0]);
    if (!name) continue;
    var byDate = history.values[name] = {};
    for (var c2 = 1; c2 < keys.length; c2++) {
      if (keys[c2] && data[r][c2] !== "") byDate[keys[c2]] = data[r][c2];
    }
  }
  return history;
}

// First run only: reuse the values the old script left on the Pets tab
// (Name in A, Value in B, Last Updated in H) so trends show up right away.
function seedHistoryFromPetsSheet_(petsSheet, todayKey, tz, history) {
  var lastRow = petsSheet.getLastRow();
  if (lastRow < 2) return history;

  var data = petsSheet.getRange(2, 1, lastRow - 1, 8).getValues();

  // Use the old "Last Updated" date, but never later than yesterday so it counts as a previous day
  var seedKey = shiftDateKey_(todayKey, -1);
  var updated = data[0][7];
  var parsed = updated instanceof Date ? updated : new Date(updated);
  if (updated !== "" && !isNaN(parsed.getTime())) {
    var parsedKey = Utilities.formatDate(parsed, tz, "yyyy-MM-dd");
    if (parsedKey < seedKey) seedKey = parsedKey;
  }

  data.forEach(function (row) {
    if (row[0] !== "" && typeof row[1] === "number") {
      history.values[String(row[0])] = {};
      history.values[String(row[0])][seedKey] = row[1];
    }
  });
  history.dates.push(seedKey);
  Logger.log("No history tab yet: seeded it with the current sheet values as " + seedKey + ".");
  return history;
}

function saveHistory_(ss, historyName, history, cutoffKey) {
  // Unique days inside the 7-day window, oldest first
  var keys = history.dates.filter(function (k, i, all) {
    return k >= cutoffKey && all.indexOf(k) === i;
  }).sort();

  // Keep an item only if it still has at least one value inside the window
  var names = Object.keys(history.values).filter(function (name) {
    return keys.some(function (k) { return history.values[name][k] !== undefined; });
  }).sort();

  var out = [["Name"].concat(keys)];
  names.forEach(function (name) {
    out.push([name].concat(keys.map(function (k) {
      var v = history.values[name][k];
      return v === undefined ? "" : v;
    })));
  });

  var histSheet = ss.getSheetByName(historyName) || ss.insertSheet(historyName, ss.getNumSheets());
  histSheet.clearContents();
  // Plain-text header so Sheets doesn't turn "2026-09-29" into a date
  histSheet.getRange(1, 1, 1, out[0].length).setNumberFormat("@").setFontWeight("bold");
  histSheet.getRange(1, 1, out.length, out[0].length).setValues(out);
  histSheet.setFrozenRows(1);
  histSheet.setFrozenColumns(1);
}


// =====================================================================
// VALUE TAB OUTPUT
// =====================================================================
function writeValueSheet_(sheet, src, rows, dayKey, weekKey) {
  var cols = columnsFor_(src);
  var headers = ["Name", "Value"].concat(src.extraHeaders, [
                 "Value 1D Ago" + dateLabel_(dayKey), "1D Change", "1D Trend",
                 "Value 7D Ago" + dateLabel_(weekKey), "7D Change", "7D Trend",
                 "Last Updated"]);
  sheet.getRange(1, 1, 1, cols.WIDTH).setValues([headers]).setFontWeight("bold");
  sheet.setFrozenRows(1);

  var lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, cols.WIDTH).clearContent();
  }
  sheet.getRange(2, 1, rows.length, cols.WIDTH).setValues(rows);

  // Change columns show "+1.25" / "-0.50"
  var digits = src.decimals === null ? "0.00##" : src.decimals > 0 ? "0." + new Array(src.decimals + 1).join("0") : "0";
  var changeFormat = "+#,##" + digits + ";-#,##" + digits + ";0";
  [cols.CHANGE_1D, cols.CHANGE_7D].forEach(function (col) {
    sheet.getRange(2, col, rows.length, 1).setNumberFormat(changeFormat);
  });
  colorRows_(sheet, cols, rows);
}

// Change + trend text are green (up) or red (down)
function colorRows_(sheet, cols, rows) {
  [cols.CHANGE_1D, cols.CHANGE_7D].forEach(function (col) {
    var colors = rows.map(function (row) {
      var color = trendColor_(row[col - 1]);
      return [color, color];
    });
    sheet.getRange(2, col, rows.length, 2).setFontColors(colors);
  });
}

function compareValues_(current, baselineKey, past, decimals) {
  var previous = baselineKey ? parseFloat(past[baselineKey]) : NaN;
  if (isNaN(previous)) return { previous: "", change: "", trend: "🆕 New" };

  previous = roundValue_(previous, decimals);
  var change = roundValue_(current - previous, decimals === null ? 4 : decimals);
  var pct = previous !== 0 ? " (" + (change > 0 ? "+" : "") + (change / previous * 100).toFixed(1) + "%)" : "";

  var trend = "⚪ Stable";
  if (change > 0) trend = "🟢 Rising" + pct;
  else if (change < 0) trend = "🔴 Decreasing" + pct;

  return { previous: previous, change: change, trend: trend };
}

// Rounds to the given decimal places; leaves text like "N/A" alone and skips rounding when decimals is null
function roundValue_(value, decimals) {
  if (decimals === null || decimals === undefined || typeof value !== "number") return value;
  var factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function trendColor_(change) {
  if (typeof change !== "number" || change === 0) return "#000000";
  return change > 0 ? "#188038" : "#d93025";
}


// =====================================================================
// DATE HELPERS (days are stored as "yyyy-MM-dd" text)
// =====================================================================
function toDateKey_(value, tz) {
  if (value instanceof Date) return Utilities.formatDate(value, tz, "yyyy-MM-dd");
  var s = String(value).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

function shiftDateKey_(key, days) {
  var p = key.split("-");
  var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + days, 12));
  return Utilities.formatDate(d, "UTC", "yyyy-MM-dd");
}

// " (Sep 28)" for column headers
function dateLabel_(key) {
  if (!key) return "";
  var p = key.split("-");
  var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 12));
  return " (" + Utilities.formatDate(d, "UTC", "MMM d") + ")";
}
