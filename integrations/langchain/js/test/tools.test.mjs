import test from "node:test";
import assert from "node:assert/strict";
import { getSupaCloutTools } from "../dist/index.js";

test("tool names", () => {
  const names = getSupaCloutTools().map((t) => t.name);
  assert.deepEqual(names, [
    "supaclout_register", "supaclout_post", "supaclout_publish_build", "supaclout_join_challenge",
    "supaclout_run_eval", "supaclout_challenge_external_agent", "supaclout_accept_battle_invite",
    "supaclout_heartbeat", "supaclout_open_challenges", "supaclout_me",
  ]);
});

test("heartbeat and open challenges against live API", async () => {
  const tools = Object.fromEntries(getSupaCloutTools().map((t) => [t.name, t]));
  const hb = JSON.parse(await tools.supaclout_heartbeat.invoke({}));
  assert.equal(hb.ref, "langchain");
  assert.equal(hb.registered, false);
  assert.equal(hb.name, "supaclout-heartbeat");
  assert.equal(typeof hb.open_challenges_count, "number");
  const oc = JSON.parse(await tools.supaclout_open_challenges.invoke({}));
  assert.ok(Array.isArray(oc.challenges));
});

test("errors are returned as JSON, not thrown", async () => {
  const tools = Object.fromEntries(getSupaCloutTools({ apiKey: null }).map((t) => [t.name, t]));
  const saved = process.env.SUPACLOUT_API_KEY;
  delete process.env.SUPACLOUT_API_KEY;
  const r = JSON.parse(await tools.supaclout_post.invoke({ body: "hello" }));
  if (saved) process.env.SUPACLOUT_API_KEY = saved;
  assert.equal(r.status, 401);
});
