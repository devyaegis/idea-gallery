/* global layoutMasonry, imageAspect */
const $ = (id) => document.getElementById(id);
const grid = $('grid');
const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

const state = {
  board: store.get('inspo.board', ''),
  sort: store.get('inspo.sort', 'newest'),
  size: Number(store.get('inspo.size', 240)),
  query: '',
  tag: '',
  items: [],
  visible: [],
  current: -1,
  tiles: new Map(),
  seed: Math.random(),
  sketchy: store.get('inspo.style', 'sketch') === 'sketch',
  order: [],
};
document.body.classList.toggle('sketch', state.sketchy);

// ---------- api ----------
async function api(path, opts = {}) {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`${path}${sep}board=${encodeURIComponent(state.board)}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

// Toasts are for confirmations and background progress only; input errors are shown next to the field.
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.textContent = ''), ms);
}
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

// A source is optional, but when present it has to be a full http(s) link.
function validUrl(s) {
  try { const u = new URL((s || '').trim()); return /^https?:$/.test(u.protocol) && (u.hostname.includes('.') || u.hostname === 'localhost'); } catch { return false; }
}

// ---------- boards ----------
async function loadBoards() {
  const { root, boards } = await api('/api/boards');
  const sel = $('board');
  sel.replaceChildren(...boards.map((b) => {
    const o = document.createElement('option');
    o.value = b.path;
    o.textContent = `${b.path === '' ? root : b.name}  (${b.count})`;
    return o;
  }));
  const cur = boards.find((b) => b.path === state.board);
  if (!cur || !cur.count) state.board = boards.find((b) => b.count)?.path ?? (cur ? cur.path : '');
  sel.value = state.board;
  document.title = `${state.board || root} · Idea Gallery`;
  $('grid').setAttribute('aria-label', `${state.board || root} board`);
}

async function loadItems() {
  const { items, layout = {} } = await api('/api/items');
  state.items = items;
  state.order = layout.order || [];
  if (layout.sort) { state.sort = layout.sort; $('sort').value = state.sort; }
  renderTags();
  render();
}

// ---------- grid ----------
function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

function sorted(items) {
  const a = items.slice();
  if (state.sort === 'manual') {
    const pos = new Map(state.order.map((n, i) => [n, i]));
    // images not placed yet (new ones) go first, newest on top
    a.sort((x, y) => {
      const px = pos.has(x.name) ? pos.get(x.name) : -1, py = pos.has(y.name) ? pos.get(y.name) : -1;
      if (px === -1 && py === -1) return y.ctime - x.ctime;
      return px - py;
    });
  } else if (state.sort === 'name') a.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
  else if (state.sort === 'oldest') a.sort((x, y) => x.ctime - y.ctime);
  else if (state.sort === 'shuffle') a.sort((x, y) => hash(x.name + state.seed) - hash(y.name + state.seed));
  else a.sort((x, y) => y.ctime - x.ctime);
  return a;
}

function matches(it, q) {
  if (state.tag && !it.tags.some((t) => t.toLowerCase() === state.tag)) return false;
  if (!q) return true;
  const hay = [it.name, it.description, it.source, it.body, ...it.tags.map((t) => '#' + t)].join(' ').toLowerCase();
  return q.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

const plainLinks = (t) => (t || '').replace(/\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g, (m, a, b) => b || a.split('/').pop());
function host(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } }

function tileFor(it) {
  let t = state.tiles.get(it.name);
  if (!t) {
    t = document.createElement('figure');
    t.className = 'tile';
    t.tabIndex = 0;
    t.setAttribute('role', 'button');
    t.innerHTML = '<div class="ph"><img loading="lazy" decoding="async" alt=""><figcaption><span class="d"></span><span class="h"></span></figcaption></div><div class="note"><span class="d"></span><span class="h"></span></div>';
    t.querySelector('.ph').appendChild(sketch.sketchFrame(it.name));
    t.style.setProperty('--tilt', `${sketch.tilt(it.name)}deg`);
    t.addEventListener('click', () => openViewer(state.visible.findIndex((v) => v.name === t.dataset.name)));
    t.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); } });
    t.addEventListener('dragstart', (e) => {
      state.internalDrag = t.dataset.name;
      e.dataTransfer.effectAllowed = 'copyMove';
      e.dataTransfer.setData('text/plain', `![[${t.dataset.name}]]`);
      requestAnimationFrame(() => t.classList.add('dragging'));
    });
    t.addEventListener('dragend', () => { state.internalDrag = false; t.classList.remove('dragging'); clearDropMarks(); });
    t.addEventListener('dragover', (e) => {
      if (!state.internalDrag || state.internalDrag === t.dataset.name) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const r = t.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      clearDropMarks();
      t.classList.add(after ? 'drop-after' : 'drop-before');
    });
    t.addEventListener('dragleave', () => t.classList.remove('drop-before', 'drop-after'));
    t.addEventListener('drop', (e) => {
      if (!state.internalDrag) return;
      e.preventDefault();
      e.stopPropagation();
      const after = t.classList.contains('drop-after');
      moveItem(state.internalDrag, t.dataset.name, after);
    });
    state.tiles.set(it.name, t);
  }
  t.dataset.name = it.name;
  const img = t.querySelector('img');
  if (img.getAttribute('src') !== it.url) img.src = it.url;
  img.alt = it.description || it.name;
  t.querySelectorAll('.d').forEach((e) => (e.textContent = plainLinks(it.description)));
  t.querySelectorAll('.h').forEach((e) => (e.textContent = it.source ? `↗ ${host(it.source)}` : ''));
  t.classList.toggle('has-cap', !!(it.description || it.source));
  t.title = it.description || it.name;
  const label = plainLinks(it.description) || it.name;
  t.setAttribute('aria-label', `${label}${it.tags.length ? `. Tags: ${it.tags.join(', ')}` : ''}. Open details`);
  return t;
}

function clearDropMarks() {
  document.querySelectorAll('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
}

// Drag-to-rearrange: switches the board to "My order" and remembers it in .idea-gallery.json
async function moveItem(name, targetName, after) {
  clearDropMarks();
  if (name === targetName) return;
  const names = sorted(state.items).map((i) => i.name).filter((n) => n !== name);
  let idx = names.indexOf(targetName);
  if (idx < 0) return;
  names.splice(after ? idx + 1 : idx, 0, name);
  state.order = names;
  state.sort = 'manual';
  $('sort').value = 'manual';
  await render();
  api('/api/layout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sort: 'manual', order: names }) })
    .catch((e) => toast(`Couldn't save order: ${e.message}`));
}

