#!/bin/sh
# Cut a release.   Usage: scripts/release.sh 2.3.0 [--test]
#
# Before running it, add a "## 2.3.0" section to CHANGELOG.md describing the release (it may be uncommitted).
# The script writes VERSION, makes a signed commit and a signed tag, and pushes both. From there GitHub does the rest:
# the full test suite runs on macOS and Linux, and only if it passes are the packages built and the release
# published. Installed copies of mdview then pick the new version up on their own.
#   --test   also run tests/run.sh here first
set -eu
cd "$(dirname "$0")/.."

V=${1:-}
case "$V" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "usage: scripts/release.sh X.Y.Z [--test]" >&2; exit 2 ;;
esac
die() { echo "release: $*" >&2; exit 1; }

[ "$(git rev-parse --abbrev-ref HEAD)" = main ] || die "switch to the main branch first"
git fetch -q origin main --tags
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || [ -z "$(git log origin/main..HEAD --oneline)" ] || die "main has commits that are not pushed; push them (so they are tested) first"
git rev-parse -q --verify "refs/tags/v$V" >/dev/null && die "tag v$V already exists"
grep -q "^## $V\$" CHANGELOG.md || die "add a '## $V' section to CHANGELOG.md first"
[ -z "$(git status --porcelain | grep -v -E '^.. (CHANGELOG\.md|VERSION)$' || true)" ] || die "commit or stash your other changes first (only CHANGELOG.md may be modified)"
CURRENT=$(tr -d '[:space:]' < VERSION)
[ "$(printf '%s\n%s\n' "$CURRENT" "$V" | sort -t. -k1,1n -k2,2n -k3,3n | tail -1)" = "$V" ] && [ "$CURRENT" != "$V" ] || die "$V is not newer than $CURRENT"

if [ "${2:-}" = --test ]; then echo "$V" > VERSION; sh tests/run.sh; fi

echo "$V" > VERSION
git add VERSION CHANGELOG.md
git commit -q -m "Release $V"
[ "$(git log -1 --format=%G?)" = G ] || die "the release commit is not signed; check your git signing setup"
git tag -s "v$V" -m "mdview $V"
git push --atomic origin main "v$V"
echo
echo "Pushed v$V. Tests, packaging and publishing are now running:"
echo "  https://github.com/PoggyBobby/mdview/actions/workflows/release.yml"
