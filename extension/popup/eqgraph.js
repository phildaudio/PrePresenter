// DAW-style parametric EQ for the popup. Each band is a draggable node on a
// log-frequency / dB grid, with a summed response curve. A strip under the graph
// holds the selected band's enable, type and knobs (Freq, Gain, Q).
// Exposes globalThis.PPEq.mount(container, { onChange, split }) -> { setSection(cfg, step) }.
// split (Speaker strip only): each band gets a Link toggle and an L/R switch
// (docs/FLANNELSTRIP-SPEC.md, "Parameters" row eq.band[1..6].r.* / eq.band[1..6].link).
// An unlinked band draws L solid and R dashed (docs/DESIGN-REVIEW.md, Speaker strip).
// Needs knob.js and shared/audio-chain.js loaded first.
(function (root) {
  'use strict';
  const PP = root.PrePresenter;
  const F_MIN = 20;
  const F_MAX = 20000;
  const G_MIN = -15;
  const G_MAX = 15;
  const W = 680;
  const H = 260;
  // Neutral node colours. Real values come from the CSS tokens (--eq-node, --accent, ...) of the
  // strip; these apply only if a token is missing. The selected band uses the accent.
  const FALLBACK = { // PLACEHOLDER (owner to set)
    node: '#9aa0a8', accent: '#8fa9cc', ink: '#11151a', raised: '#24272d',
    line: '#2f3238', muted: '#a3a8b0', text: '#eceef1'
  };
  const MIN_TEXT_PX = 13; // smallest text on screen, in CSS px
  const HAS_GAIN = { bell: true, lowshelf: true, highshelf: true };
  const LABELS = {
    bell: 'Bell', lowshelf: 'Low shelf', highshelf: 'High shelf',
    highpass: 'High-pass', lowpass: 'Low-pass', notch: 'Notch'
  };
  const NODE_R = 7;
  const R_DASH = [5, 4]; // PLACEHOLDER (owner to set)
  const R_NODE_DASH = [2, 2]; // PLACEHOLDER (owner to set)
  const LINK_LABEL = 'Link'; // PLACEHOLDER (owner to set)
  // Fields of the right-channel band. Same list as R_KEYS in shared/audio-chain.js.
  const R_KEYS = ['type', 'freq', 'gain', 'q', 'slope', 'enabled'];
  const rOf = (b) => Object.fromEntries(R_KEYS.map((k) => [k, b[k]]));
  const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);
  const unlinked = (b) => !!b && b.link === false && isObj(b.r);

  const xOf = (f) => (Math.log(f / F_MIN) / Math.log(F_MAX / F_MIN)) * W;
  const fOf = (x) => F_MIN * Math.pow(F_MAX / F_MIN, x / W);
  const yOf = (g) => ((G_MAX - g) / (G_MAX - G_MIN)) * H;
  const gOf = (y) => G_MAX - (y / H) * (G_MAX - G_MIN);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const snap = (v, step) => Number((Math.round(v / step) * step).toFixed(4));
  const toLogPos = (f) => Math.round((1000 * Math.log(f / F_MIN)) / Math.log(F_MAX / F_MIN));
  const fromLogPos = (p) => F_MIN * Math.pow(F_MAX / F_MIN, p / 1000);
  const hzText = (f) => (f >= 1000 ? `${(f / 1000).toFixed(2)} kHz` : `${Math.round(f)} Hz`);
  const dbText = (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(2)} dB`;

  const FREQ_GRID = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
  const DB_GRID = [-12, -6, 0, 6, 12];

  // Sample frequencies for the response curve, computed once.
  const FREQS = new Float32Array(240);
  for (let i = 0; i < FREQS.length; i++) FREQS[i] = fOf((i / (FREQS.length - 1)) * W);
  // RTA: spectrum points are log-spaced, 128 of them, from 20 Hz to 20 kHz.
  const RTA_RATIO = Math.pow(F_MAX / F_MIN, 1 / 128);
  const RTA_FLOOR = -90;

  function mount(container, opts) {
    const state = {
      bands: null, step: 0.25, sel: 0, side: 'L', drag: -1, spec: null,
      respKey: '', resp: null, respR: null
    };
    container.replaceChildren();

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    canvas.className = 'eq-canvas';
    const tabs = document.createElement('div');
    tabs.className = 'eq-tabs';
    const strip = document.createElement('div');
    strip.className = 'eq-strip';
    container.append(canvas, tabs, strip);
    const g = canvas.getContext('2d');

    // Colours read from the strip's CSS tokens. Read again when the theme changes.
    let col = Object.assign({}, FALLBACK);
    const readColors = () => {
      const cs = getComputedStyle(canvas);
      const tok = (name, fb) => cs.getPropertyValue(name).trim() || fb;
      col = {
        node: tok('--eq-node', FALLBACK.node),
        accent: tok('--accent', FALLBACK.accent),
        ink: tok('--accent-ink', FALLBACK.ink),
        raised: tok('--surface-raised', FALLBACK.raised),
        line: tok('--line', FALLBACK.line),
        muted: tok('--muted', FALLBACK.muted),
        text: tok('--text', FALLBACK.text)
      };
    };
    readColors();
    // Redraw when theme.js reports a theme change. A mount that left the page unhooks itself.
    const onTheme = () => {
      if (!canvas.isConnected) { document.removeEventListener('themechange', onTheme); return; }
      readColors();
      draw();
    };
    document.addEventListener('themechange', onTheme);
    const bandColor = (i) => (i === state.sel ? col.accent : col.node);
    // Canvas pixels per CSS pixel are W / width on screen, so scale text to stay readable.
    const textPx = () => Math.round(MIN_TEXT_PX * (canvas.clientWidth ? W / canvas.clientWidth : 1));
    // Node radius grows with the canvas scale, so the band digit inside stays readable (about 10 CSS px).
    const nodeR = () => Math.max(NODE_R, Math.round(textPx() * 0.62));
    const axisText = (f) => (f >= 1000 ? `${f / 1000}k` : `${f}`);

    const enable = document.createElement('input');
    enable.type = 'checkbox';
    enable.title = 'Enable this band';
    const typeSel = document.createElement('select');
    // Offers only the types allowed for the selected band (see PP.BAND_OPTIONS).
    const fillTypes = () => {
      typeSel.replaceChildren(...PP.BAND_OPTIONS[state.sel].map((t) => new Option(LABELS[t], t)));
    };

    // The selected side of the selected band: b.r for R of an unlinked band, else the band.
    const cur = () => {
      const b = state.bands[state.sel];
      return opts.split && unlinked(b) && state.side === 'R' ? b.r : b;
    };
    const edited = () => {
      sync();
      draw();
      opts.onChange();
    };

    enable.addEventListener('change', () => { cur().enabled = enable.checked; edited(); });
    typeSel.addEventListener('change', () => { cur().type = typeSel.value; edited(); });

    // Slope for high-pass and low-pass bands. Shown only for those types.
    const slopeSel = document.createElement('select');
    slopeSel.className = 'eq-slope';
    [12, 24, 36, 48].forEach((s) => slopeSel.append(new Option(`${s} dB/oct`, String(s))));
    slopeSel.addEventListener('change', () => { cur().slope = Number(slopeSel.value); edited(); });

    const knobFreq = root.PPKnob.create({
      label: 'Freq', min: 0, max: 1000, step: 1, value: 0,
      fmt: (p) => hzText(fromLogPos(p)),
      onChange: (p) => { cur().freq = Math.round(fromLogPos(p)); edited(); }
    });
    const knobGain = root.PPKnob.create({
      label: 'Gain', min: G_MIN, max: G_MAX, step: 0.25, value: 0,
      fmt: dbText,
      onChange: (v) => { cur().gain = snap(v, state.step); edited(); }
    });
    const knobQ = root.PPKnob.create({
      label: 'Q', min: 0.1, max: 10, step: 0.01, value: 1,
      fmt: (v) => v.toFixed(2),
      onChange: (v) => { cur().q = Number(v.toFixed(2)); edited(); }
    });

    const bandBadge = document.createElement('span');
    bandBadge.className = 'eq-badge';
    // The three knobs get their own row. Appended last, so they always start the second line.
    const knobsBox = document.createElement('div');
    knobsBox.className = 'eq-knobs';
    knobsBox.append(knobFreq.el, knobGain.el, knobQ.el);
    strip.append(bandBadge, enable, typeSel, slopeSel);

    // Link toggle and L/R switch. Made only for the Speaker strip (opts.split).
    let linkBox = null;
    let sideBox = null;
    const sideBtns = {};
    if (opts.split) {
      linkBox = document.createElement('input');
      linkBox.type = 'checkbox';
      linkBox.title = 'Use the same settings on L and R';
      const linkLabel = document.createElement('label');
      linkLabel.append(linkBox, ' ', LINK_LABEL);
      linkBox.addEventListener('change', () => {
        const b = state.bands[state.sel];
        // Both ways copy L into R. Linking again also selects L.
        b.r = rOf(b);
        if (linkBox.checked) {
          b.link = true;
          state.side = 'L';
        } else {
          b.link = false;
        }
        edited();
      });
      sideBox = document.createElement('span');
      ['L', 'R'].forEach((side) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip';
        btn.textContent = side;
        btn.title = side === 'L' ? 'Edit the left channel' : 'Edit the right channel';
        btn.addEventListener('click', () => { state.side = side; sync(); draw(); });
        sideBtns[side] = btn;
        sideBox.append(btn);
      });
      strip.append(linkLabel, sideBox);
    }
    strip.append(knobsBox);

    function renderTabs() {
      tabs.replaceChildren();
      state.bands.forEach((b, i) => {
        const t = document.createElement('button');
        t.className = 'eq-tab' + (i === state.sel ? ' on' : '') + (b.enabled ? '' : ' off');
        t.textContent = String(i + 1);
        t.addEventListener('click', () => { state.sel = i; renderTabs(); sync(); draw(); });
        tabs.append(t);
      });
    }

    function sync() {
      const band = state.bands[state.sel];
      // Presets saved before the restriction may hold a type this band no longer offers.
      // The same check applies to the right-channel band.
      [band, isObj(band.r) ? band.r : null].forEach((x) => {
        if (x && !PP.BAND_OPTIONS[state.sel].includes(x.type)) x.type = PP.BAND_OPTIONS[state.sel][0];
      });
      const b = cur();
      bandBadge.textContent = String(state.sel + 1);
      enable.checked = b.enabled;
      if (opts.split) {
        const off = unlinked(band);
        linkBox.checked = !off;
        sideBox.style.display = off ? '' : 'none';
        const side = off ? state.side : 'L';
        sideBtns.L.classList.toggle('on', side === 'L');
        sideBtns.R.classList.toggle('on', side === 'R');
      }
      fillTypes();
      typeSel.value = b.type;
      const isCut = b.type === 'highpass' || b.type === 'lowpass';
      slopeSel.value = String(b.slope || 12);
      slopeSel.style.display = isCut ? '' : 'none';
      // With a steeper slope than 12 dB/oct the Q knob has no effect (Butterworth Q is fixed).
      knobQ.el.classList.toggle('dim', isCut && (b.slope || 12) > 12);
      knobFreq.set(toLogPos(b.freq));
      knobGain.set(b.gain);
      knobQ.set(b.q);
      knobGain.el.classList.toggle('dim', !HAS_GAIN[b.type]);
    }

    function canvasPoint(e) {
      const r = canvas.getBoundingClientRect();
      return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
    }

    function nodeXY(b) {
      return { x: xOf(b.freq), y: yOf(HAS_GAIN[b.type] ? b.gain : 0) };
    }

    // Nearest node: { i, side } or null. R nodes exist only for unlinked bands (split mode).
    // When an L and an R node are at the same place, the selected side wins.
    function hit(pt) {
      let best = null;
      let bestD = nodeR() * 2.2;
      const test = (b, i, side) => {
        const n = nodeXY(b);
        const d = Math.hypot(n.x - pt.x, n.y - pt.y);
        const pref = i === state.sel && side === state.side;
        if (d < bestD || (pref && d === bestD)) { bestD = d; best = { i, side }; }
      };
      state.bands.forEach((b, i) => {
        test(b, i, 'L');
        if (opts.split && unlinked(b)) test(b.r, i, 'R');
      });
      return best;
    }

    function draw() {
      if (!state.bands) return;
      g.fillStyle = col.raised;
      g.fillRect(0, 0, W, H);

      // RTA of the chain output, behind the grid and the EQ curves.
      if (state.spec) {
        const spec = state.spec;
        const xy = (k) => {
          const fc = F_MIN * Math.pow(RTA_RATIO, k + 0.5);
          const db = clamp(spec[k], RTA_FLOOR, 0);
          return { x: xOf(fc), y: H - ((db - RTA_FLOOR) / -RTA_FLOOR) * H };
        };
        g.beginPath();
        g.moveTo(xy(0).x, H);
        for (let k = 0; k < spec.length; k++) g.lineTo(xy(k).x, xy(k).y);
        g.lineTo(xy(spec.length - 1).x, H);
        g.closePath();
        g.fillStyle = col.accent;
        g.globalAlpha = 0.22;
        g.fill();
        g.beginPath();
        for (let k = 0; k < spec.length; k++) (k === 0 ? g.moveTo : g.lineTo).call(g, xy(k).x, xy(k).y);
        g.strokeStyle = col.accent;
        g.globalAlpha = 0.8;
        g.lineWidth = 1;
        g.stroke();
        g.globalAlpha = 1;
      }

      g.lineWidth = 1;
      g.strokeStyle = col.line;
      FREQ_GRID.forEach((f) => {
        g.beginPath(); g.moveTo(xOf(f), 0); g.lineTo(xOf(f), H); g.stroke();
      });
      DB_GRID.forEach((db) => {
        g.strokeStyle = db === 0 ? col.muted : col.line;
        g.beginPath(); g.moveTo(0, yOf(db)); g.lineTo(W, yOf(db)); g.stroke();
      });

      g.fillStyle = col.muted;
      g.font = `${textPx()}px Inter, system-ui, sans-serif`;
      [100, 1000, 10000].forEach((f) => g.fillText(axisText(f), xOf(f) + 3, H - 4));
      DB_GRID.forEach((db) => g.fillText(`${db > 0 ? '+' : ''}${db}`, 3, yOf(db) - 3));

      // Frequency response from the actual filter settings. Recomputed only when a band changes.
      const N = FREQS.length;
      const key = JSON.stringify(state.bands);
      if (key !== state.respKey) {
        state.respKey = key;
        const ch = PP.channelBands(state.bands);
        state.resp = PP.responseDb(ch.L, FREQS);
        state.respR = state.bands.some(unlinked) ? PP.responseDb(ch.R, FREQS) : null;
      }
      const { total, perBand } = state.resp;

      const curve = (db) => {
        g.beginPath();
        for (let i = 0; i < N; i++) {
          const x = (i / (N - 1)) * W;
          const y = yOf(clamp(db[i], -18, 18));
          i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
        }
      };

      perBand.forEach((db, i) => {
        if (!state.bands[i].enabled) return;
        curve(db);
        g.strokeStyle = bandColor(i);
        g.globalAlpha = 0.35;
        g.lineWidth = 1;
        g.stroke();
        g.globalAlpha = 1;
      });

      curve(total);
      g.lineTo(W, yOf(0));
      g.lineTo(0, yOf(0));
      g.closePath();
      g.fillStyle = col.accent;
      g.globalAlpha = 0.14;
      g.fill();
      g.globalAlpha = 1;
      curve(total);
      g.strokeStyle = col.text;
      g.lineWidth = 2;
      g.stroke();

      // R total when a band is unlinked: dashed line.
      if (state.respR) {
        curve(state.respR.total);
        g.setLineDash(R_DASH);
        g.strokeStyle = col.text;
        g.lineWidth = 2;
        g.stroke();
        g.setLineDash([]);
      }

      // R nodes of unlinked bands: dashed ring.
      state.bands.forEach((b, i) => {
        if (!opts.split || !unlinked(b)) return;
        const n = nodeXY(b.r);
        const on = i === state.sel && state.side === 'R';
        g.beginPath();
        g.arc(n.x, n.y, nodeR(), 0, Math.PI * 2);
        g.fillStyle = col.raised;
        g.fill();
        g.setLineDash(R_NODE_DASH);
        g.lineWidth = on ? 3 : 1.5;
        g.strokeStyle = on ? col.text : bandColor(i);
        g.stroke();
        g.setLineDash([]);
        g.fillStyle = bandColor(i);
        g.font = `bold ${Math.round(textPx() * 0.78)}px Inter, system-ui, sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(String(i + 1), n.x, n.y + 0.5);
        g.textAlign = 'start';
        g.textBaseline = 'alphabetic';
      });

      state.bands.forEach((b, i) => {
        const n = nodeXY(b);
        const on = i === state.sel && !(opts.split && unlinked(b) && state.side === 'R');
        g.beginPath();
        g.arc(n.x, n.y, nodeR(), 0, Math.PI * 2);
        g.fillStyle = b.enabled ? bandColor(i) : col.raised;
        g.fill();
        g.lineWidth = on ? 3 : 1.5;
        g.strokeStyle = on ? col.text : bandColor(i);
        g.stroke();
        g.fillStyle = b.enabled ? (i === state.sel ? col.ink : col.raised) : bandColor(i);
        g.font = `bold ${Math.round(textPx() * 0.78)}px Inter, system-ui, sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(String(i + 1), n.x, n.y + 0.5);
        g.textAlign = 'start';
        g.textBaseline = 'alphabetic';
      });
    }

    canvas.addEventListener('pointerdown', (e) => {
      if (!state.bands) return;
      const pt = canvasPoint(e);
      const h = hit(pt);
      if (!h) return;
      state.sel = h.i;
      state.side = h.side;
      state.drag = h.i;
      canvas.setPointerCapture(e.pointerId);
      renderTabs();
      sync();
      draw();
    });

    canvas.addEventListener('pointermove', (e) => {
      if (state.drag < 0) return;
      // The drag edits the selected side (state.sel is the dragged band).
      const b = cur();
      const pt = canvasPoint(e);
      b.freq = Math.round(clamp(fOf(pt.x), F_MIN, F_MAX));
      if (HAS_GAIN[b.type]) b.gain = snap(clamp(gOf(pt.y), G_MIN, G_MAX), state.step);
      edited();
    });

    const endDrag = () => { state.drag = -1; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);

    // Scroll over a node to change its Q.
    canvas.addEventListener('wheel', (e) => {
      if (!state.bands) return;
      const h = hit(canvasPoint(e));
      if (!h) return;
      e.preventDefault();
      state.sel = h.i;
      state.side = h.side;
      const b = cur();
      b.q = Number(clamp(b.q * (e.deltaY < 0 ? 1.08 : 1 / 1.08), 0.1, 10).toFixed(2));
      renderTabs();
      edited();
    }, { passive: false });

    // Double-click a node to reset its gain to 0 dB.
    canvas.addEventListener('dblclick', (e) => {
      if (!state.bands) return;
      const h = hit(canvasPoint(e));
      if (!h) return;
      state.sel = h.i;
      state.side = h.side;
      const b = cur();
      if (!HAS_GAIN[b.type]) return;
      b.gain = 0;
      renderTabs();
      edited();
    });

    return {
      // points: 128 log-spaced dB values of the chain output, or null to hide the RTA.
      setSpectrum(points) {
        state.spec = points;
        draw();
      },
      setSection(cfg, step) {
        state.bands = cfg.eq;
        state.step = step;
        renderTabs();
        sync();
        draw();
      }
    };
  }

  root.PPEq = { mount };
})(typeof globalThis !== 'undefined' ? globalThis : window);
