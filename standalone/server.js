#!/usr/bin/env node
// Idea Gallery – standalone local server (zero dependencies, Node 18+).
//
//   node standalone/server.js ~/Pictures/moodboards [--port 4567] [--no-open]
//
// Every sub-folder that contains images becomes its own board.

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { exec } = require('child_process');
const notes = require('./notes');

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif', '.bmp', '.svg']);
const MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
};
const EXT_FOR_MIME = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp',
  'image/avif': '.avif', 'image/bmp': '.bmp', 'image/svg+xml': '.svg',
};
const SKIP_DIRS = new Set(['.git', '.obsidian', '.trash', 'node_modules']);

// ---------- args ----------
const args = process.argv.slice(2);
let root = process.cwd();
let port = 4567;
let openBrowser = true;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port') port = Number(args[++i]);
  else if (args[i] === '--no-open') openBrowser = false;
  else if (args[i] === '-h' || args[i] === '--help') {
    console.log('Usage: idea-gallery [folder] [--port 4567] [--no-open]');
    process.exit(0);
  } else root = args[i];
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('--port must be a number between 1 and 65535');
  process.exit(1);
}
root = path.resolve(root.replace(/^~(?=$|\/)/, require('os').homedir()));
if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
  console.error(`Not a folder: ${root}`);
  process.exit(1);
}
const PUBLIC = path.join(__dirname, 'public');

// ---------- helpers ----------
function safeJoin(base, rel) {
  const p = path.resolve(base, rel || '.');
  if (p !== base && !p.startsWith(base + path.sep)) throw Object.assign(new Error('Bad path'), { status: 400 });
  return p;
}
const isImage = (name) => IMAGE_EXT.has(path.extname(name).toLowerCase()) && !name.startsWith('.');
const toPosix = (p) => p.split(path.sep).join('/');

async function listBoards() {
  const boards = [];
  async function walk(dir, depth) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    const count = entries.filter((e) => e.isFile() && isImage(e.name)).length;
    const rel = toPosix(path.relative(root, dir));
    if (count) boards.push({ path: rel, name: rel === '' ? path.basename(root) : rel, count });
    if (depth > 6) return;
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) await walk(path.join(dir, e.name), depth + 1);
    }
  }
  await walk(root, 0);
  // The root folder is only a board when it holds images itself, or when there is nothing else yet.
  if (!boards.length) boards.push({ path: '', name: path.basename(root), count: 0 });
  return boards.sort((a, b) => a.path.localeCompare(b.path));
}

