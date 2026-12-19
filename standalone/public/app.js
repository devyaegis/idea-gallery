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

function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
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
}

async function loadItems() {
  const { items, layout = {} } = await api('/api/items');
  state.items = items;
  state.order = layout.order || [];
  if (layout.sort) { state.sort = layout.sort; $('sort').value = state.sort; }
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
    t.innerHTML = '<div class="ph"><img loading="lazy" decoding="async" alt=""><figcaption><span class="d"></span><span class="h"></span></figcaption></div><div class="note"><span class="d"></span><span class="h"></span></div>';
    t.querySelector('.ph').appendChild(sketch.sketchFrame(it.name));
    t.style.setProperty('--tilt', `${sketch.tilt(it.name)}deg`);
    t.addEventListener('click', () => openViewer(state.visible.findIndex((v) => v.name === t.dataset.name)));
    t.addEventListener('keydown', (e) => { if (e.key === 'Enter') t.click(); });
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
function captionExtra(it) {
  if (!state.sketchy || !(it.description || it.source)) return 0;
  const perLine = Math.max(8, Math.floor((state.size - 16) / 8.5));
  const lines = Math.min(3, Math.ceil(it.description.length / perLine));
  return (lines * 23 + (it.source ? 19 : 0) + 14) / state.size;
}

async function render() {
  state.visible = sorted(state.items).filter((it) => matches(it, state.query));
  const aspects = await Promise.all(state.visible.map((it) => imageAspect(it.url)));
  const items = state.visible.map((it, i) => {
    const el = tileFor(it);
    el.querySelector('img').style.aspectRatio = `1 / ${aspects[i]}`;
    el.dataset.aspect = aspects[i] + captionExtra(it);
    return { el, aspect: Number(el.dataset.aspect), key: it.name };
  });
  grid._order = null;
  layoutMasonry(grid, items, { colWidth: state.size, gap: 12 });
  $('empty').hidden = state.items.length > 0;
  if (state.items.length && !state.visible.length) toast('Nothing matches that search');
}

new ResizeObserver(() => {
  if (!state.visible.length) return;
  const items = state.visible.map((it) => ({ el: state.tiles.get(it.name), key: it.name, aspect: Number(state.tiles.get(it.name).dataset.aspect) || 1 }));
  layoutMasonry(grid, items, { colWidth: state.size, gap: 12 });
}).observe(grid);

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
  $('vNote').textContent = it.note ? `note: ${it.note}` : 'no note yet — created when you type';
  syncOpenLink();
  if (!viewer.open) viewer.showModal();
  const target = focus ? fields[focus] : null;
  if (target) setTimeout(() => target.focus(), 30);
  else $('vClose').focus();
}

function syncOpenLink() {
  const v = fields.source.value.trim();
  $('vOpen').href = /^https?:\/\//i.test(v) ? v : '#';
  $('vOpen').classList.toggle('disabled', !/^https?:\/\//i.test(v));
}

for (const [key, el] of Object.entries(fields)) {
  el.addEventListener('input', () => {
    dirty[key] = true;
    $('vStatus').textContent = '…';
    if (key === 'source') syncOpenLink();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 600);
  });
}

async function flush() {
  clearTimeout(saveTimer);
  const it = state.visible[state.current];
  if (!it || !Object.keys(dirty).length) return;
  const payload = { image: it.name };
  if (dirty.source) payload.source = it.source = fields.source.value.trim();
  if (dirty.description) payload.description = it.description = fields.description.value.trim();
  if (dirty.tags) payload.tags = it.tags = fields.tags.value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean);
  if (dirty.body) payload.body = it.body = fields.body.value;
  dirty = {};
  try {
    const { note } = await api('/api/meta', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    it.note = note;
    if (state.visible[state.current] === it) {
      $('vStatus').textContent = 'Saved';
      $('vNote').textContent = `note: ${note}`;
    }
    tileFor(it);
  } catch (e) {
    $('vStatus').textContent = 'Save failed';
    toast(e.message);
  }
}

$('vClose').onclick = () => viewer.close();
$('vPrev').onclick = () => openViewer(state.current - 1);
$('vNext').onclick = () => openViewer(state.current + 1);
viewer.addEventListener('close', () => { flush(); state.current = -1; });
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

async function addUrl(url) {
  toast('Fetching image…', 20000);
  try {
    const { name } = await api('/api/fetch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: url.trim() }) });
    await afterAdd([name], 'description');
  } catch (e) {
    toast(`Couldn't grab an image from that link: ${e.message}`, 5000);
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
$('addLink').onclick = () => {
  const url = prompt('Link to an image or a page (its preview image is used):');
  if (isUrl(url)) addUrl(url);
};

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
  await loadBoards();
  await loadItems();
};
$('style').onclick = () => {
  state.sketchy = !state.sketchy;
  store.set('inspo.style', state.sketchy ? 'sketch' : 'clean');
  document.body.classList.toggle('sketch', state.sketchy);
  $('style').textContent = state.sketchy ? '✎ Sketch' : '▢ Clean';
  render();
};
$('style').textContent = state.sketchy ? '✎ Sketch' : '▢ Clean';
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
  h.hidden = force === undefined ? !h.hidden : !force;
}
$('helpBtn').onclick = () => toggleHelp();
$('help').onclick = (e) => { if (e.target === $('help')) toggleHelp(false); };
let searchTimer;
$('search').oninput = (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { state.query = e.target.value.trim(); render(); }, 120); };
// Single-key shortcuts, Excalidraw style (ignored while typing)
window.addEventListener('keydown', (e) => {
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || viewer.open || e.metaKey || e.ctrlKey || e.altKey) {
    if (e.key === 'Escape' && document.activeElement === $('search')) { $('search').blur(); }
    return;
  }
  const keys = {
    '/': () => $('search').focus(),
    '+': () => setSize(state.size * 1.15), '=': () => setSize(state.size * 1.15),
    '-': () => setSize(state.size / 1.15), '0': () => setSize(240),
    s: () => $('style').click(),
    l: () => $('addLink').click(),
    i: () => $('files').click(),
    r: () => { $('sort').value = 'shuffle'; $('sort').dispatchEvent(new Event('change')); },
    m: () => { $('sort').value = 'manual'; $('sort').dispatchEvent(new Event('change')); },
    '?': () => toggleHelp(),
    Escape: () => toggleHelp(false),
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
    if (best) { e.preventDefault(); best.focus(); best.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  }
});
// Pick up files added in Finder / Obsidian when you come back to the tab.
window.addEventListener('focus', () => { if (!viewer.open) loadItems().catch(() => {}); });

(async () => {
  try { await loadBoards(); await loadItems(); } catch (e) { toast(e.message, 6000); }
})();
