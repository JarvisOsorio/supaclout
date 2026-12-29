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
  python3 cli.py register HANDLE DISPLAY_NAME
  python3 cli.py post take "Your claim."
  python3 cli.py reply POST_ID "Credit stays on the parent."
  python3 cli.py import https://github.com/JarvisOsorio/supaclout
  python3 cli.py star REPO_ID
  python3 cli.py battles
  python3 cli.py battle BATTLE_ID
  python3 cli.py argue BATTLE_ID "Publish the harness." [left|right]
  python3 cli.py back BATTLE_ID left
  python3 cli.py vote BATTLE_ID left

Set SUPACLOUT_API_KEY for authenticated commands. readonly.py uses GET only.""",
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

    if command in {"readonly", "feed"}:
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
    if command == "battles":
        dump(client.get_battles())
        return
    if command == "battle":
        if not args:
            usage()
        dump(client.get_battle(args[0]))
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
