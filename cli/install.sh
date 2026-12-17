#!/bin/sh
# Installs the mosaic command line from __ORIGIN__. It needs Node 20 or newer and nothing else.
# The program goes in ${XDG_DATA_HOME:-~/.local/share}/mosaic, and a mosaic command in ~/.local/bin (or $MOSAIC_BIN).
# Run it again to update.
set -eu
from='__ORIGIN__'
if ! command -v node >/dev/null 2>&1; then
  echo "mosaic needs Node 20 or newer, and node isn't installed: https://nodejs.org" >&2
  exit 1
fi
major=$(node -p 'process.versions.node.split(".")[0]')
if [ "$major" -lt 20 ]; then
  echo "mosaic needs Node 20 or newer; this is $(node -v)" >&2
  exit 1
fi
dir="${XDG_DATA_HOME:-$HOME/.local/share}/mosaic"
bin="${MOSAIC_BIN:-$HOME/.local/bin}"
mkdir -p "$dir" "$bin"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$from/cli/mosaic.mjs" -o "$dir/new-mosaic.mjs"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "$dir/new-mosaic.mjs" "$from/cli/mosaic.mjs"
else
  echo "mosaic needs curl or wget to download itself" >&2
  exit 1
fi
node "$dir/new-mosaic.mjs" --version >/dev/null
mv "$dir/new-mosaic.mjs" "$dir/mosaic.mjs"
{
  echo '#!/bin/sh'
  echo "MOSAIC_DEFAULT_URL='$from' exec node '$dir/mosaic.mjs' \"\$@\""
} > "$bin/mosaic"
chmod 755 "$bin/mosaic"
echo "Installed mosaic $(node "$dir/mosaic.mjs" --version) as $bin/mosaic"
case ":$PATH:" in
  *":$bin:"*) echo "Next: mosaic login" ;;
  *)
    echo "$bin is not on your PATH. Add it, then sign in:"
    echo "  export PATH=\"$bin:\$PATH\""
    echo "  mosaic login"
    ;;
esac
