#!/usr/bin/env sh
set -u
here="$(cd "$(dirname "$0")" && pwd)"
ok=0
for feature in pause topup retry leaderboard; do
  if sh "$here/grade.sh" "$feature" | head -1 | grep -q "^pass"; then echo "landed-pass $feature"; ok=$((ok + 1)); else echo "landed-fail $feature"; fi
done
echo "landed $ok/4"
test "$ok" -eq 4