// Extra tile height (as a fraction of column width) for the handwritten caption in sketch mode.
function captionExtra(it, w) {
  if (!state.sketchy || !(it.description || it.source)) return 0;
  const perLine = Math.max(8, Math.floor((w - 16) / 8.5));
  const lines = Math.min(3, Math.ceil(it.description.length / perLine));
  return (lines * 23 + (it.source ? 19 : 0) + 14) / w;
}

// Column width actually used: on phones the board always keeps two columns.
function colWidth() {
  const w = grid.clientWidth || window.innerWidth;
  return w < 600 ? Math.min(state.size, (w - GAP) / 2) : state.size;
}
const GAP = 12;

function renderTags() {
  const counts = new Map();
  for (const it of state.items) for (const t of it.tags) { const k = t.toLowerCase(); counts.set(k, (counts.get(k) || 0) + 1); }
  if (state.tag && !counts.has(state.tag)) state.tag = '';
  const nav = $('tags');
  nav.hidden = !counts.size;
  if (!counts.size) return nav.replaceChildren();
  const chip = (tag, label, n) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.type = 'button';
    b.setAttribute('aria-pressed', String(state.tag === tag));
    b.innerHTML = '<span></span>';
    b.firstChild.textContent = label;
    if (n != null) { const c = document.createElement('span'); c.className = 'n'; c.textContent = n; b.append(c); }
    b.onclick = () => setTag(state.tag === tag ? '' : tag);
    return b;
  };
  const sortedTags = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  nav.replaceChildren(chip('', 'All', null), ...sortedTags.map(([t, n]) => chip(t, '#' + t, n)));
}

function setTag(tag) {
  state.tag = (tag || '').toLowerCase();
  renderTags();
  render();
}

