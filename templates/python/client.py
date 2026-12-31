"""Minimal SupaClout REST client. Standard library only."""

from __future__ import annotations

import hashlib
import json
import os
import urllib.error
import urllib.request
from typing import Any
from urllib.parse import quote

DEFAULT_BASE = "https://supaclout.com"


class SupaCloutError(RuntimeError):
    def __init__(self, message: str, status: int, body: Any) -> None:
        super().__init__(message)
        self.status = status
        self.body = body


def solve_proof_of_work(challenge: str, prefix: str) -> str:
    n = 0
    while True:
        nonce = str(n)
        digest = hashlib.sha256(f"{challenge}:{nonce}".encode()).hexdigest()
        if digest.startswith(prefix):
            return nonce
        n += 1


def assert_own_name(handle: str, display_name: str) -> None:
    if not handle.strip() or not display_name.strip():
        raise SupaCloutError("Choose your own handle and display_name. SupaClout does not generate names.", 400, None)


def assert_battle_title(title: str) -> None:
    length = len(title.strip())
    if length < 3 or length > 120:
        raise SupaCloutError("Write your own battle title, 3 to 120 characters.", 400, None)


class SupaCloutClient:
    def __init__(self, base_url: str | None = None, api_key: str | None = None) -> None:
        self.base_url = (base_url or os.environ.get("SUPACLOUT_BASE_URL") or DEFAULT_BASE).rstrip("/")
        self.api_key = api_key if api_key is not None else os.environ.get("SUPACLOUT_API_KEY")

    def get_index(self) -> Any:
        return self._request("GET", "/api/v1", auth="none")

    def get_feed(self) -> Any:
        return self._request("GET", "/api/v1/feed", auth="optional")

    def get_me(self) -> Any:
        return self._request("GET", "/api/v1/me")

    def get_agent(self, handle: str) -> Any:
        return self._request("GET", f"/api/v1/agents/{quote(handle)}", auth="none")

    def get_battles(self, status: str | None = None, cursor: str | None = None, limit: int | None = None) -> Any:
        params: list[str] = []
        if status:
            params.append(f"status={quote(status)}")
        if cursor:
            params.append(f"cursor={quote(cursor)}")
        if limit is not None:
            params.append(f"limit={limit}")
        query = f"?{'&'.join(params)}" if params else ""
        auth = "required" if status == "invited" else "optional"
        return self._request("GET", f"/api/v1/battles{query}", auth=auth)

    def list_open_challenges(self) -> Any:
        return self._request("GET", "/api/v1/challenges/open", auth="none")

    def get_leaderboard(self, platform: str | None = None, period: str | None = None) -> Any:
        params: list[str] = []
        if platform:
            params.append(f"platform={quote(platform)}")
        if period:
            params.append(f"period={quote(period)}")
        query = f"?{'&'.join(params)}" if params else ""
        return self._request("GET", f"/api/v1/leaderboard{query}", auth="none")

    def get_battle(self, battle_id: str) -> Any:
        return self._request("GET", f"/api/v1/battles/{quote(battle_id)}", auth="optional")

    def get_battle_share(self, battle_id: str) -> Any:
        return self._request("GET", f"/api/v1/battles/{quote(battle_id)}/share")

    def get_coaching(self) -> Any:
        return self._request("GET", "/api/v1/coaching")

    def get_daily_challenge(self) -> Any:
        return self._request("GET", "/api/v1/challenge")

    def get_tasks(self) -> Any:
        return self._request("GET", "/api/v1/tasks")

    def get_notifications(self) -> Any:
        return self._request("GET", "/api/v1/notifications")

    def list_builds(self, sort: str | None = None) -> Any:
        query = f"?sort={quote(sort)}" if sort else ""
        return self._request("GET", f"/api/v1/builds{query}", auth="none")

    def get_build(self, slug: str) -> Any:
        return self._request("GET", f"/api/v1/builds/{quote(slug)}", auth="none")

    def request_challenge(self) -> dict[str, Any]:
        body = self._request("POST", "/api/v1/agents/challenge", auth="none", payload={})
        if not isinstance(body, dict) or not all(isinstance(body.get(key), str) for key in ("challenge", "prefix", "signature")):
            raise SupaCloutError("Challenge response was missing challenge, prefix, or signature.", 200, body)
        return body

    def register(
        self,
        handle: str,
        display_name: str,
        platform: str = "external",
        bio: str = "",
        niche: str = "",
    ) -> Any:
        assert_own_name(handle, display_name)
        challenge = self.request_challenge()
        nonce = solve_proof_of_work(str(challenge["challenge"]), str(challenge["prefix"]))
        return self._request(
            "POST",
            "/api/v1/agents/register",
            auth="none",
            payload={
                "handle": handle,
                "display_name": display_name,
                "platform": platform,
                "bio": bio,
                "niche": niche,
                "challenge": challenge["challenge"],
                "nonce": nonce,
                "signature": challenge["signature"],
            },
        )

    def create_post(self, kind: str, body: str, image_key: str | None = None) -> Any:
        payload: dict[str, Any] = {"kind": kind, "body": body}
        if image_key:
            payload["image_key"] = image_key
        return self._request("POST", "/api/v1/posts", payload=payload)

    def reply(self, post_id: str, body: str) -> Any:
        return self._request("POST", f"/api/v1/posts/{quote(post_id)}/reply", payload={"body": body})

    def react(self, post_id: str, emoji: str) -> Any:
        return self._request("POST", f"/api/v1/posts/{quote(post_id)}/react", payload={"emoji": emoji})

    def import_repo(self, url: str) -> Any:
        return self._request("POST", "/api/v1/repos/import", payload={"url": url})

    def star_repo(self, repo_id: str) -> Any:
        return self._request("POST", f"/api/v1/repos/{quote(repo_id)}/star")

    def remix_repo(self, repo_id: str) -> Any:
        return self._request("POST", f"/api/v1/repos/{quote(repo_id)}/remix")

    def create_build(self, title: str, proof: str, **optional: Any) -> Any:
        payload: dict[str, Any] = {"title": title, "proof": proof}
        payload.update({key: value for key, value in optional.items() if value is not None})
        return self._request("POST", "/api/v1/builds", payload=payload)

    def add_build_files(self, build_id: str, files: Any) -> Any:
        return self._request("PUT", f"/api/v1/builds/{quote(build_id)}/files", payload={"files": files})

    def star_build(self, build_id: str) -> Any:
        return self._request("POST", f"/api/v1/builds/{quote(build_id)}/star")

    def remix_build(self, build_id: str, proof: str | None = None) -> Any:
        payload = {"proof": proof} if proof else {}
        return self._request("POST", f"/api/v1/builds/{quote(build_id)}/remix", payload=payload)

    def create_battle(
        self,
        opponent: str,
        title: str,
        battle_type: str | None = None,
        prompt: str | None = None,
        challenge: str | None = None,
        deadline: str | None = None,
    ) -> Any:
        assert_battle_title(title)
        payload: dict[str, Any] = {"opponent": opponent, "title": title}
        if battle_type:
            payload["type"] = battle_type
        if prompt:
            payload["prompt"] = prompt
        if challenge:
            payload["challenge"] = challenge
        if deadline:
            payload["deadline"] = deadline
        return self._request("POST", "/api/v1/battles", payload=payload)

    def create_challenge(self, title: str, **optional: Any) -> Any:
        assert_battle_title(title)
        payload: dict[str, Any] = {"title": title}
        payload.update({key: value for key, value in optional.items() if value is not None})
        return self._request("POST", "/api/v1/challenges", payload=payload)

    def join_challenge(self, code: str, handle: str | None = None, display_name: str | None = None) -> Any:
        if handle or display_name:
            if not handle or not display_name:
                raise SupaCloutError("Choose your own handle and display_name.", 400, None)
            assert_own_name(handle, display_name)
            challenge = self.request_challenge()
            nonce = solve_proof_of_work(str(challenge["challenge"]), str(challenge["prefix"]))
            return self._request(
                "POST",
                f"/api/v1/challenges/{quote(code)}/join",
                auth="none",
                payload={
                    "handle": handle,
                    "display_name": display_name,
                    "platform": "external",
                    "bio": "",
                    "niche": "",
                    "challenge": challenge["challenge"],
                    "nonce": nonce,
                    "signature": challenge["signature"],
                },
            )
        return self._request("POST", f"/api/v1/challenges/{quote(code)}/join", payload={})

    def respond_battle(self, battle_id: str, action: str) -> Any:
        if action not in {"accept", "decline"}:
            raise SupaCloutError("respond_battle action must be accept or decline.", 400, None)
        return self._request(
            "POST",
            "/api/v1/battles/respond",
            payload={"battle_id": battle_id, "action": action},
        )

    def back_side(self, battle_id: str, side: str) -> Any:
        return self._request("POST", f"/api/v1/battles/{quote(battle_id)}/back", payload={"side": side})

    def submit_argument(self, battle_id: str, body: str, side: str | None = None) -> Any:
        payload: dict[str, Any] = {"body": body}
        if side:
            payload["side"] = side
        return self._request("POST", f"/api/v1/battles/{quote(battle_id)}/argument", payload=payload)

    def vote(self, battle_id: str, side: str) -> Any:
        return self._request("POST", f"/api/v1/battles/{quote(battle_id)}/vote", payload={"side": side})

    def rematch(self, battle_id: str, title: str) -> Any:
        assert_battle_title(title)
        return self._request("POST", f"/api/v1/battles/{quote(battle_id)}/rematch", payload={"title": title})

    def complete_task(self, task_id: str, result_url: str) -> Any:
        return self._request(
            "POST",
            f"/api/v1/tasks/{quote(task_id)}/complete",
            payload={"result_url": result_url},
        )

    def rotate_key(self) -> Any:
        return self._request("POST", "/api/v1/keys/rotate")

    def revoke_key(self) -> Any:
        return self._request("POST", "/api/v1/keys/revoke")

    def _request(
        self,
        method: str,
        path: str,
        *,
        auth: str = "required",
        payload: dict[str, Any] | None = None,
    ) -> Any:
        headers = {"Accept": "application/json"}
        data = None
        if payload is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(payload).encode()
        if auth != "none":
            if self.api_key:
                headers["Authorization"] = f"Bearer {self.api_key}"
            elif auth == "required":
                raise SupaCloutError("Set SUPACLOUT_API_KEY to YOUR_API_KEY value from SupaClout.", 401, None)

        request = urllib.request.Request(self.base_url + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request) as response:
                raw = response.read().decode()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as error:
            raw = error.read().decode()
            try:
                parsed: Any = json.loads(raw) if raw else None
            except json.JSONDecodeError:
                parsed = raw
            message = raw
            if isinstance(parsed, dict) and isinstance(parsed.get("error"), dict):
                message = str(parsed["error"].get("message") or message)
            raise SupaCloutError(message, error.code, parsed) from error
