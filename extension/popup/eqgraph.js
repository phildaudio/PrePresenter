// DAW-style parametric EQ for the popup. Each band is a draggable node on a
// log-frequency / dB grid, with a summed response curve. A strip under the graph
// holds the selected band's enable, type and knobs (Freq, Gain, Q).
// Exposes globalThis.PPEq.mount(container, { onChange }) -> { setSection(cfg, step) }.
// Needs knob.js and shared/audio-chain.js loaded first.
(function (root) {
  'use strict';
  const PP = root.PrePresenter;
  const F_MIN = 20;
  const F_MAX = 20000;
  const G_MIN = -15;
  const G_MAX = 15;
  const W = 680;
  const H = 200;
  const COLORS = ['#ff9f0a', '#ffd60a', '#34c759', '#5ac8fa', '#bf5af2', '#ff375f'];
  const HAS_GAIN = { bell: true, lowshelf: true, highshelf: true };
  const LABELS = {
    bell: 'Bell', lowshelf: 'Low shelf', highshelf: 'High shelf',
    highpass: 'High-pass', lowpass: 'Low-pass', notch: 'Notch'
  };
  const NODE_R = 7;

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
    const state = { bands: null, step: 0.25, sel: 0, drag: -1, spec: null, respKey: '', resp: null };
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

    const enable = document.createElement('input');
    enable.type = 'checkbox';
    enable.title = 'Enable this band';
    const typeSel = document.createElement('select');
    // Offers only the types allowed for the selected band (see PP.BAND_OPTIONS).
    const fillTypes = () => {
      typeSel.replaceChildren(...PP.BAND_OPTIONS[state.sel].map((t) => new Option(LABELS[t], t)));
    };

    const cur = () => state.bands[state.sel];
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
    strip.append(bandBadge, enable, typeSel, slopeSel, knobFreq.el, knobGain.el, knobQ.el);

    function renderTabs() {
      tabs.replaceChildren();
      state.bands.forEach((b, i) => {
        const t = document.createElement('button');
        t.className = 'eq-tab' + (i === state.sel ? ' on' : '') + (b.enabled ? '' : ' off');
        t.style.setProperty('--c', COLORS[i]);
        t.textContent = String(i + 1);
        t.addEventListener('click', () => { state.sel = i; renderTabs(); sync(); draw(); });
        tabs.append(t);
      });
    }

    function sync() {
      const b = cur();
      bandBadge.textContent = String(state.sel + 1);
      bandBadge.style.background = COLORS[state.sel];
      enable.checked = b.enabled;
      // Presets saved before the restriction may hold a type this band no longer offers.
      if (!PP.BAND_OPTIONS[state.sel].includes(b.type)) b.type = PP.BAND_OPTIONS[state.sel][0];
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

    function hit(pt) {
      let best = -1;
      let bestD = NODE_R * 2.2;
      state.bands.forEach((b, i) => {
        const n = nodeXY(b);
        const d = Math.hypot(n.x - pt.x, n.y - pt.y);
        if (d < bestD) { bestD = d; best = i; }
      });
      return best;
    }

    function draw() {
      if (!state.bands) return;
      g.fillStyle = '#111';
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
        g.fillStyle = 'rgba(52,199,89,0.22)';
        g.fill();
        g.beginPath();
        for (let k = 0; k < spec.length; k++) (k === 0 ? g.moveTo : g.lineTo).call(g, xy(k).x, xy(k).y);
        g.strokeStyle = 'rgba(52,199,89,0.8)';
        g.lineWidth = 1;
        g.stroke();
      }

      g.lineWidth = 1;
      g.strokeStyle = 'rgba(255,255,255,0.07)';
      FREQ_GRID.forEach((f) => {
        g.beginPath(); g.moveTo(xOf(f), 0); g.lineTo(xOf(f), H); g.stroke();
      });
      DB_GRID.forEach((db) => {
        g.strokeStyle = db === 0 ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.07)';
        g.beginPath(); g.moveTo(0, yOf(db)); g.lineTo(W, yOf(db)); g.stroke();
      });

      g.fillStyle = 'rgba(255,255,255,0.4)';
      g.font = '10px system-ui, sans-serif';
      [100, 1000, 10000].forEach((f) => g.fillText(hzText(f), xOf(f) + 3, H - 4));
      DB_GRID.forEach((db) => g.fillText(`${db > 0 ? '+' : ''}${db}`, 3, yOf(db) - 3));

      // Frequency response from the actual filter settings. Recomputed only when a band changes.
      const N = FREQS.length;
      const key = JSON.stringify(state.bands);
      if (key !== state.respKey) {
        state.respKey = key;
        state.resp = PP.responseDb(state.bands, FREQS);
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
        g.strokeStyle = COLORS[i];
        g.globalAlpha = 0.35;
        g.lineWidth = 1;
        g.stroke();
        g.globalAlpha = 1;
      });

      curve(total);
      g.lineTo(W, yOf(0));
      g.lineTo(0, yOf(0));
      g.closePath();
      g.fillStyle = 'rgba(90,200,250,0.14)';
      g.fill();
      curve(total);
      g.strokeStyle = '#e5e5ea';
      g.lineWidth = 2;
      g.stroke();

      state.bands.forEach((b, i) => {
        const n = nodeXY(b);
        g.beginPath();
        g.arc(n.x, n.y, NODE_R, 0, Math.PI * 2);
        g.fillStyle = b.enabled ? COLORS[i] : '#111';
        g.fill();
        g.lineWidth = i === state.sel ? 3 : 1.5;
        g.strokeStyle = i === state.sel ? '#fff' : COLORS[i];
        g.stroke();
        g.fillStyle = b.enabled ? '#111' : COLORS[i];
        g.font = 'bold 9px system-ui, sans-serif';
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
      const i = hit(pt);
      if (i < 0) return;
      state.sel = i;
      state.drag = i;
      canvas.setPointerCapture(e.pointerId);
      renderTabs();
      sync();
      draw();
    });

    canvas.addEventListener('pointermove', (e) => {
      if (state.drag < 0) return;
      const b = state.bands[state.drag];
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
      const i = hit(canvasPoint(e));
      if (i < 0) return;
      e.preventDefault();
      state.sel = i;
      const b = state.bands[i];
      b.q = Number(clamp(b.q * (e.deltaY < 0 ? 1.08 : 1 / 1.08), 0.1, 10).toFixed(2));
      renderTabs();
      edited();
    }, { passive: false });

    // Double-click a node to reset its gain to 0 dB.
    canvas.addEventListener('dblclick', (e) => {
      if (!state.bands) return;
      const i = hit(canvasPoint(e));
      if (i < 0 || !HAS_GAIN[state.bands[i].type]) return;
      state.bands[i].gain = 0;
      state.sel = i;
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