function stripEmbed(body, image) {
  // Hide the leading "![[image]]" line we add to every note.
  const re = new RegExp(`^\\s*!\\[\\[[^\\]]*${escapeRe(image)}(\\|[^\\]]*)?\\]\\]\\s*\\n?`);
  return body.replace(re, '').replace(/^\n+/, '');
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function readBoard(boardRel) {
  const dir = safeJoin(root, boardRel);
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const images = entries.filter((e) => e.isFile() && isImage(e.name)).map((e) => e.name);
  const mdFiles = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md')).map((e) => e.name);
  const noteFor = {};
  for (const md of mdFiles) {
    try {
      const { fm, body } = notes.parse(await fsp.readFile(path.join(dir, md), 'utf8'));
      const target = notes.linkTarget(fm.image);
      if (target && !noteFor[target]) noteFor[target] = { file: md, fm, body };
    } catch { /* unreadable note – ignore */ }
  }
  const items = [];
  for (const name of images) {
    const st = await fsp.stat(path.join(dir, name));
    const n = noteFor[name];
    const tags = n ? [].concat(n.fm.tags || []).filter(Boolean).map(String) : [];
    items.push({
      name,
      url: `/img/${encodeURI(toPosix(path.join(boardRel || '', name)))}?v=${Math.round(st.mtimeMs)}`,
      mtime: st.mtimeMs,
      ctime: st.birthtimeMs || st.ctimeMs,
      note: n ? n.file : null,
      source: n ? String(n.fm.source || '') : '',
      description: n ? String(n.fm.description || '') : '',
      tags,
      body: n ? stripEmbed(n.body, name) : '',
    });
  }
  return items;
}

// Per-board layout (sort mode + manual drag order), shared with the Obsidian plugin.
const LAYOUT_FILE = '.idea-gallery.json';
const LEGACY_LAYOUT_FILE = '.inspo.json'; // name before the rename, still read
async function readLayout(boardRel) {
  for (const name of [LAYOUT_FILE, LEGACY_LAYOUT_FILE]) {
    try { return JSON.parse(await fsp.readFile(path.join(safeJoin(root, boardRel), name), 'utf8')); } catch { /* try the next */ }
  }
  return {};
}
async function writeLayout(boardRel, patch) {
  const cur = await readLayout(boardRel);
  const next = { ...cur };
  if (typeof patch.sort === 'string') next.sort = patch.sort;
  if (Array.isArray(patch.order)) next.order = patch.order.map(String).slice(0, 10000);
  await fsp.writeFile(path.join(safeJoin(root, boardRel), LAYOUT_FILE), JSON.stringify(next, null, 2) + '\n');
  return next;
}

async function findNote(dir, image) {
  const entries = await fsp.readdir(dir);
  for (const md of entries.filter((f) => f.toLowerCase().endsWith('.md'))) {
    try {
      const { fm } = notes.parse(await fsp.readFile(path.join(dir, md), 'utf8'));
      if (notes.linkTarget(fm.image) === image) return md;
    } catch { /* ignore */ }
  }
  return null;
}

function freeName(dir, base, ext) {
  let candidate = `${base}${ext}`;
  for (let i = 2; fs.existsSync(path.join(dir, candidate)); i++) candidate = `${base} ${i}${ext}`;
  return candidate;
}

function noteNameFor(dir, image) {
  const ext = path.extname(image);
  const base = path.basename(image, ext);
  if (!fs.existsSync(path.join(dir, `${base}.md`))) return `${base}.md`;
  return freeName(dir, `${base} (${ext.slice(1)})`, '.md');
}

async function saveMeta(boardRel, image, { source, description, tags, body }) {
  const dir = safeJoin(root, boardRel);
  if (typeof image !== 'string' || image !== path.basename(image)) throw Object.assign(new Error('Bad image name'), { status: 400 });
  if (!isImage(image) || !fs.existsSync(path.join(dir, image))) throw Object.assign(new Error('Image not found'), { status: 404 });
  let file = await findNote(dir, image);
  let text;
  if (file) text = await fsp.readFile(path.join(dir, file), 'utf8');
  else {
    file = noteNameFor(dir, image);
    text = `---\nimage: ${JSON.stringify(`[[${image}]]`)}\n---\n![[${image}]]\n`;
  }
  const changes = {};
  if (source !== undefined) changes.source = source.trim();
  if (description !== undefined) changes.description = description.trim();
  if (tags !== undefined) changes.tags = tags.map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean);
  let newBody;
  if (body !== undefined) newBody = `![[${image}]]\n\n${body.replace(/^\n+/, '')}`;
  const out = notes.update(text, changes, newBody);
  await fsp.writeFile(path.join(dir, file), out.endsWith('\n') ? out : out + '\n');
  return file;
}

function sanitizeName(name) {
  return name.replace(/[\\/:*?"<>|#^[\]]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 120) || 'image';
}

async function saveUpload(boardRel, name, buf) {
  const dir = safeJoin(root, boardRel);
  let ext = path.extname(name).toLowerCase();
  if (!IMAGE_EXT.has(ext)) throw Object.assign(new Error('Not an image file'), { status: 400 });
  const base = sanitizeName(path.basename(name, path.extname(name)));
  const file = freeName(dir, base, ext);
  await fsp.writeFile(path.join(dir, file), buf);
  return file;
}

// Download an image URL, or a web page's og:image / twitter:image.
async function fetchImage(url) {
  const headers = { 'user-agent': 'Mozilla/5.0 (idea-gallery)', accept: 'image/*,text/html;q=0.9,*/*;q=0.5' };
  let res = await fetch(url, { headers, redirect: 'follow' });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  let type = (res.headers.get('content-type') || '').split(';')[0].trim();
  let imageUrl = res.url || url;
  if (type === 'text/html' || type === 'application/xhtml+xml') {
    const html = await res.text();
    const meta = (prop) => {
      const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']+)["']`, 'i');
      const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${prop}["']`, 'i');
      return (re1.exec(html) || re2.exec(html) || [])[1];
    };
    const og = meta('og:image:secure_url') || meta('og:image') || meta('twitter:image') || meta('twitter:image:src');
    if (!og) throw new Error('No image found on that page');
    imageUrl = new URL(og.replace(/&amp;/g, '&'), res.url || url).href;
    res = await fetch(imageUrl, { headers, redirect: 'follow' });
    if (!res.ok) throw new Error(`Image download failed (${res.status})`);
    type = (res.headers.get('content-type') || '').split(';')[0].trim();
  }
  let ext = EXT_FOR_MIME[type] || path.extname(new URL(imageUrl).pathname).toLowerCase();
  if (!IMAGE_EXT.has(ext)) throw new Error(`Not an image (${type || 'unknown type'})`);
  const u = new URL(imageUrl);
  let base = path.basename(u.pathname, path.extname(u.pathname));
  if (!base || base.length < 3 || /^[0-9a-f-]{20,}$/i.test(base)) base = `${new URL(url).hostname.replace(/^www\./, '')}-${Date.now()}`;
  return { buf: Buffer.from(await res.arrayBuffer()), name: `${decodeURIComponent(base)}${ext}` };
}

