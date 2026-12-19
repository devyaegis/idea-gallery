// Excalidraw-style hand-drawn outlines (same code lives in the plugin's main.js).
// Coordinates are in a 0..100 box; the SVG is stretched with
// preserveAspectRatio="none" and vector-effect="non-scaling-stroke".
(function () {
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
  window.sketch = { rng, roughRect, sketchFrame, tilt };
})();
