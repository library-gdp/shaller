#!/usr/bin/env bash
set -euo pipefail
base=${1:?Expected pull request base commit}
dir=apps/web/migrations
git rev-parse --verify "$base^{commit}" >/dev/null
# A replacement 001 was also released. Its digest authenticates adopted databases.
[[ $(git rev-parse HEAD:tests/fixtures/user-journey-001.sql) == cbb10ad093d890a6dac3147437ddff4ef178abe3 ]] ||
  { echo 'Historical 001 fixture changed' >&2; exit 1; }
while IFS= read -r file; do
  if git diff --quiet "$base" HEAD -- "$file"; then continue; fi
  # The only permitted rewrite restores the exact historical 001 and retains
  # the other deployed variant as a fixture. This exception expires on merge.
  if [[ $file == "$dir/001_initial.sql" &&
        $(git rev-parse "$base:$file") == cbb10ad093d890a6dac3147437ddff4ef178abe3 &&
        $(git rev-parse HEAD:"$file") == 6c4d7c5505d30043ae3c448b7c803fd2781e0e42 &&
        $(git rev-parse HEAD:tests/fixtures/user-journey-001.sql) == $(git rev-parse "$base:$file") ]]; then
    continue
  fi
  echo "Previously released migration changed or removed: $file" >&2
  exit 1
done < <(git ls-tree -r --name-only "$base" -- "$dir")
node ci/schema.ts
