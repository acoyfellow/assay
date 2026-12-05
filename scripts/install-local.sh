#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"

mkdir -p "$HOME/.local/bin" "$HOME/.pi/agent/extensions"

printf '%s\nexec bun "%s/packages/runner/src/cli.ts" "$@"\n' '#!/usr/bin/env bash' "$root" > "$HOME/.local/bin/assay"
chmod +x "$HOME/.local/bin/assay"

rm -rf "$HOME/.pi/agent/extensions/assay"
ln -s "$root/packages/pi-extension" "$HOME/.pi/agent/extensions/assay"

echo "installed CLI:          $HOME/.local/bin/assay"
echo "installed Pi extension: $HOME/.pi/agent/extensions/assay -> $root/packages/pi-extension"
