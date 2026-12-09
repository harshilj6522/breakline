// Breakline datasheet submissions without a GitHub account.
// The website form posts here; this checks the "I'm human" token, validates the fields, and opens a
// "Submit a datasheet" issue on GitHub with a key only this service holds. The datasheet workflow
// (.github/workflows/datasheet.yml) then has Claude read the PDF and opens a pull request for review.
//
// Secrets (set with `npx wrangler secret put NAME`, never in code):
//   GITHUB_TOKEN      fine-grained token: breakline repo only, Issues read and write
//   TURNSTILE_SECRET  secret key of the Cloudflare Turnstile widget
const REPO = "harshilj6522/breakline";
const ALLOWED_ORIGINS = ["https://harshilj6522.github.io", "http://localhost:8765"];

const cors = (origin) => ({
  "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Vary": "Origin",
});
const reply = (origin, status, data) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...cors(origin) } });

// Text from the form goes into a public GitHub issue: keep it on one line where it should be, stop it
// faking the form's "### " headings, and stop @mentions from notifying GitHub users.
const clean = (v, max, oneLine = true) => {
  let s = String(v ?? "").slice(0, max).replace(/\r/g, "");
  if (oneLine) s = s.replace(/\s+/g, " ");
  return s.replace(/^\s*#+/gm, "").replace(/@/g, "@​").trim();
};

async function humanCheck(token, ip, secret) {
  if (!token) return false;
  const form = new FormData();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  const out = await r.json();
  return out.success === true;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== "POST") return reply(origin, 405, { error: "Use the form on the Breakline site." });
    if (!ALLOWED_ORIGINS.includes(origin)) return reply(origin, 403, { error: "Submissions are only accepted from the Breakline site." });

    let f;
    try { f = await request.json(); } catch { return reply(origin, 400, { error: "The form data couldn't be read." }); }

    const url = String(f.url ?? "").trim();
    const kind = String(f.kind ?? "").toLowerCase();
    if (!/^https:\/\/[^\s<>"]{4,490}$/.test(url)) return reply(origin, 400, { error: "The datasheet link must start with https:// and point to the PDF." });
    if (kind !== "fuse" && kind !== "contactor") return reply(origin, 400, { error: "Choose Fuse or Contactor." });
    const parts = clean(f.parts, 200), name = clean(f.name, 80), notes = clean(f.notes, 1000, false);

    if (!(await humanCheck(f.turnstile, request.headers.get("CF-Connecting-IP"), env.TURNSTILE_SECRET)))
      return reply(origin, 400, { error: "The \"I'm human\" check didn't pass. Tick it again and resubmit." });

    const Kind = kind === "fuse" ? "Fuse" : "Contactor";
    const body = [
      "### Datasheet link", "", url, "",
      "### Part type", "", Kind, "",
      "### Part number(s)", "", parts || "_No response_", "",
      "### Notes", "", notes || "_No response_", "",
      "---", `Submitted through the Breakline website${name ? ` by ${name}` : ""}.`,
    ].join("\n");

    const gh = await fetch(`https://api.github.com/repos/${REPO}/issues`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "breakline-submit",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: `Datasheet: ${parts || Kind} (website)`, body, labels: ["datasheet", "from-website"] }),
    });
    if (!gh.ok) {
      console.log("GitHub error", gh.status, await gh.text());
      return reply(origin, 502, { error: "The submission couldn't be saved right now. Please try again in a few minutes." });
    }
    const issue = await gh.json();
    return reply(origin, 200, { ok: true, number: issue.number, url: issue.html_url });
  },
};
