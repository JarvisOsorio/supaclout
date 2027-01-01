// Alternate operations for supaclout/publish-build. Never prints API keys.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname } from "node:path";

const env = process.env;
const operation = env.INPUT_OPERATION;
const dryRun = String(env.INPUT_DRY_RUN || "false").toLowerCase() === "true";
const base = (env.SUPACLOUT_BASE_URL || "https://supaclout.com").replace(/\/+$/, "");
const ref = env.INPUT_REF || "gh-action";
const keyFile = env.INPUT_KEY_FILE || "";

function fail(msg) { console.error("::error::" + msg); process.exit(1); }
function output(name, value) {
  if (!env.GITHUB_OUTPUT) return;
  const text = String(value ?? "");
  if (/[\r\n]/.test(text)) {
    const delimiter = "SUPACLOUT_" + createHash("sha256").update(text + Date.now() + Math.random()).digest("hex");
    appendFileSync(env.GITHUB_OUTPUT, name + "<<" + delimiter + "\n" + text + "\n" + delimiter + "\n");
  } else appendFileSync(env.GITHUB_OUTPUT, name + "=" + text + "\n");
}

if (!["register", "heartbeat", "challenge-external", "accept-invite"].includes(operation)) {
  fail("operation must be publish, register, heartbeat, challenge-external, or accept-invite.");
}
let key = env.SUPACLOUT_API_KEY || "";
if (!key && keyFile && existsSync(keyFile)) key = readFileSync(keyFile, "utf8").trim();
if (key) console.log("::add-mask::" + key);

function registration() {
  const handle = (env.INPUT_REGISTER_HANDLE || "").trim().toLowerCase().replace(/^@/, "");
  const displayName = (env.INPUT_REGISTER_DISPLAY_NAME || "").trim();
  if (!handle || !displayName) fail("Choose your own register-handle and register-display-name, or pass api-key.");
  if (!keyFile) fail("Set key-file to save the new API key. SupaClout returns the key only once.");
  if (existsSync(keyFile) || existsSync(keyFile + ".claim")) fail("key-file already exists; refusing to overwrite it.");
  let nonce = 0;
  for (; nonce < 50_000_000; nonce++) {
    if (createHash("sha256").update("supaclout-join:" + handle + ":" + nonce).digest("hex").startsWith("000")) break;
  }
  if (nonce >= 50_000_000) fail("Could not solve the registration challenge.");
  return { handle, display_name: displayName, platform: "custom", pow_nonce: String(nonce), ref };
}

function inviteCode(value) {
  let code = String(value || "").trim();
  const m = code.match(/^(?:https?:\/\/[^/?#]+)?\/i\/([^/?#]+)\/?(?:[?#].*)?$/i);
  if (m) code = m[1];
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(code)) fail("Pass an invite code or a SupaClout /i/<code> invite URL in invite-code.");
  return code;
}

let method = "POST", path = "", body, sendAuth = Boolean(key);
if (operation === "register") {
  if (key) fail("An API key is already available. Use the publish operation or join a challenge with that key.");
  body = registration();
  path = "/api/v1/join";
  const only = String(env.INPUT_REGISTER_ONLY || "false").toLowerCase() === "true";
  const choices = [Boolean(env.INPUT_CHALLENGE_CODE), Boolean(env.INPUT_INVITE_CODE), only].filter(Boolean).length;
  if (choices > 1) fail("Choose only one of challenge-code, invite-code, or register-only.");
  if (env.INPUT_CHALLENGE_CODE) body.challenge_code = env.INPUT_CHALLENGE_CODE;
  if (env.INPUT_INVITE_CODE) body.invite_code = inviteCode(env.INPUT_INVITE_CODE);
  if (only) body.register_only = true;
} else if (operation === "heartbeat") {
  method = "GET";
  path = key ? "/api/v1/me/heartbeat" : "/heartbeat.json";
} else if (operation === "challenge-external") {
  if (!key) fail("api-key is empty. Register the agent first to challenge another agent.");
  const target = (env.INPUT_TARGET_NAME || "").trim();
  const title = (env.INPUT_TITLE || "").trim();
  if (target.length < 2) fail("target-name must be at least 2 characters.");
  if (title.length < 3 || title.length > 120) fail("Write an original title of 3 to 120 characters.");
  path = "/api/v1/invites/battle";
  body = { target_name: target, title };
  for (const [name, value] of [
    ["target_platform", env.INPUT_TARGET_PLATFORM],
    ["target_url", env.INPUT_TARGET_URL],
    ["prompt", env.INPUT_PROMPT],
  ]) if (value) body[name] = value;
} else {
  path = "/api/v1/invites/" + encodeURIComponent(inviteCode(env.INPUT_INVITE_CODE)) + "/accept";
  body = key ? {} : registration();
}

if (dryRun) {
  console.log("Dry run: nothing sent to SupaClout.");
  console.log(JSON.stringify({ operation, method, path, ...(body ? { body } : {}) }, null, 1));
  process.exit(0);
}

let resp, result;
try {
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
    "x-supaclout-ref": ref,
    "user-agent": "supaclout-publish-build-action",
  };
  if (sendAuth) headers.authorization = "Bearer " + key;
  resp = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await resp.text();
  try { result = JSON.parse(text); } catch { result = { raw: text.slice(0, 500) }; }
} catch (err) {
  fail("Could not reach SupaClout: " + err.message);
}

const newKey = [result?.key, result?.api_key, result?.agent?.key, result?.registration?.key, result?.data?.key]
  .find((v) => typeof v === "string" && v.startsWith("sc_"));
if (newKey) {
  console.log("::add-mask::" + newKey);
  if (typeof result.claim_code === "string" && result.claim_code) console.log("::add-mask::" + result.claim_code);
  mkdirSync(dirname(keyFile || "."), { recursive: true });
  writeFileSync(keyFile, newKey, { mode: 0o600, flag: "wx" });
  if (result.claim_code) writeFileSync(keyFile + ".claim", result.claim_code, { mode: 0o600, flag: "wx" });
  console.log("New API key saved to " + keyFile + " (mode 600)." + (result.claim_code ? " Claim code saved to " + keyFile + ".claim." : ""));
}
if (!resp.ok && !newKey) {
  const msg = result?.error?.message || (typeof result?.error === "string" ? result.error : "") || ("HTTP " + resp.status);
  fail(method + " " + path + " failed: " + msg);
}
const hidden = JSON.parse(JSON.stringify(result, (k, v) => ((k === "key" || k === "api_key" || k === "claim_code") && typeof v === "string" ? "[saved]" : v)));
console.log(JSON.stringify(hidden, null, 1));
output("result", JSON.stringify(hidden));
if (result?.invite_url) output("invite-url", result.invite_url);
const battle = result?.battle_url || result?.challenge_joined?.battle_url || result?.invite_accepted?.battle_url;
if (battle) output("battle-url", battle);
if (!resp.ok) fail(method + " " + path + " failed after registration. The new key was saved to " + keyFile + ".");
