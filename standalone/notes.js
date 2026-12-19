// Sidecar-note helpers shared by the standalone server.
// Format (identical to what the Obsidian plugin reads/writes):
//
//   ---
//   image: "[[photo.jpg]]"
//   source: "https://example.com/where-i-found-it"
//   description: "Short caption shown when the tile is opened"
//   tags:
//     - warm
//     - texture
//   ---
//   ![[photo.jpg]]
//
//   Free-form notes, [[wikilinks]], #tags ...
//
// Only the keys we manage are rewritten; every other frontmatter line is kept verbatim.

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const BLOCK_SCALARS = new Set(['|', '>', '|-', '>-', '|+', '>+']);

function split(text) {
  const m = FM_RE.exec(text);
  if (!m) return { lines: [], body: text, hasFm: false };
  return { lines: m[1].split(/\r?\n/), body: text.slice(m[0].length), hasFm: true };
}

function unquote(raw) {
  const v = raw.trim();
  if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

function isContinuation(line) {
  return /^\s+\S/.test(line) || /^-\s/.test(line) || line.trim() === '';
}

// Returns { key: { value, start, end } } where [start, end) is the line span of the key.
function parseLines(lines) {
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const m = /^([^\s:#][^:]*?):(?:\s+(.*))?$/.exec(lines[i]);
    if (!m) continue;
    const key = m[1].trim();
    const raw = (m[2] || '').trim();
    let j = i + 1;
    while (j < lines.length && isContinuation(lines[j]) && !/^[^\s:#][^:]*?:(\s|$)/.test(lines[j])) j++;
    // don't swallow trailing blank lines
    let end = j;
    while (end > i + 1 && lines[end - 1].trim() === '') end--;
    const cont = lines.slice(i + 1, end);
    let value;
    if (BLOCK_SCALARS.has(raw)) {
      const texts = cont.map((l) => l.replace(/^\s+/, ''));
      value = raw.startsWith('|') ? texts.join('\n') : texts.join(' ');
    } else if (raw === '' && cont.some((l) => /^\s*-\s*/.test(l))) {
      value = cont.filter((l) => /^\s*-/.test(l)).map((l) => unquote(l.replace(/^\s*-\s*/, '')));
    } else if (raw.startsWith('[') && raw.endsWith(']')) {
      value = raw.slice(1, -1).split(',').map(unquote).filter(Boolean);
    } else if (raw === '') {
      value = cont.length ? cont.map((l) => l.trim()).join(' ') : '';
    } else {
      value = unquote([raw, ...cont.map((l) => l.trim())].join(' '));
    }
    out[key] = { value, start: i, end };
    i = end - 1;
  }
  return out;
}

function parse(text) {
  const { lines, body } = split(text);
  const parsed = parseLines(lines);
  const fm = {};
  for (const k of Object.keys(parsed)) fm[k] = parsed[k].value;
  return { fm, body };
}

function yamlValue(v) {
  return JSON.stringify(String(v)); // JSON strings are valid YAML double-quoted scalars
}

function renderKey(key, value) {
  if (Array.isArray(value)) {
    if (!value.length) return [];
    return [`${key}:`, ...value.map((x) => `  - ${yamlValue(x)}`)];
  }
  if (value === undefined || value === null || value === '') return [];
  return [`${key}: ${yamlValue(value)}`];
}

// Set (or remove when empty) the given keys, preserving everything else.
function update(text, changes, newBody) {
  const { lines, body } = split(text);
  let out = lines.slice();
  for (const [key, value] of Object.entries(changes)) {
    const parsed = parseLines(out);
    const rendered = renderKey(key, value);
    if (parsed[key]) {
      out.splice(parsed[key].start, parsed[key].end - parsed[key].start, ...rendered);
    } else {
      out.push(...rendered);
    }
  }
  out = out.filter((l, i, arr) => !(l.trim() === '' && i === arr.length - 1));
  const b = newBody === undefined ? body : newBody;
  return `---\n${out.join('\n')}\n---\n${b}`;
}

// "[[folder/photo.jpg|alias]]" -> "photo.jpg" ; "![](photo.jpg)" -> "photo.jpg"
function linkTarget(v) {
  if (Array.isArray(v)) v = v[0];
  if (typeof v !== 'string') return null;
  let s = v.trim();
  let m = /^!?\[\[([^\]]+)\]\]$/.exec(s);
  if (m) s = m[1].split('|')[0].split('#')[0];
  else if ((m = /^!?\[[^\]]*\]\(([^)]+)\)$/.exec(s))) s = decodeURI(m[1]);
  s = s.trim();
  if (!s) return null;
  return s.split('/').pop();
}

module.exports = { parse, update, linkTarget, split };
