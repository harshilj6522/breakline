#!/usr/bin/env node
// Pre-renders every equation on the site with KaTeX, so pages show typeset maths with no runtime script.
// Each equation cell carries its LaTeX in data-tex="..."; this replaces the cell's contents with KaTeX HTML
// (plus MathML for screen readers). Edit the data-tex value, then run:
//   npx -y -p katex@0.16 node scripts/render_math.js      (or: npm i katex, then node scripts/render_math.js)
// Re-running is safe: it always renders from data-tex.
const fs = require('fs');
const path = require('path');

let katex;
try { katex = require('katex'); } catch {
  console.error('katex is not installed. Run: npx -y -p katex@0.16 node scripts/render_math.js');
  process.exit(1);
}

const root = path.join(__dirname, '..', 'site');
const files = ['index.html', 'app/checker.html'];
const unescape = s => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
// the cell's closing tag never appears inside KaTeX output, so a lazy match ends at the cell's own close
const cell = /(<(p|td|var)\b[^>]*\sdata-tex="([^"]*)"[^>]*>)([\s\S]*?)(<\/\2>)/g;

let total = 0;
for (const rel of files) {
  const file = path.join(root, rel);
  const src = fs.readFileSync(file, 'utf8');
  let n = 0;
  const out = src.replace(cell, (m, open, tag, tex, _inner, close) => {
    n++;
    // homepage cards show one equation each, centred and full size; table cells stay inline
    const display = /class="fxm/.test(open);
    const html = katex.renderToString(unescape(tex), { displayMode: display, throwOnError: true, output: 'htmlAndMathml', strict: 'ignore' });
    return open + html + close;
  });
  fs.writeFileSync(file, out);
  console.log(`${rel}: ${n} equations`);
  total += n;
}
console.log(`rendered ${total} equations`);
