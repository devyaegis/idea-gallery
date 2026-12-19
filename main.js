'use strict';
/*
 * Idea Gallery — Pinterest-style mood boards for Obsidian folders.
 *
 * Every image can have a sidecar note in the same folder:
 *
 *   ---
 *   image: "[[photo.jpg]]"
 *   source: "https://…"
 *   description: "Short caption"
 *   tags: [warm, texture]
 *   ---
 *   ![[photo.jpg]]
 *
 *   Free notes with [[links]] …
 *
 * The same format is used by the standalone browser app in /standalone.
 */
const {
  Plugin, ItemView, Modal, Menu, Notice, TFile, TFolder, Component, MarkdownRenderer,
  MarkdownRenderChild, PluginSettingTab, Setting, FuzzySuggestModal, requestUrl,
  normalizePath, setIcon, Keymap, debounce, Events, moment,
} = require('obsidian');

const VIEW_TYPE = 'idea-gallery-view';
const ICON = 'layout-dashboard';
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'webp', 'avif']);
const EXT_FOR_MIME = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/avif': 'avif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg',
};
const DEFAULT_SETTINGS = { tileWidth: 240, gap: 12, sort: 'newest', captions: true, style: 'sketch' };
const FM_RE = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

// ---------------------------------------------------------------- helpers
const isImage = (f) => f instanceof TFile && IMAGE_EXT.has(f.extension.toLowerCase());
const str = (v) => (v === undefined || v === null ? '' : Array.isArray(v) ? v.join(', ') : String(v));
const toTags = (t) => (!t ? [] : (Array.isArray(t) ? t : String(t).split(/[,\s]+/)).map((x) => String(x).trim().replace(/^#/, '')).filter(Boolean));
const join = (dir, name) => normalizePath(dir && dir !== '/' ? `${dir}/${name}` : name);
const parentPath = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const isUrl = (s) => /^https?:\/\/\S+$/i.test((s || '').trim());
// Stricter check for typed links: a real http(s) URL with a host.
function validUrl(s) {
  try { const u = new URL((s || '').trim()); return /^https?:$/.test(u.protocol) && (u.hostname.includes('.') || u.hostname === 'localhost'); } catch { return false; }
}
const BAD_URL_MSG = 'Use a full web link starting with https://. This source isn’t saved yet.';
const plainLinks = (t) => (t || '').replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (m, a, b) => b || a.split('/').pop());
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const sanitize = (s) => s.replace(/[\\/:*?"<>|#^[\]]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'image';
const isTyping = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;

function linkpathOf(v) {
  if (Array.isArray(v)) v = v[0];
  if (typeof v !== 'string') return null;
  let s = v.trim();
  let m = /^!?\[\[([^\]]+)\]\]$/.exec(s);
  if (m) s = m[1].split('|')[0].split('#')[0];
  else if ((m = /^!?\[[^\]]*\]\(([^)]+)\)$/.exec(s))) { try { s = decodeURI(m[1]); } catch { s = m[1]; } }
  return s.trim() || null;
}

function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

const aspectCache = new Map();
function imageAspect(src) {
  if (aspectCache.has(src)) return aspectCache.get(src);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth ? img.naturalHeight / img.naturalWidth : 1);
    img.onerror = () => resolve(1);
    img.src = src;
  });
  aspectCache.set(src, p);
  return p;
}

