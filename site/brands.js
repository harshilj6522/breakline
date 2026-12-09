/* The makers strip after the FAQ: one row of logos, no fuse/contactor split. Rebuilt on every
   load from library.json, so a part from a new maker shows up here with no page edit; the row
   baked into the HTML is the fallback.
   BRANDS maps a maker, exactly as library.json writes it, to its brand: the name shown when there
   is no logo, and the logo file in brands/ when there is one (official files only, never redrawn).
   Makers that share a brand (Sensata and its Gigavac line) show once. */
(function () {
  const BRANDS = {
    "Eaton Bussmann":  { name: "Eaton", logo: "brands/eaton.svg" },
    "Mersen":          { name: "Mersen", logo: "brands/mersen.svg" },
    "LS ELECTRIC":     { name: "LS ELECTRIC", logo: "brands/ls-electric.svg" },
    "Panasonic":       { name: "Panasonic", logo: "brands/panasonic.svg" },
    "TDK":             { name: "TDK", logo: "brands/tdk.svg" },
    "TE Connectivity": { name: "TE Connectivity", logo: "brands/te.svg", tall: true },
    "Sensata":         { name: "Sensata" },
    "Sensata Gigavac": { name: "Sensata" },
    "PEC":             { name: "PEC" },
    "Hongfa":          { name: "Hongfa" },
  };
  const strip = document.querySelector("[data-brands]");
  if (!strip) return;
  const list = strip.querySelector(".brands__list");
  const src = strip.dataset.library || "library.json";
  fetch(src).then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((lib) => {
    const seen = new Map();
    for (const kind of ["fuses", "contactors"]) for (const p of lib[kind] || []) {
      const maker = (p.maker || "").trim();
      if (!maker) continue;
      const b = BRANDS[maker] || { name: maker };
      if (!seen.has(b.name)) seen.set(b.name, b);
    }
    const brands = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
    if (!brands.length) return;
    list.replaceChildren(...brands.map((b) => {
      const li = document.createElement("li");
      if (b.logo) {
        const img = document.createElement("img");
        img.src = b.logo; img.alt = b.name; img.loading = "lazy"; img.decoding = "async";
        if (b.tall) img.className = "brands__tall";
        li.append(img);
      } else {
        li.className = "brands__word"; li.textContent = b.name;
      }
      return li;
    }));
  }).catch(() => { /* keep the row written into the page */ });
})();
