// Scrolling 10-second compressor graph. Green = input level (unaffected),
// red = output level (after compression), grey = gain reduction between them.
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

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#111';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.font = '9px system-ui, sans-serif';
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
    ctx.fillStyle = 'rgba(160,160,170,0.25)';
    ctx.fill();

    const trace = (arr, color) => {
      ctx.beginPath();
      arr.forEach((v, i) => (i === 0 ? ctx.moveTo(x(i), y(v)) : ctx.lineTo(x(i), y(v))));
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    };
    trace(inDb, '#34c759');
    trace(outDb, '#ff453a');
  }

  root.PPGraph = { draw };
})(typeof globalThis !== 'undefined' ? globalThis : window);
