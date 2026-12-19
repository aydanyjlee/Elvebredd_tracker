// Shared loader for the style mockups: real numbers from data/index.json.
export async function load() {
  const d = await (await fetch("../data/index.json")).json();
  const P = d.pets;
  const v = (p) => p.currentValue ?? 0;
  return {
    d, P,
    img: (p) => "https://elvebredd.com" + encodeURI(p.image),
    byVal: [...P].sort((a, b) => v(b) - v(a)),
    gain: P.filter((p) => p.change7dAbs > 0).sort((a, b) => b.change7dAbs - a.change7dAbs),
    lose: P.filter((p) => p.change7dAbs < 0).sort((a, b) => a.change7dAbs - b.change7dAbs),
    types: ["pets", "eggs", "vehicles", "pet wear", "food", "other", "gifts", "strollers", "toys", "stickers"]
      .map((t) => [t, P.filter((p) => p.type === t).length]),
    nf: new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 }),
    pct: (n) => n == null ? "—" : (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n).toFixed(1) + "%",
    cls: (n) => n > 0 ? "up" : n < 0 ? "dn" : "flat",
    label: { pets: "Pets", eggs: "Eggs", vehicles: "Vehicles", "pet wear": "Pet Wear", food: "Food", other: "Others", gifts: "Gifts", strollers: "Strollers", toys: "Toys", stickers: "Stickers" },
    mascot: "https://elvebredd.com/images/pets/Strawberry%20Shortcake%20Bat%20Dragon.png",
  };
}
