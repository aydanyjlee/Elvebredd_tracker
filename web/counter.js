// Live visitor counter for the footer: "N viewing now · M total visits".
// Backed by Firebase Realtime Database; the rules that protect it are in firebase-rules.json.
//
// Paste your Firebase web config below (Firebase console → Project settings → Your apps → SDK setup).
// This config is meant to be public: what visitors can do with it is limited by the database rules.
const firebaseConfig = {
  apiKey: "AIzaSyAs7Bxi27aGXpnsruPwpYmUp4VVj32JWF4",
  authDomain: "elvebredd-tracker.firebaseapp.com",
  databaseURL: "https://elvebredd-tracker-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "elvebredd-tracker",
  appId: "1:181299753344:web:2805eca7d837b413ba9165",
};

// A new visit is counted when the browser hasn't viewed the site for this long,
// so refreshing or clicking between pages doesn't add to the total.
const VISIT_GAP_MS = 30 * 60 * 1000;

const foot = document.getElementById("site-foot");

if (foot && !firebaseConfig.databaseURL.includes("PASTE_ME")) {
  const SDK = "https://www.gstatic.com/firebasejs/11.0.2";
  const [{ initializeApp }, db_] = await Promise.all([
    import(`${SDK}/firebase-app.js`),
    import(`${SDK}/firebase-database.js`),
  ]);
  const { getDatabase, ref, onValue, set, onDisconnect, runTransaction } = db_;
  const db = getDatabase(initializeApp(firebaseConfig));

  // One id per browser (so two tabs count as one viewer) and one per open tab.
  const VISITOR_KEY = "elve.visitor.v1";
  const visitorId = localStorage.getItem(VISITOR_KEY) || crypto.randomUUID();
  localStorage.setItem(VISITOR_KEY, visitorId);
  const tabRef = ref(db, `presence/${visitorId}/${crypto.randomUUID()}`);

  // Viewing now: register this tab while connected; Firebase removes it when the tab closes or drops.
  onValue(ref(db, ".info/connected"), async (snap) => {
    if (!snap.val()) return;
    try {
      await onDisconnect(tabRef).remove();
      await set(tabRef, true);
    } catch (err) {
      console.warn("Visitor counter: couldn't register this tab", err);
    }
  });

  // Total visits: add one only if this browser has been away for VISIT_GAP_MS.
  const LAST_KEY = "elve.lastSeen.v1";
  const last = Number(localStorage.getItem(LAST_KEY)) || 0;
  const now = Date.now();
  localStorage.setItem(LAST_KEY, String(now));
  if (now - last > VISIT_GAP_MS) {
    runTransaction(ref(db, "stats/visits"), (n) => (n || 0) + 1).catch(() => {});
  }
  // Keep the visit going while the page stays open.
  setInterval(() => localStorage.setItem(LAST_KEY, String(Date.now())), 60 * 1000);

  // Render both numbers live.
  const fmt = new Intl.NumberFormat();
  let viewers = null, visits = null;
  const render = () => {
    if (viewers === null || visits === null) return;
    foot.innerHTML =
      `<span class="live-dot" aria-hidden="true"></span>` +
      `<b>${fmt.format(viewers)}</b> viewing now · <b>${fmt.format(visits)}</b> total visits`;
    foot.hidden = false;
  };
  const fail = (err) => console.warn("Visitor counter: couldn't read counts", err);
  onValue(ref(db, "presence"), (snap) => { viewers = snap.size; render(); }, fail);
  onValue(ref(db, "stats/visits"), (snap) => { visits = snap.val() || 0; render(); }, fail);
}
