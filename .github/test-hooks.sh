#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

# Exercise actual Git hooks without touching the contributor's index or config.
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture/web/src"
cp -R .githooks .lintstagedrc.json package.json commitlint.config.mjs "$fixture/"
cp web/{package,biome}.json "$fixture/web/"
ln -s "$PWD/node_modules" "$fixture/node_modules"
ln -s "$PWD/web/node_modules" "$fixture/web/node_modules"
cd "$fixture"
git init -q
git config user.name Fixture
git config user.email fixture@example.org
git config commit.gpgSign false
git config core.hooksPath .githooks

reject() {
  if git commit -m "$1" >log 2>&1 || ! grep -Fq "$2" log; then
    cat log >&2
    echo "Expected rejection for $2" >&2
    exit 1
  fi
}

git add .githooks
reject 'invalid' 'type-empty'
git commit -qm 'test: install hooks'
echo 'const unused = 1' > 'web/src/file name.ts'
git add web/src
reject 'test: unused binding' 'noUnusedVariables'
echo 'export const value = 1' > 'web/src/file name.ts'
echo 'fn check() {   }' > example.rs
git add web/src example.rs
reject 'test: unformatted source' 'Diff in'
echo 'fn check() {}' > example.rs
git add example.rs
echo '// unstaged' >> example.rs
git commit -qm 'test: commit only staged changes'
test "$(git show HEAD:example.rs)" = 'fn check() {}'
grep -Fxq '// unstaged' example.rs