async function render() {
  state.visible = sorted(state.items).filter((it) => matches(it, state.query));
  const aspects = await Promise.all(state.visible.map((it) => imageAspect(it.url)));
  const w = colWidth();
  const items = state.visible.map((it, i) => {
    const el = tileFor(it);
    el.querySelector('img').style.aspectRatio = `1 / ${aspects[i]}`;
    el.dataset.img = aspects[i];
    el.dataset.aspect = aspects[i] + captionExtra(it, w);
    return { el, aspect: Number(el.dataset.aspect), key: it.name };
  });
  grid._order = null;
  layoutMasonry(grid, items, { colWidth: w, gap: GAP });
  $('empty').hidden = state.items.length > 0;
  const none = state.items.length > 0 && !state.visible.length;
  $('nomatch').hidden = !none;
  if (none) {
    const what = [state.query && `“${state.query}”`, state.tag && `#${state.tag}`].filter(Boolean).join(' in ');
    $('nomatchTitle').textContent = `Nothing matches ${what}`;
    $('clearSearch').textContent = state.query && state.tag ? 'Clear search and tag' : state.tag ? 'Show all tags' : 'Clear search';
  }
}

let lastW = 0;
new ResizeObserver(() => {
  if (!state.visible.length) return;
  const w = colWidth();
  if (state.visible.some((it) => !state.tiles.has(it.name))) return; // render() is still building tiles
  const items = state.visible.map((it) => {
    const el = state.tiles.get(it.name);
    if (w !== lastW && el.dataset.img) el.dataset.aspect = Number(el.dataset.img) + captionExtra(it, w);
    return { el, key: it.name, aspect: Number(el.dataset.aspect) || 1 };
  });
  if (w !== lastW) grid._order = null;
  lastW = w;
  layoutMasonry(grid, items, { colWidth: w, gap: GAP });
}).observe(grid);
$('clearSearch').onclick = () => {
  state.query = $('search').value = '';
  state.tag = '';
  renderTags();
  render();
  $('search').focus();
};

// ---------- viewer ----------
const viewer = $('viewer');
const fields = { source: $('vSource'), description: $('vDesc'), tags: $('vTags'), body: $('vBody') };
let saveTimer = null;
let dirty = {};

function openViewer(i, focus) {
  if (i < 0 || i >= state.visible.length) return;
  flush();
  state.current = i;
  const it = state.visible[i];
  $('vImg').src = it.url;
  $('vImg').parentElement.querySelector('.sketch-frame')?.remove();
  $('vImg').parentElement.appendChild(sketch.sketchFrame(it.name + ':big'));
  $('vImg').alt = it.description || it.name;
  $('vName').textContent = it.name;
  $('vStatus').textContent = '';
  fields.source.value = it.source;
  fields.description.value = it.description;
  fields.tags.value = it.tags.join(', ');
  fields.body.value = it.body;
  setSourceError('');
  renderTagChips(it.tags);
  $('vPrev').disabled = i === 0;
  $('vNext').disabled = i === state.visible.length - 1;
  $('vNote').textContent = it.note ? `Saved in ${it.note}` : 'No note yet. One is created when you type.';
  syncOpenLink();
  if (!viewer.open) viewer.showModal();
  const target = focus ? fields[focus] : null;
  if (target) setTimeout(() => target.focus(), 30);
  else $('vClose').focus();
}

function syncOpenLink() {
  const v = fields.source.value.trim();
  const ok = validUrl(v);
  $('vOpen').href = ok ? v : '#';
  $('vOpen').classList.toggle('disabled', !ok);
  $('vOpen').setAttribute('aria-disabled', String(!ok));
  $('vOpen').tabIndex = ok ? 0 : -1;
}

function setSourceError(msg) {
  $('vSourceErr').textContent = msg;
  if (msg) fields.source.setAttribute('aria-invalid', 'true');
  else fields.source.removeAttribute('aria-invalid');
}
const sourceOk = () => !fields.source.value.trim() || validUrl(fields.source.value);

function renderTagChips(tags) {
  $('vTagChips').replaceChildren(...tags.map((t) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = '#' + t;
    b.setAttribute('aria-label', `Show all images tagged ${t}`);
    b.onclick = () => { viewer.close(); setTag(t); };
    return b;
  }));
}

