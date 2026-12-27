#!/usr/bin/env bash
# Run the production control flow without contacting Docker or the deployment host.
set -euo pipefail
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
sed 's|^cd /srv/shaller$|cd "$temp"|' ci/deploy.sh > "$temp/deploy.sh"
export temp
flock() { :; }
sleep() { :; }
curl() {
  [[ $failure != health ]] || return 1
  echo '{"csrf":"app.shaller.mobile"}'
}
docker() {
  echo "$*" >> "$temp/log"
  case "$*" in
    "image inspect "*) echo revision ;;
    "ps "*) echo shaller-web ;;
    "run "*"--input-type=module"*) echo "$pending" ;;
    "run "*"pg_dump -Fc") [[ $failure != backup ]] || return 1; echo backup ;;
    "run "*"npm run migrate") [[ $failure != migrate ]] || return 1 ;;
  esac
}
export -f flock sleep curl docker
export pending failure
check() {
  pending=$1 failure=$2
  : > "$temp/log"
  if bash "$temp/deploy.sh" image revision https://example.org false; then
    [[ $failure == none ]]
    grep -Fxq 'rm shaller-previous' "$temp/log"
  else
    [[ $failure != none ]]
    if grep -Fxq 'rename shaller-previous shaller-web' "$temp/log"; then
      [[ $3 == restore ]]
      grep -Fxq 'start shaller-web' "$temp/log"
    else
      [[ $3 == stopped ]]
    fi
  fi
  if [[ $failure == backup ]]; then ! grep -q 'npm run migrate' "$temp/log" || exit 1; fi
  if [[ $failure == health ]]; then grep -Fxq 'rm -f shaller-web' "$temp/log"; fi
}
check 1 none success
check 1 backup restore
check 0 health restore
check 1 migrate stopped
check 1 health stopped
