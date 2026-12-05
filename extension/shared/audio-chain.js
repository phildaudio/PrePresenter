// PrePresenter shared audio code. Classic script, loaded by the popup, the
// offscreen document, and the meeting page (MAIN world). Exposes
// globalThis.PrePresenter. No network, no storage access.
(function (root) {
  'use strict';

  const BAND_COUNT = 6;
  const HISTORY_MS = 50;
  const HISTORY_LEN = 200; // 10 seconds at 50 ms

  // Maps our band type names to Web Audio filter types.
  const TYPE_MAP = {
    bell: 'peaking',
    lowshelf: 'lowshelf',
    highshelf: 'highshelf',
    highpass: 'highpass',
    lowpass: 'lowpass',
    notch: 'notch'
  };
  const BAND_TYPES = Object.keys(TYPE_MAP);

  // Types each band may use. Band 1 toggles between high-pass and low shelf,
  // band 6 toggles between high shelf and low-pass, and bands 2-5 have every type.
  const BAND_OPTIONS = [
    ['highpass', 'lowshelf'],
    BAND_TYPES,
    BAND_TYPES,
    BAND_TYPES,
    BAND_TYPES,
    ['highshelf', 'lowpass']
  ];

  // slope: 12, 24, 36 or 48 dB/octave. Used by high-pass and low-pass only.
  const DEFAULT_EQ = [
    { type: 'highpass', freq: 90, gain: 0, q: 0.707, slope: 12, enabled: false },
    { type: 'bell', freq: 250, gain: 0, q: 1, slope: 12, enabled: true },
    { type: 'bell', freq: 800, gain: 0, q: 1, slope: 12, enabled: true },
    { type: 'bell', freq: 2500, gain: 0, q: 1, slope: 12, enabled: true },
    { type: 'bell', freq: 6000, gain: 0, q: 1, slope: 12, enabled: true },
    { type: 'highshelf', freq: 10000, gain: 0, q: 0.707, slope: 12, enabled: true }
  ];

  // Each band is a cascade of up to MAX_STAGES second-order filters.
  // A high-pass or low-pass of order n uses n stages (12 dB/oct each).
  const MAX_STAGES = 4;
  // Butterworth Q for each stage of a cascade, by order. Order 1 uses the band's own Q.
  const BUTTER_Q = { 2: [0.541, 1.307], 3: [0.518, 0.707, 1.932], 4: [0.51, 0.601, 0.9, 2.563] };
  const ALLPASS = { type: 'allpass', freq: 1000, q: 0.707, gain: 0 };

  function slopeOrder(slope) {
    return Math.min(4, Math.max(1, Math.round((slope || 12) / 12)));
  }

  // Filter settings for each stage of one band. Unused stages are all-pass.
  function stageSpecs(b) {
    const isCut = b.type === 'highpass' || b.type === 'lowpass';
    const order = isCut ? slopeOrder(b.slope) : 1;
    const specs = [];
    for (let s = 0; s < MAX_STAGES; s++) {
      if (!b.enabled || s >= order) {
        specs.push(ALLPASS);
        continue;
      }
      specs.push({
        type: TYPE_MAP[b.type] || 'peaking',
        freq: b.freq,
        q: isCut && order > 1 ? BUTTER_Q[order][s] : b.q,
        gain: b.gain
      });
    }
    return specs;
  }

  const COMP_DEFAULT = { threshold: -24, ratio: 3, attack: 0.01, release: 0.25, makeup: 0 };

  // Simple EQ: an optional high-pass at 100 Hz, then six gain sliders. The
  // sliders drive the six bands of the chain. They are not in the full EQ.
  const SIMPLE_BANDS = [
    { key: 'bass', type: 'bell', freq: 200, q: 0.9 },        // 100-300 Hz
    { key: 'body', type: 'bell', freq: 450, q: 1 },          // 300-600 Hz
    { key: 'honky', type: 'bell', freq: 800, q: 1.2 },       // 600 Hz-1 kHz
    { key: 'clarity', type: 'bell', freq: 2500, q: 1 },      // 1-4 kHz
    { key: 'consonants', type: 'bell', freq: 5000, q: 1 },   // 4-6 kHz
    { key: 'air', type: 'highshelf', freq: 6000, q: 0.707 }  // 6 kHz and up
  ];
  const HPF_FREQ = 100;
  const SIMPLE_EQ_DEFAULT = { hpf: false, bass: 0, body: 0, honky: 0, clarity: 0, consonants: 0, air: 0 };
  const SIMPLE_COMP_DEFAULT = { amount: 0.5, autoGain: true };
  const AUTO_GAIN_MAX_DB = 6; // same cap as Epaclectic's auto gain

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // One slider, 0 to 1. Higher means more compression: the threshold drops and the ratio rises.
  // Auto gain adds makeup gain for the level the compressor takes away, capped at AUTO_GAIN_MAX_DB.
  function simpleCompParams(sc) {
    const a = clamp(Number(sc.amount) || 0, 0, 1);
    const threshold = -6 - 34 * a;
    const ratio = 1 + 9 * a;
    const reduction = -threshold * (1 - 1 / ratio);
    const makeup = sc.autoGain ? Math.min(AUTO_GAIN_MAX_DB, reduction * 0.5) : 0;
    return { threshold, ratio, attack: 0.01, release: 0.25, makeup };
  }

  // Turns one section's settings into what the chain runs: the 6-band EQ, the
  // optional high-pass stage, and the compressor params.
  function effective(cfg) {
    if (!cfg.eqSimple) {
      return { eq: cfg.eq, hpf: false, comp: cfg.compSimple ? simpleCompParams(cfg.simpleComp) : cfg.comp };
    }
    const eq = SIMPLE_BANDS.map((b) => ({
      type: b.type, freq: b.freq, q: b.q, gain: Number(cfg.simpleEq[b.key]) || 0,
      slope: 12, enabled: true
    }));
    return {
      eq,
      hpf: !!cfg.simpleEq.hpf,
      comp: cfg.compSimple ? simpleCompParams(cfg.simpleComp) : cfg.comp
    };
  }

  const COLLAPSE_KEYS = ['micSec', 'micEq', 'micComp', 'spkSec', 'spkEq', 'spkComp'];
  const collapsed = () => Object.fromEntries(COLLAPSE_KEYS.map((k) => [k, false]));

  const DEFAULTS = {
    bypass: false,
    ui: { eqStep: 0.25, rta: false, collapsed: collapsed() },
    mic: {
      gate: { enabled: true, threshold: -50 },
      eq: DEFAULT_EQ.map((b) => ({ ...b })),
      comp: { ...COMP_DEFAULT },
      eqSimple: true,
      simpleEq: { ...SIMPLE_EQ_DEFAULT },
      compSimple: true,
      simpleComp: { ...SIMPLE_COMP_DEFAULT },
      monitor: { enabled: false, deviceId: '', volume: 0.5 }
    },
    speaker: {
      gate: { enabled: false, threshold: -50 },
      eq: DEFAULT_EQ.map((b) => ({ ...b })),
      comp: { ...COMP_DEFAULT },
      eqSimple: true,
      simpleEq: { ...SIMPLE_EQ_DEFAULT },
      compSimple: true,
      simpleComp: { ...SIMPLE_COMP_DEFAULT }
    }
  };

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const isPlain = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

  // Keeps only keys that exist in base, and falls back to base on bad types or lengths.
  function merge(base, over) {
    if (over === undefined || over === null) return clone(base);
    if (Array.isArray(base)) {
      if (!Array.isArray(over) || over.length !== base.length) return clone(base);
      return base.map((b, i) => merge(b, over[i]));
    }
    if (isPlain(base)) {
      if (!isPlain(over)) return clone(base);
      const out = {};
      for (const k of Object.keys(base)) out[k] = merge(base[k], over[k]);
      return out;
    }
    return typeof over === typeof base ? over : base;
  }

  const dbToLin = (db) => Math.pow(10, db / 20);

  function level(analyser, buf) {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return 10 * Math.log10(sum / buf.length + 1e-12);
  }

  // Builds: input -> gate -> 6-band parametric EQ -> compressor -> makeup -> wet -> out,
  // with a dry path to out for bypass. cfg is one normalized section
  // (settings.mic or settings.speaker): { gate, eq, comp }.
  function buildChain(ctx, input, cfg) {
    const inAnalyser = ctx.createAnalyser();
    inAnalyser.fftSize = 2048;
    const outAnalyser = ctx.createAnalyser();
    outAnalyser.fftSize = 4096;

    const gate = ctx.createGain();
    // Simple-EQ high-pass at 100 Hz. Set to all-pass when off.
    const hpf = ctx.createBiquadFilter();
    const stages = [];
    for (let i = 0; i < BAND_COUNT * MAX_STAGES; i++) stages.push(ctx.createBiquadFilter());
    const comp = ctx.createDynamicsCompressor();
    const makeup = ctx.createGain();
    const wet = ctx.createGain();
    const dry = ctx.createGain();
    const out = ctx.createGain();

    input.connect(inAnalyser);
    input.connect(gate);
    gate.connect(hpf);
    hpf.connect(stages[0]);
    for (let i = 0; i < stages.length - 1; i++) stages[i].connect(stages[i + 1]);
    stages[stages.length - 1].connect(comp);
    comp.connect(makeup);
    makeup.connect(wet);
    wet.connect(out);
    input.connect(dry);
    dry.connect(out);
    out.connect(outAnalyser);

    const bufIn = new Float32Array(inAnalyser.fftSize);
    const bufOut = new Float32Array(outAnalyser.fftSize);
    // Spectrum of the chain's output (after EQ and compression), in dBFS per FFT bin.
    const specBuf = new Float32Array(outAnalyser.frequencyBinCount);
    const binHz = ctx.sampleRate / outAnalyser.fftSize;

    let gateOn = false;
    let threshold = -50;
    let open = false;
    let holdUntil = 0;

    function applyEq(eq) {
      eq.forEach((b, i) => {
        // A disabled band, or an unused stage, is all-pass, which leaves the signal unchanged.
        stageSpecs(b).forEach((sp, s) => {
          const n = stages[i * MAX_STAGES + s];
          n.type = sp.type;
          n.frequency.value = sp.freq;
          n.Q.value = sp.q;
          n.gain.value = sp.gain;
        });
      });
    }

    function apply(c) {
      const e = effective(c);
      applyEq(e.eq);
      hpf.type = e.hpf ? 'highpass' : 'allpass';
      hpf.frequency.value = HPF_FREQ;
      hpf.Q.value = 0.707;
      comp.threshold.value = e.comp.threshold;
      comp.ratio.value = e.comp.ratio;
      comp.attack.value = e.comp.attack;
      comp.release.value = e.comp.release;
      makeup.gain.value = dbToLin(e.comp.makeup);
      gateOn = !!(c.gate && c.gate.enabled);
      threshold = c.gate ? c.gate.threshold : -50;
    }

    function setBypass(on) {
      const bypass = !!on;
      dry.gain.value = bypass ? 1 : 0;
      wet.gain.value = bypass ? 0 : 1;
    }

    apply(cfg);
    setBypass(false);

    const gateTimer = setInterval(() => {
      const t = ctx.currentTime;
      if (!gateOn) {
        gate.gain.setTargetAtTime(1, t, 0.01);
        return;
      }
      if (level(inAnalyser, bufIn) > threshold) {
        open = true;
        holdUntil = t + 0.15;
      } else if (t > holdUntil) {
        open = false;
      }
      gate.gain.setTargetAtTime(open ? 1 : 0, t, open ? 0.005 : 0.05);
    }, 15);

    // Rolling history for the graph: input (green), output (red), gain reduction.
    const history = [];
    const histTimer = setInterval(() => {
      history.push({
        in: level(inAnalyser, bufIn),
        out: level(outAnalyser, bufOut),
        gr: comp.reduction || 0
      });
      if (history.length > HISTORY_LEN) history.shift();
    }, HISTORY_MS);

    return {
      output: out,
      update: apply,
      setBypass,
      levels: () => ({ in: level(inAnalyser, bufIn), out: level(outAnalyser, bufOut) }),
      history: () => history.slice(),
      binHz,
      spectrum() {
        outAnalyser.getFloatFrequencyData(specBuf);
        return specBuf;
      },
      dispose() {
        clearInterval(gateTimer);
        clearInterval(histTimer);
        try { input.disconnect(); } catch (e) { /* already disconnected */ }
        try { out.disconnect(); } catch (e) { /* already disconnected */ }
      }
    };
  }

  // Converts FFT bins (dB, one per binHz) to n log-spaced points from fMin to fMax.
  // Each point takes the peak of the bins it covers. Floor is -120 dB.
  function logBins(bins, binHz, n = 128, fMin = 20, fMax = 20000) {
    const out = new Float32Array(n);
    const ratio = Math.pow(fMax / fMin, 1 / n);
    for (let k = 0; k < n; k++) {
      const lo = fMin * Math.pow(ratio, k);
      const hi = lo * ratio;
      const i0 = Math.max(1, Math.floor(lo / binHz));
      const i1 = Math.min(bins.length - 1, Math.max(i0, Math.ceil(hi / binHz)));
      let peak = -Infinity;
      for (let i = i0; i <= i1; i++) if (bins[i] > peak) peak = bins[i];
      out[k] = Number.isFinite(peak) ? Math.max(-120, peak) : -120;
    }
    return out;
  }

  // Frequency response of the EQ bands, computed with the browser's own biquad math.
  // Returns the summed response in dB and each band's response, both at the given freqs.
  let respCtx = null;
  function responseDb(bands, freqs) {
    if (!respCtx) {
      const Ctor = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
      respCtx = new Ctor(1, 1, 48000);
    }
    const n = freqs.length;
    const total = new Float32Array(n);
    const perBand = bands.map((b) => {
      const db = new Float32Array(n);
      stageSpecs(b).forEach((sp) => {
        const f = respCtx.createBiquadFilter();
        f.type = sp.type;
        f.frequency.value = sp.freq;
        f.Q.value = sp.q;
        f.gain.value = sp.gain;
        const mag = new Float32Array(n);
        const phase = new Float32Array(n);
        f.getFrequencyResponse(freqs, mag, phase);
        for (let i = 0; i < n; i++) db[i] += 20 * Math.log10(mag[i] || 1e-9);
      });
      for (let i = 0; i < n; i++) total[i] += db[i];
      return db;
    });
    return { total, perBand };
  }

  root.PrePresenter = {
    BAND_COUNT,
    logBins,
    responseDb,
    effective,
    simpleCompParams,
    SIMPLE_BANDS,
    COLLAPSE_KEYS,
    BAND_TYPES,
    BAND_OPTIONS,
    HISTORY_MS,
    HISTORY_LEN,
    defaults: () => clone(DEFAULTS),
    normalize: (s) => {
      const out = merge(DEFAULTS, s);
      // Settings saved before Simple mode existed keep their full EQ and compressor.
      // Only fresh installs (no saved section) get the Simple defaults.
      if (isPlain(s)) {
        for (const sec of ['mic', 'speaker']) {
          if (!isPlain(s[sec])) continue;
          if (!('eqSimple' in s[sec])) out[sec].eqSimple = false;
          if (!('compSimple' in s[sec])) out[sec].compSimple = false;
        }
      }
      return out;
    },
    buildChain
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
