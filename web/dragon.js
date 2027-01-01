// The strawberry bat dragon that flies across the site now and then.
//
// Kept light on purpose: she is one small inline SVG, movement uses the browser's own animation
// engine (no per-frame JavaScript), and she is removed from the page between flights. With the tab
// in the background nothing is scheduled at all.
//
// A page opts in with <div id="dragon-slot"></div>, where her buttons go. It may also set
// window.dragonNews = () => [{ text, href }], headlines she tows on a banner every other flight.

const SIZE = 104;                   // drawn width in px
const SPEED = 125;                  // px per second
const FIRST_FLIGHT_MS = 2500;
const REST_MS = [25_000, 45_000];   // pause between automatic flights (random within this range)
const STOPPED_KEY = "elve.dragon.stopped.v1";

// ---- artwork (facing right) ----
const BERRY = `<path d="M0-5C6-9 11-4 9 2 7 8 3 11 0 12-3 11-7 8-9 2-11-4-6-9 0-5Z" fill="#e8394d"/>
  <path d="M-4 0v1.6M0 3v1.6M4 0v1.6M-2 6.500v1.400M2 6.500v1.400" stroke="#ffe3a6" stroke-width="1.300" stroke-linecap="round"/>
  <path d="M0-5-7-7-3-9-4-13 0-10 4-13 3-9 7-7Z" fill="#5fae45"/>`;
const HEAD = `
  <path d="M99 45 94 22Q106 26 113 40Z" fill="#c93348"/>
  <path d="M101 41 98 28Q105 31 109 39Z" fill="#ffd9cf"/>
  <path d="M90 62C88 45 101 35 115 37 127 39 131 48 137 56 145 61 145 73 135 76 117 82 92 80 90 62Z" fill="#e5485c"/>
  <path d="M118 38C125 41 130 48 137 56 145 61 145 73 135 76 119 81 103 80 96 73 104 72 110 68 113 61 116 53 114 45 118 38Z" fill="#fff0cf"/>
  <path d="M111 40 110 27Q117 31 118 40Z" fill="#fffaf0"/>
  <path d="M111.500 34.500 117 35.500" stroke="#e5485c" stroke-width="1.800"/>
  <path d="M90 50 79 30Q95 31 103 45Z" fill="#e5485c"/>
  <path d="M92 46 85 34.500Q94 36 99 44Z" fill="#ffd9cf"/>
  <ellipse cx="139" cy="61" rx="4.500" ry="3.800" fill="#e8394d"/>
  <g class="dg-eye"><ellipse cx="120" cy="58" rx="5" ry="6" fill="#2a1712"/><circle cx="121.800" cy="55.600" r="1.900" fill="#fff"/></g>
  <ellipse cx="113" cy="69" rx="4.800" ry="2.800" fill="#ff9d9d" opacity=".75"/>
  <path d="M127 69Q131 73 136 69" fill="none" stroke="#8c3a35" stroke-width="1.800" stroke-linecap="round"/>
  <path d="M98 56v2M103 50v2M97 65v2" stroke="#ffd59a" stroke-width="1.700" stroke-linecap="round"/>`;
// Biscuit wing with candy-striped bones (a red dashed line over a white one).
const WING_BONES = `M74 78C68 54 60 30 42 8M74 78C62 58 46 42 22 32M74 78C60 68 42 62 20 58`;
const WING = `
  <path d="M76 80C70 54 62 30 42 8 40 20 34 28 22 32 30 40 30 50 20 58 34 58 42 64 46 74 56 70 66 74 76 80Z" fill="#edc988"/>
  <path d="${WING_BONES}" fill="none" stroke="#fffaf0" stroke-width="5" stroke-linecap="round"/>
  <path d="${WING_BONES}" fill="none" stroke="#dc3a4f" stroke-width="5" stroke-dasharray="5 6"/>`;
