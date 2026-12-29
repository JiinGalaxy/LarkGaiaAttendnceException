#!/usr/bin/env bash
# Push only the approved release assets. Keep binaries off main and the local checkout unchanged.
set -euo pipefail
if [[ $# != 3 || "$1" != "--publish" || ! -s "$3" || -L "$3" ]]; then
  echo 'Usage: bash tools/stage_release.sh --publish dist/unsigned-release /path/to/notes.md' >&2
  exit 2
fi
stage=$2
version=$(python3 -B tools/release_feed.py "$stage")
base=$(git rev-parse HEAD)
tag="v$version"
git diff --quiet HEAD --
test "$(git rev-parse "refs/tags/$tag^{commit}")" = "$base"
test "$(git ls-remote origin refs/heads/main | cut -f1)" = "$base"
test "$(git ls-remote origin "refs/tags/$tag" | cut -f1)" = "$(git rev-parse "refs/tags/$tag")"
branch="ci/aeoms-publish-$version-${base:0:10}"
temp=$(mktemp -d)
trap 'rm -f "$temp/index" "$temp/index.lock"; rmdir "$temp"' EXIT
export GIT_INDEX_FILE="$temp/index"
git read-tree HEAD
stage_file() {
  git update-index --add --cacheinfo "100644,$(git hash-object -w -- "$1"),release-stage/$2"
}
for name in AEOMS-Setup.exe AEOMS-Setup.pkg AEOMS-Migrate.pkg AEOMS-local-updater.zip \
            LarkGaiaAttendnceException.crx LarkGaiaAttendnceException.zip SHA256SUMS.txt update.xml version.json; do
  stage_file "$stage/$name" "$name"
done
stage_file "$3" notes.md
commit=$(git commit-tree "$(git write-tree)" -p "$base" -m "Publish verified AEOMS $version artifacts")
git push origin "$commit:refs/heads/$branch"
echo "$branch $commit"