// Excalidraw-style hand-drawn outlines (same code as standalone/public/sketch.js)
function rng(seedStr) {
  let h = 1779033703 ^ seedStr.length;
  for (let i = 0; i < seedStr.length; i++) { h = Math.imul(h ^ seedStr.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return function () {
    h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}
function roughLine(r, x1, y1, x2, y2, j) {
  const off = () => (r() - 0.5) * 2 * j;
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
  const ox = (dx / len) * (r() * 1.4), oy = (dy / len) * (r() * 1.4); // overshoot
  const sx = x1 - ox * 0.6 + off() * 0.5, sy = y1 - oy * 0.6 + off() * 0.5;
  const ex = x2 + ox + off() * 0.5, ey = y2 + oy + off() * 0.5;
  const bow = off() * 1.2;
  const cx = (sx + ex) / 2 + (-dy / len) * bow, cy = (sy + ey) / 2 + (dx / len) * bow;
  return `M${sx.toFixed(2)} ${sy.toFixed(2)}Q${cx.toFixed(2)} ${cy.toFixed(2)} ${ex.toFixed(2)} ${ey.toFixed(2)}`;
}
function roughRect(seed, jitter = 0.7) {
  const r = rng(String(seed));
  const pass = () => [
    roughLine(r, 0, 0, 100, 0, jitter), roughLine(r, 100, 0, 100, 100, jitter),
    roughLine(r, 100, 100, 0, 100, jitter), roughLine(r, 0, 100, 0, 0, jitter),
  ].join('');
  return pass() + pass();
}
function sketchFrame(seed, cls) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', cls || 'sketch-frame');
  svg.setAttribute('viewBox', '-2 -2 104 104');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', roughRect(seed));
  p.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.appendChild(p);
  return svg;
}
function tilt(seed, max = 0.9) { return ((rng(String(seed) + 't')() - 0.5) * 2 * max).toFixed(2); }

// Shortest-column masonry (same algorithm as the standalone app).
function layoutMasonry(container, items, colWidth, gap, force) {
  const width = container.clientWidth || 800;
  // Narrow panes (phones, sidebars) keep two columns instead of one tall strip.
  const cols = Math.max(width >= 240 && width < 600 ? 2 : 1, Math.floor((width + gap) / (colWidth + gap)));
  const key = `${cols}|${colWidth}|${items.map((i) => i.key + ':' + i.aspect.toFixed(3)).join('|')}`;
  if (!force && container._inspoKey === key) return;
  container._inspoKey = key;
  const heights = new Array(cols).fill(0);
  const colEls = [];
  for (let c = 0; c < cols; c++) colEls.push(createDiv({ cls: 'inspo-col' }));
  for (const it of items) {
    let best = 0;
    for (let c = 1; c < cols; c++) if (heights[c] < heights[best] - 1e-3) best = c;
    colEls[best].appendChild(it.el);
    heights[best] += it.aspect + gap / colWidth;
  }
  container.replaceChildren(...colEls);
  container.style.setProperty('--inspo-gap', `${gap}px`);
}

// ---------------------------------------------------------------- board
class Board extends Component {
  constructor(plugin, parentEl, opts) {
    super();
    this.plugin = plugin;
    this.app = plugin.app;
    this.parentEl = parentEl;
    this.opts = Object.assign({
      folder: '', embedded: false, recursive: false, sort: plugin.settings.sort,
      size: plugin.settings.tileWidth, tags: [], limit: 0, hoverParent: null, onFolderRenamed: null,
    }, opts);
    this.query = '';
    this.items = [];
    this.visible = [];
    this.byPath = new Map();
    this.tiles = new Map();
    this.aspects = new Map();
    this.seed = Math.random();
    this.order = [];
    this.hoverPopover = null;
    this.renderToken = 0;
  }

  onload() {
    const s = this.plugin.settings;
    const root = this.root = this.parentEl.createDiv({ cls: 'inspo-board' });
    root.toggleClass('is-embedded', this.opts.embedded);
    root.toggleClass('no-captions', !s.captions);
    root.toggleClass('is-sketch', s.style === 'sketch');
    root.tabIndex = -1;
    this.register(() => root.remove());

    // toolbar
    const bar = root.createDiv({ cls: 'inspo-toolbar' });
    const title = bar.createDiv({ cls: 'inspo-title', text: this.folderName() });
    if (this.opts.embedded) {
      title.addClass('is-link');
      title.setAttr('aria-label', 'Open as full board');
      title.onclick = () => this.plugin.openBoard(this.opts.folder);
    }
    this.countEl = bar.createSpan({ cls: 'inspo-count' });
    const search = bar.createEl('input', { type: 'search', cls: 'inspo-search', attr: { placeholder: 'Search…' } });
    search.addEventListener('input', debounce(() => { this.query = search.value.trim(); this.render(); }, 150, true));
    bar.createDiv({ cls: 'inspo-spacer' });
    const sort = bar.createEl('select', { cls: 'dropdown inspo-sort' });
    for (const [v, t] of [['manual', 'My order'], ['newest', 'Newest'], ['oldest', 'Oldest'], ['name', 'Name'], ['shuffle', 'Shuffle']]) sort.createEl('option', { value: v, text: t });
    sort.value = this.opts.sort;
    this.sortEl = sort;
    sort.onchange = () => {
      this.opts.sort = sort.value;
      this.seed = Math.random();
      if (sort.value === 'manual' && !this.order.length) this.order = this.sorted(this.items).map((i) => i.file.name);
      this.render();
      this.saveLayout({ sort: sort.value, order: this.order });
    };
    this.searchEl = search;
    if (!this.opts.embedded) {
      const size = bar.createEl('input', { type: 'range', cls: 'inspo-size', attr: { min: 120, max: 520, step: 10, 'aria-label': 'Tile size' } });
      size.value = String(this.opts.size);
      this.sizeEl = size;
      size.oninput = () => this.setSize(Number(size.value));
    }
    const add = bar.createEl('button', { cls: 'inspo-add', attr: { 'aria-label': 'Add images (I / L)' } });
    setIcon(add, 'plus');
    add.onclick = (e) => this.addMenu(e);
    const help = bar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Shortcuts (?)' } });
    setIcon(help, 'help-circle');
    help.onclick = () => new HelpModal(this.app).open();
    if (this.opts.embedded) {
      const open = bar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Open as full board' } });
      setIcon(open, 'maximize-2');
      open.onclick = () => this.plugin.openBoard(this.opts.folder);
    }
    this.fileInput = root.createEl('input', { type: 'file', attr: { accept: 'image/*', multiple: true } });
    this.fileInput.hidden = true;
    this.fileInput.onchange = async () => {
      const files = [...this.fileInput.files];
      this.fileInput.value = '';
      await this.addFiles(files);
    };

    this.gridEl = root.createDiv({ cls: 'inspo-grid' });
    this.emptyEl = root.createDiv({ cls: 'inspo-empty' });
    this.dropEl = root.createDiv({ cls: 'inspo-drop', text: 'Drop to add to this board' });
    this.dropEl.hide();

    // events
    const ro = new ResizeObserver(() => this.layout());
    ro.observe(this.gridEl);
    this.register(() => ro.disconnect());

    if (this.opts.embedded) {
      // keep Live Preview from grabbing clicks/keys meant for the board
      for (const ev of ['mousedown', 'click', 'keydown', 'keyup', 'input', 'paste', 'dragover', 'drop']) {
        this.registerDomEvent(root, ev, (e) => e.stopPropagation());
      }
    }
    this.registerDomEvent(root, 'paste', (e) => this.onPaste(e));
    let depth = 0;
    this.registerDomEvent(root, 'dragenter', (e) => { if (this.dragging || !this.isExternalDrag(e)) return; e.preventDefault(); depth++; this.dropEl.show(); });
    this.registerDomEvent(root, 'dragleave', () => { if (--depth <= 0) { depth = 0; this.dropEl.hide(); } });
    this.registerDomEvent(root, 'dragover', (e) => { if (!this.dragging && this.isExternalDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    this.registerDomEvent(root, 'drop', (e) => { depth = 0; this.dropEl.hide(); this.onDrop(e); });

    const refresh = debounce(() => this.refresh(), 250, true);
    const { vault, metadataCache } = this.app;
    this.registerEvent(vault.on('create', (f) => this.inScope(f.path) && refresh()));
    this.registerEvent(vault.on('delete', (f) => this.inScope(f.path) && refresh()));
    this.registerEvent(vault.on('modify', (f) => isImage(f) && this.inScope(f.path) && refresh()));
    this.registerEvent(vault.on('rename', (f, old) => {
      if (f instanceof TFolder && (old === this.opts.folder || this.opts.folder.startsWith(old + '/'))) {
        this.opts.folder = f.path + this.opts.folder.slice(old.length);
        title.setText(this.folderName());
        this.opts.onFolderRenamed?.(this.opts.folder);
      }
      if (this.inScope(f.path) || this.inScope(old)) refresh();
    }));
    this.registerEvent(metadataCache.on('changed', (f) => this.inScope(f.path) && refresh()));
    this.registerEvent(this.plugin.events.on('settings', () => { root.toggleClass('no-captions', !this.plugin.settings.captions); root.toggleClass('is-sketch', this.plugin.settings.style === 'sketch'); this.render(); }));

    // Ctrl/Cmd + scroll or pinch zooms tiles (full boards only; embedded boards scroll the note)
    if (!this.opts.embedded) {
      let raf = 0, target = this.opts.size;
      this.registerDomEvent(root, 'wheel', (e) => {
        if (!(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        target = Math.max(120, Math.min(520, (raf ? target : this.opts.size) * Math.exp(-e.deltaY * 0.004)));
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; this.setSize(target); });
      }, { passive: false });
    }
    this.registerDomEvent(root, 'keydown', (e) => this.onKey(e));
    this.registerDomEvent(root, 'mousedown', (e) => { if (e.target === root || e.target === this.gridEl || e.target.hasClass?.('inspo-col')) root.focus(); });

    this.loadLayout().then(() => this.refresh());
  }

  // ---- layout file (.idea-gallery.json, shared with the standalone app) ----
  layoutPath() { return join(this.opts.folder, '.idea-gallery.json'); }
  legacyLayoutPath() { return join(this.opts.folder, '.inspo.json'); }

  async loadLayout() {
    try {
      const a = this.app.vault.adapter;
      const file = (await a.exists(this.layoutPath())) ? this.layoutPath() : this.legacyLayoutPath();
      if (!(await a.exists(file))) return;
      const data = JSON.parse(await a.read(file));
      this.order = Array.isArray(data.order) ? data.order.map(String) : [];
      if (!this.opts.sortFixed && typeof data.sort === 'string') { this.opts.sort = data.sort; if (this.sortEl) this.sortEl.value = data.sort; }
    } catch { /* missing or invalid layout file */ }
  }

  async saveLayout(patch) {
    if (this.opts.recursive) return;
    try {
      const a = this.app.vault.adapter;
      let cur = {};
      try {
        const file = (await a.exists(this.layoutPath())) ? this.layoutPath() : this.legacyLayoutPath();
        if (await a.exists(file)) cur = JSON.parse(await a.read(file));
      } catch { /* reset */ }
      await a.write(this.layoutPath(), JSON.stringify(Object.assign(cur, patch), null, 2) + '\n');
    } catch (err) { new Notice(`Idea Gallery: couldn't save order (${err.message})`); }
  }

  setSize(v) {
    this.opts.size = Math.max(120, Math.min(520, Math.round(v)));
    if (this.sizeEl) this.sizeEl.value = String(this.opts.size);
    this.layout();
  }

  moveItem(path, targetPath, after) {
    this.clearDropMarks();
    if (path === targetPath) return;
    const names = this.sorted(this.items).map((i) => i.file.path).filter((p) => p !== path);
    const idx = names.indexOf(targetPath);
    if (idx < 0) return;
    names.splice(after ? idx + 1 : idx, 0, path);
    this.order = names.map((p) => this.byPath.get(p)?.file.name || p);
    this.opts.sort = 'manual';
    if (this.sortEl) this.sortEl.value = 'manual';
    this.render();
    this.saveLayout({ sort: 'manual', order: this.order });
  }

  clearDropMarks() {
    this.gridEl?.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.removeClass('drop-before', 'drop-after'));
  }

  onKey(e) {
    if (isTyping() || e.metaKey || e.ctrlKey || e.altKey) {
      if (e.key === 'Escape' && document.activeElement === this.searchEl) { this.searchEl.blur(); this.root.focus(); }
      return;
    }
    const keys = {
      '/': () => this.searchEl.focus(),
      '?': () => new HelpModal(this.app).open(),
      l: () => this.promptUrl(),
      i: () => this.fileInput.click(),
      m: () => { this.sortEl.value = 'manual'; this.sortEl.onchange(); },
      r: () => { this.sortEl.value = 'shuffle'; this.sortEl.onchange(); },
      s: async () => { const st = this.plugin.settings; st.style = st.style === 'sketch' ? 'clean' : 'sketch'; await this.plugin.saveSettings(); },
    };
    if (!this.opts.embedded) Object.assign(keys, { '+': () => this.setSize(this.opts.size * 1.15), '=': () => this.setSize(this.opts.size * 1.15), '-': () => this.setSize(this.opts.size / 1.15), 0: () => this.setSize(this.plugin.settings.tileWidth) });
    if (keys[e.key]) { e.preventDefault(); e.stopPropagation(); keys[e.key](); return; }
    if (e.key.startsWith('Arrow')) {
      const tiles = [...this.gridEl.querySelectorAll('.inspo-tile')];
      if (!tiles.length) return;
      const cur = document.activeElement?.closest?.('.inspo-tile');
      e.preventDefault();
      if (!cur) return tiles[0].focus();
      const r = cur.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      let best = null, bestScore = Infinity;
      for (const t of tiles) {
        if (t === cur) continue;
        const q = t.getBoundingClientRect();
        const dx = q.left + q.width / 2 - cx, dy = q.top + q.height / 2 - cy;
        const along = dx * dir[0] + dy * dir[1];
        if (along <= 1) continue;
        const score = along + 2 * Math.abs(dx * dir[1] + dy * dir[0]);
        if (score < bestScore) { bestScore = score; best = t; }
      }
      if (best) { best.focus(); best.scrollIntoView({ block: 'nearest' }); }
    }
  }

  folderName() {
    return this.opts.folder ? this.opts.folder.split('/').pop() : this.app.vault.getName();
  }

  folder() {
    const f = this.opts.folder ? this.app.vault.getAbstractFileByPath(this.opts.folder) : this.app.vault.getRoot();
    return f instanceof TFolder ? f : null;
  }

  inScope(path) {
    const dir = parentPath(path);
    const f = this.opts.folder;
    if (this.opts.recursive) return !f || dir === f || dir.startsWith(f + '/');
    return dir === f;
  }

  collect() {
    const root = this.folder();
    if (!root) return null;
    const images = [];
    const mds = [];
    const walk = (folder, depth) => {
      for (const c of folder.children) {
        if (c instanceof TFolder) {
          if (this.opts.recursive && depth < 10 && !c.name.startsWith('.')) walk(c, depth + 1);
        } else if (isImage(c)) images.push(c);
        else if (c instanceof TFile && c.extension === 'md') mds.push(c);
      }
    };
    walk(root, 0);
    const notes = this.plugin.notesFor(mds);
    return images.map((file) => {
      const n = notes.get(file.path) || this.plugin.pendingEntry(file);
      const fm = n ? n.fm : {};
      return {
        file,
        note: n ? n.note : null,
        source: str(fm.source),
        description: str(fm.description),
        tags: toTags(fm.tags),
        src: this.app.vault.getResourcePath(file),
      };
    });
  }

  refresh() {
    const items = this.collect();
    if (!items) {
      this.items = [];
      this.gridEl.empty();
      this.emptyEl.setText(`Folder not found: ${this.opts.folder}`);
      this.emptyEl.show();
      return;
    }
    this.items = items;
    this.byPath = new Map(items.map((i) => [i.file.path, i]));
    for (const p of [...this.tiles.keys()]) if (!this.byPath.has(p)) this.tiles.delete(p);
    this.render();
    this.plugin.events.trigger('board-refreshed', this);
  }

  sorted(items) {
    const a = items.slice();
    const s = this.opts.sort;
    if (s === 'manual') {
      const pos = new Map(this.order.map((n, i) => [n, i]));
      const at = (it) => (pos.has(it.file.name) ? pos.get(it.file.name) : pos.has(it.file.path) ? pos.get(it.file.path) : -1);
      a.sort((x, y) => {
        const px = at(x), py = at(y);
        if (px === -1 && py === -1) return y.file.stat.ctime - x.file.stat.ctime; // new images first
        return px - py;
      });
    } else if (s === 'name') a.sort((x, y) => x.file.name.localeCompare(y.file.name, undefined, { numeric: true }));
    else if (s === 'oldest') a.sort((x, y) => x.file.stat.ctime - y.file.stat.ctime);
    else if (s === 'shuffle') a.sort((x, y) => hash(x.file.path + this.seed) - hash(y.file.path + this.seed));
    else a.sort((x, y) => y.file.stat.ctime - x.file.stat.ctime);
    return a;
  }

  matches(it) {
    if (this.opts.tags.length && !this.opts.tags.some((t) => it.tags.includes(t))) return false;
    if (!this.query) return true;
    const hay = [it.file.path, it.description, it.source, ...it.tags.map((t) => '#' + t)].join(' ').toLowerCase();
    return this.query.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
  }

  async render() {
    const token = ++this.renderToken;
    let vis = this.sorted(this.items).filter((it) => this.matches(it));
    if (this.opts.limit > 0) vis = vis.slice(0, this.opts.limit);
    const aspects = await Promise.all(vis.map((it) => imageAspect(it.src)));
    if (token !== this.renderToken) return;
    vis.forEach((it, i) => this.aspects.set(it.file.path, aspects[i]));
    this.visible = vis;
    for (const it of vis) this.tileFor(it);
    this.countEl.setText(this.items.length ? `${vis.length}${vis.length !== this.items.length ? ` / ${this.items.length}` : ''}` : '');
    this.emptyEl.toggle(!vis.length);
    this.emptyEl.empty();
    if (this.items.length) {
      this.emptyEl.createDiv({ cls: 'inspo-empty-title', text: this.query ? `Nothing matches “${this.query}”` : 'Nothing matches' });
      if (this.query) {
        const clear = this.emptyEl.createEl('button', { cls: 'inspo-empty-btn', text: 'Clear search' });
        clear.onclick = () => { this.searchEl.value = ''; this.query = ''; this.render(); this.searchEl.focus(); };
      }
    } else {
      this.emptyEl.createDiv({ cls: 'inspo-empty-title', text: 'Drop your ideas here' });
      this.emptyEl.createDiv({ cls: 'inspo-empty-text', text: 'Drop or paste an image or a link anywhere on this board, or start here.' });
      const add = this.emptyEl.createEl('button', { cls: 'mod-cta inspo-empty-btn', text: 'Add images' });
      add.onclick = () => this.fileInput.click();
      const link = this.emptyEl.createEl('button', { cls: 'inspo-empty-btn', text: 'Add from a link' });
      link.onclick = () => this.promptUrl();
    }
    this.layout(true);
  }

  layout(force) {
    if (!this.visible || !this.gridEl) return;
    const items = this.visible.map((it) => ({ el: this.tiles.get(it.file.path), key: it.file.path, aspect: (this.aspects.get(it.file.path) || 1) + this.captionExtra(it) }));
    layoutMasonry(this.gridEl, items, this.opts.size, this.plugin.settings.gap, force);
  }

  // Extra height (fraction of column width) for the handwritten caption under sketch tiles.
  captionExtra(it) {
    if (this.plugin.settings.style !== 'sketch' || !(it.description || it.source)) return 0;
    const w = this.opts.size;
    const perLine = Math.max(8, Math.floor((w - 16) / 8.5));
    const lines = Math.min(3, Math.ceil(it.description.length / perLine));
    return (lines * 23 + (it.source ? 19 : 0) + 14) / w;
  }

  tileFor(it) {
    const path = it.file.path;
    let t = this.tiles.get(path);
    if (!t) {
      t = createDiv({ cls: 'inspo-tile' });
      t.tabIndex = 0;
      t.setAttr('role', 'button');
      t.draggable = true;
      const ph = t.createDiv({ cls: 'inspo-ph' });
      ph.createEl('img', { attr: { loading: 'lazy', decoding: 'async', draggable: 'false' } });
      const cap = ph.createDiv({ cls: 'inspo-cap' });
      cap.createDiv({ cls: 'inspo-d' });
      cap.createDiv({ cls: 'inspo-h' });
      ph.appendChild(sketchFrame(path, 'inspo-frame'));
      const note = t.createDiv({ cls: 'inspo-note' });
      note.createDiv({ cls: 'inspo-d' });
      note.createDiv({ cls: 'inspo-h' });
      t.style.setProperty('--inspo-tilt', `${tilt(path)}deg`);
      t.addEventListener('click', (e) => {
        const cur = this.byPath.get(t.dataset.path);
        if (!cur) return;
        const mod = Keymap.isModEvent(e);
        if (mod) this.plugin.openNote(cur.file, mod);
        else this.openModal(cur);
      });
      t.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); } });
      t.addEventListener('contextmenu', (e) => { const cur = this.byPath.get(t.dataset.path); if (cur) this.tileMenu(e, cur); });
      t.addEventListener('mouseover', (e) => {
        const cur = this.byPath.get(t.dataset.path);
        if (!cur?.note) return;
        this.app.workspace.trigger('hover-link', {
          event: e, source: VIEW_TYPE, hoverParent: this.opts.hoverParent || this, targetEl: t,
          linktext: cur.note.path, sourcePath: cur.note.path,
        });
      });
      t.addEventListener('dragstart', (e) => {
        const cur = this.byPath.get(t.dataset.path);
        if (!cur) return;
        this.dragging = cur.file.path;
        requestAnimationFrame(() => t.addClass('is-dragging'));
        const dm = this.app.dragManager;
        try { dm.onDragStart(e, dm.dragFile(e, cur.file)); } catch {
          e.dataTransfer.setData('text/plain', `![[${this.app.metadataCache.fileToLinktext(cur.file, '', false)}]]`);
        }
      });
      t.addEventListener('dragend', () => { this.dragging = false; t.removeClass('is-dragging'); this.clearDropMarks(); });
      t.addEventListener('dragover', (e) => {
        if (!this.dragging || this.dragging === t.dataset.path) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        const r = t.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        this.clearDropMarks();
        t.addClass(after ? 'drop-after' : 'drop-before');
      });
      t.addEventListener('dragleave', () => t.removeClass('drop-before', 'drop-after'));
      t.addEventListener('drop', (e) => {
        if (!this.dragging) return;
        e.preventDefault();
        e.stopPropagation();
        this.moveItem(this.dragging, t.dataset.path, t.hasClass('drop-after'));
      });
      this.tiles.set(path, t);
    }
    t.dataset.path = path;
    const img = t.querySelector('img');
    if (img.getAttribute('src') !== it.src) img.src = it.src;
    img.alt = it.description || it.file.basename;
    t.setAttr('aria-label', `${plainLinks(it.description) || it.file.basename}${it.tags?.length ? `. Tags: ${it.tags.join(', ')}` : ''}. Open details`);
    img.style.aspectRatio = `1 / ${this.aspects.get(path) || 1}`;
    t.querySelectorAll('.inspo-d').forEach((e) => e.setText(plainLinks(it.description)));
    t.querySelectorAll('.inspo-h').forEach((e) => e.setText(it.source ? `↗ ${host(it.source)}` : ''));
    t.toggleClass('has-cap', !!(it.description || it.source));
    t.toggleClass('has-note', !!it.note);
    return t;
  }

  openModal(it, focus) {
    const idx = this.visible.findIndex((v) => v.file.path === it.file.path);
    new InspoModal(this, idx < 0 ? 0 : idx, focus, idx < 0 ? [it] : null).open();
  }

  tileMenu(e, it) {
    e.preventDefault();
    const menu = new Menu();
    const lt = this.app.metadataCache.fileToLinktext(it.file, '', false);
    menu.addItem((i) => i.setTitle('Open details').setIcon('info').onClick(() => this.openModal(it)));
    menu.addItem((i) => i.setTitle(it.note ? 'Open note' : 'Create & open note').setIcon('file-text').onClick(() => this.plugin.openNote(it.file, 'tab')));
    menu.addItem((i) => i.setTitle('Open image').setIcon('image').onClick(() => this.app.workspace.getLeaf('tab').openFile(it.file)));
    if (it.source) menu.addItem((i) => i.setTitle(`Open source (${host(it.source)})`).setIcon('external-link').onClick(() => window.open(it.source)));
    menu.addSeparator();
    menu.addItem((i) => i.setTitle('Copy image embed').setIcon('copy').onClick(() => { navigator.clipboard.writeText(`![[${lt}]]`); new Notice('Copied embed'); }));
    menu.addItem((i) => i.setTitle('Copy note link').setIcon('link').onClick(async () => {
      const note = await this.plugin.ensureNote(it.file);
      navigator.clipboard.writeText(`[[${this.app.metadataCache.fileToLinktext(note, '', true)}]]`);
      new Notice('Copied note link');
    }));
    menu.addSeparator();
    menu.addItem((i) => { i.setTitle('Delete image & note').setIcon('trash').onClick(() => this.plugin.deleteItem(it)); i.setWarning?.(true); });
    this.app.workspace.trigger('file-menu', menu, it.file, 'inspo-board');
    menu.showAtMouseEvent(e);
  }

  addMenu(e) {
    const menu = new Menu();
    menu.addItem((i) => i.setTitle('Add image files…').setIcon('image-plus').onClick(() => this.fileInput.click()));
    menu.addItem((i) => i.setTitle('Add from web link…').setIcon('link').onClick(() => this.promptUrl()));
    menu.addItem((i) => i.setTitle('Paste from clipboard').setIcon('clipboard-paste').onClick(() => this.pasteFromClipboard()));
    menu.showAtMouseEvent(e);
  }

  promptUrl() {
    new PromptModal(this.app, 'Add from a web link', 'Image URL, or a page link (its preview image is used)', (url) => this.addUrl(url.trim())).open();
  }

  async pasteFromClipboard() {
    try {
      const items = await navigator.clipboard.read();
      const files = [];
      for (const ci of items) {
        const type = ci.types.find((t) => t.startsWith('image/'));
        if (type) files.push(new File([await ci.getType(type)], `Pasted image.${EXT_FOR_MIME[type] || 'png'}`, { type }));
      }
      if (files.length) return this.addFiles(files);
      const text = await navigator.clipboard.readText();
      if (isUrl(text)) return this.addUrl(text.trim());
      new Notice('No image or link on the clipboard');
    } catch (err) {
      new Notice(`Clipboard not available: ${err.message}`);
    }
  }

  targetFolder() {
    return this.opts.folder || '';
  }

  async addFiles(files, source) {
    try {
      const added = await this.plugin.addFiles(this.targetFolder(), files);
      if (!added.length) return new Notice('No images found');
      if (source && added.length === 1) await this.plugin.setMeta(added[0], { source });
      this.afterAdd(added, source ? 'description' : 'source');
    } catch (err) {
      new Notice(`Could not add: ${err.message}`);
    }
  }

  async addUrl(url) {
    const n = new Notice('Fetching image…', 0);
    try {
      const file = await this.plugin.addFromUrl(this.targetFolder(), url);
      n.hide();
      this.afterAdd([file], 'description');
    } catch (err) {
      n.hide();
      new Notice(`Couldn't grab an image from that link: ${err.message}`, 6000);
    }
  }

  afterAdd(files, focus) {
    new Notice(files.length === 1 ? `Added ${files[0].name}` : `Added ${files.length} images`);
    this.refresh();
    const it = this.byPath.get(files[0].path);
    if (it) {
      setTimeout(() => this.openModal(this.byPath.get(files[0].path) || it, focus), 50);
    }
  }

  isExternalDrag(e) {
    const types = [...(e.dataTransfer?.types || [])];
    return types.includes('Files') || types.includes('text/uri-list');
  }

  onPaste(e) {
    if (isTyping()) return;
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    const text = e.clipboardData?.getData('text/plain');
    if (files.length) { e.preventDefault(); this.addFiles(files); }
    else if (isUrl(text)) { e.preventDefault(); this.addUrl(text.trim()); }
  }

  onDrop(e) {
    if (this.dragging) return;
    const dt = e.dataTransfer;
    if (!dt) return;
    const files = [...dt.files].filter((f) => f.type.startsWith('image/') || IMAGE_EXT.has((f.name.split('.').pop() || '').toLowerCase()));
    const uri = (dt.getData('text/uri-list') || dt.getData('text/plain') || '').split(/\r?\n/).find(isUrl);
    if (!files.length && !uri) return;
    e.preventDefault();
    e.stopPropagation();
    if (files.length) this.addFiles(files, uri);
    else this.addUrl(uri);
  }
}

