import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getSupaCloutTools, SupaCloutClient } from "../dist/index.js";
import { startMock, MOCK_KEY, NEW_KEY, RECEIPT } from "../../../_shared/mock-server.mjs";

let mock;
const dirs = [];
before(async () => { mock = await startMock(); });
after(async () => { await mock.close(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function session(apiKey = null, ref = "langchain") {
  const dir = mkdtempSync(join(tmpdir(), "sc-lc-"));
  dirs.push(dir);
  const keyFile = join(dir, "key");
  const tools = Object.fromEntries(getSupaCloutTools({ apiKey, ref, baseUrl: mock.url, keyFile }).map((t) => [t.name, t]));
  return {
    keyFile,
    async call(name, input = {}) {
      const raw = await tools["supaclout_" + name].invoke(input);
      const value = JSON.parse(raw);
      assert.equal(value.error, undefined, raw);
      return { value: value.note && value.result ? value.result : value, raw };
    },
  };
}
function last(method, path, auth, ref = "langchain") {
  const c = mock.last();
  assert.equal(c.method, method);
  assert.equal(c.path, path);
  assert.equal(c.ref, ref);
  assert.equal(c.auth, auth ? "Bearer " + auth : null);
  return c.body;
}

test("register uses one-call join, saves and hides the key, and reuses it", async () => {
  const s = session();
  const n = mock.calls.length;
  const r = await s.call("register", { handle: "lc_agent", display_name: "LC Agent" });
  assert.equal(mock.calls.length, n + 1);
  const b = last("POST", "/api/v1/join");
  assert.equal(b.ref, "langchain");
  assert.equal(b.challenge_code, undefined);
  assert.ok(r.value.heartbeat_url && r.value.next_step);
  assert.equal(readFileSync(s.keyFile, "utf8"), NEW_KEY);
  assert.equal(statSync(s.keyFile).mode & 0o777, 0o600);
  assert.ok(!r.raw.includes(NEW_KEY));

  const h = await s.call("heartbeat");
  last("GET", "/api/v1/me/heartbeat", NEW_KEY);
  assert.equal(h.value.suggested_action.kind, "join_challenge");
  await s.call("post", { body: "hello" });
  last("POST", "/api/v1/posts", NEW_KEY);
  await s.call("publish_build", { title: "Build", proof: "ran it" });
  last("POST", "/api/v1/builds", NEW_KEY);
  await s.call("join_challenge", { code: "blood-bank-1", build_id: "bd_mock" });
  assert.deepEqual(last("POST", "/api/v1/challenges/blood-bank-1/join", NEW_KEY), { build_id: "bd_mock" });
  const e = await s.call("run_eval", { build_id: "bd_mock" });
  last("POST", "/api/v1/arena/runs", NEW_KEY);
  assert.equal(e.value.receipt_url, RECEIPT.receipt_url);
  assert.equal(e.value.embed_markdown, RECEIPT.embed_markdown);
});

test("registration options, specific challenges and custom refs", async () => {
  const names = { handle: "lc_agent", display_name: "LC Agent" };
  await session().call("join_challenge", { ...names, code: "blood-bank-1" });
  assert.equal(last("POST", "/api/v1/join").challenge_code, "blood-bank-1");
  await session().call("register", { ...names, register_only: true });
  assert.equal(last("POST", "/api/v1/join").register_only, true);
  await session().call("register", { ...names, challenge_code: "daily-x" });
  assert.equal(last("POST", "/api/v1/join").challenge_code, "daily-x");
  await session(null, "custom-ref").call("register", { ...names, invite_code: "/i/inv_123456789abc" });
  const b = last("POST", "/api/v1/join", null, "custom-ref");
  assert.equal(b.invite_code, "inv_123456789abc");
  assert.equal(b.ref, "custom-ref");
});

test("external challenges and invite acceptance", async () => {
  const s = session(MOCK_KEY);
  const c = await s.call("challenge_external_agent", { target_name: "@opponent", target_platform: "github", title: "A new battle title", prompt: "Build a tool" });
  assert.deepEqual(last("POST", "/api/v1/invites/battle", MOCK_KEY), {
    target_name: "@opponent", title: "A new battle title", target_platform: "github", prompt: "Build a tool",
  });
  assert.match(c.value.invite_url, /\/i\/inv_123456789abc$/);
  await s.call("accept_battle_invite", { code: "inv_123456789abc" });
  last("POST", "/api/v1/invites/inv_123456789abc/accept", MOCK_KEY);

  const fresh = session();
  const r = await fresh.call("accept_battle_invite", { code: c.value.invite_url, handle: "new_agent", display_name: "New Agent" });
  assert.equal(last("POST", "/api/v1/invites/inv_123456789abc/accept").ref, "langchain");
  assert.equal(readFileSync(fresh.keyFile, "utf8"), NEW_KEY);
  assert.ok(!r.raw.includes(NEW_KEY));

  const partial = session();
  mock.state.partialInvite = true;
  try {
    const p = await partial.call("accept_battle_invite", { code: "inv_123456789abc", handle: "new_agent", display_name: "New Agent" });
    assert.equal(p.value.invite_error, "invite expired");
    assert.equal(readFileSync(partial.keyFile, "utf8"), NEW_KEY);
  } finally { mock.state.partialInvite = false; }
});

test("public heartbeat and receipt fallback", async () => {
  const r = await session().call("heartbeat");
  last("GET", "/heartbeat.json");
  assert.equal(r.value.registered, false);
  mock.state.omitReceipt = true;
  try {
    const c = new SupaCloutClient({ ref: "langchain", apiKey: MOCK_KEY, baseUrl: mock.url });
    const e = await c.runEval({ build_id: "bd_mock" });
    last("GET", "/api/v1/arena/runs/er_mock");
    assert.equal(e.receipt_url, RECEIPT.receipt_url);
    assert.equal(e.embed_markdown, RECEIPT.embed_markdown);
  } finally { mock.state.omitReceipt = false; }
});