function setStatus(text, err) {
  $('vStatus').textContent = text;
  $('vStatus').classList.toggle('err', !!err);
}

for (const [key, el] of Object.entries(fields)) {
  el.addEventListener('input', () => {
    dirty[key] = true;
    setStatus('Saving…');
    if (key === 'source') {
      syncOpenLink();
      // Only clear the message while typing; a new one appears on blur or save.
      if (sourceOk()) setSourceError('');
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 600);
  });
}
fields.source.addEventListener('blur', () => {
  if (!sourceOk()) setSourceError('Use a full web link starting with https://. This source isn’t saved yet.');
});

async function flush() {
  clearTimeout(saveTimer);
  const it = state.visible[state.current];
  if (!it || !Object.keys(dirty).length) return;
  const payload = { image: it.name };
  let held = false;
  if (dirty.source && !sourceOk()) {
    // Keep the last valid source on disk; the field keeps what was typed so it can be fixed.
    delete dirty.source;
    held = true;
    setSourceError('Use a full web link starting with https://. This source isn’t saved yet.');
  }
  if (!Object.keys(dirty).length) { if (held) setStatus('Source not saved', true); return; }
  if (dirty.source) payload.source = it.source = fields.source.value.trim();
  if (dirty.description) payload.description = it.description = fields.description.value.trim();
  if (dirty.tags) payload.tags = it.tags = fields.tags.value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
  if (dirty.body) payload.body = it.body = fields.body.value;
  dirty = {};
  try {
    const { note } = await api('/api/meta', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    it.note = note;
    if (state.visible[state.current] === it) {
      setStatus(held ? 'Saved, except the source' : 'Saved', held);
      $('vNote').textContent = `Saved in ${note}`;
      renderTagChips(it.tags);
    }
    tileFor(it);
    if (payload.tags) renderTags();
  } catch (e) {
    setStatus(`Couldn’t save: ${e.message}`, true);
  }
}

$('vClose').onclick = () => viewer.close();
$('vPrev').onclick = () => openViewer(state.current - 1);
$('vNext').onclick = () => openViewer(state.current + 1);
viewer.addEventListener('close', () => {
  const last = state.visible[state.current];
  flush();
  state.current = -1;
  const t = last && state.tiles.get(last.name);
  if (t && t.isConnected) t.focus({ preventScroll: true });
});
viewer.addEventListener('click', (e) => { if (e.target === viewer) viewer.close(); });
viewer.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA)$/.test(e.target.tagName);
  if (typing && (e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); viewer.close(); }
  if (typing) return;
  if (e.key === 'ArrowLeft') openViewer(state.current - 1);
  if (e.key === 'ArrowRight') openViewer(state.current + 1);
});

// ---------- adding images ----------
const isUrl = (s) => /^https?:\/\/\S+$/i.test((s || '').trim());