// ---------------------------------------------------------------- detail modal
class InspoModal extends Modal {
  constructor(board, index, focus, list) {
    super(board.app);
    this.board = board;
    this.plugin = board.plugin;
    this.list = (list || board.visible).map((i) => i.file.path);
    this.index = index;
    this.focusField = focus;
    this.dirty = {};
    this.timer = null;
    this.renderComp = null;
  }

  onOpen() {
    this.modalEl.addClass('inspo-modal');
    const nav = (d) => () => { if (isTyping()) return true; this.go(d); return false; };
    this.scope.register([], 'ArrowLeft', nav(-1));
    this.scope.register([], 'ArrowRight', nav(1));
    this.scope.register(['Mod'], 'Enter', () => { this.close(); return false; });
    this.show();
  }

  onClose() {
    this.flush();
    this.renderComp?.unload();
    this.contentEl.empty();
  }

  current() {
    const path = this.list[this.index];
    const file = this.app.vault.getAbstractFileByPath(path);
    return this.board.byPath.get(path) || (file instanceof TFile ? { file, note: this.plugin.findNote(file), source: '', description: '', tags: [], src: this.app.vault.getResourcePath(file) } : null);
  }

  async go(d) {
    const next = this.index + d;
    if (next < 0 || next >= this.list.length) return;
    await this.flush();
    this.index = next;
    this.focusField = null;
    this.show();
  }

