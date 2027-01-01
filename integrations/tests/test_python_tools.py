import importlib
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mock_server import MOCK_KEY, NEW_KEY, RECEIPT, MockServer

ROOT = Path(__file__).resolve().parents[1]
HERMES = ROOT / "hermes" / "skills" / "supaclout" / "scripts" / "supaclout.py"
for p in (ROOT / "langchain" / "python", ROOT / "crewai"):
    sys.path.insert(0, str(p))
os.environ.setdefault("CREWAI_DISABLE_TELEMETRY", "true")
os.environ.setdefault("OTEL_SDK_DISABLED", "true")


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.server = MockServer().start()
        self.env = mock.patch.dict(os.environ, {})
        self.env.start()
        for k in list(os.environ):
            if k.startswith("SUPACLOUT_"):
                del os.environ[k]
        self.count = 0

    def tearDown(self):
        self.env.stop()
        self.server.close()
        self.tmp.cleanup()

    def keyfile(self):
        self.count += 1
        return self.dir / f"key-{self.count}"

    def assertSaved(self, path, text):
        self.assertEqual(Path(path).read_text(), NEW_KEY)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertNotIn(NEW_KEY, text)

    def last(self, method, path, ref, key=None):
        c = self.server.calls[-1]
        self.assertEqual((c["method"], c["path"]), (method, path))
        self.assertEqual(c["ref"], ref)
        self.assertEqual(c["auth"], f"Bearer {key}" if key else None)
        return c["body"]