async function addFiles(files, source) {
  const added = [];
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    let name = f.name && f.name !== 'image.png' ? f.name : `pasted-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg')}`;
    const { name: saved } = await api(`/api/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body: f });
    added.push(saved);
  }
  if (!added.length) return toast('No images found in that');
  if (source && added.length === 1) await api('/api/meta', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ image: added[0], source }) });
  await afterAdd(added, source ? 'description' : 'source');
}

// Returns an error message (shown inline by the link popover) or '' on success.
async function addUrl(url, quiet) {
  if (!quiet) toast('Fetching image…', 20000);
  try {
    const { name } = await api('/api/fetch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: url.trim() }) });
    await afterAdd([name], 'description');
    return '';
  } catch (e) {
    const msg = `Couldn’t get an image from that link (${e.message}). Try the image’s own address.`;
    if (!quiet) toast(msg, 6000);
    return msg;
  }
}

async function afterAdd(names, focus) {
  toast(names.length === 1 ? `Added ${names[0]}` : `Added ${names.length} images`);
  await loadBoards();
  await loadItems();
  state.query = $('search').value = '';
  await render();
  openViewer(state.visible.findIndex((v) => v.name === names[0]), focus);
}

$('files').addEventListener('change', (e) => { addFiles([...e.target.files]).catch((err) => toast(err.message)); e.target.value = ''; });
// ---------- link popover (replaces window.prompt) ----------
const linkPop = $('linkPop'), linkUrl = $('linkUrl'), linkErr = $('linkErr');
function setLinkError(msg) {
  linkErr.textContent = msg;
  if (msg) linkUrl.setAttribute('aria-invalid', 'true'); else linkUrl.removeAttribute('aria-invalid');
}
function openLinkPop() {
  closeMenu();
  linkPop.hidden = false;
  $('addLink').setAttribute('aria-expanded', 'true');
  setLinkError('');
  linkUrl.value = '';
  navigator.clipboard?.readText?.().then((t) => { if (validUrl(t) && !linkUrl.value) { linkUrl.value = t.trim(); linkUrl.select(); } }).catch(() => {});
  linkUrl.focus();
}
function closeLinkPop(restore = true) {
  if (linkPop.hidden) return;
  linkPop.hidden = true;
  linkPop.removeAttribute('aria-busy');
  $('addLink').setAttribute('aria-expanded', 'false');
  if (restore) ($('addLink').offsetParent ? $('addLink') : $('moreBtn')).focus();
}
$('addLink').onclick = () => (linkPop.hidden ? openLinkPop() : closeLinkPop());
$('linkCancel').onclick = () => closeLinkPop();
linkUrl.addEventListener('input', () => { if (linkErr.textContent) setLinkError(''); });
linkPop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeLinkPop(); } });
linkPop.addEventListener('submit', async (e) => {
  e.preventDefault();
  const v = linkUrl.value.trim();
  if (!v) return setLinkError('Paste a link first.');
  if (!validUrl(v)) return setLinkError('That doesn’t look like a web link. Use a full address starting with https://');
  linkPop.setAttribute('aria-busy', 'true');
  $('linkAdd').textContent = 'Fetching…';
  const err = await addUrl(v, true);
  $('linkAdd').textContent = 'Add image';
  linkPop.removeAttribute('aria-busy');
  if (err) { setLinkError(err); linkUrl.focus(); } else closeLinkPop(false);
});
document.addEventListener('pointerdown', (e) => {
  if (!linkPop.hidden && !linkPop.contains(e.target) && !e.target.closest('#addLink')) closeLinkPop(false);
  if ($('bar').classList.contains('menu-open') && !$('bar').contains(e.target)) closeMenu();
});

// ---------- compact toolbar menu (phones) ----------
function closeMenu() {
  $('bar').classList.remove('menu-open');
  $('moreBtn').setAttribute('aria-expanded', 'false');
}
$('moreBtn').onclick = () => {
  const open = !$('bar').classList.contains('menu-open');
  $('bar').classList.toggle('menu-open', open);
  $('moreBtn').setAttribute('aria-expanded', String(open));
  if (open) $('sort').focus();
};
$('tools').addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('bar').classList.contains('menu-open')) { closeMenu(); $('moreBtn').focus(); } });
$('emptyAdd').onclick = () => $('files').click();
$('emptyLink').onclick = () => openLinkPop();

window.addEventListener('paste', (e) => {
  if (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName) || viewer.open) return;
  const files = [...(e.clipboardData?.files || [])];
  const text = e.clipboardData?.getData('text/plain');
  if (files.length) { e.preventDefault(); addFiles(files).catch((err) => toast(err.message)); }
  else if (isUrl(text)) { e.preventDefault(); addUrl(text); }
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (state.internalDrag) return; e.preventDefault(); dragDepth++; $('drop').hidden = false; });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
window.addEventListener('dragover', (e) => { if (!state.internalDrag) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  if (state.internalDrag) return;
  e.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  const files = [...(e.dataTransfer?.files || [])];
  const uri = (e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain') || '').split('\n').find(isUrl);
  if (files.length) addFiles(files, uri).catch((err) => toast(err.message));
  else if (uri) addUrl(uri);
});

// ---------- toolbar ----------
$('board').onchange = async (e) => {
  state.board = e.target.value;
  store.set('inspo.board', state.board);
  state.tiles.clear();
  state.tag = '';
  await loadBoards();
  await loadItems();
};
$('style').onclick = () => {
  state.sketchy = !state.sketchy;
  store.set('inspo.style', state.sketchy ? 'sketch' : 'clean');
  document.body.classList.toggle('sketch', state.sketchy);
  syncStyleBtn();
  render();
};
function syncStyleBtn() {
  $('style').setAttribute('aria-pressed', String(state.sketchy));
  $('style').querySelector('span').textContent = state.sketchy ? 'Sketch' : 'Clean';
}
syncStyleBtn();
$('sort').value = state.sort;
$('sort').onchange = (e) => {
  state.sort = e.target.value;
  state.seed = Math.random();
  store.set('inspo.sort', state.sort);
  if (state.sort === 'manual' && !state.order.length) state.order = sorted(state.items).map((i) => i.name);
  render();
  api('/api/layout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sort: state.sort, order: state.order }) }).catch(() => {});
};
$('size').value = state.size;
function setSize(v) {
  state.size = Math.max(120, Math.min(520, Math.round(v)));
  $('size').value = state.size;
  store.set('inspo.size', state.size);
  render();
}
$('size').oninput = (e) => setSize(Number(e.target.value));
// Ctrl/Cmd + scroll or trackpad pinch zooms the board, like a canvas
let zoomRaf = 0, zoomTarget = state.size;
window.addEventListener('wheel', (e) => {
  if (!(e.ctrlKey || e.metaKey) || viewer.open) return;
  e.preventDefault();
  zoomTarget = Math.max(120, Math.min(520, (zoomRaf ? zoomTarget : state.size) * Math.exp(-e.deltaY * 0.004)));
  if (!zoomRaf) zoomRaf = requestAnimationFrame(() => { zoomRaf = 0; setSize(zoomTarget); });
}, { passive: false });

function toggleHelp(force) {
  const h = $('help');
  const open = force === undefined ? !h.open : force;
  if (open && !h.open) { closeMenu(); h.showModal(); } else if (!open && h.open) h.close();
}
$('helpBtn').onclick = () => toggleHelp(true);
$('helpClose').onclick = () => toggleHelp(false);
$('help').onclick = (e) => { if (e.target === $('help')) toggleHelp(false); };
let searchTimer;
$('search').oninput = (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.query = e.target.value.trim(); render(); }, 120); };
// Single-key shortcuts, Excalidraw style (ignored while typing)
window.addEventListener('keydown', (e) => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || viewer.open || $('help').open || e.metaKey || e.ctrlKey || e.altKey) {
    if (e.key === 'Escape' && document.activeElement === $('search')) { $('search').blur(); }
    return;
  }
  const keys = {
    '/': () => $('search').focus(),
    '+': () => setSize(state.size * 1.15), '=': () => setSize(state.size * 1.15),
    '-': () => setSize(state.size / 1.15), '0': () => setSize(240),
    s: () => $('style').click(),
    l: () => openLinkPop(),
    i: () => $('files').click(),
    r: () => { $('sort').value = 'shuffle'; $('sort').dispatchEvent(new Event('change')); },
    m: () => { $('sort').value = 'manual'; $('sort').dispatchEvent(new Event('change')); },
    '?': () => toggleHelp(),
    Escape: () => { closeMenu(); closeLinkPop(false); },
  };
  const fn = keys[e.key];
  if (fn) { e.preventDefault(); fn(); return; }
  // arrow keys move focus between tiles
  if (e.key.startsWith('Arrow')) {
    const tiles = [...grid.querySelectorAll('.tile')];
    if (!tiles.length) return;
    const cur = document.activeElement?.closest?.('.tile');
    if (!cur) { tiles[0].focus(); e.preventDefault(); return; }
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
    if (best) { e.preventDefault(); best.focus(); best.scrollIntoView({ block: 'nearest', behavior: reduceMotion.matches ? 'auto' : 'smooth' }); }
  }
});
// Pick up files added in Finder / Obsidian when you come back to the tab.
window.addEventListener('focus', () => { if (!viewer.open) loadItems().catch(() => {}); });

(async () => {
  try { await loadBoards(); await loadItems(); } catch (e) { toast(`Couldn’t load the board: ${e.message}`, 6000); }
})();