  async show() {
    const it = this.current();
    if (!it) return this.close();
    this.item = it;
    this.renderComp?.unload();
    this.renderComp = new Component();
    this.renderComp.load();
    const el = this.contentEl;
    el.empty();
    const wrap = el.createDiv({ cls: 'inspo-modal-wrap' });
    const pane = wrap.createDiv({ cls: 'inspo-modal-img' });
    const frame = pane.createDiv({ cls: 'inspo-modal-frame' });
    frame.createEl('img', { attr: { src: it.src, alt: it.description || it.file.basename } });
    frame.appendChild(sketchFrame(it.file.path + ':big', 'inspo-frame'));
    this.modalEl.toggleClass('is-sketch', this.plugin.settings.style === 'sketch');
    if (this.list.length > 1) {
      const prev = pane.createEl('button', { cls: 'inspo-nav is-prev', attr: { 'aria-label': 'Previous (←)' } });
      setIcon(prev, 'chevron-left');
      prev.onclick = () => this.go(-1);
      prev.disabled = this.index === 0;
      const next = pane.createEl('button', { cls: 'inspo-nav is-next', attr: { 'aria-label': 'Next (→)' } });
      setIcon(next, 'chevron-right');
      next.onclick = () => this.go(1);
      next.disabled = this.index >= this.list.length - 1;
    }

    const side = wrap.createDiv({ cls: 'inspo-modal-side' });
    const head = side.createDiv({ cls: 'inspo-modal-head' });
    head.createDiv({ cls: 'inspo-modal-name', text: it.file.name });
    this.statusEl = head.createSpan({ cls: 'inspo-status' });

    // source
    const srcField = this.field(side, 'Source');
    const srcRow = srcField.createDiv({ cls: 'inspo-row' });
    this.sourceEl = srcRow.createEl('input', { type: 'url', attr: { placeholder: 'https://… where you found it', 'aria-label': 'Source', 'aria-describedby': 'inspo-source-err' } });
    this.sourceEl.value = it.source;
    const openBtn = srcRow.createEl('button', { attr: { 'aria-label': 'Open source' } });
    setIcon(openBtn, 'external-link');
    this.sourceErr = srcField.createDiv({ cls: 'inspo-field-msg', attr: { id: 'inspo-source-err', 'aria-live': 'polite' } });
    const syncOpen = () => {
      openBtn.disabled = !validUrl(this.sourceEl.value);
      if (this.sourceOk()) this.setSourceError('');
    };
    syncOpen();
    openBtn.onclick = () => validUrl(this.sourceEl.value) && window.open(this.sourceEl.value.trim());
    this.watch(this.sourceEl, 'source', syncOpen);

    // description
    const descField = this.field(side, 'Description');
    this.descEl = descField.createEl('textarea', { attr: { rows: 3, placeholder: 'Why does this one belong here?  [[links]] work' } });
    this.descEl.value = it.description;
    const descPreview = descField.createDiv({ cls: 'inspo-md inspo-desc-preview' });
    const renderDesc = debounce(() => {
      descPreview.empty();
      const v = this.descEl.value;
      descPreview.toggle(/\[\[|\]\(|#\w/.test(v));
      if (/\[\[|\]\(|#\w/.test(v)) MarkdownRenderer.render(this.app, v, descPreview, this.sourcePath(), this.renderComp);
    }, 300, true);
    renderDesc();
    this.watch(this.descEl, 'description', renderDesc);
    this.linkify(descPreview);

    // tags
    const tagField = this.field(side, 'Tags');
    this.tagsEl = tagField.createEl('input', { type: 'text', attr: { placeholder: 'comma, separated' } });
    this.tagsEl.value = it.tags.join(', ');
    this.watch(this.tagsEl, 'tags');

    // notes body
    const notesField = side.createDiv({ cls: 'inspo-field inspo-notes' });
    const nh = notesField.createDiv({ cls: 'inspo-notes-head' });
    nh.createSpan({ cls: 'inspo-label', text: 'Notes' });
    const editBtn = nh.createEl('button', { text: 'Edit' });
    const openNote = nh.createEl('button', { text: it.note ? 'Open note' : 'Create note', cls: 'mod-cta' });
    openNote.onclick = async () => { await this.flush(); this.close(); this.plugin.openNote(it.file, 'tab'); };
    const preview = notesField.createDiv({ cls: 'inspo-md inspo-body-preview' });
    this.bodyEl = notesField.createEl('textarea', { attr: { placeholder: 'Longer notes, [[links]], #tags…' } });
    this.bodyEl.hide();
    this.linkify(preview);
    let body = it.note ? await this.plugin.getBody(it.note, it.file) : '';
    if (this.item !== it) return;
    this.bodyEl.value = body;
    const renderBody = () => {
      preview.empty();
      if (this.bodyEl.value.trim()) MarkdownRenderer.render(this.app, this.bodyEl.value, preview, this.sourcePath(), this.renderComp);
      else preview.createDiv({ cls: 'inspo-muted', text: 'No notes yet.' });
    };
    renderBody();
    let editing = false;
    const setEditing = (on) => {
      editing = on;
      editBtn.setText(on ? 'Done' : 'Edit');
      this.bodyEl.toggle(on);
      preview.toggle(!on);
      if (on) this.bodyEl.focus();
      else renderBody();
    };
    editBtn.onclick = () => setEditing(!editing);
    preview.addEventListener('dblclick', () => setEditing(true));
    this.watch(this.bodyEl, 'body');

    side.createDiv({ cls: 'inspo-muted inspo-modal-foot', text: `${this.index + 1} / ${this.list.length}  ·  ←/→ to browse  ·  Ctrl/Cmd+Enter to close` });

    const target = { source: this.sourceEl, description: this.descEl }[this.focusField];
    if (target) setTimeout(() => target.focus(), 30);
  }

  sourcePath() {
    return this.item?.note?.path || this.item?.file.path || '';
  }

  field(parent, label) {
    const f = parent.createDiv({ cls: 'inspo-field' });
    f.createSpan({ cls: 'inspo-label', text: label });
    return f;
  }

  watch(el, key, extra) {
    el.addEventListener('input', () => {
      this.dirty[key] = true;
      this.statusEl.setText('…');
      extra?.();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), 600);
    });
    el.addEventListener('blur', () => this.flush());
  }

  linkify(el) {
    el.addEventListener('click', (e) => {
      const a = e.target.closest('a');
      if (!a) return;
      if (a.hasClass('internal-link')) {
        e.preventDefault();
        const href = a.getAttr('data-href') || a.getAttr('href');
        this.close();
        this.app.workspace.openLinkText(href, this.sourcePath(), Keymap.isModEvent(e) || 'tab');
      } else if (a.hasClass('tag')) {
        e.preventDefault();
        this.close();
        this.app.internalPlugins?.getPluginById?.('global-search')?.instance?.openGlobalSearch?.(`tag:${a.getText()}`);
      }
    });
  }

  sourceOk() {
    const v = this.sourceEl?.value.trim();
    return !v || validUrl(v);
  }

  setSourceError(msg) {
    if (!this.sourceErr) return;
    this.sourceErr.setText(msg);
    if (msg) this.sourceEl.setAttr('aria-invalid', 'true');
    else this.sourceEl.removeAttribute('aria-invalid');
  }

  async flush() {
    clearTimeout(this.timer);
    const it = this.item;
    if (!it || !Object.keys(this.dirty).length) return;
    let held = false;
    if (this.dirty.source && !this.sourceOk()) {
      // Keep the last valid source in the note; the field keeps the text so it can be fixed.
      delete this.dirty.source;
      held = true;
      this.setSourceError(BAD_URL_MSG);
      if (!Object.keys(this.dirty).length) { this.statusEl.setText('Source not saved'); return; }
    }
    const d = this.dirty;
    this.dirty = {};
    const changes = {};
    if (d.source) changes.source = this.sourceEl.value.trim();
    if (d.description) changes.description = this.descEl.value.trim();
    if (d.tags) changes.tags = toTags(this.tagsEl.value.split(','));
    try {
      if (Object.keys(changes).length) await this.plugin.setMeta(it.file, changes);
      if (d.body) await this.plugin.setBody(it.file, this.bodyEl.value);
      Object.assign(it, changes);
      it.note = this.plugin.findNote(it.file) || it.note;
      if (this.item === it) this.statusEl.setText(held ? 'Saved, except the source' : 'Saved');
    } catch (err) {
      this.statusEl?.setText('Save failed');
      new Notice(`Idea Gallery: ${err.message}`);
    }
  }
}

class PromptModal extends Modal {
  constructor(app, title, placeholder, onSubmit) {
    super(app);
    this.titleText = title;
    this.placeholder = placeholder;
    this.onSubmit = onSubmit;
  }
  onOpen() {
    this.titleEl.setText(this.titleText);
    const input = this.contentEl.createEl('input', { type: 'url', cls: 'inspo-prompt', attr: { placeholder: this.placeholder, 'aria-label': this.titleText, 'aria-describedby': 'inspo-prompt-err' } });
    const err = this.contentEl.createDiv({ cls: 'inspo-field-msg', attr: { id: 'inspo-prompt-err', 'aria-live': 'polite' } });
    const actions = this.contentEl.createDiv({ cls: 'modal-button-container' });
    actions.createEl('button', { text: 'Cancel' }).onclick = () => this.close();
    const ok = actions.createEl('button', { cls: 'mod-cta', text: 'Add image' });
    const submit = () => {
      const v = input.value.trim();
      if (!validUrl(v)) {
        err.setText(v ? 'That doesn’t look like a web link. Use a full address starting with https://' : 'Paste a link first.');
        input.setAttr('aria-invalid', 'true');
        input.focus();
        return;
      }
      this.close();
      this.onSubmit(v);
    };
    ok.onclick = submit;
    input.addEventListener('input', () => { err.setText(''); input.removeAttribute('aria-invalid'); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
    });
    navigator.clipboard?.readText?.().then((t) => { if (isUrl(t) && !input.value) { input.value = t.trim(); input.select(); } }).catch(() => {});
    setTimeout(() => input.focus(), 10);
  }
  onClose() { this.contentEl.empty(); }
}

class HelpModal extends Modal {
  onOpen() {
    this.modalEl.addClass('inspo-help');
    this.titleEl.setText('Idea Gallery shortcuts');
    const rows = [
      ['Paste / drop', 'an image, file or web link anywhere on a focused board'],
      ['Drag a tile', 'rearrange (switches to "My order"); drop it into a note to embed'],
      ['Ctrl/Cmd + scroll, pinch', 'zoom tiles'],
      ['+  -  0', 'zoom in / out / reset'],
      ['/', 'search'],
      ['Arrows, Enter', 'move between tiles, open details'],
      ['← →  in details', 'previous / next image'],
      ['L  /  I', 'add from link / add image files'],
      ['M  /  R', 'my order / shuffle'],
      ['S', 'sketch ↔ clean style'],
      ['Ctrl/Cmd-click a tile', 'open its note'],
      ['Ctrl/Cmd-hover a tile', 'preview its note'],
    ];
    const dl = this.contentEl.createEl('dl', { cls: 'inspo-help-list' });
    for (const [k, v] of rows) { dl.createEl('dt', { text: k }); dl.createEl('dd', { text: v }); }
  }
  onClose() { this.contentEl.empty(); }
}

class ConfirmModal extends Modal {
  constructor(app, text, onYes) { super(app); this.text = text; this.onYes = onYes; }
  onOpen() {
    this.contentEl.createEl('p', { text: this.text });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText('Cancel').onClick(() => this.close()))
      .addButton((b) => b.setButtonText('Delete').setWarning().onClick(() => { this.close(); this.onYes(); }));
  }
  onClose() { this.contentEl.empty(); }
}

class FolderSuggest extends FuzzySuggestModal {
  constructor(app, onChoose, placeholder) {
    super(app);
    this.onChoose = onChoose;
    this.setPlaceholder(placeholder || 'Pick a folder for the board…');
  }
  getItems() {
    return this.app.vault.getAllLoadedFiles().filter((f) => f instanceof TFolder);
  }
  getItemText(f) {
    const n = f.children.filter(isImage).length;
    return `${f.isRoot() ? '/' : f.path}${n ? `  (${n} images)` : ''}`;
  }
  onChooseItem(f) { this.onChoose(f.isRoot() ? '' : f.path); }
}

// ---------------------------------------------------------------- view
class BoardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.folder = null;
    this.board = null;
  }
  getViewType() { return VIEW_TYPE; }
  getIcon() { return ICON; }
  getDisplayText() {
    if (this.folder === null) return 'Idea Gallery';
    return this.folder ? this.folder.split('/').pop() : this.app.vault.getName();
  }
  getState() { return { folder: this.folder ?? '' }; }
  async setState(state, result) {
    if (state && typeof state.folder === 'string' && state.folder !== this.folder) {
      this.folder = state.folder;
      this.mount();
    }
    await super.setState(state, result);
  }
  async onOpen() {
    this.contentEl.addClass('inspo-view');
    if (this.folder !== null) this.mount();
  }
  async onClose() { if (this.board) this.removeChild(this.board); }
  mount() {
    if (this.board) this.removeChild(this.board);
    this.contentEl.empty();
    this.board = this.addChild(new Board(this.plugin, this.contentEl, {
      folder: this.folder,
      hoverParent: this,
      onFolderRenamed: (p) => { this.folder = p; this.app.workspace.requestSaveLayout(); this.leaf.updateHeader?.(); },
    }));
    this.leaf.updateHeader?.();
    this.titleEl?.setText?.(this.getDisplayText());
  }
}

// ---------------------------------------------------------------- code block
function parseBlock(source) {
  const o = {};
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = /^\s*([\w-]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (m) o[m[1].toLowerCase()] = m[2].replace(/^["']|["']$/g, '');
  }
  return o;
}

// ---------------------------------------------------------------- plugin
class IdeaGalleryPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.pendingNotes = new Map();
    this.events = new Events();

    this.registerView(VIEW_TYPE, (leaf) => new BoardView(leaf, this));
    this.registerHoverLinkSource(VIEW_TYPE, { display: 'Idea Gallery', defaultMod: true });
    this.addSettingTab(new InspoSettingTab(this.app, this));

    this.addRibbonIcon(ICON, 'Open idea gallery', () => this.pickAndOpen());

    this.addCommand({ id: 'open-board', name: 'Open board for a folder…', callback: () => this.pickAndOpen() });
    this.addCommand({
      id: 'open-board-here',
      name: "Open board for current note's folder",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        if (!f) return false;
        if (!checking) this.openBoard(f.parent?.isRoot() ? '' : f.parent?.path || '');
        return true;
      },
    });
    this.addCommand({
      id: 'insert-board',
      name: 'Embed a board in this note…',
      editorCallback: (editor, ctx) => {
        new FolderSuggest(this.app, (folder) => {
          const here = ctx.file ? parentPath(ctx.file.path) : '';
          const line = folder === here ? '' : `folder: ${folder || '/'}\n`;
          editor.replaceSelection(`\`\`\`idea-gallery\n${line}\`\`\`\n`);
        }).open();
      },
    });
    this.addCommand({
      id: 'create-board-note',
      name: 'Create a board note for a folder…',
      callback: () => new FolderSuggest(this.app, (folder) => this.createBoardNote(folder)).open(),
    });
    this.addCommand({
      id: 'add-from-link',
      name: 'Add image from web link to the open board',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(BoardView);
        if (!view?.board) return false;
        if (!checking) view.board.promptUrl();
        return true;
      },
    });
    this.addCommand({
      id: 'paste-to-board',
      name: 'Paste image or link from clipboard to the open board',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(BoardView);
        if (!view?.board) return false;
        if (!checking) view.board.pasteFromClipboard();
        return true;
      },
    });

    this.registerEvent(this.app.workspace.on('file-menu', (menu, file, source) => {
      if (source === 'inspo-board') return;
      if (file instanceof TFolder) {
        menu.addItem((i) => i.setTitle('Open as idea gallery').setIcon(ICON).onClick(() => this.openBoard(file.isRoot() ? '' : file.path)));
        menu.addItem((i) => i.setTitle('Create idea gallery note').setIcon('file-plus').onClick(() => this.createBoardNote(file.isRoot() ? '' : file.path)));
      } else if (isImage(file)) {
        menu.addItem((i) => i.setTitle('Idea Gallery: add source & description').setIcon('info').onClick(() => this.openDetailsFor(file)));
      }
    }));

    // idea-gallery, and inspo-board from before the rename
    const renderBlock = (source, el, ctx) => {
      const o = parseBlock(source);
      const here = parentPath(ctx.sourcePath);
      let folder = here;
      if (o.folder !== undefined && o.folder !== '' && o.folder !== '.') {
        let f = linkpathOf(o.folder) || o.folder;
        if (f.startsWith('./')) f = join(here, f.slice(2));
        folder = f === '/' ? '' : normalizePath(f);
      }
      const child = new MarkdownRenderChild(el);
      ctx.addChild(child);
      child.addChild(new Board(this, el, {
        folder,
        embedded: true,
        recursive: /^(true|yes|1)$/i.test(o.recursive || ''),
        sort: ['manual', 'newest', 'oldest', 'name', 'shuffle'].includes(o.sort) ? o.sort : this.settings.sort,
        sortFixed: !!o.sort,
        size: Number(o.size) || Math.min(this.settings.tileWidth, 200),
        tags: toTags(o.tags || o.tag),
        limit: Number(o.limit) || 0,
      }));
    };
    this.registerMarkdownCodeBlockProcessor('idea-gallery', renderBlock);
    this.registerMarkdownCodeBlockProcessor('inspo-board', renderBlock);
  }

  onunload() {}

  async saveSettings() {
    await this.saveData(this.settings);
    this.events.trigger('settings');
  }

  pickAndOpen() {
    new FolderSuggest(this.app, (folder) => this.openBoard(folder)).open();
  }

  async openBoard(folder) {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE).find((l) => l.view?.folder === folder);
    if (existing) return workspace.revealLeaf(existing);
    const leaf = workspace.getLeaf('tab');
    await leaf.setViewState({ type: VIEW_TYPE, active: true, state: { folder } });
    workspace.revealLeaf(leaf);
  }

  async createBoardNote(folder) {
    const name = folder ? folder.split('/').pop() : this.app.vault.getName();
    const path = this.freePath(folder, `${sanitize(name)} board`, 'md');
    const text = `---\ntags:\n  - idea-gallery\n---\n\n\`\`\`idea-gallery\n# folder: ${folder || '/'}   (leave out to use this note's folder)\n# size: 200 · sort: newest|oldest|name|shuffle · tags: warm, texture · limit: 30 · recursive: true\n\`\`\`\n\n## Notes\n\n`;
    const file = await this.app.vault.create(path, text);
    await this.app.workspace.getLeaf('tab').openFile(file);
  }

  openDetailsFor(file) {
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE).find((l) => l.view?.board?.byPath.has(file.path));
    const board = leaf?.view?.board || this.headlessBoard(file);
    const it = board.byPath.get(file.path);
    if (it) board.openModal(it, 'source');
  }

  headlessBoard(file) {
    const holder = createDiv();
    const b = new Board(this, holder, { folder: file.parent?.isRoot() ? '' : file.parent?.path || '' });
    b.items = b.collect() || [];
    b.byPath = new Map(b.items.map((i) => [i.file.path, i]));
    b.visible = b.items;
    b.refresh = () => {};
    return b;
  }

  // ---- notes ----
  notesFor(mds) {
    const map = new Map();
    for (const md of mds) {
      const fm = this.app.metadataCache.getFileCache(md)?.frontmatter;
      const lp = fm && linkpathOf(fm.image);
      if (!lp) continue;
      const dest = this.app.metadataCache.getFirstLinkpathDest(lp, md.path);
      if (dest && !map.has(dest.path)) map.set(dest.path, { note: md, fm });
    }
    return map;
  }

  pendingEntry(img) {
    const p = this.pendingNotes.get(img.path);
    if (!p) return null;
    if (!(this.app.vault.getAbstractFileByPath(p.path) instanceof TFile)) { this.pendingNotes.delete(img.path); return null; }
    return { note: p, fm: this.app.metadataCache.getFileCache(p)?.frontmatter || {} };
  }

  findNote(img) {
    const pending = this.pendingEntry(img);
    if (pending) return pending.note;
    const mds = (img.parent?.children || []).filter((c) => c instanceof TFile && c.extension === 'md');
    return this.notesFor(mds).get(img.path)?.note || null;
  }

  freePath(dir, base, ext) {
    let p = join(dir, `${base}.${ext}`);
    for (let i = 2; this.app.vault.getAbstractFileByPath(p); i++) p = join(dir, `${base} ${i}.${ext}`);
    return p;
  }

  async ensureNote(img) {
    const existing = this.findNote(img);
    if (existing) return existing;
    const dir = img.parent?.isRoot() ? '' : img.parent?.path || '';
    let path = join(dir, `${img.basename}.md`);
    if (this.app.vault.getAbstractFileByPath(path)) path = this.freePath(dir, `${img.basename} (${img.extension})`, 'md');
    const lt = this.app.metadataCache.fileToLinktext(img, path, false);
    const note = await this.app.vault.create(path, `---\nimage: "[[${lt}]]"\n---\n![[${lt}]]\n`);
    this.pendingNotes.set(img.path, note);
    return note;
  }

  async setMeta(img, changes) {
    const note = await this.ensureNote(img);
    await this.app.fileManager.processFrontMatter(note, (fm) => {
      for (const k of ['source', 'description']) {
        if (!(k in changes)) continue;
        if (changes[k]) fm[k] = changes[k];
        else delete fm[k];
      }
      if ('tags' in changes) {
        if (changes.tags.length) fm.tags = changes.tags;
        else delete fm.tags;
      }
    });
    return note;
  }

  async getBody(note, img) {
    const text = await this.app.vault.cachedRead(note);
    const body = text.replace(FM_RE, '');
    return body.replace(/^\s*!\[\[[^\]]*\]\][ \t]*\r?\n?/, (m) => (m.includes(img.name) || m.includes(img.basename) ? '' : m)).replace(/^\n+/, '');
  }

  async setBody(img, body) {
    const note = await this.ensureNote(img);
    const lt = this.app.metadataCache.fileToLinktext(img, note.path, false);
    await this.app.vault.process(note, (text) => {
      const m = FM_RE.exec(text);
      let fm = m ? m[0] : '';
      if (fm && !fm.endsWith('\n')) fm += '\n';
      return `${fm}![[${lt}]]\n\n${body.replace(/^\n+/, '')}`.replace(/\s*$/, '\n');
    });
  }

  async openNote(img, paneType) {
    const note = await this.ensureNote(img);
    await this.app.workspace.getLeaf(paneType === true ? 'tab' : paneType || 'tab').openFile(note);
  }

  async deleteItem(it) {
    new ConfirmModal(this.app, `Move "${it.file.name}"${it.note ? ' and its note' : ''} to the trash?`, async () => {
      const trash = (f) => (this.app.fileManager.trashFile ? this.app.fileManager.trashFile(f) : this.app.vault.trash(f, true));
      if (it.note) await trash(it.note);
      await trash(it.file);
    }).open();
  }

  // ---- adding ----
  async addFiles(folder, files) {
    const added = [];
    for (const f of files) {
      let ext = (f.name.includes('.') ? f.name.split('.').pop() : '').toLowerCase();
      if (!IMAGE_EXT.has(ext)) ext = EXT_FOR_MIME[f.type] || '';
      if (!IMAGE_EXT.has(ext)) continue;
      let base = f.name.includes('.') ? f.name.slice(0, f.name.lastIndexOf('.')) : f.name;
      if (!base || /^image$/i.test(base) || /^Pasted image$/i.test(base)) base = `Pasted image ${moment().format('YYYYMMDDHHmmss')}`;
      const path = this.freePath(folder, sanitize(base), ext);
      added.push(await this.app.vault.createBinary(path, await f.arrayBuffer()));
    }
    return added;
  }

  async addFromUrl(folder, url) {
    const header = (res, k) => {
      const h = res.headers || {};
      const key = Object.keys(h).find((x) => x.toLowerCase() === k);
      return key ? String(h[key]).split(';')[0].trim().toLowerCase() : '';
    };
    let imageUrl = url;
    let res = await requestUrl({ url, method: 'GET' });
    let type = header(res, 'content-type');
    if (type === 'text/html' || type === 'application/xhtml+xml' || (!type && /<html/i.test(res.text?.slice?.(0, 500) || ''))) {
      const html = res.text;
      const meta = (prop) => {
        const a = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']+)["']`, 'i').exec(html);
        const b = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${prop}["']`, 'i').exec(html);
        return (a || b || [])[1];
      };
      const og = meta('og:image:secure_url') || meta('og:image') || meta('twitter:image') || meta('twitter:image:src');
      if (!og) throw new Error('no preview image found on that page');
      imageUrl = new URL(og.replace(/&amp;/g, '&'), url).href;
      res = await requestUrl({ url: imageUrl, method: 'GET' });
      type = header(res, 'content-type');
    }
    const u = new URL(imageUrl);
    let ext = EXT_FOR_MIME[type] || (u.pathname.split('.').pop() || '').toLowerCase();
    if (!IMAGE_EXT.has(ext)) throw new Error(`not an image (${type || 'unknown type'})`);
    let base = decodeURIComponent(u.pathname.split('/').pop() || '').replace(/\.[^.]+$/, '');
    if (!base || base.length < 3 || /^[0-9a-f-]{20,}$/i.test(base)) base = `${new URL(url).hostname.replace(/^www\./, '')} ${moment().format('YYYYMMDDHHmmss')}`;
    const file = await this.app.vault.createBinary(this.freePath(folder, sanitize(base), ext), res.arrayBuffer);
    await this.setMeta(file, { source: url });
    return file;
  }
}

class InspoSettingTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this;
    const s = this.plugin.settings;
    containerEl.empty();
    new Setting(containerEl).setName('Style').setDesc('Sketch: hand-drawn Excalidraw look. Clean: plain rounded tiles.')
      .addDropdown((d) => d.addOptions({ sketch: 'Sketch (hand-drawn)', clean: 'Clean' }).setValue(s.style).onChange(async (v) => { s.style = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Tile width').setDesc('Default column width in pixels for full boards (embedded boards use "size:").')
      .addSlider((sl) => sl.setLimits(120, 520, 10).setValue(s.tileWidth).setDynamicTooltip().onChange(async (v) => { s.tileWidth = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Gap').setDesc('Space between tiles in pixels.')
      .addSlider((sl) => sl.setLimits(0, 32, 1).setValue(s.gap).setDynamicTooltip().onChange(async (v) => { s.gap = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Default sort')
      .addDropdown((d) => d.addOptions({ newest: 'Newest first', oldest: 'Oldest first', name: 'Name', shuffle: 'Shuffle' }).setValue(s.sort).onChange(async (v) => { s.sort = v; await this.plugin.saveSettings(); }));
    new Setting(containerEl).setName('Hover captions').setDesc('Show the description and source domain when hovering a tile.')
      .addToggle((t) => t.setValue(s.captions).onChange(async (v) => { s.captions = v; await this.plugin.saveSettings(); }));
  }
}

module.exports = IdeaGalleryPlugin;
