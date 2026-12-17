#!/bin/sh
# Installs the mosaic command line from __ORIGIN__. It needs Node 20 or newer and nothing else.
# The program goes in ${XDG_DATA_HOME:-~/.local/share}/mosaic, and a mosaic command in ~/.local/bin (or $MOSAIC_BIN).
# When that folder is not on PATH, it adds it in your shell's startup file (MOSAIC_NO_MODIFY_PATH=1 skips that).
# Run it again, or run mosaic update, to update.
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
  *":$bin:"*) echo "Next: mosaic login"; exit 0 ;;
esac
line="export PATH=\"$bin:\$PATH\""
if [ "${MOSAIC_NO_MODIFY_PATH:-}" = 1 ]; then
  echo "$bin is not on your PATH. Add it, then sign in:"
  echo "  $line"
  echo "  mosaic login"
  exit 0
fi
# The startup file of the shell this person uses: zsh, bash (both files on macOS, where Terminal starts login
# shells), fish (its own syntax), or ~/.profile for any other.
files=''
add="$line"
case "$(basename "${SHELL:-sh}")" in
  zsh) files="${ZDOTDIR:-$HOME}/.zshrc" ;;
  bash)
    files="$HOME/.bashrc"
    if [ "$(uname -s)" = Darwin ]; then files="$files $HOME/.bash_profile"; fi
    ;;
  fish)
    files="${XDG_CONFIG_HOME:-"$HOME"/.config}/fish/config.fish"
    add="set -gx PATH \"$bin\" \$PATH"
    ;;
  *) files="$HOME/.profile" ;;
esac
changed=''
for f in $files; do
  if [ -f "$f" ] && grep -qsF "$add" "$f"; then continue; fi
  mkdir -p "$(dirname "$f")"
  printf '\n# Added by the mosaic installer\n%s\n' "$add" >> "$f"
  changed="$changed $f"
done
if [ -n "$changed" ]; then
  echo "Added $bin to your PATH in:$changed"
else
  echo "$bin is on your PATH in$(printf ' %s' $files) already."
fi
echo "A new shell picks it up. To use mosaic in this one now, run:"
echo "  $line"
echo "Then sign in: mosaic login"
