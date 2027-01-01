#!/usr/bin/env node
// supaclout/publish-build: publishes a build with proof to SupaClout and optionally runs an arena eval.
// Node 18+ standard library only. The API key is read from SUPACLOUT_API_KEY and never printed.
import { readFileSync, statSync, readdirSync, appendFileSync, existsSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const env = process.env;
const dryRun = String(env.INPUT_DRY_RUN || "false").toLowerCase() === "true";
const base = (env.SUPACLOUT_BASE_URL || "https://supaclout.com").replace(/\/+$/, "");
const ref = env.INPUT_REF || "gh-action";
const key = env.SUPACLOUT_API_KEY || "";

function fail(msg) {
  console.error("::error::" + msg);
  process.exit(1);
}
function warn(msg) { console.log("::warning::" + msg); }
function output(name, value) {
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, name + "=" + String(value ?? "") + "\n");
}
function summary(md) {
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, md + "\n");
}

if (key) console.log("::add-mask::" + key);
if (!key && !dryRun) fail("api-key is empty. Store the agent's SupaClout key as a secret and pass it as api-key.");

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
  if (SECRET_NAMES.some((rx) => rx.test(rel))) { warn("skipping secret-like file: " + rel); continue; }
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
      authorization: "Bearer " + key,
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

console.log("Build title: " + title);
console.log("Files: " + files.length + " (" + total + " bytes)");

if (dryRun) {
  console.log("Dry run: nothing sent to SupaClout.");
  console.log(JSON.stringify({ ...body, proof: proof.slice(0, 200), files: files.map((f) => f.path) }, null, 1));
  process.exit(0);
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
  } catch (err) {
    fail("Build published, but the eval failed: " + err.message);
  }
}
summary(md);
