# Idea Gallery

Pinterest-style mood boards from plain folders of images, for Obsidian and the browser.

![A board in the standalone app, sketch style](docs/screenshots/board.png)

Idea Gallery turns any folder of images into a masonry mood board. Each image can carry a source link, a short description, tags and free notes, all stored as an ordinary Markdown note next to the image, so your references stay plain files that link, backlink and search like any other note in Obsidian. The same folders open in two front ends: an Obsidian plugin and a zero-dependency local web app.

## Features

- **Masonry boards from folders.** Every image in a folder becomes a tile. No database, no import step.
- **Notes for every image.** Source link, description, tags and free Markdown notes, saved as a sidecar `.md` file with frontmatter.
- **Fast capture.** Drop or paste image files, paste an image from the clipboard, or paste a web link: for a web page, its preview image (`og:image`) is downloaded and the link is kept as the source.
- **Direct manipulation.** Drag tiles to rearrange (the order is saved per folder), zoom with Ctrl/Cmd + scroll or pinch, search descriptions, tags and notes.
- **Two looks.** A hand-drawn sketch style (Excalidraw's Virgil font, double-stroke frames, dotted canvas) or a clean style. Press `S` to switch.
- **Embeddable in notes.** In Obsidian, an `idea-gallery` code block renders a live board inside any note, filtered by folder or tag.

| Details panel | Clean style |
|---|---|
| ![Details panel with source, description, tags and notes](docs/screenshots/details.png) | ![The same board in the clean style](docs/screenshots/board-clean.png) |

## The note format

```
Moodboards/
  Autumn/
    fog-valley.jpg
    fog-valley.md            created the first time you add details
    rust-arches.png
    .idea-gallery.json       sort mode and drag order (optional)
    Autumn board.md          optional board note that embeds the board
```

`fog-valley.md`:

```markdown
---
image: "[[fog-valley.jpg]]"
source: "https://example.com/photo/fog-valley"
description: "Light dying slowly into the fog"
tags:
  - moody
  - landscape
---
![[fog-valley.jpg]]

Use this value range for the [[Project brief]] hero. Pairs with [[rust-arches.png]].
```

- Notes are matched to images by the `image:` property, not by file name, so you can rename or move a note and it still belongs to its image. Renaming an image inside Obsidian updates the link automatically.
- Only the keys Idea Gallery manages (`source`, `description`, `tags`) are rewritten. Any other frontmatter you add is kept as is.
- `.idea-gallery.json` is a dot-file, so it stays out of Obsidian's file list. Both front ends read and write it.

## Obsidian plugin

### Install

Idea Gallery is not in the Community Plugins directory yet. Install it from a GitHub release:

**With BRAT**

1. Install **BRAT** from Community Plugins.
2. Run **BRAT: Add a beta plugin for testing** and enter `devyaegis/idea-gallery`.
3. Enable **Idea Gallery** in Settings → Community plugins.

**Manually**

1. Download `idea-gallery.zip` from the [latest release](https://github.com/devyaegis/idea-gallery/releases/latest).
2. Unzip it into `<your vault>/.obsidian/plugins/`, so that you have `.obsidian/plugins/idea-gallery/main.js`.
3. Reload Obsidian and enable **Idea Gallery** in Settings → Community plugins.

Requires Obsidian 1.5.0 or later.

### Use

- **Open a board:** right-click a folder → **Open as idea gallery**, click the ribbon icon, or run **Open board for a folder…**.
- **Add images:** drop files or images from a browser onto the board, paste with Ctrl/Cmd + V, paste a web link, or use the **+** button. The details panel opens with the cursor in the right field. Changes save automatically.
- **Click a tile** to see the large image with its source, description, tags and rendered notes. `[[links]]` and `#tags` are clickable. Use ← and → to move through the board.
- **Ctrl/Cmd-click** a tile to open its note, **Ctrl/Cmd-hover** to preview it.
- **Right-click** a tile to open its details, image or source, copy the image embed or note link, or delete the image and its note.
- **Drag a tile into a note** to embed the image there.

### Embed a board in a note

Run **Embed a board in this note…** or **Create a board note for a folder…**, or write the block yourself:

````markdown
```idea-gallery
folder: Moodboards/Autumn
size: 180
sort: newest
tags: moody, landscape
limit: 30
recursive: true
```
````

| Option | Meaning | Default |
|---|---|---|
| `folder` | Folder to show. Accepts a path or a `[[link]]`; `./sub` is relative to the note. | The note's own folder |
| `size` | Tile width in pixels | 200, or the settings value if smaller |
| `sort` | `manual`, `newest`, `oldest`, `name` or `shuffle` | The settings value |
| `tags` | Only show images with these tags | All images |
| `limit` | Maximum number of tiles | No limit |
| `recursive` | Include sub-folders (`true` / `false`) | `false` |

Lines starting with `#` are ignored. A board note is a normal note: you can link to it, write next to it and filter boards by tag. Because the metadata is frontmatter, Obsidian search, Bases and Dataview work on it too (for example `tag:#moody`).

### Settings

Style (sketch or clean), tile width, gap, default sort and hover captions.

## Standalone app

Requires Node.js 18 or later. There are no dependencies to install.

```bash
git clone https://github.com/devyaegis/idea-gallery.git
cd idea-gallery
node standalone/server.js ~/Pictures/Moodboards
```

This opens `http://localhost:4567`. Every sub-folder that contains images becomes a board in the picker. Add images the same ways as in the plugin, and click a tile to edit its source, description, tags and notes.

| Option | Meaning |
|---|---|
| `--port 5000` | Use another port (default 4567) |
| `--no-open` | Do not open a browser |

The server listens on `127.0.0.1` only and refuses requests from other sites. Point it at a folder inside your vault and the app and the plugin stay in sync, since both work on the same files.

### Run as an app

Idea Gallery can run in its own window, with its own icon and taskbar button, instead of a browser tab. It starts
the server for you on a free port and stops it when you close the window. It opens the folder you used last;
**Ctrl+O** opens another. Only one window runs at a time: opening it again brings it forward.

```bash
bash install-app.sh              # Linux (KDE, GNOME): app menu entry + `idea-gallery` command; installs PySide6 and Qt WebEngine with pacman if missing
./idea-gallery.sh ~/Pictures/Moodboards   # or start it directly
```

On Windows, run `powershell -ExecutionPolicy Bypass -File install-app.ps1` to add **Idea Gallery** to the Start
menu (it sets up a private `.venv` with PySide6), or double-click `idea-gallery.bat`. Remove with `--remove` /
`-Remove`. Shortcuts in the window: Ctrl+O open folder, F5 reload, Alt+Left / Alt+Right back and forward.

### Keyboard shortcuts

Press `?` on a board to see them.

| Key | Action |
|---|---|
| Paste / drop | Add an image, file or web link |
| Drag a tile | Rearrange (switches to *My order*) |
| Ctrl/Cmd + scroll, pinch, `+` `-` `0` | Zoom in, out, reset |
| `/` | Search |
| Arrows, `Enter` | Move between tiles, open details |
| `←` `→` in details | Previous / next image |
| `L` / `I` | Add from link / add image files |
| `M` / `R` | My order / shuffle |
| `S` | Sketch or clean style |

## Development

The plugin is written as plain CommonJS JavaScript with no build step: `main.js` in the repository root is the source and is what Obsidian loads. The standalone app uses only Node's standard library.

```bash
npm test         # unit tests for the note format (node:test)
npm run check    # syntax-check the plugin and the app
npm start -- <folder>
```

To try the plugin, copy or symlink `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/idea-gallery/` and reload Obsidian.

```
main.js                 Obsidian plugin (board view, details modal, code block, settings)
styles.css              Plugin styles, with the Virgil font embedded
manifest.json           Obsidian plugin manifest
standalone/server.js    Local HTTP server and file API
standalone/notes.js     Frontmatter read/write that preserves unknown keys
standalone/public/      Browser front end (masonry layout, sketch frames, viewer)
app/                    Desktop window (PySide6) around the standalone app, and its icon
test/                   Unit tests
```

### Releasing

Obsidian and BRAT install from GitHub releases that contain `main.js`, `manifest.json` and `styles.css`, tagged with the exact version (no `v` prefix).

```bash
npm version patch      # bumps package.json, manifest.json and versions.json, and tags
git push --follow-tags # the release workflow publishes the release
```

`.github/workflows/release.yml` checks that the tag matches `manifest.json`, runs the tests, and attaches the three files plus `idea-gallery.zip` to the release.

## Credits

The hand-drawn font is [Virgil](https://github.com/excalidraw/virgil) by Ellinor Rapp for Excalidraw, licensed under the SIL Open Font License 1.1 (see [`standalone/public/fonts/OFL.md`](standalone/public/fonts/OFL.md)). If the Excalidraw plugin is installed in your vault, its Excalifont is used instead.

The images in the screenshots are abstract images generated with code for this README.

## License

[MIT](LICENSE) © 2026 Gabriel Cascolan
