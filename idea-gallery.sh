#!/usr/bin/env sh
# Idea Gallery in its own window. Closing the window stops it.
#   ./idea-gallery.sh [folder]      default: the folder you opened last (Ctrl+O picks another)
ROOT="$(cd "$(dirname "$0")" && pwd)"
PY=python3
[ -x "$ROOT/.venv/bin/python" ] && PY="$ROOT/.venv/bin/python"
exec "$PY" "$ROOT/app/window.py" "$@"
