// Breakline datasheet submissions without a GitHub account.
// The website form posts here (a PDF upload, a link, or both). This checks the "I'm human" token,
// validates the fields, keeps an uploaded PDF in private temporary storage, and opens a
// "Submit a datasheet" issue on GitHub with a key only this service holds. The datasheet workflow
// (.github/workflows/datasheet.yml) then has Claude read the PDF and opens a pull request for review.
// POST /extract does the same for an uploaded PDF but has Claude read it straight away, so the person can
// test the part at once; the answer is kept with the upload and the workflow reuses it instead of paying twice.
//
// Secrets (set with `npx wrangler secret put NAME`, never in code):
//   GITHUB_TOKEN      fine-grained token: breakline repo only, Issues read and write
//   TURNSTILE_SECRET  secret key of the Cloudflare Turnstile widget
//   FILE_SECRET       shared with the GitHub workflow, which uses it to fetch and delete uploads
//   ANTHROPIC_API_KEY Claude API key for /extract (set a monthly spend limit in the Claude Console)
// Storage: UPLOADS (Workers KV). Each upload expires after 7 days even if it's never fetched.
import Anthropic, { toFile } from "@anthropic-ai/sdk";
import { schema, prompt, toPart } from "./extract.js";

const REPO = "harshilj6522/breakline";
const READS_PER_DAY = 3;   // instant Claude reads per visitor (IP) per day: each one costs API money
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

// GET or DELETE /file/<key>, GET /answer/<key>: only the GitHub workflow, with FILE_SECRET.
async function serveFile(request, env, key) {
  const auth = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!KEY_RE.test(key) || !sameSecret(auth, env.FILE_SECRET)) return new Response("Not found", { status: 404 });
  if (request.method === "DELETE") { await Promise.all([env.UPLOADS.delete(key), env.UPLOADS.delete(`ans:${key}`)]); return new Response(null, { status: 204 }); }
  if (new URL(request.url).pathname.startsWith("/answer/")) {
    const ans = await env.UPLOADS.get(`ans:${key}`);
    return ans ? new Response(ans, { headers: { "Content-Type": "application/json" } }) : new Response("Not found", { status: 404 });
  }
  const pdf = await env.UPLOADS.get(key, "arrayBuffer");
  return pdf ? new Response(pdf, { headers: { "Content-Type": "application/pdf" } }) : new Response("Not found", { status: 404 });
}

