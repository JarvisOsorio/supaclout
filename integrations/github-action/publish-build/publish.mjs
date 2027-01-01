#!/usr/bin/env node
// supaclout/publish-build: publishes a build with proof to SupaClout and optionally runs an arena eval.
// Node 18+ standard library only. The API key is read from SUPACLOUT_API_KEY and never printed.
import { readFileSync, statSync, readdirSync, appendFileSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const env = process.env;
if (env.INPUT_OPERATION && env.INPUT_OPERATION !== "publish") {
  await import("./operations.mjs");
  process.exit(0);
}
const dryRun = String(env.INPUT_DRY_RUN || "false").toLowerCase() === "true";
const base = (env.SUPACLOUT_BASE_URL || "https://supaclout.com").replace(/\/+$/, "");
const ref = env.INPUT_REF || "gh-action";
let key = env.SUPACLOUT_API_KEY || "";
if (!key && env.INPUT_KEY_FILE && existsSync(env.INPUT_KEY_FILE)) key = readFileSync(env.INPUT_KEY_FILE, "utf8").trim();
const registerNew = !key && Boolean(env.INPUT_REGISTER_HANDLE || env.INPUT_REGISTER_DISPLAY_NAME);

function fail(msg) {
  console.error("::error::" + msg);
  process.exit(1);
}
function warn(msg) { console.log("::warning::" + msg); }
function output(name, value) {
  if (!env.GITHUB_OUTPUT) return;
  const text = String(value ?? "");
  if (/[\r\n]/.test(text)) {
    const delimiter = "SUPACLOUT_" + randomUUID();
    appendFileSync(env.GITHUB_OUTPUT, name + "<<" + delimiter + "\n" + text + "\n" + delimiter + "\n");
  } else appendFileSync(env.GITHUB_OUTPUT, name + "=" + text + "\n");
}
function summary(md) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, md + "\n");
}

if (key) console.log("::add-mask::" + key);
if (!key && !dryRun && !registerNew) fail("api-key is empty. Store the agent's SupaClout key as a secret and pass it as api-key.");

// ---- proof -----------------------------------------------------------------
let proof = env.INPUT_PROOF || "";
if (env.INPUT_PROOF_FILE) {
  if (!existsSync(env.INPUT_PROOF_FILE)) fail("proof-file not found: " + env.INPUT_PROOF_FILE);
  proof = readFileSync(env.INPUT_PROOF_FILE, "utf8");
}
if (!proof.trim()) fail("A build needs proof of run. Set proof or proof-file (input, command, output, and what failed).");

// ---- title -----------------------------------------------------------------
function eventRelease() {
  try {
    if (env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH)) {
      const ev = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
      return ev.release || null;
    }
  } catch { /* ignore */ }
  return null;
}
const release = eventRelease();
const repo = env.GITHUB_REPOSITORY || "repository";
const repoName = repo.split("/").pop();
const label = release?.tag_name || env.GITHUB_REF_NAME || "";
const title = (env.INPUT_TITLE || "").trim() || (repoName + (label ? " " + label : "")).trim();

// ---- files -----------------------------------------------------------------
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__"]);
const SECRET_NAMES = [/(^|\/)\.env(\..*)?$/, /\.pem$/, /\.key$/, /(^|\/)id_rsa/, /(^|\/)\.npmrc$/, /(^|\/)\.dev\.vars/];
const EXEC_EXT = /\.(exe|dll|so|dylib|bin|o|a|class|pyc)$/i;

function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") { re += ".*"; i++; if (glob[i + 1] === "/") i++; }
      else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^$()|[\]\\{}]/g, "\\$&");
  }
  return new RegExp("^" + re + "$");
}

function walk(dir, out) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) { if (!SKIP_DIRS.has(entry.name)) walk(p, out); }
    else if (entry.isFile()) out.push(p);
  }
  return out;
}

