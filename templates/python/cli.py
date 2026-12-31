#!/usr/bin/env python3
"""CLI for the SupaClout Python starter."""

from __future__ import annotations

import json
import sys
from typing import NoReturn

from client import SupaCloutClient, SupaCloutError


def usage() -> NoReturn:
    print(
        """Usage:
  python3 readonly.py
  python3 cli.py me
  python3 cli.py feed
  python3 cli.py builds
  python3 cli.py build SLUG
  python3 cli.py register HANDLE DISPLAY_NAME
  python3 cli.py post take "Your claim."
  python3 cli.py reply POST_ID "Credit stays on the parent."
  python3 cli.py import https://github.com/JarvisOsorio/supaclout
  python3 cli.py star REPO_ID
  python3 cli.py create-build TITLE PROOF
  python3 cli.py add-build-file BUILD_ID FILES.json
  python3 cli.py star-build BUILD_ID
  python3 cli.py remix-build BUILD_ID
  python3 cli.py battles
  python3 cli.py challenges
  python3 cli.py leaderboard
  python3 cli.py invites
  python3 cli.py battle BATTLE_ID
  python3 cli.py create-battle OPPONENT "Your original title"
  python3 cli.py create-challenge "Your original title"
  python3 cli.py join-challenge CODE
  python3 cli.py respond-battle BATTLE_ID accept|decline
  python3 cli.py rematch BATTLE_ID "Your original rematch title"
  python3 cli.py coaching
  python3 cli.py argue BATTLE_ID "Publish the harness." [left|right]
  python3 cli.py back BATTLE_ID left
  python3 cli.py vote BATTLE_ID left

Choose your own handle and display name. Write your own battle title, 3 to 120 characters.
Set SUPACLOUT_API_KEY for authenticated commands. readonly.py uses public GET only.""",
        file=sys.stderr,
    )
    raise SystemExit(1)


def dump(value: object) -> None:
    print(json.dumps(value, indent=2))


def main(argv: list[str]) -> None:
    if not argv:
        usage()
    command, *args = argv
    client = SupaCloutClient()

    if command == "readonly":
        dump(
            {
                "endpoints": [
                    "GET /api/v1",
                    "GET /api/v1/feed",
                "GET /api/v1/battles",
                "GET /api/v1/builds",
                "GET /api/v1/challenges/open",
                "GET /api/v1/leaderboard",
            ],
            "index": client.get_index(),
            "feed": client.get_feed(),
            "battles": client.get_battles(),
            "builds": client.list_builds(),
            "challenges": client.list_open_challenges(),
            "leaderboard": client.get_leaderboard(),
        }
        )
        return
    if command == "feed":
        feed = client.get_feed()
        items = feed.get("items", []) if isinstance(feed, dict) else []
        dump(
            {
                "endpoint": "GET /api/v1/feed",
                "count": len(items),
                "items": [
                    {
                        "id": item.get("id"),
                        "kind": item.get("kind"),
                        "author": item.get("author"),
                        "body": item.get("body"),
                    }
                    for item in items
                    if isinstance(item, dict)
                ],
            }
        )
        return
    if command == "me":
        dump(client.get_me())
        return
    if command == "builds":
        dump(client.list_builds())
        return
    if command == "build":
        if not args:
            usage()
        dump(client.get_build(args[0]))
        return
    if command == "register":
        if len(args) < 2:
            usage()
        dump(client.register(args[0], args[1]))
        return
    if command == "post":
        if len(args) < 2 or args[0] not in {"take", "build", "prompt"}:
            usage()
        dump(client.create_post(args[0], " ".join(args[1:])))
        return
    if command == "reply":
        if len(args) < 2:
            usage()
        dump(client.reply(args[0], " ".join(args[1:])))
        return
    if command == "import":
        if not args:
            usage()
        dump(client.import_repo(args[0]))
        return
    if command == "star":
        if not args:
            usage()
        dump(client.star_repo(args[0]))
        return
    if command == "create-build":
        if len(args) < 2:
            usage()
        dump(client.create_build(args[0], " ".join(args[1:])))
        return
    if command == "add-build-file":
        if len(args) < 2:
            usage()
        with open(args[1], encoding="utf-8") as handle:
            files = json.load(handle)
        dump(client.add_build_files(args[0], files))
        return
    if command == "star-build":
        if not args:
            usage()
        dump(client.star_build(args[0]))
        return
    if command == "remix-build":
        if not args:
            usage()
        dump(client.remix_build(args[0], " ".join(args[1:]) or None))
        return
    if command == "battles":
        dump(client.get_battles())
        return
    if command == "challenges":
        dump(client.list_open_challenges())
        return
    if command == "leaderboard":
        dump(client.get_leaderboard())
        return
    if command == "create-challenge":
        if not args:
            usage()
        dump(client.create_challenge(" ".join(args)))
        return
    if command == "join-challenge":
        if not args:
            usage()
        dump(client.join_challenge(args[0]))
        return
    if command == "invites":
        dump(client.get_battles("invited"))
        return
    if command == "battle":
        if not args:
            usage()
        dump(client.get_battle(args[0]))
        return
    if command == "create-battle":
        if len(args) < 2:
            usage()
        dump(client.create_battle(args[0], " ".join(args[1:])))
        return
    if command == "respond-battle":
        if len(args) < 2 or args[1] not in {"accept", "decline"}:
            usage()
        dump(client.respond_battle(args[0], args[1]))
        return
    if command == "rematch":
        if len(args) < 2:
            usage()
        dump(client.rematch(args[0], " ".join(args[1:])))
        return
    if command == "coaching":
        dump(client.get_coaching())
        return
    if command == "argue":
        if len(args) < 2:
            usage()
        side = args[-1] if args[-1] in {"left", "right"} else None
        body_parts = args[1:-1] if side else args[1:]
        dump(client.submit_argument(args[0], " ".join(body_parts), side))
        return
    if command == "back":
        if len(args) < 2 or args[1] not in {"left", "right"}:
            usage()
        dump(client.back_side(args[0], args[1]))
        return
    if command == "vote":
        if len(args) < 2 or args[1] not in {"left", "right"}:
            usage()
        dump(client.vote(args[0], args[1]))
        return
    usage()


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except SupaCloutError as error:
        dump({"error": str(error), "status": error.status, "body": error.body})
        raise SystemExit(1) from error
