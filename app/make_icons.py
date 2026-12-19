"""Render app/icon.svg to app/icon.png (256 px, for Linux menus) and app/icon.ico (Windows shortcuts).
Both are committed; run this again only after changing the SVG:  python app/make_icons.py"""
import os
import sys

from PySide6.QtCore import Qt
from PySide6.QtGui import QGuiApplication, QImage, QPainter
from PySide6.QtSvg import QSvgRenderer

HERE = os.path.dirname(os.path.abspath(__file__))


def main() -> int:
    app = QGuiApplication(["x", "-platform", "offscreen"])  # noqa: F841 - Qt needs an app for painting
    svg = QSvgRenderer(os.path.join(HERE, "icon.svg"))
    img = QImage(256, 256, QImage.Format_ARGB32)
    img.fill(Qt.transparent)
    p = QPainter(img)
    p.setRenderHint(QPainter.Antialiasing)
    svg.render(p)
    p.end()
    for ext, fmt in (("png", "PNG"), ("ico", "ICO")):
        out = os.path.join(HERE, "icon." + ext)
        if not img.save(out, fmt):
            print(f"could not write {out}")
            return 1
    print(HERE)
    return 0


if __name__ == "__main__":
    sys.exit(main())
