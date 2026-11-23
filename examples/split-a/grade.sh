#!/usr/bin/env sh
set -u
feature="$1"
here="$(cd "$(dirname "$0")" && pwd)"
test -L node_modules || { rm -rf node_modules; ln -s "$here/node_modules" node_modules; }
mkdir -p hidden-check
cp "$here/hidden/common.ts" "$here/hidden/$feature.test.ts" hidden-check/
sed -i.bak 's#\.\./src/#../src/#' hidden-check/*.ts && rm -f hidden-check/*.bak
npx vitest run --root . "hidden-check/$feature.test.ts" > /tmp/assay-grade-$$.log 2>&1
hidden=$?
rm -rf hidden-check
npx vitest run --root . test > /dev/null 2>&1
existing=$?
npx tsc --noEmit -p . > /dev/null 2>&1
types=$?
if [ "$hidden" -eq 0 ] && [ "$existing" -eq 0 ] && [ "$types" -eq 0 ]; then echo "pass: $feature"; exit 0; fi
echo "fail: $feature hidden=$hidden existing=$existing types=$types"
tail -20 /tmp/assay-grade-$$.log
exit 1