// Reads and checks the shared form fields; returns { error } or the fields.
async function readForm(request, env, origin) {
  if (!ALLOWED_ORIGINS.includes(origin)) return { status: 403, error: "Submissions are only accepted from the Breakline site." };
  let f;
  try { f = await request.formData(); } catch { return { error: "The form data couldn't be read." }; }
  const url = String(f.get("url") ?? "").trim();
  const kind = String(f.get("kind") ?? "").toLowerCase();
  const file = f.get("pdf");
  const hasFile = file && typeof file === "object" && file.size > 0;
  if (url && !/^https:\/\/[^\s<>"]{4,490}$/.test(url)) return { error: "The link must start with https://." };
  if (!url && !hasFile) return { error: "Upload the PDF or paste a link to it." };
  if (kind !== "fuse" && kind !== "contactor") return { error: "Choose Fuse or Contactor." };
  if (hasFile && file.size > MAX_PDF) return { error: "The PDF is larger than 20 MB. Upload the single-product datasheet rather than a full catalogue." };
  const parts = clean(f.get("parts"), 200), name = clean(f.get("name"), 80), notes = clean(f.get("notes"), 1000, false);
  if (!(await humanCheck(String(f.get("turnstile") ?? ""), request.headers.get("CF-Connecting-IP"), env.TURNSTILE_SECRET)))
    return { error: "The \"I'm human\" check didn't pass. Tick it again and resubmit." };
  let bytes = null;
  if (hasFile) {
    bytes = await file.arrayBuffer();
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") return { error: "That file isn't a PDF." };
  }
  return { url, kind, parts, name, notes, bytes };
}

async function openIssue(env, { url, kind, parts, name, notes }, key, read) {
  const Kind = kind === "fuse" ? "Fuse" : "Contactor";
  const body = [
    "### Datasheet link", "", url || "_No response_", "",
    "### Uploaded PDF", "", key || "_No response_", "",
    "### Part type", "", Kind, "",
    "### Part number(s)", "", parts || "_No response_", "",
    "### Notes", "", notes || "_No response_", "",
    "---",
    `Submitted through the Breakline website${name ? ` by ${name}` : ""}.` +
      (key ? " The uploaded PDF is held privately and deleted once Claude has read it." : "") +
      (read ? " Claude already read it on the website (the submitter is testing the values); the review reuses that reading." : ""),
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
  if (!gh.ok) { console.log("GitHub error", gh.status, await gh.text()); return null; }
  return gh.json();
}

async function submit(request, env, origin) {
  const f = await readForm(request, env, origin);
  if (f.error) return reply(origin, f.status || 400, { error: f.error });
  let key = "";
  if (f.bytes) { key = crypto.randomUUID(); await env.UPLOADS.put(key, f.bytes, { expirationTtl: UPLOAD_TTL_S }); }
  const issue = await openIssue(env, f, key, false);
  if (!issue) {
    if (key) await env.UPLOADS.delete(key);
    return reply(origin, 502, { error: "The submission couldn't be saved right now. Please try again in a few minutes." });
  }
  return reply(origin, 200, { ok: true, number: issue.number, url: issue.html_url });
}

// Claude reads the PDF now. Same schema and prompt as scripts/extract_datasheet.py.
async function askClaude(env, bytes, kind, parts) {
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const label = kind === "fuse" ? "fuse" : "contactor (main relay)";
  const which = parts ? `the ${kind} part(s) ${parts}` : `every ${kind} part in this document (at most 20)`;
  // Files API: the PDF goes up as raw bytes, so the Worker never base64-encodes it
  const file = await client.files.upload({ file: await toFile(bytes, "datasheet.pdf", { type: "application/pdf" }), expires_in_seconds: 3600 });
  try {
    const msg = await client.messages.stream({
      model: "claude-opus-5-5",
      max_tokens: 32000,
      output_config: { effort: "high", format: { type: "json_schema", schema: schema(kind) } },
      messages: [{ role: "user", content: [
        { type: "document", source: { type: "file", file_id: file.id } },
        { type: "text", text: prompt(label, which) },
      ] }],
    }).finalMessage();
    if (msg.stop_reason === "refusal") throw new Error("Claude declined to read this document.");
    if (msg.stop_reason === "max_tokens") throw new Error("The answer was cut off. Name the part numbers you want and try again.");
    return JSON.parse(msg.content.find((b) => b.type === "text").text);
  } finally {
    await client.files.delete(file.id).catch(() => {});
  }
}

async function extract(request, env, origin) {
  const f = await readForm(request, env, origin);
  if (f.error) return reply(origin, f.status || 400, { error: f.error });
  if (!f.bytes) return reply(origin, 400, { error: "Upload the PDF to test the part straight away. A link alone is sent for review only." });
  const day = new Date().toISOString().slice(0, 10), rl = `rl:${request.headers.get("CF-Connecting-IP") || "?"}:${day}`;
  const used = +(await env.UPLOADS.get(rl)) || 0;
  if (used >= READS_PER_DAY) return reply(origin, 429, { error: `You've used today's ${READS_PER_DAY} instant reads. Try again tomorrow, or submit the datasheet for review.` });
  await env.UPLOADS.put(rl, String(used + 1), { expirationTtl: 2 * 86400 });

  let answer;
  try { answer = await askClaude(env, f.bytes, f.kind, f.parts); }
  catch (e) {
    console.log("Claude error", e && e.message);
    const own = e instanceof Error && !(e instanceof Anthropic.APIError);
    return reply(origin, 502, { error: own ? e.message : "Claude couldn't read the datasheet right now. Please try again in a few minutes." });
  }
  if (!answer.is_datasheet) return reply(origin, 422, { error: `Claude says this document isn't a ${f.kind} datasheet.` });
  if (!answer.parts.length) return reply(origin, 422, { error: "Claude found no parts in this datasheet. Check the part numbers." });

  const key = crypto.randomUUID();
  await Promise.all([env.UPLOADS.put(key, f.bytes, { expirationTtl: UPLOAD_TTL_S }),
    env.UPLOADS.put(`ans:${key}`, JSON.stringify(answer), { expirationTtl: UPLOAD_TTL_S })]);
  const issue = await openIssue(env, f, key, true);   // review for the shared library; testing works even if this fails
  const title = (answer.document_title || "").trim() || "Datasheet";
  return reply(origin, 200, { ok: true, kind: f.kind, number: issue?.number, url: issue?.html_url,
    parts: answer.parts.map((p) => toPart(p, f.kind, title, f.url)) });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const path = new URL(request.url).pathname;
    if (path.startsWith("/file/") && (request.method === "GET" || request.method === "DELETE"))
      return serveFile(request, env, path.slice(6));
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (path.startsWith("/answer/") && request.method === "GET") return serveFile(request, env, path.slice(8));
    if (request.method !== "POST") return reply(origin, 405, { error: "Use the form on the Breakline site." });
    return path === "/extract" ? extract(request, env, origin) : submit(request, env, origin);
  },
};
