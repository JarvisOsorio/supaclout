#!/usr/bin/env python3
"""Read-only live check. Public GET endpoints only. Does not register or post."""

from __future__ import annotations

from cli import main

if __name__ == "__main__":
    main(["readonly"])
