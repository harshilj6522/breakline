// Breakline datasheet submissions without a GitHub account.
// The website form posts here (a PDF upload, a link, or both). This checks the "I'm human" token,
// validates the fields, keeps an uploaded PDF in private temporary storage, and opens a
// "Submit a datasheet" issue on GitHub with a key only this service holds. The datasheet workflow
// (.github/workflows/datasheet.yml) then has Claude read the PDF and opens a pull request for review.
//
// Secrets (set with `npx wrangler secret put NAME`, never in code):
//   GITHUB_TOKEN      fine-grained token: breakline repo only, Issues read and write
//   TURNSTILE_SECRET  secret key of the Cloudflare Turnstile widget
//   FILE_SECRET       shared with the GitHub workflow, which uses it to fetch and delete uploads
// Storage: UPLOADS (Workers KV). Each upload expires after 7 days even if it's never fetched.
const REPO = "harshilj6522/breakline";
const ALLOWED_ORIGINS = ["https://breakline.dev", "https://www.breakline.dev", "https://harshilj6522.github.io", "http://localhost:8765"];
const MAX_PDF = 20 * 1024 * 1024;
const UPLOAD_TTL_S = 7 * 24 * 3600;
const KEY_RE = /^[0-9a-f-]{36}$/;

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

// Constant-time comparison for the workflow's shared secret.
function sameSecret(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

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

// GET or DELETE /file/<key>: only the GitHub workflow, with FILE_SECRET.
async function serveFile(request, env, key) {
  const auth = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!KEY_RE.test(key) || !sameSecret(auth, env.FILE_SECRET)) return new Response("Not found", { status: 404 });
  if (request.method === "DELETE") { await env.UPLOADS.delete(key); return new Response(null, { status: 204 }); }
  const pdf = await env.UPLOADS.get(key, "arrayBuffer");
  return pdf ? new Response(pdf, { headers: { "Content-Type": "application/pdf" } }) : new Response("Not found", { status: 404 });
}

async function submit(request, env, origin) {
  if (!ALLOWED_ORIGINS.includes(origin)) return reply(origin, 403, { error: "Submissions are only accepted from the Breakline site." });
  let f;
  try { f = await request.formData(); } catch { return reply(origin, 400, { error: "The form data couldn't be read." }); }

  const url = String(f.get("url") ?? "").trim();
  const kind = String(f.get("kind") ?? "").toLowerCase();
  const file = f.get("pdf");
  const hasFile = file && typeof file === "object" && file.size > 0;
  if (url && !/^https:\/\/[^\s<>"]{4,490}$/.test(url)) return reply(origin, 400, { error: "The link must start with https://." });
  if (!url && !hasFile) return reply(origin, 400, { error: "Upload the PDF or paste a link to it." });
  if (kind !== "fuse" && kind !== "contactor") return reply(origin, 400, { error: "Choose Fuse or Contactor." });
  if (hasFile && file.size > MAX_PDF) return reply(origin, 400, { error: "The PDF is larger than 20 MB. Upload the single-product datasheet rather than a full catalogue." });
  const parts = clean(f.get("parts"), 200), name = clean(f.get("name"), 80), notes = clean(f.get("notes"), 1000, false);

  if (!(await humanCheck(String(f.get("turnstile") ?? ""), request.headers.get("CF-Connecting-IP"), env.TURNSTILE_SECRET)))
    return reply(origin, 400, { error: "The \"I'm human\" check didn't pass. Tick it again and resubmit." });

  let key = "";
  if (hasFile) {
    const bytes = await file.arrayBuffer();
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") return reply(origin, 400, { error: "That file isn't a PDF." });
    key = crypto.randomUUID();
    await env.UPLOADS.put(key, bytes, { expirationTtl: UPLOAD_TTL_S });
  }

  const Kind = kind === "fuse" ? "Fuse" : "Contactor";
  const body = [
    "### Datasheet link", "", url || "_No response_", "",
    "### Uploaded PDF", "", key || "_No response_", "",
    "### Part type", "", Kind, "",
    "### Part number(s)", "", parts || "_No response_", "",
    "### Notes", "", notes || "_No response_", "",
    "---",
    `Submitted through the Breakline website${name ? ` by ${name}` : ""}.` +
      (key ? " The uploaded PDF is held privately and deleted once Claude has read it." : ""),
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
    if (key) await env.UPLOADS.delete(key);
    return reply(origin, 502, { error: "The submission couldn't be saved right now. Please try again in a few minutes." });
  }
  const issue = await gh.json();
  return reply(origin, 200, { ok: true, number: issue.number, url: issue.html_url });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const path = new URL(request.url).pathname;
    if (path.startsWith("/file/") && (request.method === "GET" || request.method === "DELETE"))
      return serveFile(request, env, path.slice(6));
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== "POST") return reply(origin, 405, { error: "Use the form on the Breakline site." });
    return submit(request, env, origin);
  },
};