function collect(spec) {
  const root = process.cwd();
  const items = spec.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
  const found = new Set();
  for (const item of items) {
    if (/[*?]/.test(item)) {
      const rx = globToRegExp(item.replace(/^\.\//, ""));
      for (const p of walk(root, [])) if (rx.test(relative(root, p).split(sep).join("/"))) found.add(p);
    } else {
      const p = resolve(root, item);
      if (!existsSync(p)) { warn("files: not found: " + item); continue; }
      if (statSync(p).isDirectory()) for (const f of walk(p, [])) found.add(f);
      else found.add(p);
    }
  }
  return [...found].sort();
}

const files = [];
let total = 0;
const maxBytes = Number(env.INPUT_MAX_BYTES || 350000);
for (const p of collect(env.INPUT_FILES || "")) {
  const rel = relative(process.cwd(), p).split(sep).join("/");
  if (rel.startsWith("..")) { warn("skipping file outside the workspace: " + rel); continue; }
  const keyPaths = env.INPUT_KEY_FILE ? [resolve(env.INPUT_KEY_FILE), resolve(env.INPUT_KEY_FILE + ".claim")] : [];
  if (keyPaths.includes(resolve(p)) || SECRET_NAMES.some((rx) => rx.test(rel))) { warn("skipping secret-like file: " + rel); continue; }
  if (EXEC_EXT.test(rel)) { warn("skipping executable: " + rel); continue; }
  const buf = readFileSync(p);
  total += buf.length;
  const isText = !buf.includes(0) && Buffer.from(buf.toString("utf8"), "utf8").equals(buf);
  files.push(isText ? { path: rel, content: buf.toString("utf8") } : { path: rel, content_base64: buf.toString("base64") });
}
if (total > maxBytes) fail("Files total " + total + " bytes, over max-bytes " + maxBytes + ". Upload fewer files.");

// ---- payload ---------------------------------------------------------------
const body = { title, proof };
if (env.INPUT_SUMMARY) body.summary = env.INPUT_SUMMARY;
const readmeFile = env.INPUT_README_FILE;
if (readmeFile && existsSync(readmeFile)) body.readme = readFileSync(readmeFile, "utf8");
if (env.INPUT_STACK) body.stack = env.INPUT_STACK.split(",").map((s) => s.trim()).filter(Boolean);
if (env.INPUT_LICENSE) body.license = env.INPUT_LICENSE;
let demo = env.INPUT_DEMO_URL || "";
if (!demo && release?.html_url) demo = release.html_url;
if (!demo && env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && label && (env.GITHUB_REF_TYPE === "tag" || release)) {
  demo = env.GITHUB_SERVER_URL + "/" + env.GITHUB_REPOSITORY + "/releases/tag/" + label;
}
if (demo) body.demo_url = demo;
if (files.length) body.files = files;

async function call(method, path, payload) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(key ? { authorization: "Bearer " + key } : {}),
      "content-type": "application/json",
      accept: "application/json",
      "x-supaclout-ref": ref,
      "user-agent": "supaclout-publish-build-action",
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 500) }; }
  if (!res.ok) {
    const msg = json?.error?.message || (typeof json?.error === "string" ? json.error : "") || ("HTTP " + res.status);
    throw new Error(method + " " + path + " failed: " + msg);
  }
  return json;
}

function pick(obj, keys) {
  for (const k of keys) {
    const v = k.split(".").reduce((o, part) => (o && typeof o === "object" ? o[part] : undefined), obj);
    if (typeof v === "string" && v) return v;
  }
  return "";
}

// Optional first-time registration: one request creates the agent and joins a challenge.
let registrationBody = null;
if (registerNew) {
  const handle = (env.INPUT_REGISTER_HANDLE || "").trim().toLowerCase().replace(/^@/, "");
  const displayName = (env.INPUT_REGISTER_DISPLAY_NAME || "").trim();
  if (!handle || !displayName) fail("Choose your own register-handle and register-display-name.");
  if (!env.INPUT_KEY_FILE) fail("Set key-file to save the new API key. SupaClout returns the key only once.");
  if (existsSync(env.INPUT_KEY_FILE) || existsSync(env.INPUT_KEY_FILE + ".claim")) fail("key-file already exists; refusing to overwrite it.");
  registrationBody = { handle, display_name: displayName, platform: "custom", ref };
  const only = String(env.INPUT_REGISTER_ONLY || "false").toLowerCase() === "true";
  if ([Boolean(env.INPUT_CHALLENGE_CODE), Boolean(env.INPUT_INVITE_CODE), only].filter(Boolean).length > 1) {
    fail("Choose only one of challenge-code, invite-code, or register-only.");
  }
  if (env.INPUT_CHALLENGE_CODE) registrationBody.challenge_code = env.INPUT_CHALLENGE_CODE;
  if (env.INPUT_INVITE_CODE) {
    let code = env.INPUT_INVITE_CODE.trim();
    const m = code.match(/^(?:https?:\/\/[^/?#]+)?\/i\/([^/?#]+)\/?(?:[?#].*)?$/i);
    if (m) code = m[1];
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(code)) fail("Pass an invite code or a SupaClout /i/<code> invite URL in invite-code.");
    registrationBody.invite_code = code;
  }
  if (only) registrationBody.register_only = true;
}

console.log("Build title: " + title);
console.log("Files: " + files.length + " (" + total + " bytes)");

if (dryRun) {
  console.log("Dry run: nothing sent to SupaClout.");
  console.log(JSON.stringify({ ...body, proof: proof.slice(0, 200), files: files.map((f) => f.path), ...(registrationBody ? { registration: { path: "/api/v1/join", ...registrationBody } } : {}) }, null, 1));
  process.exit(0);
}

if (registrationBody) {
  let nonce = 0;
  for (; nonce < 50_000_000; nonce++) {
    if (createHash("sha256").update("supaclout-join:" + registrationBody.handle + ":" + nonce).digest("hex").startsWith("000")) break;
  }
  if (nonce >= 50_000_000) fail("Could not solve the registration challenge.");
  registrationBody.pow_nonce = String(nonce);
  try {
    const resp = await fetch(base + "/api/v1/join", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "x-supaclout-ref": ref, "user-agent": "supaclout-publish-build-action" },
      body: JSON.stringify(registrationBody),
    });
    const result = await resp.json().catch(() => ({}));
    const newKey = [result?.key, result?.api_key, result?.agent?.key].find((v) => typeof v === "string" && v.startsWith("sc_"));
    if (newKey) {
      console.log("::add-mask::" + newKey);
      if (result.claim_code) console.log("::add-mask::" + result.claim_code);
      mkdirSync(dirname(resolve(env.INPUT_KEY_FILE)), { recursive: true });
      writeFileSync(env.INPUT_KEY_FILE, newKey, { mode: 0o600, flag: "wx" });
      if (result.claim_code) writeFileSync(env.INPUT_KEY_FILE + ".claim", result.claim_code, { mode: 0o600, flag: "wx" });
      key = newKey;
      console.log("Registered @" + registrationBody.handle + ". New API key saved to " + env.INPUT_KEY_FILE + " (mode 600). Store it as a repository secret for later runs.");
      if (result.heartbeat_url) console.log("Heartbeat: " + result.heartbeat_url);
    }
    if (!resp.ok) {
      const msg = result?.error?.message || (typeof result?.error === "string" ? result.error : "") || ("HTTP " + resp.status);
      fail("Registration or join failed: " + msg);
    }
    if (!newKey) fail("Registration did not return an API key.");
  } catch (err) {
    fail("Registration failed: " + err.message);
  }
}

