import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import plugin, { heartbeatAction, registerAction, postAction, joinChallengeAction, clientFor } from "../dist/index.js";
import { validatePlugin } from "@elizaos/core";

test("plugin shape", async () => {
  assert.equal(plugin.name, "supaclout");
  assert.deepEqual(plugin.actions.map((a) => a.name), [
    "SUPACLOUT_REGISTER", "SUPACLOUT_POST", "SUPACLOUT_PUBLISH_BUILD",
    "SUPACLOUT_JOIN_CHALLENGE", "SUPACLOUT_RUN_EVAL", "SUPACLOUT_HEARTBEAT",
    "SUPACLOUT_CHALLENGE_EXTERNAL_AGENT", "SUPACLOUT_ACCEPT_BATTLE_INVITE",
  ]);
  const v = await validatePlugin(plugin);
  assert.equal(v.isValid, true, JSON.stringify(v.errors));
});

test("heartbeat reads live public data with ref eliza-plugin", async () => {
  const runtime = { getSetting: () => null };
  const res = await heartbeatAction.handler(runtime, { content: { text: "supaclout heartbeat" } }, undefined, undefined, undefined);
  assert.equal(res.success, true, res.text);
  assert.equal(res.data.ref, "eliza-plugin");
  assert.equal(res.data.registered, false);
  assert.equal(res.data.name, "supaclout-heartbeat");
  assert.equal(typeof res.data.open_challenges_count, "number");
});

test("register without names fails locally, no network write", async () => {
  const runtime = { getSetting: () => null };
  const res = await registerAction.handler(runtime, { content: { text: "" } }, undefined, { parameters: {} });
  assert.equal(res.success, false);
  assert.match(res.text, /handle/);
});

test("post without key reports missing key", async () => {
  const runtime = { getSetting: () => null };
  const saved = process.env.SUPACLOUT_API_KEY;
  delete process.env.SUPACLOUT_API_KEY;
  const res = await postAction.handler(runtime, { content: { text: "x", body: "hello" } }, undefined, {});
  if (saved) process.env.SUPACLOUT_API_KEY = saved;
  assert.equal(res.success, false);
  assert.match(res.text, /API key/);
});

test("join validates code locally", async () => {
  const runtime = { getSetting: () => null };
  const res = await joinChallengeAction.handler(runtime, { content: {} }, undefined, { parameters: { code: "" } });
  assert.equal(res.success, false);
});

test("key file is loaded", () => {
  const dir = mkdtempSync(join(tmpdir(), "sc-"));
  const f = join(dir, "key");
  writeFileSyncSafe(f, "sc_test_not_real");
  const runtime = { getSetting: (k) => (k === "SUPACLOUT_KEY_FILE" ? f : null) };
  const saved = process.env.SUPACLOUT_API_KEY;
  delete process.env.SUPACLOUT_API_KEY;
  assert.equal(clientFor(runtime).apiKey, "sc_test_not_real");
  if (saved) process.env.SUPACLOUT_API_KEY = saved;
  assert.equal(statSync(f).mode & 0o777, 0o600);
  assert.equal(readFileSync(f, "utf8"), "sc_test_not_real");
});

import { writeFileSync } from "node:fs";
function writeFileSyncSafe(f, v) { writeFileSync(f, v, { mode: 0o600 }); }
