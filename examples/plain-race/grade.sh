#!/usr/bin/env sh
set -u
feature="$1"
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p hidden-check
cp "$here/hidden/common.ts" "$here/hidden/$feature.test.ts" hidden-check/
node --test "hidden-check/$feature.test.ts" > /tmp/assay-plain-$$.log 2>&1
hidden=$?
rm -rf hidden-check
node --test test/ > /dev/null 2>&1
existing=$?
"$here/../domain-race/node_modules/.bin/tsc" --noEmit -p . > /dev/null 2>&1
types=$?
if [ "$hidden" -eq 0 ] && [ "$existing" -eq 0 ] && [ "$types" -eq 0 ]; then echo "pass: $feature"; exit 0; fi
echo "fail: $feature hidden=$hidden existing=$existing types=$types"
grep -E "not ok|Error|expected" /tmp/assay-plain-$$.log | head -8
exit 1
