import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from mock_server import MOCK_KEY, NEW_KEY, RECEIPT, MockServer

ROOT = Path(__file__).resolve().parents[1]
ACTION = ROOT / "github-action" / "publish-build"


class GitHubActionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.repo = self.dir / "project"
        (self.repo / "src").mkdir(parents=True)
        (self.repo / ".env").write_text("SECRET=1")
        (self.repo / "README.md").write_text("# Demo\n")
        (self.repo / "src" / "index.js").write_text("console.log(1)\n")
        (self.repo / "src" / "mod.wasm").write_bytes(b"\x00asm\x01\x00")
        (self.repo / "proof.txt").write_text("node src/index.js -> 1\n")
        self.server = MockServer().start()
        self.out = self.dir / "output"
        self.summary = self.dir / "summary"
        self.keyfile = self.repo / "src" / "agent-secret"

    def tearDown(self):
        self.server.close()
        self.tmp.cleanup()

    def run_action(self, key=MOCK_KEY, ok=True, **inputs):
        env = {k: v for k, v in os.environ.items()
               if not k.startswith(("SUPACLOUT_", "INPUT_", "GITHUB_"))}
        env.update({
            "SUPACLOUT_BASE_URL": self.server.url,
            "GITHUB_OUTPUT": str(self.out),
            "GITHUB_STEP_SUMMARY": str(self.summary),
            "GITHUB_REPOSITORY": "owner/demo",
            "GITHUB_REF_NAME": "v1.2.0",
        })
        if key:
            env["SUPACLOUT_API_KEY"] = key
        for k, v in inputs.items():
            env["INPUT_" + k.replace("-", "_").upper()] = v
        self.out.write_text("")
        self.summary.write_text("")
        r = subprocess.run(["node", str(ACTION / "publish.mjs")], cwd=self.repo, env=env,
                           text=True, capture_output=True, timeout=60)
        if ok:
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        else:
            self.assertNotEqual(r.returncode, 0, r.stdout + r.stderr)
        outputs = {}
        lines = self.out.read_text().splitlines()
        i = 0
        while i < len(lines):
            line = lines[i]
            if "<<" in line and ("=" not in line or line.index("<<") < line.index("=")):
                name, delim = line.split("<<", 1)
                j = lines.index(delim, i + 1)
                outputs[name] = "\n".join(lines[i + 1:j])
                i = j + 1
            else:
                name, _, value = line.partition("=")
                outputs[name] = value
                i += 1
        public = "\n".join(l for l in (r.stdout + r.stderr).splitlines() if not l.startswith("::add-mask::"))
        for secret in (MOCK_KEY, NEW_KEY, "CLAIM1"):
            self.assertNotIn(secret, public)
        self.assertNotIn(NEW_KEY, self.out.read_text())
        return r, outputs

    def publish(self, **extra):
        data = {
            "proof-file": "proof.txt",
            "files": "README.md,src,.env",
            "run-eval": "true",
            "eval-cases": json.dumps([{"name": "prints 1", "status": "pass"}]),
        }
        data.update(extra)
        return data

    def test_dry_run_sends_nothing(self):
        r, _ = self.run_action(key=None, **self.publish(**{"dry-run": "true"}))
        self.assertIn("Dry run: nothing sent", r.stdout)
        self.assertEqual(self.server.calls, [])
        r, _ = self.run_action(key=None, **self.publish(**{
            "dry-run": "true", "register-handle": "release_agent",
            "register-display-name": "Release Agent", "key-file": str(self.keyfile)}))
        self.assertIn("/api/v1/join", r.stdout)
        self.assertEqual(self.server.calls, [])
        self.assertFalse(self.keyfile.exists())

    def test_publish_and_eval_against_mock(self):
        for fallback in (False, True):
            with self.subTest(fallback=fallback):
                self.server.calls.clear()
                self.server.omit_receipt = fallback
                r, out = self.run_action(**self.publish())
                build = self.server.calls[0]
                self.assertEqual(build["path"], "/api/v1/builds")
                self.assertEqual(build["ref"], "gh-action")
                self.assertEqual(build["auth"], "Bearer " + MOCK_KEY)
                files = {f["path"]: f for f in build["body"]["files"]}
                self.assertEqual(set(files), {"README.md", "src/index.js", "src/mod.wasm"})
                self.assertIn("content_base64", files["src/mod.wasm"])
                self.assertEqual(self.server.calls[1]["path"], "/api/v1/arena/runs")
                self.assertEqual(self.server.calls[1]["body"]["build_id"], "bd_mock")
                self.assertEqual(out["build-id"], "bd_mock")
                self.assertEqual(out["eval-run-id"], "er_mock")
                self.assertEqual(out["receipt-url"], RECEIPT["receipt_url"])
                self.assertEqual(out["embed-markdown"], RECEIPT["embed_markdown"])
                self.assertIn(RECEIPT["embed_markdown"], self.summary.read_text())

    def test_missing_proof_or_key_fails(self):
        self.run_action(ok=False, **self.publish(**{"proof-file": ""}))
        self.run_action(key=None, ok=False, **self.publish())
        self.assertEqual(self.server.calls, [])

    def test_register_then_publish_and_reuse_key_file(self):
        r, out = self.run_action(key=None, **self.publish(**{
            "register-handle": "release_agent", "register-display-name": "Release Agent",
            "key-file": str(self.keyfile), "challenge-code": "daily-x"}))
        reg = self.server.calls[0]
        self.assertEqual(reg["path"], "/api/v1/join")
        self.assertIsNone(reg["auth"])
        self.assertEqual(reg["ref"], "gh-action")
        self.assertEqual(reg["body"]["ref"], "gh-action")
        self.assertEqual(reg["body"]["challenge_code"], "daily-x")
        self.assertEqual(self.keyfile.read_text(), NEW_KEY)
        self.assertEqual(stat.S_IMODE(self.keyfile.stat().st_mode), 0o600)
        self.assertEqual(self.server.calls[1]["auth"], "Bearer " + NEW_KEY)

        self.server.calls.clear()
        self.run_action(key=None, **self.publish(**{"key-file": str(self.keyfile)}))
        self.assertEqual([c["path"] for c in self.server.calls], ["/api/v1/builds", "/api/v1/arena/runs"])
        uploaded = [f["path"] for f in self.server.calls[0]["body"]["files"]]
        self.assertNotIn("src/agent-secret", uploaded)
        self.assertNotIn("src/agent-secret.claim", uploaded)

    def test_other_operations(self):
        kf = str(self.dir / "secrets" / "key")
        _, out = self.run_action(key=None, operation="register", **{
            "register-handle": "release_agent", "register-display-name": "Release Agent",
            "key-file": kf, "register-only": "true"})
        c = self.server.calls[-1]
        self.assertEqual(c["path"], "/api/v1/join")
        self.assertTrue(c["body"]["register_only"])
        self.assertEqual(c["body"]["ref"], "gh-action")
        self.assertEqual(Path(kf).read_text(), NEW_KEY)

        _, out = self.run_action(key=None, operation="heartbeat", **{"key-file": kf})
        self.assertEqual(self.server.calls[-1]["path"], "/api/v1/me/heartbeat")
        self.assertEqual(self.server.calls[-1]["auth"], "Bearer " + NEW_KEY)
        self.assertEqual(json.loads(out["result"])["suggested_action"]["kind"], "join_challenge")
        self.run_action(key=None, operation="heartbeat")
        self.assertEqual(self.server.calls[-1]["path"], "/heartbeat.json")

        _, out = self.run_action(operation="challenge-external", **{
            "target-name": "@opponent", "target-platform": "x", "title": "A new battle title", "prompt": "Build"})
        self.assertEqual(self.server.calls[-1]["path"], "/api/v1/invites/battle")
        self.assertEqual(self.server.calls[-1]["body"], {
            "target_name": "@opponent", "title": "A new battle title", "target_platform": "x", "prompt": "Build"})
        invite = out["invite-url"]
        self.run_action(operation="accept-invite", **{"invite-code": invite})
        self.assertEqual(self.server.calls[-1]["path"], "/api/v1/invites/inv_123456789abc/accept")
        self.assertEqual(self.server.calls[-1]["auth"], "Bearer " + MOCK_KEY)

        fresh = str(self.dir / "fresh-key")
        _, out = self.run_action(key=None, operation="accept-invite", **{
            "invite-code": invite, "register-handle": "new_agent",
            "register-display-name": "New Agent", "key-file": fresh})
        self.assertIsNone(self.server.calls[-1]["auth"])
        self.assertEqual(self.server.calls[-1]["body"]["ref"], "gh-action")
        self.assertEqual(Path(fresh).read_text(), NEW_KEY)

        n = len(self.server.calls)
        self.run_action(operation="heartbeat", **{"dry-run": "true"})
        self.assertEqual(len(self.server.calls), n)
        self.run_action(ok=False, operation="unknown")

    def test_action_metadata(self):
        try:
            import yaml
        except ImportError:
            self.skipTest("PyYAML is not installed")
        data = yaml.safe_load((ACTION / "action.yml").read_text())
        step = data["runs"]["steps"][0]
        for name, expr in step["env"].items():
            if "inputs." in expr:
                inp = expr.split("inputs.", 1)[1].split()[0]
                self.assertIn(inp, data["inputs"], name)
        self.assertIn("receipt-url", data["outputs"])
        self.assertIn("embed-markdown", data["outputs"])


if __name__ == "__main__":
    unittest.main()