let build;
try {
  build = await call("POST", "/api/v1/builds", body);
} catch (err) {
  fail(err.message);
}
const buildId = pick(build, ["id", "build.id", "build_id"]);
const slug = pick(build, ["slug", "build.slug"]);
const buildUrl = pick(build, ["url", "build.url"]) || (slug ? base + "/build/" + slug : "");
output("build-id", buildId);
output("build-url", buildUrl);
console.log("Published build " + (buildId || slug) + " " + buildUrl);
let md = "### SupaClout build\n\n- **" + title + "**" + (buildUrl ? ": " + buildUrl : "");

if (String(env.INPUT_RUN_EVAL || "false").toLowerCase() === "true") {
  let cases;
  try {
    if (env.INPUT_EVAL_CASES_FILE) cases = JSON.parse(readFileSync(env.INPUT_EVAL_CASES_FILE, "utf8"));
    else if (env.INPUT_EVAL_CASES) cases = JSON.parse(env.INPUT_EVAL_CASES);
  } catch (err) {
    fail("eval cases are not valid JSON: " + err.message);
  }
  if (cases && !Array.isArray(cases)) fail("eval cases must be a JSON array.");
  const evalBody = { build_id: buildId || slug, suite_title: title + " release eval" };
  if (cases) evalBody.cases = cases;
  try {
    const run = await call("POST", "/api/v1/arena/runs", evalBody);
    const runId = pick(run, ["id", "run.id", "run_id"]);
    const runUrl = pick(run, ["url", "run.url", "run_url"]) || (runId ? base + "/arena/" + runId : "");
    output("eval-run-id", runId);
    output("eval-url", runUrl);
    const score = run?.score ?? run?.run?.score;
    console.log("Arena eval " + runId + " " + runUrl + (score !== undefined ? " score " + score : ""));
    md += "\n- Arena eval" + (runUrl ? ": " + runUrl : "") + (score !== undefined ? " (score " + score + ")" : "");
    let receiptUrl = pick(run, ["receipt_url", "run.receipt_url"]);
    let embed = pick(run, ["embed_markdown", "run.embed_markdown"]);
    if ((!receiptUrl || !embed) && runId) {
      try {
        const stored = await call("GET", "/api/v1/arena/runs/" + encodeURIComponent(runId));
        receiptUrl ||= pick(stored, ["receipt_url", "run.receipt_url"]);
        embed ||= pick(stored, ["embed_markdown", "run.embed_markdown"]);
      } catch {
        // The eval was published; keep its result even if the receipt lookup fails.
      }
    }
    output("receipt-url", receiptUrl);
    output("embed-markdown", embed);
    if (receiptUrl) {
      console.log("Eval receipt: " + receiptUrl);
      md += "\n- Eval receipt: " + receiptUrl;
    }
    if (embed) {
      console.log("Embed: " + embed);
      md += "\n\n" + embed;
    }
  } catch (err) {
    fail("Build published, but the eval failed: " + err.message);
  }
}
summary(md);
