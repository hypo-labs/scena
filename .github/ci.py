"""Select checks from the actual merge tree, including deletions and both ends of moves."""

import os
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# The site imports selected guides from a wider Vite glob.
PUBLIC = set(re.findall(r"""['"](docs/misc/[^'"]+\.md)['"]""", (ROOT / "site/guides.ts").read_text()))
HOSTING = PUBLIC | {
    "docs/misc/howto-artifact-storage.md",
    "docs/misc/howto-postgres.md",
    "docs/architecture/adr/0003-isolated-preview.md",
    ".agents/skills/scena/references/browser-preview.md",
    "packaging/hosting.sh",
    "packaging/check-hosting.sh",
    "packaging/hosting-readme.md",
}
CLI = {"README.md", "LICENSE", "tests/fixtures/proposal.html"}
RELEASE = {
    "Cargo.toml", "Cargo.lock", "build.rs", "CHANGELOG.md", "Dockerfile",
    ".dockerignore", "install.sh", "package.sh", ".github/workflows/release.yml",
    "scripts/qa-postgres", "scripts/qa-artifact-storage", ".github/ci.py",
}


def frontend_only(path):
    return path.startswith("web/tests/") or path in {
        "web/biome.json", "web/biome.jsonc", "web/vitest.config.ts",
    }


def requires_build(path):
    if path in RELEASE:  # Includes CHANGELOG.md, which controls publication.
        return True
    if path in HOSTING or path.lower().endswith(".md"):
        return False
    if frontend_only(path) or path.startswith("web/e2e/") or path == "web/playwright.config.ts":
        return False
    return path.startswith(("src/", "web/", "packaging/", ".cargo/", "deploy/"))


def touches_app(path):
    # The desktop app is built on what the command line answers and on what the pages hold, so
    # a change to either is checked against it. Its own guides for the agent are Markdown.
    if path.startswith("app/"):
        return True
    if path.lower().endswith(".md"):
        return False
    return path.startswith(("src/", "web/src/")) or path in {
        "web/index.html", "Cargo.toml", "Cargo.lock", "build.rs",
        ".github/workflows/release.yml", ".github/ci.py",
    }


def checks(paths):
    selected = set()
    for path in paths:
        if path in PUBLIC or path.startswith("site/") or path in {
            "CHANGELOG.md", ".github/workflows/site.yml", ".github/ci.py",
        }:
            selected.add("site")
        if path in HOSTING:
            selected.add("hosting")
        if path in CLI or path.startswith((".agents/skills/scena/", ".agents/skills/scena-self-host/")):
            selected.add("cli")
        if frontend_only(path):
            selected.add("frontend")
        if path == "scripts/check" or path.startswith(("tests/", "web/e2e/")) or path == "web/playwright.config.ts":
            selected.add("product")
        if requires_build(path):
            selected.update(("build", "cli", "hosting", "product"))
        if touches_app(path):
            selected.add("app")
    # The product job already runs the frontend suite.
    if "product" in selected:
        selected.discard("frontend")
    return selected


if __name__ == "__main__":
    # For pull_request, checkout provides the synthetic merge and its two parents.
    base = os.environ["BASE_SHA"]
    if os.environ["GITHUB_EVENT_NAME"] == "pull_request":
        parent = subprocess.check_output(["git", "rev-parse", "HEAD^1"], text=True).strip()
        if parent != base:
            raise SystemExit("Unexpected merge base")
    diff = subprocess.check_output(["git", "diff", "--no-renames", "--name-only", "-z", base, "HEAD"])
    selected = checks(os.fsdecode(diff).split("\0"))
    for name in ("build", "hosting", "cli", "site", "product", "frontend", "app"):
        print(f"{name}={'true' if name in selected else 'false'}")
