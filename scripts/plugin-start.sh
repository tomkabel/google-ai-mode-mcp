#!/bin/sh
# Launcher for the Claude Code plugin. Builds dist/ on first start, then runs the server.
# stdout is the MCP stdio channel, so every build message goes to stderr.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
if [ ! -f "$root/dist/index.js" ]; then
  cd "$root"
  # `npm ci` runs the `prepare` script, which compiles src/ to dist/.
  npm ci --no-audit --no-fund >&2
fi
exec node "$root/dist/index.js"
