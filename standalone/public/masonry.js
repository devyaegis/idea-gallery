// Shortest-column masonry. Same algorithm as the Obsidian plugin.
// items: [{ aspect: height / width, el: HTMLElement }]
window.layoutMasonry = function layoutMasonry(container, items, { colWidth = 240, gap = 12 } = {}) {
  const width = container.clientWidth || 800;
  const cols = Math.max(1, Math.floor((width + gap) / (colWidth + gap)));
  if (container._cols === cols && container._count === items.length && container._order === items.map((i) => i.key).join('|')) return;
  container._cols = cols;
  container._count = items.length;
  container._order = items.map((i) => i.key).join('|');
  const heights = new Array(cols).fill(0);
  const colEls = [];
  const frag = document.createDocumentFragment();
  for (let c = 0; c < cols; c++) {
    const col = document.createElement('div');
    col.className = 'masonry-col';
    colEls.push(col);
    frag.appendChild(col);
  }
  for (const it of items) {
    let best = 0;
    for (let c = 1; c < cols; c++) if (heights[c] < heights[best] - 1) best = c;
    colEls[best].appendChild(it.el);
    heights[best] += it.aspect + gap / colWidth;
  }
  container.replaceChildren(frag);
  container.style.setProperty('--gap', gap + 'px');
};

const dimCache = new Map();
window.imageAspect = function imageAspect(url) {
  if (dimCache.has(url)) return dimCache.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img.naturalWidth ? img.naturalHeight / img.naturalWidth : 1);
    img.onerror = () => resolve(1);
    img.src = url;
  });
  dimCache.set(url, p);
  return p;
};
