// Runs every fuse/contactor pair in site/app/library.json through the Breakline engine against the
// reference pack, so a malformed part fails here instead of breaking the checker for everyone.
// Usage: node scripts/check_library.js
const path = require("path");
const E = require(path.join(__dirname, "..", "site", "app", "engine.js"));
const lib = require(path.join(__dirname, "..", "site", "app", "library.json"));

const { pack, criteria } = lib.reference;
let pairs = 0;
const bad = [];
for (const f of lib.fuses) {
  for (const c of lib.contactors) {
    try {
      const rows = E.runAll(pack, f, c, criteria, null);
      if (!Array.isArray(rows) || rows.some((r) => !r || !r.status)) throw new Error("engine returned no result rows");
      pairs++;
    } catch (e) {
      bad.push(`${f.part} + ${c.part}: ${e.message}`);
    }
  }
}
if (bad.length) {
  console.error(`${bad.length} pair(s) failed:\n` + bad.slice(0, 20).join("\n"));
  process.exit(1);
}
console.log(`OK: ${pairs} fuse/contactor pairs run through the engine.`);
