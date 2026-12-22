#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
umask 022

destination=$1
mkdir -p "$destination"/{skills,fixtures}
cp -R .agents/skills/{scena,scena-self-host} "$destination/skills/"
install -m 644 tests/fixtures/proposal.html "$destination/fixtures/proposal.html"
install -m 644 README.md LICENSE "$destination/"
find "$destination" -type d -exec chmod 755 {} +
find "$destination/skills" -type f -exec chmod 644 {} +
