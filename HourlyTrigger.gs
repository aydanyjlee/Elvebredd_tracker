// Starts the "Scrape Elvebredd" workflow on GitHub every hour, on time.
//
// GitHub's own schedule often runs hours late. Google's timers don't, so this asks GitHub to run the
// check. It never contacts Elvebredd itself.
//
// Setup (once):
//   1. GitHub > Settings > Developer settings > Fine-grained tokens > Generate new token.
//      Repository access: only Elvebredd_tracker. Permissions: Actions = Read and write.
//   2. script.google.com > New project (not the one in your Sheet: anyone who can edit the Sheet could
//      read the token). Paste this file in and save.
//   3. Project Settings (gear) > Script Properties > add GITHUB_TOKEN with the token as its value.
//   4. Run setupHourlyTrigger once and allow access.

var WORKFLOW = "https://api.github.com/repos/aydanyjlee/Elvebredd_tracker/actions/workflows/scrape.yml/dispatches";

function startCheck() {
  var token = PropertiesService.getScriptProperties().getProperty("GITHUB_TOKEN");
  if (!token) throw new Error("Add GITHUB_TOKEN under Project Settings > Script Properties first.");
  var res = UrlFetchApp.fetch(WORKFLOW, {
    method: "post",
    contentType: "application/json",
    headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" },
    payload: JSON.stringify({ ref: "main" }),
    muteHttpExceptions: true,
  });
  var code = res.getResponseCode();
  // Throwing makes Google email you, e.g. when the token has expired.
  if (code < 200 || code > 299) throw new Error("GitHub said " + code + ": " + res.getContentText());
  Logger.log("Check started.");
}

function setupHourlyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "startCheck") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("startCheck").timeBased().everyHours(1).create();
  startCheck(); // run one now, to confirm the token works
}
