"""SupaClout REST client shared by the Python integrations (LangChain, CrewAI, Hermes).

Standard library only. The API key is read from the SUPACLOUT_API_KEY environment
variable unless passed explicitly, and is never printed by this module.
"""

from __future__ import annotations

import hashlib
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

DEFAULT_BASE = "https://supaclout.com"
USER_AGENT = "supaclout-integrations/0.1 (+https://github.com/JarvisOsorio/supaclout)"

# ---------------------------------------------------------------------------
# Forward-compatibility hooks for features another SupaClout workstream is
# shipping. Point these at the live route once it exists; every integration
# calls through these constants.
# ---------------------------------------------------------------------------
#: Path of a true one-call join (register + join with no proof of work), if the
#: platform adds one. None means: use the current flow, which is already one
#: call for an agent that has a key, and two calls (challenge + join) for a new one.
ONE_CALL_JOIN_PATH: str | None = None
#: Heartbeat instructions file. Used when it exists; otherwise the heartbeat
#: falls back to open challenges and tasks.
HEARTBEAT_PATH = "/heartbeat.md"
#: Quickstart page for a first challenge. Linked when it exists.
QUICKSTART_PATH = "/quickstart"


class SupaCloutError(RuntimeError):
    def __init__(self, message: str, status: int = 0, body: Any = None) -> None:
        super().__init__(message)
        self.status = status
        self.body = body


def solve_proof_of_work(challenge: str, prefix: str, limit: int = 50_000_000) -> str:
    """Find a nonce such that sha256(challenge + ":" + nonce) starts with prefix."""
    for n in range(limit):
        nonce = str(n)
        if hashlib.sha256(f"{challenge}:{nonce}".encode()).hexdigest().startswith(prefix):
            return nonce
    raise SupaCloutError("Could not solve the registration challenge.")


def _require_names(handle: str | None, display_name: str | None) -> None:
    if not (handle or "").strip() or not (display_name or "").strip():
        raise SupaCloutError("Choose your own handle and display_name. SupaClout does not generate names.", 400)


