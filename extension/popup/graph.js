// Scrolling 10-second compressor graph. Muted line = input level (unaffected),
// accent line = output level (after compression), grey area = gain reduction between them.
// Colours are read from the CSS tokens (--accent, --muted, --line, --surface-raised).
// Exposes globalThis.PPGraph.draw(canvas, inDb, outDb, capacity).
(function (root) {
  'use strict';
  const MIN_DB = -60;
  const MAX_DB = 0;

  function draw(canvas, inDb, outDb, capacity) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const y = (db) => {
      const t = (Math.max(MIN_DB, Math.min(MAX_DB, db)) - MIN_DB) / (MAX_DB - MIN_DB);
      return h - t * h;
    };
    // Samples are right-aligned: the newest sits at the right edge.
    const x = (i) => ((capacity - inDb.length + i) / (capacity - 1)) * w;

    // Colours come from the CSS tokens of the strip, so both themes work.
    const cs = getComputedStyle(canvas);
    const tok = (name, fallback) => cs.getPropertyValue(name).trim() || fallback;
    const cAccent = tok('--accent', '#8fa9cc');
    const cMuted = tok('--muted', '#a3a8b0');
    const cLine = tok('--line', '#2f3238');

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = tok('--surface-raised', '#24272d');
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = cLine;
    ctx.lineWidth = 1;
    ctx.fillStyle = cMuted;
    // The canvas is drawn at about 1:1, so 13 px here is about 13 px on screen.
    ctx.font = '13px Inter, system-ui, sans-serif';
    [-12, -24, -36, -48].forEach((db) => {
      const yy = Math.round(y(db)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.lineTo(w, yy);
      ctx.stroke();
      ctx.fillText(String(db), 2, yy - 2);
    });

    if (inDb.length < 2) return;

    // Gain reduction shading: the area between input (top) and output (bottom).
    ctx.beginPath();
    inDb.forEach((v, i) => (i === 0 ? ctx.moveTo(x(i), y(v)) : ctx.lineTo(x(i), y(v))));
    for (let i = outDb.length - 1; i >= 0; i--) ctx.lineTo(x(i), y(outDb[i]));
    ctx.closePath();
    ctx.fillStyle = cMuted;
    ctx.globalAlpha = 0.25;
    ctx.fill();
    ctx.globalAlpha = 1;

    const trace = (arr, color) => {
      ctx.beginPath();
      arr.forEach((v, i) => (i === 0 ? ctx.moveTo(x(i), y(v)) : ctx.lineTo(x(i), y(v))));
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };
    trace(inDb, cMuted);
    trace(outDb, cAccent);
  }

  root.PPGraph = { draw };
})(typeof globalThis !== 'undefined' ? globalThis : window);