function readBody(req, limit = 80 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Too large'), { status: 413 })); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

// Only answer requests addressed to this machine (blocks DNS rebinding) and refuse
// writes from other web pages (a page on any site could otherwise POST here).
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
function isTrusted(req) {
  const host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!LOCAL_HOSTS.has(host)) return false;
  const origin = req.headers.origin;
  if (req.method !== 'GET' && origin) {
    try { return LOCAL_HOSTS.has(new URL(origin).hostname.toLowerCase()) && new URL(origin).port === String(port); } catch { return false; }
  }
  return true;
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    if (!isTrusted(req)) return send(res, 403, { error: 'Forbidden' });
    const u = new URL(req.url, 'http://localhost');
    const board = u.searchParams.get('board') || '';
    const p = decodeURIComponent(u.pathname);

    if (req.method === 'GET' && p === '/api/boards') return send(res, 200, { root: path.basename(root), boards: await listBoards() });
    if (req.method === 'GET' && p === '/api/items') return send(res, 200, { items: await readBoard(board), layout: await readLayout(board) });
    if (req.method === 'POST' && p === '/api/layout') {
      const data = JSON.parse((await readBody(req, 2e6)).toString('utf8'));
      return send(res, 200, { ok: true, layout: await writeLayout(board, data) });
    }

    if (req.method === 'POST' && p === '/api/meta') {
      const data = JSON.parse((await readBody(req, 1e6)).toString('utf8'));
      const note = await saveMeta(board, data.image, data);
      return send(res, 200, { ok: true, note });
    }
    if (req.method === 'POST' && p === '/api/upload') {
      const name = u.searchParams.get('name') || 'pasted.png';
      const file = await saveUpload(board, name, await readBody(req));
      return send(res, 200, { ok: true, name: file });
    }
    if (req.method === 'POST' && p === '/api/fetch') {
      const { url, source } = JSON.parse((await readBody(req, 1e5)).toString('utf8'));
      if (!/^https?:\/\//i.test(url || '')) throw Object.assign(new Error('Not a web link'), { status: 400 });
      const img = await fetchImage(url);
      const file = await saveUpload(board, img.name, img.buf);
      await saveMeta(board, file, { source: source || url });
      return send(res, 200, { ok: true, name: file });
    }
    if (req.method === 'GET' && p.startsWith('/img/')) {
      const file = safeJoin(root, p.slice(5));
      if (!isImage(file)) return send(res, 404, { error: 'Not found' });
      const st = await fsp.stat(file);
      res.writeHead(200, {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'content-length': st.size,
        'cache-control': 'private, max-age=31536000, immutable',
        // An SVG opened directly must not run scripts on this origin.
        'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
        'x-content-type-options': 'nosniff',
      });
      return fs.createReadStream(file).pipe(res);
    }
    if (req.method === 'GET') {
      const file = safeJoin(PUBLIC, p === '/' ? 'index.html' : p.slice(1));
      if (!fs.existsSync(file)) return send(res, 404, 'Not found', 'text/plain');
      return send(res, 200, await fsp.readFile(file), MIME[path.extname(file)] || 'application/octet-stream');
    }
    send(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    send(res, err.status || 500, { error: err.message || String(err) });
  }
});

server.on('error', (err) => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use. Try --port ${port + 1}.` : err.message);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  const url = `http://localhost:${port}`;
  console.log(`Idea Gallery serving ${root}\n→ ${url}`);
  if (openBrowser) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
    exec(`${cmd} ${url}`, () => {});
  }
});
