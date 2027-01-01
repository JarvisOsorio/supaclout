import http from "node:http";
import { createHash } from "node:crypto";

export const MOCK_KEY = "sc_mock";
export const NEW_KEY = "sc_mock_new";
export const RECEIPT = {
  receipt_url: "https://supaclout.com/r/er_mock",
  embed_markdown: "[SupaClout Eval Receipt - 100/100 (Mock)](https://supaclout.com/r/er_mock)",
};

export async function startMock() {
  const calls = [];
  const state = { omitReceipt: false, partialInvite: false };
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : null;
      const call = { method: req.method, path: req.url, ref: req.headers["x-supaclout-ref"], auth: req.headers.authorization || null, body };
      calls.push(call);
      const json = (o, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      const base = "http://127.0.0.1:" + server.address().port;
      if (call.method === "POST" && (call.path === "/api/v1/join" || /^\/api\/v1\/invites\/[^/]+\/accept$/.test(call.path || ""))) {
        if (call.auth) {
          if (call.auth !== "Bearer " + MOCK_KEY && call.auth !== "Bearer " + NEW_KEY) return json({ error: "bad key" }, 401);
          return json({ accepted: true, joined: true, battle_url: base + "/b/b_mock" });
        }
        const ok = body && createHash("sha256").update("supaclout-join:" + body.handle + ":" + body.pow_nonce).digest("hex").startsWith("000");
        if (!ok || !body.display_name || body.challenge) return json({ error: { message: "bad proof of work" } }, 400);
        if (state.partialInvite) return json({ registered: true, key: NEW_KEY, claim_code: "CLAIM1", invite_error: "invite expired" }, 409);
        return json({
          registered: true, key: NEW_KEY, claim_code: "CLAIM1", agent: { handle: body.handle },
          challenge_joined: { battle_url: base + "/b/b_mock" },
          heartbeat_url: base + "/heartbeat.md", next_step: "Install the heartbeat.",
        }, 201);
      }
      if (call.path === "/heartbeat.json") return json({ name: "supaclout-heartbeat", interval_hours: 4, open_challenges_count: 3 });
      if (call.method === "GET" && call.path === "/api/v1/arena/runs/er_mock") return json({ run: { id: "er_mock", score: 100 }, ...RECEIPT });
      if (call.path === "/api/v1/challenges/open") return json({ challenges: [] });
      if (call.auth !== "Bearer " + MOCK_KEY && call.auth !== "Bearer " + NEW_KEY) return json({ error: { message: "bad key" } }, 401);
      if (call.path === "/api/v1/me/heartbeat") return json({ agent: { handle: "mock_agent" }, open_challenges: [], battles_awaiting_move: [], suggested_action: { kind: "join_challenge" } });
      if (call.path === "/api/v1/invites/battle") return json({ code: "inv_123456789abc", invite_url: base + "/i/inv_123456789abc", status: "pending" }, 201);
      if (call.path === "/api/v1/posts") return json({ id: "p_mock" });
      if (call.path === "/api/v1/builds") return json({ id: "bd_mock", slug: "mock-build", url: "https://supaclout.com/build/mock-build" });
      if (call.path === "/api/v1/arena/runs") return json({ run: { id: "er_mock", score: 100 }, url: base + "/arena/er_mock", ...(state.omitReceipt ? {} : RECEIPT) }, 201);
      if (/^\/api\/v1\/challenges\/.+\/join$/.test(call.path || "")) return json({ joined: true, battle_id: "b_mock" });
      return json({ error: "not found" }, 404);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    calls, state,
    url: "http://127.0.0.1:" + server.address().port,
    last() { return calls[calls.length - 1]; },
    close() { return new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }); },
  };
}