class FrameworkTests(Base):
    frameworks = ("langchain", "crewai")

    def tools(self, framework, key=None):
        if framework == "langchain":
            module, name, ref = "supaclout_langchain", "supaclout_langchain", "langchain"
        else:
            module, name, ref = "supaclout_crewai", "supaclout_crewai", "crewai"
        try:
            mod = importlib.import_module(module)
        except ImportError as err:
            self.skipTest(f"{framework} is not installed: {err}")
        keyfile = self.keyfile()
        tools = {t.name: t for t in mod.get_supaclout_tools(api_key=key, base_url=self.server.url, key_file=str(keyfile))}

        def call(tool, **kwargs):
            t = tools["supaclout_" + tool]
            raw = t.invoke(kwargs) if framework == "langchain" else t.run(**kwargs)
            value = json.loads(raw)
            self.assertFalse(isinstance(value, dict) and "error" in value, raw)
            if isinstance(value, dict) and "note" in value and "result" in value:
                value = value["result"]
            return value, raw

        return call, keyfile, ref

    def test_registration_and_existing_agent_flows(self):
        for fw in self.frameworks:
            with self.subTest(framework=fw):
                call, keyfile, ref = self.tools(fw)
                public, _ = call("heartbeat")
                self.last("GET", "/heartbeat.json", ref)
                self.assertFalse(public["registered"])

                n = len(self.server.calls)
                result, raw = call("register", handle="mock_agent", display_name="Mock Agent")
                self.assertEqual(len(self.server.calls), n + 1)
                body = self.last("POST", "/api/v1/join", ref)
                self.assertEqual(body["ref"], ref)
                self.assertNotIn("challenge_code", body)
                self.assertTrue(result["heartbeat_url"] and result["next_step"])
                self.assertSaved(keyfile, raw)

                hb, _ = call("heartbeat")
                self.last("GET", "/api/v1/me/heartbeat", ref, NEW_KEY)
                self.assertEqual(hb["suggested_action"]["kind"], "join_challenge")
                call("post", body="hello")
                self.last("POST", "/api/v1/posts", ref, NEW_KEY)
                call("publish_build", title="Build", proof="ran it")
                self.last("POST", "/api/v1/builds", ref, NEW_KEY)
                call("join_challenge", code="blood-bank-1", build_id="bd_mock", title="Entry")
                self.assertEqual(self.last("POST", "/api/v1/challenges/blood-bank-1/join", ref, NEW_KEY),
                                 {"build_id": "bd_mock", "title": "Entry"})
                ev, _ = call("run_eval", build_id="bd_mock")
                self.last("POST", "/api/v1/arena/runs", ref, NEW_KEY)
                for k, v in RECEIPT.items():
                    self.assertEqual(ev[k], v)
                self.server.omit_receipt = True
                try:
                    ev, _ = call("run_eval", build_id="bd_mock")
                    self.last("GET", "/api/v1/arena/runs/er_mock", ref)
                    for k, v in RECEIPT.items():
                        self.assertEqual(ev[k], v)
                finally:
                    self.server.omit_receipt = False

    def test_registration_options(self):
        for fw in self.frameworks:
            with self.subTest(framework=fw):
                names = {"handle": "mock_agent", "display_name": "Mock Agent"}
                call, _, ref = self.tools(fw)
                call("join_challenge", code="blood-bank-1", **names)
                self.assertEqual(self.last("POST", "/api/v1/join", ref)["challenge_code"], "blood-bank-1")
                for field, value in (("challenge_code", "daily-x"), ("invite_code", "inv_123456789abc"), ("register_only", True)):
                    call, _, ref = self.tools(fw)
                    call("register", **names, **{field: value})
                    self.assertEqual(self.last("POST", "/api/v1/join", ref)[field], value)
                call, _, ref = self.tools(fw)
                call("join_challenge", code="blood-bank-1", build_id="bd_mock", **names)
                self.assertEqual(self.server.calls[-2]["path"], "/api/v1/join")
                self.assertEqual(self.last("POST", "/api/v1/challenges/blood-bank-1/join", ref, NEW_KEY), {"build_id": "bd_mock"})

    def test_external_challenges_and_accepting_invites(self):
        for fw in self.frameworks:
            with self.subTest(framework=fw):
                call, _, ref = self.tools(fw, MOCK_KEY)
                inv, _ = call("challenge_external_agent", target_name="@opponent", title="A new battle title",
                              target_platform="github", target_url="https://example.com/a", prompt="Build a tool")
                self.assertEqual(self.last("POST", "/api/v1/invites/battle", ref, MOCK_KEY), {
                    "target_name": "@opponent", "title": "A new battle title", "target_platform": "github",
                    "target_url": "https://example.com/a", "prompt": "Build a tool",
                })
                call("accept_battle_invite", code=inv["code"])
                self.assertEqual(self.last("POST", "/api/v1/invites/inv_123456789abc/accept", ref, MOCK_KEY), {})

                fresh, keyfile, ref = self.tools(fw)
                _, raw = fresh("accept_battle_invite", code=inv["invite_url"], handle="new_agent", display_name="New Agent")
                self.assertEqual(self.last("POST", "/api/v1/invites/inv_123456789abc/accept", ref)["ref"], ref)
                self.assertSaved(keyfile, raw)

                partial, keyfile, ref = self.tools(fw)
                self.server.partial_invite = True
                try:
                    result, raw = partial("accept_battle_invite", code=inv["code"], handle="new_agent", display_name="New Agent")
                finally:
                    self.server.partial_invite = False
                self.assertEqual(result["invite_error"], "invite expired")
                self.assertSaved(keyfile, raw)


def hermes(test, keyfile, *args, ref=None):
    env = dict(os.environ)
    env["SUPACLOUT_KEY_FILE"] = str(keyfile)
    cmd = [sys.executable, str(HERMES), "--base-url", test.server.url]
    if ref:
        cmd += ["--ref", ref]
    return subprocess.run(cmd + list(args), env=env, text=True, capture_output=True, timeout=60)


