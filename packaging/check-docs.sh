#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
stage="$work/scena"
./packaging/stage-docs.sh "$stage"

cmp README.md "$stage/README.md"
cmp LICENSE "$stage/LICENSE"
cmp tests/fixtures/proposal.html "$stage/fixtures/proposal.html"
diff -r .agents/skills/scena "$stage/skills/scena"
diff -r .agents/skills/scena-self-host "$stage/skills/scena-self-host"

# The CLI archive includes the repository README, whose links point to
# contributor documents in the checkout. Skill references must travel with
# the installed skill.
python3 packaging/check-links.py "$PWD" README.md
python3 packaging/check-links.py "$stage" skills
