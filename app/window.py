"""Idea Gallery as a desktop app: its own window, icon and taskbar button, no browser needed.

    python app/window.py [folder]      open a folder of boards (default: the last one you opened)

Starts the standalone Node server on a free local port, shows it in a Qt web view and stops the server when the
window closes. Only one copy runs: opening it again brings the window forward. The window remembers its size and
place. Ctrl+O opens another folder, Ctrl+R / F5 reloads. Links to other sites open in your normal browser.
"""
from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
SERVER = os.path.join(REPO, "standalone", "server.js")
ICON = os.path.join(HERE, "icon.svg")
NAME = "Idea Gallery"
APP = "idea-gallery"            # desktop file name, StartupWMClass and settings key
APP_ID = "Devyaegis.IdeaGallery"  # Windows taskbar identity (the Start menu shortcut carries the same one)
PORT = 4567


def free_port(preferred: int) -> int:
    for p in (preferred, 0):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", p))
                return s.getsockname()[1]
            except OSError:
                continue
    raise RuntimeError("no free port")


def wait_until_up(url: str, proc: subprocess.Popen, seconds: float = 20) -> bool:
    end = time.time() + seconds
    while time.time() < end and proc.poll() is None:
        try:
            urllib.request.urlopen(url + "api/boards", timeout=1).close()
            return True
        except Exception:  # noqa: BLE001
            time.sleep(0.1)
    return False


def page(title: str, text: str) -> str:
    return ("<!doctype html><meta charset=utf-8><body style='margin:0;height:100vh;display:grid;place-items:center;"
            "background:#f7f7f5;color:#5c5c66;font:15px system-ui,sans-serif'><div style='max-width:440px;"
            f"text-align:center'><p style='color:#1e1e1e;font-weight:600;margin:0 0 6px'>{title}</p>"
            f"<p style='margin:0;line-height:1.5'>{text}</p></div>"
            "<style>@media (prefers-color-scheme:dark){body{background:#121212!important;color:#a3a3ad!important}"
            "p:first-child{color:#ededed!important}}</style>")