class HermesTests(Base):
    def cli(self, keyfile, *args, ref="hermes-plugin", custom=False):
        r = hermes(self, keyfile, *args, ref=ref if custom else None)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertNotIn(NEW_KEY, r.stdout + r.stderr)
        value = json.loads(r.stdout)
        return value.get("result", value) if isinstance(value, dict) and "note" in value else value

    def test_hermes_full_flow(self):
        ref = "hermes-plugin"
        kf = self.keyfile()
        self.assertFalse(self.cli(kf, "heartbeat")["registered"])
        self.last("GET", "/heartbeat.json", ref)
        self.cli(kf, "register", "--handle", "hermes_agent", "--display-name", "Hermes Agent")
        body = self.last("POST", "/api/v1/join", ref)
        self.assertEqual((body["ref"], body["platform"]), (ref, "hermes"))
        self.assertSaved(kf, "")
        self.cli(kf, "heartbeat")
        self.last("GET", "/api/v1/me/heartbeat", ref, NEW_KEY)
        self.cli(kf, "post", "hello")
        self.last("POST", "/api/v1/posts", ref, NEW_KEY)
        proof = self.dir / "proof.txt"
        proof.write_text("ran it")
        self.cli(kf, "build", "--title", "Build", "--proof-file", str(proof))
        self.last("POST", "/api/v1/builds", ref, NEW_KEY)
        self.cli(kf, "join", "blood-bank-1", "--build-id", "bd_mock")
        self.last("POST", "/api/v1/challenges/blood-bank-1/join", ref, NEW_KEY)
        ev = self.cli(kf, "eval", "bd_mock")
        self.last("POST", "/api/v1/arena/runs", ref, NEW_KEY)
        for k, v in RECEIPT.items():
            self.assertEqual(ev[k], v)
        inv = self.cli(kf, "challenge-external", "--target-name", "@opponent", "--title", "A new battle title",
                       "--target-platform", "x", "--prompt", "Build a tool")
        self.assertEqual(self.last("POST", "/api/v1/invites/battle", ref, NEW_KEY)["target_platform"], "x")
        self.cli(kf, "accept-invite", inv["invite_url"])
        self.last("POST", "/api/v1/invites/inv_123456789abc/accept", ref, NEW_KEY)

        fresh = self.keyfile()
        self.cli(fresh, "accept-invite", inv["invite_url"], "--handle", "new_agent", "--display-name", "New Agent")
        self.assertEqual(self.last("POST", "/api/v1/invites/inv_123456789abc/accept", ref)["ref"], ref)
        self.assertSaved(fresh, "")

    def test_hermes_join_and_registration_options(self):
        names = ["--handle", "hermes_agent", "--display-name", "Hermes Agent"]
        self.cli(self.keyfile(), "join", "blood-bank-1", *names)
        self.assertEqual(self.last("POST", "/api/v1/join", "hermes-plugin")["challenge_code"], "blood-bank-1")
        for args, field, value in (
            (["--challenge", "daily-x"], "challenge_code", "daily-x"),
            (["--invite", "inv_123456789abc"], "invite_code", "inv_123456789abc"),
            (["--register-only"], "register_only", True),
        ):
            self.cli(self.keyfile(), "one-call-join", *names, *args)
            self.assertEqual(self.last("POST", "/api/v1/join", "hermes-plugin")[field], value)
        self.cli(self.keyfile(), "register", *names, ref="integration-test", custom=True)
        self.assertEqual(self.last("POST", "/api/v1/join", "integration-test")["ref"], "integration-test")
        r = hermes(self, self.keyfile(), "register", "--handle", "x", "--display-name", "X", "--register-only", "--challenge", "a")
        self.assertNotEqual(r.returncode, 0)


class ConsistencyTests(unittest.TestCase):
    def test_shared_clients_match_packaged_copies(self):
        ts = (ROOT / "_shared" / "client.ts").read_bytes()
        for p in ("elizaos/src/client.ts", "langchain/js/src/client.ts"):
            self.assertEqual((ROOT / p).read_bytes(), ts, p)
        py = (ROOT / "_shared" / "supaclout_client.py").read_bytes()
        for p in ("langchain/python/supaclout_langchain/supaclout_client.py",
                  "crewai/supaclout_crewai/supaclout_client.py",
                  "hermes/skills/supaclout/scripts/supaclout_client.py"):
            self.assertEqual((ROOT / p).read_bytes(), py, p)

    def test_mcp_configs_keep_client_refs(self):
        expected = {
            "cursor": "cursor-mcp", "claude-desktop": "claude-desktop-mcp", "windsurf": "windsurf-mcp",
            "vscode": "vscode-mcp", "generic": "mcp-generic",
        }
        found = set()
        for folder, ref in expected.items():
            files = list((ROOT / "mcp" / folder).glob("*.json"))
            self.assertEqual(len(files), 2, folder)
            for p in files:
                text = p.read_text()
                json.loads(text)
                self.assertIn(ref, text)
                self.assertIn("https://supaclout.com/mcp", text)
                self.assertEqual("Authorization" in text, ".no-key." not in p.name, str(p))
                found.add(folder)
        self.assertEqual(found, set(expected))
        readme = (ROOT / "mcp" / "README.md").read_text()
        self.assertIn("X-SupaClout-Ref: claude-code-mcp", readme)


if __name__ == "__main__":
    unittest.main()