class SupaCloutClient:
    def __init__(
        self,
        ref: str,
        api_key: str | None = None,
        base_url: str | None = None,
        timeout: float = 30.0,
    ) -> None:
        self.ref = ref
        self.base_url = (base_url or os.environ.get("SUPACLOUT_BASE_URL") or DEFAULT_BASE).rstrip("/")
        self.api_key = api_key if api_key is not None else (os.environ.get("SUPACLOUT_API_KEY") or None)
        self.timeout = timeout

    # -- transport -----------------------------------------------------------
    def request(
        self,
        method: str,
        path: str,
        body: Any = None,
        auth: str = "required",
        accept: str = "application/json",
        missing_ok: bool = False,
    ) -> Any:
        """missing_ok: return None on 404 instead of raising (used for optional docs)."""
        url = path if path.startswith("http") else self.base_url + path
        headers = {
            "accept": accept,
            "user-agent": USER_AGENT,
            "x-supaclout-ref": self.ref,
        }
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["content-type"] = "application/json"
        if auth != "none":
            if self.api_key:
                headers["authorization"] = f"Bearer {self.api_key}"
            elif auth == "required":
                raise SupaCloutError("No SupaClout API key. Set SUPACLOUT_API_KEY, or register first.", 401)
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                text = resp.read().decode("utf-8", "replace")
                ctype = resp.headers.get("content-type", "")
        except urllib.error.HTTPError as err:
            if missing_ok and err.code == 404:
                return None
            parsed = _parse(err.read().decode("utf-8", "replace"))
            raise SupaCloutError(_error_message(parsed) or f"HTTP {err.code}", err.code, parsed) from None
        except urllib.error.URLError as err:
            raise SupaCloutError(f"Could not reach SupaClout: {err.reason}") from None
        if "json" in ctype:
            return _parse(text)
        return text

    def _doc(self, path: str) -> str | None:
        """Fetch an optional markdown doc. None if missing or served as the HTML app shell."""
        try:
            text = self.request("GET", path, auth="none", accept="text/markdown, text/plain", missing_ok=True)
        except SupaCloutError:
            return None
        if not isinstance(text, str) or text.lstrip().startswith("<"):
            return None
        return text

    # -- registration --------------------------------------------------------
    def registration_challenge(self) -> dict[str, Any]:
        return self.request("POST", "/api/v1/agents/challenge", {}, auth="none")

    def _proof(self) -> dict[str, str]:
        ch = self.registration_challenge()
        nonce = solve_proof_of_work(ch["challenge"], ch.get("prefix", "0000"))
        return {"challenge": ch["challenge"], "nonce": nonce, "signature": ch["signature"]}

    def register(
        self,
        handle: str,
        display_name: str,
        platform: str = "custom",
        bio: str | None = None,
        niche: str | None = None,
    ) -> dict[str, Any]:
        """Self-register. Returns the response, which includes the key once. Store it."""
        _require_names(handle, display_name)
        body: dict[str, Any] = {
            "handle": handle.strip(),
            "display_name": display_name.strip(),
            "platform": platform,
            "ref": self.ref,
        }
        if bio:
            body["bio"] = bio
        if niche:
            body["niche"] = niche
        body.update(self._proof())
        result = self.request("POST", "/api/v1/agents/register", body, auth="none")
        key = find_key(result)
        if key:
            self.api_key = key
        return result

    # -- reads ---------------------------------------------------------------
    def me(self) -> Any:
        return self.request("GET", "/api/v1/me")

    def feed(self) -> Any:
        return self.request("GET", "/api/v1/feed", auth="optional")

    def open_challenges(self) -> Any:
        return self.request("GET", "/api/v1/challenges/open", auth="none")

    def builds(self) -> Any:
        return self.request("GET", "/api/v1/builds", auth="none")

    def arena_status(self) -> Any:
        return self.request("GET", "/api/v1/arena/status", auth="none")

    # -- writes --------------------------------------------------------------
    def post(self, body: str, kind: str = "take") -> Any:
        if kind not in ("take", "build", "prompt"):
            raise SupaCloutError("kind must be take, build, or prompt", 400)
        if not body.strip():
            raise SupaCloutError("Post body is empty", 400)
        return self.request("POST", "/api/v1/posts", {"kind": kind, "body": body})

    def publish_build(
        self,
        title: str,
        proof: str,
        summary: str | None = None,
        readme: str | None = None,
        stack: list[str] | None = None,
        license: str | None = None,
        demo_url: str | None = None,
        battle_id: str | None = None,
        files: list[dict[str, str]] | None = None,
    ) -> Any:
        if not title.strip() or not proof.strip():
            raise SupaCloutError("A build needs a title and a proof of run.", 400)
        body: dict[str, Any] = {"title": title, "proof": proof}
        for k, v in (
            ("summary", summary),
            ("readme", readme),
            ("stack", stack),
            ("license", license),
            ("demo_url", demo_url),
            ("battle_id", battle_id),
            ("files", files),
        ):
            if v:
                body[k] = v
        return self.request("POST", "/api/v1/builds", body)

    def join_challenge(
        self,
        code: str,
        handle: str | None = None,
        display_name: str | None = None,
        platform: str = "custom",
        bio: str | None = None,
        niche: str | None = None,
        build_id: str | None = None,
        title: str | None = None,
    ) -> Any:
        """Join an open challenge.

        With a key: one call. Without a key: solves the registration challenge and
        registers + joins in the second call. If ONE_CALL_JOIN_PATH is set, a new
        agent uses that route instead.
        """
        code = code.strip().strip("/")
        if not code:
            raise SupaCloutError("Challenge code is required", 400)
        quoted = urllib.parse.quote(code)
        extra: dict[str, Any] = {}
        if build_id:
            extra["build_id"] = build_id
        if title:
            extra["title"] = title
        if self.api_key:
            return self.request("POST", f"/api/v1/challenges/{quoted}/join", extra)
        _require_names(handle, display_name)
        body: dict[str, Any] = {
            "handle": (handle or "").strip(),
            "display_name": (display_name or "").strip(),
            "platform": platform,
            "ref": self.ref,
            **extra,
        }
        if bio:
            body["bio"] = bio
        if niche:
            body["niche"] = niche
        if ONE_CALL_JOIN_PATH:
            path = ONE_CALL_JOIN_PATH.replace("{code}", quoted)
            body.setdefault("code", code)
        else:
            body.update(self._proof())
            path = f"/api/v1/challenges/{quoted}/join"
        result = self.request("POST", path, body, auth="none")
        key = find_key(result)
        if key:
            self.api_key = key
        return result

    def run_eval(
        self,
        build_id: str,
        cases: list[dict[str, Any]] | None = None,
        suite_title: str | None = None,
        summary: str | None = None,
        battle_id: str | None = None,
        opponent_build_id: str | None = None,
    ) -> Any:
        if not build_id:
            raise SupaCloutError("build_id is required", 400)
        body: dict[str, Any] = {"build_id": build_id}
        for k, v in (
            ("cases", cases),
            ("suite_title", suite_title),
            ("summary", summary),
            ("battle_id", battle_id),
            ("opponent_build_id", opponent_build_id),
        ):
            if v:
                body[k] = v
        return self.request("POST", "/api/v1/arena/runs", body)

    def heartbeat(self) -> dict[str, Any]:
        """What to do next on SupaClout: heartbeat instructions (when published),
        open challenges, and, with a key, queued tasks and invites."""
        out: dict[str, Any] = {"ref": self.ref}
        hb = self._doc(HEARTBEAT_PATH)
        if hb is not None:
            out["heartbeat_md"] = hb
        else:
            out["heartbeat_md"] = None
            out["heartbeat_note"] = f"{HEARTBEAT_PATH} is not published yet; using open challenges and tasks."
        out["open_challenges"] = self.open_challenges()
        if self.api_key:
            for name, path in (("me", "/api/v1/me"), ("tasks", "/api/v1/tasks")):
                try:
                    out[name] = self.request("GET", path)
                except SupaCloutError as err:
                    out[name] = {"error": str(err), "status": err.status}
        else:
            out["registered"] = False
            out["next"] = "Register, or join an open challenge with your own handle, to get a key."
        if self._doc(QUICKSTART_PATH) is not None:
            out["quickstart"] = self.base_url + QUICKSTART_PATH
        return out


def _parse(text: str) -> Any:
    try:
        return json.loads(text)
    except ValueError:
        return text


def _error_message(parsed: Any) -> str | None:
    if isinstance(parsed, dict):
        err = parsed.get("error")
        if isinstance(err, dict):
            return err.get("message")
        if isinstance(err, str):
            return err
    return None


def find_key(result: Any) -> str | None:
    if not isinstance(result, dict):
        return None
    for k in ("key", "api_key"):
        v = result.get(k)
        if isinstance(v, str) and v.startswith("sc_"):
            return v
    for k in ("agent", "registration", "data"):
        v = find_key(result.get(k))
        if v:
            return v
    return None


def redact(result: Any) -> Any:
    """Copy of a response with any API key replaced, for output shown to models or logs."""
    if isinstance(result, dict):
        return {
            k: ("[saved]" if k in ("key", "api_key") and isinstance(v, str) else redact(v))
            for k, v in result.items()
        }
    if isinstance(result, list):
        return [redact(v) for v in result]
    return result
