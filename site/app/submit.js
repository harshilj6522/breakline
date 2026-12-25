/* "Share a part": an uploaded PDF goes to the Breakline service's /extract (worker/src/index.js), where Claude
   reads it at once; the values fill the part form for testing and the service also opens the review submission.
   A link alone goes to the plain submission (review only). No GitHub account needed either way. */
(function () {
  "use strict";
  const SUBMIT_URL = "https://breakline-submit.breakline.workers.dev";
  const MAX_PDF = 20 * 1024 * 1024;
  const form = document.getElementById("sub-form");
  if (!form) return;
  const $ = (id) => document.getElementById(id);
  const msg = (cls, text, link) => {
    const box = document.createElement("div");
    box.className = cls;
    box.textContent = text;
    if (link) {
      box.append(" ");
      const a = document.createElement("a");
      a.href = link; a.target = "_blank"; a.rel = "noopener"; a.textContent = "Follow its progress";
      box.append(a, ".");
    }
    $("sub-msg").replaceChildren(box);
  };
  const invalid = (id, bad) => $(id).setAttribute("aria-invalid", String(bad));

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = $("sub-url").value.trim(), kind = $("sub-kind").value, file = $("sub-pdf").files[0];
    const badUrl = url !== "" && !/^https:\/\/\S+$/i.test(url);
    invalid("sub-url", badUrl || (!url && !file)); invalid("sub-pdf", !url && !file); invalid("sub-kind", !kind);
    if (!url && !file) return msg("warn", "Upload the PDF or paste a link to it.");
    if (badUrl) return msg("warn", "The link must start with https://.");
    if (file && !/\.pdf$/i.test(file.name) && file.type !== "application/pdf") return msg("warn", "The file must be a PDF.");
    if (file && file.size > MAX_PDF) return msg("warn", "The PDF is larger than 20 MB. Upload the single-product datasheet rather than a full catalogue.");
    if (!kind) return msg("warn", "Choose the part type.");
    const token = form.querySelector('[name="cf-turnstile-response"]')?.value;
    if (!token) return msg("warn", "Tick the \"I'm human\" check first.");

    const data = new FormData();
    data.append("url", url); data.append("kind", kind); data.append("parts", $("sub-parts").value);
    data.append("name", $("sub-name").value); data.append("notes", $("sub-notes").value); data.append("turnstile", token);
    if (file) data.append("pdf", file, file.name);

    $("sub-send").disabled = true;
    msg("note", file ? "Claude is reading the datasheet. This takes about a minute…" : "Sending…");
    try {
      const r = await fetch(SUBMIT_URL + (file ? "/extract" : ""), { method: "POST", body: data });
      const out = await r.json().catch(() => ({}));
      if (!r.ok || !out.ok) throw new Error(out.error || "The submission couldn't be sent. Please try again.");
      form.reset();
      if (file) {
        const n = out.parts.length;
        msg("ok", `Claude read ${n} part${n === 1 ? "" : "s"}. Check the values below against the datasheet, then add the part to your checks.` +
          (out.number ? ` A maintainer is also reviewing it for the shared library (#${out.number}).` : ""), out.url);
        document.dispatchEvent(new CustomEvent("breakline:parts", { detail: out }));
      } else {
        msg("ok", `Thanks! Submission #${out.number} received. Claude is reading the datasheet now, and the part goes live once a maintainer has checked the values. Upload the PDF instead to test the part straight away.`, out.url);
      }
    } catch (err) {
      msg("err", err.message || "The submission couldn't be sent. Check your connection and try again.");
    } finally {
      $("sub-send").disabled = false;
      if (window.turnstile) window.turnstile.reset();
    }
  });
})();