const DRAGON = `<svg viewBox="0 0 150 124" width="${SIZE}" height="${Math.round(SIZE * 124 / 150)}">
  <g class="dg-wing dg-far"><g transform="translate(17 -3)">${WING}</g></g>
  <g class="dg-tail">
    <path d="M58 82C42 80 34 92 20 88L19 93C34 101 46 102 62 98Z" fill="#c93348"/>
    <g transform="translate(15 90) rotate(78) scale(.95)">${BERRY}</g>
  </g>
  <path d="M50 90C52 74 74 66 96 68 110 72 110 92 98 101 82 112 50 110 50 90Z" fill="#d93f54"/>
  <path d="M104 74C112 84 108 97 97 102 86 108 72 108 64 104 80 101 92 92 94 78Z" fill="#fff0cf"/>
  <path d="M62 86v2.400M70 79v2.400M73 91v2.400M82 83v2.400" stroke="#ffd59a" stroke-width="2" stroke-linecap="round"/>
  <g class="dg-feet">
    <path d="M58 109a7 6 0 0 1 14 0Z M90 110a7 6 0 0 1 14 0Z" fill="#fffaf0"/>
    <path d="M58 109h14q-1 4-7 4t-7-4ZM90 110h14q-1 4-7 4t-7-4Z" fill="#e5485c"/>
  </g>
  ${HEAD}
  <g class="dg-wing">${WING}</g>
</svg>`;

const CSS = `
#dragon-slot { min-height: 38px; min-width: 134px; display: inline-flex; justify-content: flex-end; }
.dragon-box { display: inline-flex; gap: 2px; padding: 3px; background: var(--card); border: 1px solid var(--line); border-radius: 10px; }
.dragon-box button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 32px; min-width: 38px; padding: 0 9px; border: 0; border-radius: 7px; background: transparent; color: var(--mut); font: inherit; font-size: 13px; cursor: pointer; }
.dragon-box button:hover { color: var(--fg); background: color-mix(in srgb, var(--card) 88%, var(--fg)); }
.dragon-box button[aria-pressed="true"] { color: var(--fg); background: color-mix(in srgb, var(--card) 70%, var(--accent)); }
.dragon-box svg { display: block; transition: transform .2s; }
.dragon-box button:hover svg { transform: rotate(-8deg) scale(1.1); }
.dragon-sky { position: fixed; inset: 0; overflow: hidden; pointer-events: none; z-index: 50; contain: strict; }
.dragon-flyer { position: absolute; top: 0; left: 0; display: flex; align-items: center; will-change: transform; }
.dragon-flyer.left { flex-direction: row-reverse; }
.dragon-pet { position: relative; cursor: pointer; }
.dragon-pet svg { display: block; overflow: visible; pointer-events: auto; }
.left .dragon-pet svg { transform: scaleX(-1); }
.dg-wing { transform-origin: 74px 78px; animation: dg-flap .46s ease-in-out infinite alternate; }
.dg-far { transform-origin: 91px 75px; animation-delay: -.05s; filter: brightness(.8); }
.dg-tail { transform-origin: 58px 90px; animation: dg-sway .7s ease-in-out infinite alternate; }
.dg-feet { transform-origin: 80px 100px; animation: dg-sway .46s ease-in-out infinite alternate-reverse; }
.dragon-pet .dg-eye { transform-origin: 120px 58px; animation: dg-blink 3.400s infinite; }
@keyframes dg-flap { from { transform: rotate(9deg) scaleY(1.05); } to { transform: rotate(-14deg) scaleY(-.5); } }
@keyframes dg-sway { from { transform: rotate(-5deg); } to { transform: rotate(6deg); } }
@keyframes dg-blink { 0%, 93%, 100% { transform: none; } 96% { transform: scaleY(.1); } }
.dragon-news { pointer-events: auto; position: relative; padding: 7px 14px; margin-inline: 26px; border-radius: 6px; background: #fff0cf; color: #5b1f24; font-size: 13px; font-weight: 600; white-space: nowrap; text-decoration: none; box-shadow: inset 0 0 0 2px #e5485c; }
.dragon-news:hover { text-decoration: underline; }
.dragon-news::before { content: ""; position: absolute; top: 50%; left: 100%; width: 40px; border-top: 2px solid #fff0cf; }
.left .dragon-news::before { left: auto; right: 100%; }
.dragon-berry { position: absolute; top: 0; left: 0; }
`;

