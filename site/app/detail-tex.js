/* Typesets the engine's plain-text result strings ("I_sc = 10.13 kA, x1.2 margin = 12.15 kA; ...")
   for display: each run of quantities, symbols and operators becomes one KaTeX expression, words stay
   text. engine.js keeps plain text so it stays a line-for-line port of the Python checks. */
(function (root) {
  "use strict";
  const SYM = { I_sc: "I_{\\mathrm{sc}}", I_RMS: "I_{\\mathrm{RMS}}", Ib: "I_b", It: "I_t", Kt: "K_t", Ke: "K_e", Kv: "K_v",
    Ka: "K_a", Kb: "K_b", tau: "\\tau", k2S2: "k^2S^2", I2t: "I^2t", "K²S²": "K^2S^2", "ΔT": "\\Delta T", "I²R": "I^2R", "I²t": "I^2t" };
  const UNIT = { kA: "\\mathrm{kA}", A2s: "\\mathrm{A^2s}", "A²s": "\\mathrm{A^2s}", "°C": "{}^{\\circ}\\mathrm{C}", J: "\\mathrm{J}", mm2: "\\mathrm{mm^2}", "mm²": "\\mathrm{mm^2}", mm: "\\mathrm{mm}", K: "\\mathrm{K}", W: "\\mathrm{W}", ms: "\\mathrm{ms}", min: "\\mathrm{min}",
    A: "\\mathrm{A}", V: "\\mathrm{V}", s: "\\mathrm{s}", C: "{}^{\\circ}\\mathrm{C}", "%": "\\%" };
  const OP = { "<=": "\\le", ">=": "\\ge", "<": "<", ">": ">", "=": "=", "+": "+", "→": "\\to", "^2": "^2", "@": "\\text{ @ }" };
  // one token at a time; order matters (longest first)
  const RE = new RegExp([
    "(?<sym>\\b(?:I_sc|I_RMS|Ib|It|Kt|Ke|Kv|Ka|Kb|tau|k2S2|I2t)\\b|\\b[GBK](?= \\d)|(?<![\\w²])(?:K²S²|ΔT|I²R|I²t)(?![\\w²]))",
    // a number never starts inside a word ("EVR40-550", "STEV400A"), except after a multiply x or a range dash
    "(?<num>(?:(?<![\\w.-])|(?<=(?<![A-Za-z])x)|(?<=(?<![\\w.-])\\d[\\d,.]*-))\\d[\\d,]*(?:\\.\\d+)?(?:e[+-]?\\d+)?)(?:(?<sp> ?)(?<unit>kA|A²s|A2s|mm2|mm²|mm|ms|min|°C|A|V|s|C|J|K|W|%)(?![A-Za-z0-9²³]))?",
    "(?<times>(?<![A-Za-z])x(?= ?[\\d(A-Z])|×(?= ?[\\d(A-Z]))",
    "(?<op><=|>=|\\^2|[<>=+@→])",
    "(?<open>\\()", "(?<close>\\))", "(?<dash>-(?=\\d))",
  ].join("|"), "y");

  const numTex = (n) => {
    const [m, e] = n.split("e");
    const t = m.replace(/,/g, "{,}");
    return e == null ? t : `${t}\\times10^{${String(+e)}}`;
  };

  const VB_OPEN = "\u2045", VB_CLOSE = "\u2046";
  // a math token at pos, or null; "(" counts only when a value follows it
  function tokenAt(s, pos) {
    RE.lastIndex = pos; const m = RE.exec(s);
    if (!m || !m.groups.open) return m;
    RE.lastIndex = pos + 1; const nx = RE.exec(s);
    return nx && (nx.groups.num || nx.groups.sym) ? m : null;
  }

  // [{text}] | [{tex}] segments
  function segments(s) {
    const out = []; let text = "", run = [], depth = 0, i = 0, hasVal = false;
    const flush = () => {
      if (!run.length) return;
      if (depth > 0) {
        // an unclosed "(" splits the run: "112 A (10 min window)" -> math, "(", math, text
        let d = 0, cut = -1;
        for (let j = run.length - 1; j >= 0; j--) { if (run[j].k === "close") d++; else if (run[j].k === "open") { if (d) d--; else { cut = j; break; } } }
        const head = run.slice(0, cut), tail = run.slice(cut + 1);
        run = head; depth = 0; hasVal = head.some((r) => r.k === "num" || r.k === "sym"); flush();
        text += head.length ? " (" : "(";
        run = tail; depth = 0; hasVal = tail.some((r) => r.k === "num" || r.k === "sym"); flush();
        return;
      }
      if (hasVal) {
        // an unmatched ")" at the end belongs to the sentence, e.g. "(period 29.4 min)"
        let trail = "";
        while (depth < 0 && run.length && run[run.length - 1].k === "close") { trail = ")" + trail; run.pop(); depth++; }
        // a bare number after a reference word ("Eaton Part 3", "Fig. 8", "p. 7") stays text; every other number is typeset
        if (run.length === 1 && run[0].k === "num" && /^[\d,.]+$/.test(run[0].raw) && /\b(?:Part|Fig\.?|Table|pp?\.)\s*$/i.test(text)) { text += run[0].raw + trail; run = []; depth = 0; hasVal = false; return; }
        if (text) out.push({ text });
        out.push({ tex: run.map((r) => r.t).join(" ") });
        text = trail;
      } else text += run.map((r) => r.raw).join(" ");
      run = []; depth = 0; hasVal = false;
    };
    while (i < s.length) {
      if (s[i] === VB_OPEN) {   // verbatim text, e.g. a part name
        flush(); const j = s.indexOf(VB_CLOSE, i + 1), e = j < 0 ? s.length : j;
        text += s.slice(i + 1, e); i = e + 1; continue;
      }
      if (s[i] === " " && run.length) {
        if (tokenAt(s, i + 1)) { i++; continue; }   // a space stays inside a run only if a math token follows
        flush(); text += " "; i++; continue;
      }
      const m = tokenAt(s, i);
      if (!m) { flush(); text += s[i++]; continue; }
      const g = m.groups; let t, k = "op";
      const prev = run.length ? run[run.length - 1].k : null;
      if (g.sym) { t = SYM[g.sym] || g.sym; hasVal = true; k = "sym"; }
      else if (g.num) { t = (prev === "sym" ? "\\, " : "") + numTex(g.num) + (g.unit ? `\\,${UNIT[g.unit]}` : ""); hasVal = true; k = "num"; }
      else if (g.times) t = "\\times";
      else if (g.op) t = OP[g.op];
      else if (g.open) { t = "("; depth++; k = "open"; }
      else if (g.close) {
        if (!run.length) { text += ")"; i++; continue; }
        t = ")"; depth--; k = "close";
      }
      else if (g.dash) t = "\\text{–}";
      run.push({ t, raw: m[0], k });
      i += m[0].length;
    }
    flush();
    if (text) out.push({ text });
    return out;
  }

  const cache = new Map();
  function texHTML(tex) {
    if (!cache.has(tex)) cache.set(tex, root.katex.renderToString(tex, { throwOnError: false, output: "htmlAndMathml" }));
    return cache.get(tex);
  }

  // Returns an element whose text runs are text nodes and whose math runs are KaTeX; plain text without KaTeX.
  function richDetail(s, tag = "span") {
    const box = document.createElement(tag);
    if (!root.katex || !s) { box.textContent = s || ""; return box; }
    for (const seg of segments(String(s))) {
      if (seg.text != null) box.append(seg.text);
      else { const m = document.createElement("span"); m.className = "dx"; m.innerHTML = texHTML(seg.tex); box.append(m); }
    }
    return box;
  }

  // wraps text that must stay verbatim (part names) inside a string passed to richDetail
  const verbatim = (t) => VB_OPEN + String(t).replace(/[\u2045\u2046]/g, "") + VB_CLOSE;
  root.DetailTex = { richDetail, segments, verbatim };
})(typeof self !== "undefined" ? self : this);
