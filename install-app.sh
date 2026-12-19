#!/usr/bin/env bash
# Add Idea Gallery to Linux like any other app (KDE, GNOME, ...), for the current user: in the app menu with its
# icon (search for it, pin it to the taskbar), and `idea-gallery` in the terminal. Run it again after moving the folder.
#   ./install-app.sh            add or update
#   ./install-app.sh --remove   take it away again (your boards and notes stay where they are)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
APP=idea-gallery
DESKTOP="$HOME/.local/share/applications/$APP.desktop"
ICON="$HOME/.local/share/icons/hicolor/scalable/apps/$APP.svg"
BIN="$HOME/.local/bin/$APP"

refresh() {
  update-desktop-database "$(dirname "$DESKTOP")" 2>/dev/null || true
  gtk-update-icon-cache -q "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
  command -v kbuildsycoca6 >/dev/null && kbuildsycoca6 --noincremental >/dev/null 2>&1 || true   # KDE's app menu
}

if [[ "${1:-}" == "--remove" ]]; then
  rm -f "$DESKTOP" "$ICON"
  grep -qs "Idea Gallery launcher" "$BIN" && rm -f "$BIN"
  refresh
  echo "Removed Idea Gallery from the app menu. Window settings: ~/.config/devyaegis/$APP.conf, ~/.local/share/$APP"
  exit 0
fi

# The window is Qt's web view (PySide6 + Qt WebEngine); the gallery itself runs on Node.js
need=()
python3 -c "import PySide6.QtWebEngineWidgets" 2>/dev/null || need+=(pyside6 qt6-webengine)
command -v node >/dev/null || need+=(nodejs)
if (( ${#need[@]} )); then
  if command -v pacman >/dev/null; then
    echo "Installing ${need[*]}..."
    sudo pacman -S --needed --noconfirm "${need[@]}"
  else
    echo "Install these first with your package manager: ${need[*]}"; exit 1
  fi
fi

chmod +x "$ROOT/$APP.sh"
mkdir -p "$(dirname "$DESKTOP")" "$(dirname "$ICON")" "$(dirname "$BIN")"
cp "$ROOT/app/icon.svg" "$ICON"
printf '#!/usr/bin/env sh\n# Idea Gallery launcher (made by install-app.sh)\nexec sh "%s/%s.sh" "$@"\n' "$ROOT" "$APP" > "$BIN"
chmod +x "$BIN"
cat > "$DESKTOP" <<DESK
[Desktop Entry]
Type=Application
Name=Idea Gallery
GenericName=Mood boards
Comment=Mood boards from folders of images
Exec=sh "$ROOT/$APP.sh" %f
Icon=$APP
Terminal=false
Categories=Graphics;Viewer;
StartupWMClass=$APP
StartupNotify=true
Keywords=moodboard;inspiration;images;gallery;references;
DESK
chmod +x "$DESKTOP"
refresh
echo "Ready: Idea Gallery is in your app menu, and idea-gallery works in the terminal."
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) echo "Add ~/.local/bin to your PATH for the terminal command." ;; esac