const el = (cls, html = "", tag = "div") => {
  const n = document.createElement(tag);
  n.className = cls;
  n.innerHTML = html;
  return n;
};
const rand = (a, b) => a + Math.random() * (b - a);

const slot = document.getElementById("dragon-slot");
if (slot) start();

function start() {
  document.head.append(el("", CSS, "style"));
  const sky = el("dragon-sky");
  sky.setAttribute("aria-hidden", "true"); // decoration: nothing here that isn't also in the tables
  sky.hidden = true;

  const saved = localStorage.getItem(STOPPED_KEY);
  // Automatic by default, except for people whose system asks for less motion; they can still pick Auto.
  let stopped = saved === null ? matchMedia("(prefers-reduced-motion: reduce)").matches : saved === "1";
  let timer = 0, flights = 0, flight = null, looping = false;

  // ---- buttons ----
  const box = el("dragon-box", `
    <button type="button" data-do="auto" title="The dragon flies by now and then. Click again to call her."><svg viewBox="76 20 70 62" width="28" height="25" aria-hidden="true">${HEAD}</svg>Auto</button>
    <button type="button" data-do="stop" title="No dragon flights">Stop</button>`);
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Dragon flights");
  const showState = () => {
    for (const b of box.children) b.setAttribute("aria-pressed", (b.dataset.do === "stop") === stopped);
  };
  showState();
  slot.append(box);
  document.body.append(sky);

  // Auto | Stop. Choosing Auto sends her out right away; pressing it again while she flies makes her loop.
  box.addEventListener("click", (e) => {
    const what = e.target.closest("button")?.dataset.do;
    if (!what) return;
    stopped = what === "stop";
    localStorage.setItem(STOPPED_KEY, stopped ? "1" : "0");
    showState();
    if (stopped) { clearTimeout(timer); flight?.end(); }
    else if (flight) loop();
    else fly();
  });

  // ---- schedule ----
  function rest(ms = rand(...REST_MS)) {
    clearTimeout(timer);
    if (!stopped && !document.hidden) timer = setTimeout(fly, ms);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearTimeout(timer);
    else if (!flight) rest();
  });

  // ---- one flight, edge to edge ----
  function fly() {
    clearTimeout(timer);
    if (flight) return;
    const right = Math.random() < .5;
    const flyer = el(`dragon-flyer ${right ? "right" : "left"}`);
    const pet = el("dragon-pet", DRAGON);

    const news = ++flights % 2 === 0 ? window.dragonNews?.() : null;
    if (news?.length) {
      const item = news[Math.floor(Math.random() * news.length)];
      const a = el("dragon-news", "", "a");
      a.textContent = item.text;
      a.href = item.href;
      a.tabIndex = -1;
      flyer.append(a);
    }
    flyer.append(pet);
    sky.hidden = false;
    sky.append(flyer);

    // A gentle wave, sampled into keyframes once; the browser does the rest.
    const W = innerWidth, H = innerHeight, w = flyer.offsetWidth, h = flyer.offsetHeight;
    const from = right ? -w - 20 : W + 20, to = right ? W + 20 : -w - 20;
    const amp = Math.min(46, H * .07), waves = Math.max(1.5, W / 520);
    const y0 = rand(amp + 10, Math.max(amp + 20, H * .6 - h)), drift = rand(-40, 60);
    const STEPS = 40, path = [], tilt = [];
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS, a = t * waves * 2 * Math.PI;
      const y = Math.max(4, y0 + drift * t + amp * Math.sin(a));
      const slope = Math.atan2(amp * Math.cos(a) * waves * 2 * Math.PI, Math.abs(to - from)) * 180 / Math.PI;
      path.push({ transform: `translate3d(${(from + (to - from) * t).toFixed(1)}px, ${y.toFixed(1)}px, 0)` });
      tilt.push({ transform: `rotate(${((right ? 1 : -1) * slope).toFixed(1)}deg)` });
    }
    const timing = { duration: Math.abs(to - from) / SPEED * 1000, fill: "both" };
    const anims = [flyer.animate(path, timing), pet.animate(tilt, timing)];

    const pace = (r) => anims.forEach((a) => a.updatePlaybackRate(r));
    flyer.addEventListener("pointerenter", () => pace(.3)); // slows down so she is easy to catch
    flyer.addEventListener("pointerleave", () => pace(1));
    pet.addEventListener("click", loop);

    const end = () => {
      if (flight?.flyer !== flyer) return;
      flight = null;
      looping = false;
      for (const a of flyer.getAnimations({ subtree: true })) { a.onfinish = null; a.cancel(); } // so the browser can free her
      flyer.remove();
      tidy();
      rest();
    };
    anims[0].onfinish = end;
    flight = { flyer, pet, right, end };
  }

  // ---- tricks ----
  function loop() {
    if (!flight) return;
    const { pet, right } = flight;
    const r = pet.getBoundingClientRect();
    berries(r.left + r.width / 2, r.top + r.height / 2, 8);
    if (looping) return;
    looping = true;
    const svg = pet.firstElementChild, flip = right ? "" : " scaleX(-1)", spin = right ? -360 : 360;
    svg.animate(
      [{ transform: `rotate(0deg)${flip}` }, { transform: `rotate(${spin}deg)${flip}` }],
      { duration: 950, easing: "cubic-bezier(.45,.05,.4,1)" },
    ).onfinish = () => { looping = false; svg.style.transformOrigin = ""; };
    svg.style.transformOrigin = "50% -10px"; // circle around a point just above her
  }

  const tidy = () => { if (!sky.childElementCount) sky.hidden = true; };

  // Strawberries pop out of a point and fall.
  function berries(x, y, n) {
    sky.hidden = false;
    for (let i = 0; i < n; i++) {
      const b = el("dragon-berry", `<svg viewBox="-12 -14 24 28" width="16" height="19">${BERRY}</svg>`);
      sky.append(b);
      const dx = rand(-70, 70), up = rand(25, 75), s = rand(.7, 1.15), turn = rand(-260, 260);
      const at = (px, py, k, r) => `translate(${(x - 8 + px).toFixed(1)}px, ${(y - 9 + py).toFixed(1)}px) rotate(${r.toFixed(0)}deg) scale(${k.toFixed(2)})`;
      b.animate([
        { transform: at(0, 0, .2, 0), opacity: 1, easing: "cubic-bezier(.2,.7,.5,1)" },
        { transform: at(dx * .55, -up, s, turn * .45), opacity: 1, offset: .38, easing: "cubic-bezier(.5,0,.9,.6)" },
        { transform: at(dx, 130, s, turn), opacity: 0 },
      ], { duration: rand(900, 1300), fill: "both" }).onfinish = (e) => { e.target.onfinish = null; e.target.cancel(); b.remove(); tidy(); };
    }
  }

  // Adding a pet to the watchlist pops a few strawberries out of its star. Capture phase, so this
  // sees the star before the page's own handler flips it.
  document.addEventListener("click", (e) => {
    const star = e.target.closest?.("button.star");
    if (!star || star.classList.contains("on") || stopped) return;
    const r = star.getBoundingClientRect();
    berries(r.left + r.width / 2, r.top + r.height / 2, 5);
  }, true);

  rest(FIRST_FLIGHT_MS);
}
