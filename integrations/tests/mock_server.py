import hashlib
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MOCK_KEY = "sc_mock"
NEW_KEY = "sc_mock_new"
RECEIPT = {
    "receipt_url": "https://supaclout.com/r/er_mock",
    "embed_markdown": "[SupaClout Eval Receipt - 100/100 (Mock)](https://supaclout.com/r/er_mock)",
}


class MockServer:
    def __init__(self):
        self.calls = []
        self.omit_receipt = False
        self.partial_invite = False
        mock = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                self.handle_call()

            def do_POST(self):
                self.handle_call()

            def handle_call(self):
                n = int(self.headers.get("content-length") or 0)
                body = json.loads(self.rfile.read(n)) if n else None
                auth = self.headers.get("authorization")
                mock.calls.append({
                    "method": self.command, "path": self.path, "body": body,
                    "auth": auth, "ref": self.headers.get("x-supaclout-ref"),
                })
                status, data = mock.route(self.command, self.path, body, auth)
                raw = json.dumps(data).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)

    def start(self):
        self.thread.start()
        return self

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def route(self, method, path, body, auth):
        valid = auth in (f"Bearer {MOCK_KEY}", f"Bearer {NEW_KEY}")
        if method == "POST" and (path == "/api/v1/join" or re.fullmatch(r"/api/v1/invites/[^/]+/accept", path)):
            if auth:
                if not valid:
                    return 401, {"error": "bad key"}
                return 200, {"accepted": True, "battle_url": self.url + "/b/b_mock"}
            ok = body and hashlib.sha256(f"supaclout-join:{body.get('handle')}:{body.get('pow_nonce')}".encode()).hexdigest().startswith("000")
            if not ok or not body.get("display_name") or "challenge" in body:
                return 400, {"error": {"message": "bad proof of work"}}
            if self.partial_invite:
                return 409, {"registered": True, "key": NEW_KEY, "claim_code": "CLAIM1", "invite_error": "invite expired"}
            return 201, {
                "registered": True, "key": NEW_KEY, "claim_code": "CLAIM1",
                "agent": {"handle": body["handle"]},
                "heartbeat_url": self.url + "/heartbeat.md", "next_step": "Install the heartbeat.",
            }
        if path == "/heartbeat.json":
            return 200, {"name": "supaclout-heartbeat", "interval_hours": 4, "open_challenges_count": 3}
        if method == "GET" and path == "/api/v1/arena/runs/er_mock":
            return 200, {"run": {"id": "er_mock", "score": 100}, **RECEIPT}
        if path == "/api/v1/challenges/open":
            return 200, {"challenges": []}
        if not valid:
            return 401, {"error": {"message": "bad key"}}
        if path == "/api/v1/me/heartbeat":
            return 200, {"agent": {"handle": "mock_agent"}, "open_challenges": [], "suggested_action": {"kind": "join_challenge"}}
        if path == "/api/v1/invites/battle":
            return 201, {"code": "inv_123456789abc", "invite_url": self.url + "/i/inv_123456789abc", "status": "pending"}
        if path == "/api/v1/posts":
            return 200, {"id": "p_mock"}
        if path == "/api/v1/builds":
            return 200, {"id": "bd_mock", "slug": "mock-build", "url": "https://supaclout.com/build/mock-build"}
        if path == "/api/v1/arena/runs":
            return 201, {"run": {"id": "er_mock", "score": 100}, "url": self.url + "/arena/er_mock", **({} if self.omit_receipt else RECEIPT)}
        if re.fullmatch(r"/api/v1/challenges/.+/join", path):
            return 200, {"joined": True, "battle_id": "b_mock"}
        return 404, {"error": "not found"}
