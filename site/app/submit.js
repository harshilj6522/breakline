/* "Add a part for everyone": sends a datasheet link to the Breakline submission service
   (worker/src/index.js), which opens the GitHub submission so people don't need a GitHub account. */
(function () {
  "use strict";
  const SUBMIT_URL = "https://breakline-submit.breakline.workers.dev";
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

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = $("sub-url").value.trim(), kind = $("sub-kind").value;
    const bad = [];
    if (!/^https:\/\/\S+$/i.test(url)) bad.push("a datasheet link starting with https://");
    if (!kind) bad.push("the part type");
    $("sub-url").setAttribute("aria-invalid", String(bad.length > 0 && !/^https:\/\/\S+$/i.test(url)));
    $("sub-kind").setAttribute("aria-invalid", String(!kind && bad.length > 0));
    if (bad.length) return msg("warn", `Add ${bad.join(" and ")}.`);
    const token = form.querySelector('[name="cf-turnstile-response"]')?.value;
    if (!token) return msg("warn", "Tick the \"I'm human\" check first.");

    $("sub-send").disabled = true;
    msg("note", "Sending…");
    try {
      const r = await fetch(SUBMIT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url, kind, parts: $("sub-parts").value, name: $("sub-name").value, notes: $("sub-notes").value, turnstile: token }),
      });
      const out = await r.json().catch(() => ({}));
      if (!r.ok || !out.ok) throw new Error(out.error || "The submission couldn't be sent. Please try again.");
      form.reset();
      msg("ok", `Thanks! Submission #${out.number} received. Claude is reading the datasheet now, and the part goes live once a maintainer has checked the values.`, out.url);
    } catch (err) {
      msg("err", err.message || "The submission couldn't be sent. Check your connection and try again.");
    } finally {
      $("sub-send").disabled = false;
      if (window.turnstile) window.turnstile.reset();
    }
  });
})();
