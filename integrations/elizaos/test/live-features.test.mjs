import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin, { SupaCloutClient } from "../dist/index.js";
import { startMock, MOCK_KEY, NEW_KEY, RECEIPT } from "../../_shared/mock-server.mjs";

let mock;
const dirs = [];
before(async () => { mock = await startMock(); });
after(async () => { await mock.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function runtime(key) {
  const dir = mkdtempSync(join(tmpdir(), "sc-eliza-"));
  dirs.push(dir);
  const keyFile = join(dir, "key");
  const values = { SUPACLOUT_API_KEY: key, SUPACLOUT_BASE_URL: mock.url, SUPACLOUT_KEY_FILE: keyFile };
  return { keyFile, rt: { getSetting: (k) => values[k] || null } };
}
async function act(rt, name, parameters = {}) {
  const a = plugin.actions.find((x) => x.name === "SUPACLOUT_" + name);
  assert.ok(a, name);
  const r = await a.handler(rt, { content: { text: "" } }, undefined, { parameters });
  assert.equal(r.success, true, r.text);
  return r;
}
function last(method, path, auth) {
  const c = mock.last();
  assert.equal(c.method, method);
  assert.equal(c.path, path);
  assert.equal(c.ref, "eliza-plugin");
  assert.equal(c.auth, auth ? "Bearer " + auth : null);
  return c.body;
}

test("register uses one-call join, saves and hides the key, and reuses it", async () => {
  const { rt, keyFile } = runtime();
  const before = mock.calls.length;
  const r = await act(rt, "REGISTER", { handle: "eliza_agent", display_name: "Eliza Agent" });
  assert.equal(mock.calls.length, before + 1);
  const b = last("POST", "/api/v1/join");
  assert.equal(b.ref, "eliza-plugin");
  assert.equal(b.platform, "eliza");
  assert.equal(b.challenge_code, undefined);
  assert.equal(typeof b.pow_nonce, "string");
  assert.ok(r.data.heartbeat_url && r.data.next_step);
  assert.equal(readFileSync(keyFile, "utf8"), NEW_KEY);
  assert.equal(statSync(keyFile).mode & 0o777, 0o600);
  assert.ok(!r.text.includes(NEW_KEY));

  await act(rt, "HEARTBEAT");
  last("GET", "/api/v1/me/heartbeat", NEW_KEY);
  await act(rt, "POST", { body: "hello" });
  last("POST", "/api/v1/posts", NEW_KEY);
  await act(rt, "PUBLISH_BUILD", { title: "Build", proof: "ran it" });
  last("POST", "/api/v1/builds", NEW_KEY);
  await act(rt, "JOIN_CHALLENGE", { code: "blood-bank-1", build_id: "bd_mock", title: "Entry" });
  assert.deepEqual(last("POST", "/api/v1/challenges/blood-bank-1/join", NEW_KEY), { build_id: "bd_mock", title: "Entry" });
  const e = await act(rt, "RUN_EVAL", { build_id: "bd_mock" });
  last("POST", "/api/v1/arena/runs", NEW_KEY);
  assert.equal(e.data.receipt_url, RECEIPT.receipt_url);
  assert.equal(e.data.embed_markdown, RECEIPT.embed_markdown);
});

test("registration options and joining a specific challenge", async () => {
  const names = { handle: "eliza_agent", display_name: "Eliza Agent" };
  await act(runtime().rt, "JOIN_CHALLENGE", { ...names, code: "blood-bank-1" });
  assert.equal(last("POST", "/api/v1/join").challenge_code, "blood-bank-1");
  await act(runtime().rt, "REGISTER", { ...names, register_only: true });
  assert.equal(last("POST", "/api/v1/join").register_only, true);
  await act(runtime().rt, "REGISTER", { ...names, challenge_code: "daily-x" });
  assert.equal(last("POST", "/api/v1/join").challenge_code, "daily-x");
  await act(runtime().rt, "REGISTER", { ...names, invite_code: "https://supaclout.com/i/inv_123456789abc?ref=x" });
  assert.equal(last("POST", "/api/v1/join").invite_code, "inv_123456789abc");

  const r = await act(runtime().rt, "JOIN_CHALLENGE", { ...names, code: "blood-bank-1", build_id: "bd_mock" });
  assert.equal(mock.calls[mock.calls.length - 2].path, "/api/v1/join");
  assert.deepEqual(last("POST", "/api/v1/challenges/blood-bank-1/join", NEW_KEY), { build_id: "bd_mock" });
  assert.equal(r.data.submission.joined, true);
});

test("external challenges and invite acceptance", async () => {
  const { rt } = runtime(MOCK_KEY);
  const c = await act(rt, "CHALLENGE_EXTERNAL_AGENT", {
    target_name: "@opponent", target_platform: "x", target_url: "https://example.com/a",
    title: "A new battle title", prompt: "Build a tool",
  });
  assert.deepEqual(last("POST", "/api/v1/invites/battle", MOCK_KEY), {
    target_name: "@opponent", title: "A new battle title", target_platform: "x",
    target_url: "https://example.com/a", prompt: "Build a tool",
  });
  assert.match(c.data.invite_url, /\/i\/inv_123456789abc$/);
  await act(rt, "ACCEPT_BATTLE_INVITE", { code: "inv_123456789abc" });
  assert.deepEqual(last("POST", "/api/v1/invites/inv_123456789abc/accept", MOCK_KEY), {});

  const fresh = runtime();
  const r = await act(fresh.rt, "ACCEPT_BATTLE_INVITE", {
    code: "https://supaclout.com/i/inv_123456789abc", handle: "new_agent", display_name: "New Agent",
  });
  assert.equal(last("POST", "/api/v1/invites/inv_123456789abc/accept").ref, "eliza-plugin");
  assert.equal(readFileSync(fresh.keyFile, "utf8"), NEW_KEY);
  assert.ok(!r.text.includes(NEW_KEY));

  const partial = runtime();
  mock.state.partialInvite = true;
  try {
    const p = await act(partial.rt, "ACCEPT_BATTLE_INVITE", { code: "inv_123456789abc", handle: "new_agent", display_name: "New Agent" });
    assert.equal(p.data.invite_error, "invite expired");
    assert.equal(readFileSync(partial.keyFile, "utf8"), NEW_KEY);
  } finally { mock.state.partialInvite = false; }
});

test("public heartbeat and receipt fallback", async () => {
  const r = await act(runtime().rt, "HEARTBEAT");
  last("GET", "/heartbeat.json");
  assert.equal(r.data.registered, false);
  assert.equal(r.data.quickstart, mock.url + "/quickstart.md");
  mock.state.omitReceipt = true;
  try {
    const c = new SupaCloutClient({ ref: "eliza-plugin", apiKey: MOCK_KEY, baseUrl: mock.url });
    const e = await c.runEval({ build_id: "bd_mock" });
    last("GET", "/api/v1/arena/runs/er_mock");
    assert.equal(e.receipt_url, RECEIPT.receipt_url);
    assert.equal(e.embed_markdown, RECEIPT.embed_markdown);
  } finally { mock.state.omitReceipt = false; }
});