def main() -> int:
    if sys.platform == "win32":                       # its own taskbar button and icon, not Python's
        try:
            import ctypes
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID(APP_ID)
        except Exception:  # noqa: BLE001
            pass
    from PySide6.QtCore import QSettings, QTimer, QUrl
    from PySide6.QtGui import QDesktopServices, QIcon, QKeySequence, QShortcut
    from PySide6.QtNetwork import QLocalServer, QLocalSocket
    from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineProfile, QWebEngineSettings
    from PySide6.QtWebEngineWidgets import QWebEngineView
    from PySide6.QtWidgets import QApplication, QFileDialog, QMainWindow

    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    app = QApplication([sys.argv[0], "-name", APP])  # -name: the X11 window class, matched to the .desktop entry
    app.setApplicationName(APP)
    app.setDesktopFileName(APP)                       # Wayland app id, matched to idea-gallery.desktop
    app.setWindowIcon(QIcon(ICON))

    # one copy only: a second launch asks the first to come forward (and open its folder, if it named one)
    key = f"{APP}-{os.environ.get('USER') or os.environ.get('USERNAME') or 'user'}"
    probe = QLocalSocket()
    probe.connectToServer(key)
    if probe.waitForConnected(500):
        probe.write(("open\n" + (os.path.abspath(args[0]) if args else "")).encode())
        probe.waitForBytesWritten(1000)
        probe.disconnectFromServer()
        return 0
    QLocalServer.removeServer(key)                    # a stale socket left by a crash
    ipc = QLocalServer()
    ipc.listen(key)

    node = shutil.which("node")
    settings = QSettings("devyaegis", APP)
    win = QMainWindow()
    win.setWindowTitle(NAME)
    win.setWindowIcon(QIcon(ICON))
    view = QWebEngineView(win)
    win.setCentralWidget(view)
    if not win.restoreGeometry(settings.value("window") or b""):
        win.resize(1360, 900)

    profile = QWebEngineProfile(APP, app)             # kept between runs: style, zoom and other page settings
    store = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~/.local/share"), APP, "webview")
    profile.setPersistentStoragePath(store)
    profile.setCachePath(os.path.join(store, "cache"))
    os.makedirs(store, exist_ok=True)
    log = open(os.path.join(os.path.dirname(store), "server.log"), "w", encoding="utf-8")   # the server's output
    profile.downloadRequested.connect(lambda d: d.accept())
    for attr in ("JavascriptCanAccessClipboard", "JavascriptCanPaste"):   # paste images, copy embeds
        if hasattr(QWebEngineSettings.WebAttribute, attr):
            profile.settings().setAttribute(getattr(QWebEngineSettings.WebAttribute, attr), True)

    state = {"proc": None, "url": None}

    def ours(u: QUrl) -> bool:
        home = QUrl(state["url"] or "")
        return u.host() == home.host() and u.port() == home.port()

    class Page(QWebEnginePage):
        def acceptNavigationRequest(self, u, kind, main_frame):        # noqa: N802 (Qt's name)
            if main_frame and u.scheme() in ("http", "https") and not ours(u):
                QDesktopServices.openUrl(u)            # other sites: the normal browser
                return False
            return super().acceptNavigationRequest(u, kind, main_frame)

        def createWindow(self, _kind):                 # noqa: N802  target=_blank: the normal browser
            return Outside(self.profile(), self)

        def javaScriptConsoleMessage(self, level, message, line, source):   # noqa: N802
            if level == QWebEnginePage.JavaScriptConsoleMessageLevel.ErrorMessageLevel:
                print(f"[page] {message} ({source}:{line})", file=sys.stderr)

    class Outside(QWebEnginePage):
        def acceptNavigationRequest(self, u, kind, main_frame):        # noqa: N802
            QDesktopServices.openUrl(u)
            self.deleteLater()
            return False

    view.setPage(Page(profile, view))
    view.titleChanged.connect(lambda t: win.setWindowTitle(t if t and NAME in t else NAME))

    def stop_server():
        proc = state["proc"]
        state["proc"] = None
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(5)
            except subprocess.TimeoutExpired:
                proc.kill()

    def open_folder(folder: str):
        if not node:
            view.setHtml(page("Node.js is missing", "Idea Gallery needs Node.js 18 or later. "
                              "On CachyOS: <code>sudo pacman -S nodejs</code>, then open Idea Gallery again."))
            return
        if not folder or not os.path.isdir(folder):
            view.setHtml(page("Choose a folder", "Press <b>Ctrl+O</b> to pick the folder that holds your boards."))
            return
        stop_server()
        view.setHtml(page("Opening " + os.path.basename(folder.rstrip("/\\")) + "…", "Starting the gallery."))
        app.processEvents()
        port = free_port(PORT)
        flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        state["proc"] = subprocess.Popen([node, SERVER, folder, "--port", str(port), "--no-open"], cwd=REPO,
                                         stdin=subprocess.DEVNULL, stdout=log, stderr=log, creationflags=flags)
        state["url"] = f"http://localhost:{port}/"
        if wait_until_up(state["url"], state["proc"]):
            settings.setValue("folder", folder)
            view.load(QUrl(state["url"]))
        else:
            stop_server()
            view.setHtml(page("Idea Gallery didn't start", f"Its output is in <code>{log.name}</code>. Press <b>Ctrl+O</b> "
                              "to pick another folder."))

    def choose_folder():
        start = settings.value("folder") or os.path.expanduser("~")
        folder = QFileDialog.getExistingDirectory(win, "Open a folder of boards", start)
        if folder:
            open_folder(folder)

    def bring_forward():
        conn = ipc.nextPendingConnection()
        if conn:
            conn.waitForReadyRead(500)
            asked = bytes(conn.readAll()).decode(errors="ignore").split("\n", 1)
            if len(asked) > 1 and asked[1] and os.path.isdir(asked[1]):
                open_folder(asked[1])
        if win.isMinimized():
            win.showNormal()
        win.show()
        win.raise_()
        win.activateWindow()

    ipc.newConnection.connect(bring_forward)
    for keys, act in ((("Ctrl+O",), choose_folder), (("Ctrl+R", "F5"), view.reload),
                      (("Alt+Left",), view.back), (("Alt+Right",), view.forward)):
        for k in keys:
            QShortcut(QKeySequence(k), win, act)

    def closing():
        settings.setValue("window", win.saveGeometry())
        stop_server()

    app.aboutToQuit.connect(closing)
    win.show()
    app.processEvents()

    default = os.path.expanduser("~/Pictures/Moodboards")
    first = os.path.abspath(args[0]) if args else settings.value("folder") or (default if os.path.isdir(default) else "")
    if first:
        open_folder(first)
    else:
        view.setHtml(page("Choose a folder", "Pick the folder that holds your boards. Every sub-folder with images "
                          "becomes a board."))
        QTimer.singleShot(300, choose_folder)

    shot = os.environ.get("IDEA_GALLERY_WINDOW_SHOT")  # for checking the window: save what it shows, then close
    if shot:
        view.loadFinished.connect(lambda ok: ok and view.url().scheme() == "http" and QTimer.singleShot(2500, lambda: (win.grab().save(shot),
                                                                                    app.quit())))
    try:
        return app.exec()
    finally:
        stop_server()


if __name__ == "__main__":
    sys.exit(main())
