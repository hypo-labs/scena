#!/usr/bin/env python3
"""Check local Markdown link destinations and heading anchors without network access."""

import argparse
import re
import sys
from functools import lru_cache
from pathlib import Path
from urllib.parse import unquote, urlsplit


def markdown_lines(path):
    fence = None
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        marker = re.match(r"^\s*(`{3,}|~{3,})(.*)$", line)
        if marker:
            if fence is None:
                fence = marker[1]
            elif (marker[1][0] == fence[0] and len(marker[1]) >= len(fence)
                  and not marker[2].strip()):
                fence = None
            continue
        if fence is None:
            yield number, line


@lru_cache(maxsize=None)
def headings(path):
    anchors = set()
    for _, line in markdown_lines(path):
        match = re.match(r"^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$", line)
        if match:
            text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", match[1])
            slug = re.sub(r"[^\w -]", "", text.lower()).replace(" ", "-")
            anchor = slug
            suffix = 1
            while anchor in anchors:
                anchor = f"{slug}-{suffix}"
                suffix += 1
            anchors.add(anchor)
    return anchors


def links(line):
    # Inline links, images, and reference definitions use the same destination
    # syntax. Check each definition even if its reference is on another line.
    for match in re.finditer(
        r"(?:\]\(\s*|^\s*\[[^\]]+\]:\s*)(?:<([^>]+)>|([^\s)]+))",
        line,
    ):
        yield match[1] or match[2]

    # The project README also uses HTML for its responsive logo.
    for match in re.finditer(r'\b(href|src|srcset)\s*=\s*(["\'])(.*?)\2', line):
        if match[1] == "srcset":
            for candidate in match[3].split(","):
                if candidate.strip():
                    yield candidate.strip().split()[0]
        else:
            yield match[3]


def check(root, path):
    errors = []
    for number, line in markdown_lines(path):
        for link in links(line):
            url = urlsplit(link)
            if url.scheme or url.netloc:
                continue
            target = path
            if url.path:
                target = (path.parent / unquote(url.path)).resolve()
            if not target.is_relative_to(root) or not target.exists():
                errors.append(f"{path.relative_to(root)}:{number}: missing link {link}")
            elif url.fragment and target.suffix.lower() == ".md":
                if unquote(url.fragment) not in headings(target):
                    errors.append(f"{path.relative_to(root)}:{number}: missing heading {link}")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="root directory for local links")
    parser.add_argument("paths", nargs="*", help="Markdown files or directories within root")
    args = parser.parse_args()
    root = args.root.resolve()
    errors = []
    for name in args.paths or ["."]:
        path = root / name
        files = sorted(path.rglob("*.md")) if path.is_dir() else [path]
        for file in files:
            errors.extend(check(root, file))
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
