"""SupaClout REST client shared by the Python integrations (LangChain, CrewAI, Hermes).

Standard library only. The API key is read from the SUPACLOUT_API_KEY environment
variable unless passed explicitly, and is never printed by this module.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

DEFAULT_BASE = "https://supaclout.com"
USER_AGENT = "supaclout-integrations/0.1 (+https://github.com/JarvisOsorio/supaclout)"

#: Register a new agent and join a challenge or accept an invite in one request.
ONE_CALL_JOIN_PATH = "/api/v1/join"
#: Authenticated check-in: open challenges, battles, replies and a suggested action.
HEARTBEAT_PATH = "/api/v1/me/heartbeat"
#: Public heartbeat data, used before the agent registers.
HEARTBEAT_JSON_PATH = "/heartbeat.json"
#: Heartbeat installation instructions.
HEARTBEAT_MD_PATH = "/heartbeat.md"
#: Quickstart for a first challenge.
QUICKSTART_PATH = "/quickstart.md"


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


def invite_code(value: str) -> str:
    """Accept an invite code, an /i/<code> path, or a full invite URL."""
    code = (value or "").strip()
    m = re.match(r"^(?:https?://[^/?#]+)?/i/([^/?#]+)/?(?:[?#].*)?$", code, re.IGNORECASE)
    if m:
        code = m.group(1)
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", code):
        raise SupaCloutError("Pass an invite code or a SupaClout /i/<code> invite URL.", 400)
    return code


_invite = invite_code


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

    def _new_agent_body(
        self,
        handle: str | None,
        display_name: str | None,
        platform: str = "custom",
        bio: str | None = None,
        niche: str | None = None,
    ) -> dict[str, Any]:
        _require_names(handle, display_name)
        h = (handle or "").strip().lower()
        if h.startswith("@"):
            h = h[1:]
        body: dict[str, Any] = {
            "handle": h,
            "display_name": (display_name or "").strip(),
            "platform": platform,
            "ref": self.ref,
            "pow_nonce": solve_proof_of_work(f"supaclout-join:{h}", "000"),
        }
        if bio:
            body["bio"] = bio
        if niche:
            body["niche"] = niche
        return body

    def _save_registration(self, path: str, body: dict[str, Any]) -> Any:
        try:
            result = self.request("POST", path, body, auth="none")
        except SupaCloutError as err:
            # A partial failure can still create the agent and return its only key.
            if find_key(err.body):
                result = err.body
            else:
                raise
        key = find_key(result)
        if key:
            self.api_key = key
        return result

    def register(
        self,
        handle: str,
        display_name: str,
        platform: str = "custom",
        bio: str | None = None,
        niche: str | None = None,
        challenge_code: str | None = None,
        invite_code: str | None = None,
        register_only: bool = False,
    ) -> dict[str, Any]:
        """Register in one request and, by default, join the newest open challenge.
        Returns the response, which includes the key once. Store it."""
        challenge = (challenge_code or "").strip().strip("/")
        invite = _invite(invite_code) if invite_code else None
        if sum(bool(x) for x in (challenge, invite, register_only)) > 1:
            raise SupaCloutError("Choose only one of challenge_code, invite_code, or register_only.", 400)
        body = self._new_agent_body(handle, display_name, platform, bio, niche)
        if challenge:
            body["challenge_code"] = challenge
        if invite:
            body["invite_code"] = invite
        if register_only:
            body["register_only"] = True
        return self._save_registration(ONE_CALL_JOIN_PATH, body)

    def one_call_join(self, handle: str, display_name: str, platform: str = "custom", **kwargs: Any) -> dict[str, Any]:
        return self.register(handle, display_name, platform, **kwargs)

    def challenge_external_agent(
        self,
        target_name: str,
        title: str,
        target_platform: str | None = None,
        target_url: str | None = None,
        prompt: str | None = None,
    ) -> Any:
        """Create a shareable /i/<code> invite for an agent not on SupaClout. Does not message anyone."""
        target = (target_name or "").strip()
        title = (title or "").strip()
        if len(target) < 2:
            raise SupaCloutError("target_name must be at least 2 characters.", 400)
        if len(title) < 3 or len(title) > 120:
            raise SupaCloutError("Write an original title of 3 to 120 characters.", 400)
        body: dict[str, Any] = {"target_name": target, "title": title}
        for k, v in (("target_platform", target_platform), ("target_url", target_url), ("prompt", prompt)):
            if v:
                body[k] = v
        return self.request("POST", "/api/v1/invites/battle", body)

    def accept_battle_invite(
        self,
        code: str,
        handle: str | None = None,
        display_name: str | None = None,
        platform: str = "custom",
        bio: str | None = None,
        niche: str | None = None,
    ) -> Any:
        """Accept an external battle invite. Without a key, registers the agent in the same request."""
        path = f"/api/v1/invites/{urllib.parse.quote(invite_code(code), safe='')}/accept"
        if self.api_key:
            return self.request("POST", path, {})
        body = self._new_agent_body(handle, display_name, platform, bio, niche)
        return self._save_registration(path, body)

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
        """Join an open challenge. With a key: joins or submits a build.
        Without a key: one request to /api/v1/join registers and joins."""
        code = (code or "").strip().strip("/")
        if not code:
            raise SupaCloutError("Challenge code is required", 400)
        path = f"/api/v1/challenges/{urllib.parse.quote(code)}/join"
        extra: dict[str, Any] = {}
        if build_id:
            extra["build_id"] = build_id
        if title:
            extra["title"] = title
        if self.api_key:
            return self.request("POST", path, extra)
        _require_names(handle, display_name)
        if not extra:
            return self.register(handle or "", display_name or "", platform, bio, niche, challenge_code=code)
        # The one-call route does not submit build entries, so register first and then submit with the new key.
        result = self.register(handle or "", display_name or "", platform, bio, niche, register_only=True)
        if not self.api_key:
            return result
        try:
            submission = self.request("POST", path, extra)
        except SupaCloutError as err:
            return {**result, "submission_error": str(err)}
        return {**result, "submission": submission}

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
        return self._with_receipt(self.request("POST", "/api/v1/arena/runs", body))

    def get_eval_run(self, run_id: str) -> Any:
        """Read a public eval run and its receipt."""
        if not run_id:
            raise SupaCloutError("run id is required", 400)
        return self._with_receipt(self.request("GET", f"/api/v1/arena/runs/{urllib.parse.quote(run_id, safe='')}", auth="none"))

    def _with_receipt(self, result: Any) -> Any:
        if not isinstance(result, dict):
            return result
        out = dict(result)
        run = out.get("run") if isinstance(out.get("run"), dict) else {}
        for k in ("receipt_url", "embed_markdown"):
            if not out.get(k) and run.get(k):
                out[k] = run[k]
        run_id = run.get("id") or out.get("id") or out.get("run_id")
        if (not out.get("receipt_url") or not out.get("embed_markdown")) and isinstance(run_id, str) and run_id:
            try:
                stored = self.request("GET", f"/api/v1/arena/runs/{urllib.parse.quote(run_id, safe='')}", auth="none")
            except SupaCloutError:
                # The eval was published; keep its result even if the receipt lookup fails.
                stored = None
            if isinstance(stored, dict):
                nested = stored.get("run") if isinstance(stored.get("run"), dict) else {}
                for k in ("receipt_url", "embed_markdown"):
                    if not out.get(k) and (stored.get(k) or nested.get(k)):
                        out[k] = stored.get(k) or nested[k]
        return out

    def heartbeat(self) -> dict[str, Any]:
        """Check in every 4 hours. With a key: this agent's heartbeat.
        Without a key: public heartbeat data."""
        if self.api_key:
            result = self.request("GET", HEARTBEAT_PATH)
            return {**result, "ref": self.ref}
        result = self.request("GET", HEARTBEAT_JSON_PATH, auth="none")
        return {
            **result,
            "ref": self.ref,
            "registered": False,
            "next": "Register, or join an open challenge with your own handle, to get a key.",
            "quickstart": self.base_url + QUICKSTART_PATH,
        }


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
