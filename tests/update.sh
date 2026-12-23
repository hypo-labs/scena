#!/usr/bin/env bash
# Offline installer and CLI integration test. Run with bash tests/update.sh target/debug/scena.
set -euo pipefail
cli=${1:?Pass the path to the built Scena binary}
export FIXTURE
FIXTURE=$(mktemp -d)
trap 'rm -rf "$FIXTURE"' EXIT
export HOME="$FIXTURE" SCENA_PROFILE="$FIXTURE/profile" SCENA_CONFIG="$FIXTURE/config.toml" SCENA_REF=v1.2.3
export SCENA_BIN_DIR="$HOME/bin" PATH="$HOME/bin:$PATH"
unset SCENA_SKILLS_DIR SCENA_SOURCE_SHA
case $(uname -s) in
  Darwin) platform=macos; checksum=(shasum -a 256) ;;
  Linux) platform=linux; checksum=(sha256sum) ;;
esac
arch=$(uname -m)
[[ $arch != arm64 ]] || arch=aarch64
pkg=scena-1.2.3-$platform-$arch
mkdir -p "$HOME/bin" "$HOME/$pkg/bin" "$HOME/$pkg/skills"
cp -R .agents/skills/scena "$HOME/$pkg/skills/"
printf '#!/bin/sh\necho scena 1.2.3\n' > "$HOME/$pkg/bin/scena"
chmod +x "$HOME/$pkg/bin/scena"
cp install.sh "$HOME"
(
  cd "$HOME"
  tar -czf "$pkg.tar.gz" "$pkg"
  "${checksum[@]}" "$pkg.tar.gz" > SHA256SUMS
)
cat > "$HOME/bin/curl" <<'SH'
#!/bin/sh
set -eu
case "$2" in
  --output) cp "$FIXTURE/install.sh" "$3" ;;
  --retry) cp "$FIXTURE/${6##*/}" "$5" ;;
  *) exit 1 ;;
esac
SH
chmod +x "$HOME/bin/curl"

root="$HOME/.agents/skills"
skill="$root/scena"
mkdir -p "$root/other" "$HOME/managed"
touch "$root/other/keep" "$HOME/managed/keep"
ln -s "$HOME/managed" "$skill"
bash install.sh >/dev/null
[[ -L $skill && -f $skill/keep ]]
"$cli" update 2>"$HOME/log"
grep -q Skipped "$HOME/log"
[[ -L $skill && -f $skill/keep ]]
unlink "$skill"
"$cli" update 2>"$HOME/log"
grep -q Absent "$HOME/log"
[[ ! -e $skill ]]
bash install.sh --with-skill >/dev/null
for file in SKILL.md assets/document/index.html assets/interactive/index.html; do
  cmp "$skill/$file" ".agents/skills/scena/$file"
done
touch "$skill/obsolete"
bash install.sh >/dev/null
[[ -f $skill/obsolete ]]
echo '{"skills":{"scena":{}}}' > "$HOME/.agents/.skill-lock.json"
"$cli" update 2>"$HOME/log"
[[ -f $skill/obsolete ]]
rm "$HOME/.agents/.skill-lock.json"
"$cli" update 2>"$HOME/log"
grep -q '→ 1.2.3' "$HOME/log"
grep -q 'Skill   ✓ Updated' "$HOME/log"
[[ ! -e $skill/obsolete && -f $root/other/keep ]]
tar -tzf "$SCENA_PROFILE/previous-skill.tar.gz" | grep '^scena/obsolete$' >/dev/null
for file in SKILL.md assets/document/index.html assets/interactive/index.html; do
  cmp "$skill/$file" ".agents/skills/scena/$file"
done
export SCENA_SKILLS_DIR="$HOME/custom skills"
mkdir -p "$SCENA_SKILLS_DIR"
cp -R "$skill" "$SCENA_SKILLS_DIR/"
touch "$skill/keep" "$SCENA_SKILLS_DIR/scena/obsolete"
"$cli" update 2>"$HOME/log"
[[ ! -e $SCENA_SKILLS_DIR/scena/obsolete && -f $skill/keep ]]
# A failed backup must preserve the live skill and report partial success.
mkdir "$HOME/profile-test"
export SCENA_PROFILE="$HOME/profile-test"
chmod 700 "$SCENA_PROFILE"
mkdir "$SCENA_PROFILE/previous-skill.tar.gz"
touch "$SCENA_SKILLS_DIR/scena/local-edit"
if "$cli" update 2>"$HOME/log"; then exit 1; fi
grep -q 'Skill   ! Failed' "$HOME/log"
[[ -f $SCENA_SKILLS_DIR/scena/local-edit ]]
echo broken > "$HOME/SHA256SUMS"
touch "$SCENA_SKILLS_DIR/scena/keep"
if "$cli" update 2>"$HOME/log"; then exit 1; fi
[[ -f $SCENA_SKILLS_DIR/scena/keep ]]
grep -q 'Checksum verification failed' "$HOME/log"
