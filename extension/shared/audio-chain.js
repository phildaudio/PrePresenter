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

  // Right-channel band fields of a Speaker band (docs/FLANNELSTRIP-SPEC.md, "Parameters" row
  // eq.band[1..6].r.* / eq.band[1..6].link: "as left band", link on by default).
  const R_KEYS = ['type', 'freq', 'gain', 'q', 'slope', 'enabled'];
  // Copy of the left band's R_KEYS fields.
  const rOf = (b) => Object.fromEntries(R_KEYS.map((k) => [k, b[k]]));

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

  // Speaker goodies (docs/FLANNELSTRIP-SPEC.md, "Parameters" table and the pan law paragraph).
  // The defaults give identity: L goes fully left, R goes fully right.
  const GOODIES_DEFAULT = {
    enabled: false,
    L: { pan: -1, volume: 0, phase: false },
    R: { pan: 1, volume: 0, phase: false },
    mono: false
  };
  const GOODIES_PAN_RANGE = [-1, 1];
  const GOODIES_VOL_RANGE_DB = [-24, 6];
  const MONO_GAIN = 0.5; // spec: mono sum is the average of L and R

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
  // Auto gain curve: [amount, dB] points, straight lines between them. Owner set 25% -> +1, 50% -> +2.5, 75% -> +4.
  const AUTO_GAIN_CURVE = [[0, 0], [0.25, 1], [0.5, 2.5], [0.75, 4], [1, 5.5]]; // PLACEHOLDER (owner to set)
  // Simple compressor curve: threshold = -BASE - SPAN * amount, ratio = 1 + RATIO_SPAN * amount.
  const COMP_THRESHOLD_BASE_DB = 6;
  const COMP_THRESHOLD_SPAN_DB = 34;
  const COMP_RATIO_SPAN = 9;
  const COMP_MAKEUP_STEP_DB = 0.5; // the Makeup knob step
  const COMP_AMOUNT_STEP = 0.01;   // the Compression slider step

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // Auto gain in dB for amount a (0 to 1): a straight line between the two AUTO_GAIN_CURVE points either side of a.
  function autoGainDb(a) {
    const x = clamp(a, 0, 1);
    for (let i = 1; i < AUTO_GAIN_CURVE.length; i++) {
      const [x1, y1] = AUTO_GAIN_CURVE[i];
      if (x <= x1) {
        const [x0, y0] = AUTO_GAIN_CURVE[i - 1];
        return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
      }
    }
    return AUTO_GAIN_CURVE[AUTO_GAIN_CURVE.length - 1][1];
  }

  // One slider, 0 to 1. Higher means more compression: the threshold drops and the ratio rises.
  // Auto gain adds makeup gain from AUTO_GAIN_CURVE, which is set by amount.
  function simpleCompParams(sc) {
    const a = clamp(Number(sc.amount) || 0, 0, 1);
    const threshold = -COMP_THRESHOLD_BASE_DB - COMP_THRESHOLD_SPAN_DB * a;
    const ratio = 1 + COMP_RATIO_SPAN * a;
    const reduction = -threshold * (1 - 1 / ratio);
    const makeup = sc.autoGain ? autoGainDb(a) : 0;
    return { threshold, ratio, attack: 0.01, release: 0.25, makeup };
  }

  // Mode carry. Both helpers are pure: they return new objects.
  // Simple to Full: the Simple settings as Full knobs, with makeup on the knob step.
  function compSimpleToFull(simpleComp) {
    const p = simpleCompParams(simpleComp);
    p.makeup = Math.round(p.makeup / COMP_MAKEUP_STEP_DB) * COMP_MAKEUP_STEP_DB;
    return p;
  }

  // Full to Simple: the amount whose threshold and ratio are nearest (least squares on
  // threshold/span and (ratio-1)/span) to the Full settings. autoGain is kept from simpleComp.
  function compFullToSimple(comp, simpleComp) {
    const x = -(Number(comp.threshold) + COMP_THRESHOLD_BASE_DB) / COMP_THRESHOLD_SPAN_DB;
    const y = (Number(comp.ratio) - 1) / COMP_RATIO_SPAN;
    const a = clamp((x + y) / 2, 0, 1);
    const amount = Math.round(a / COMP_AMOUNT_STEP) / Math.round(1 / COMP_AMOUNT_STEP);
    return { amount, autoGain: simpleComp.autoGain };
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

  // Mode carry: Simple EQ <-> Parametric EQ keeps the sound.
  const MODE_HPF_MIN_FREQ = 60; // an enabled high-pass at or above this sets the Simple high-pass
  // Frequency at which each Simple slider is read from a full EQ.
  const SIMPLE_CENTRES = { bass: 200, body: 450, honky: 800, clarity: 2500, consonants: 5000, air: 10000 };
  const MODE_RESP_RATE = 48000; // same rate as respCtx
  const MODE_MERGE_Q = 0.7; // PLACEHOLDER (owner to set)
  const MODE_SOLVE_ITERS = 12; // PLACEHOLDER (owner to set)
  const SIMPLE_GAIN_RANGE = [-12, 12];

  // Magnitude in dB of one stage from stageSpecs at frequency f, with the BiquadFilterNode
  // formulas of the Web Audio spec. Pure: no AudioContext.
  function biquadDb(spec, f, rate = MODE_RESP_RATE) {
    const nyq = rate / 2;
    const f0 = clamp(Number(spec.freq) || 0, 0, nyq);
    const G = Number(spec.gain) || 0;
    const Q = Number(spec.q) || 0;
    const A = Math.pow(10, G / 40);
    const w0 = (2 * Math.PI * f0) / rate;
    const cw = Math.cos(w0);
    const sw = Math.sin(w0);
    const aQ = sw / (2 * Q);
    const aQdB = sw / (2 * Math.pow(10, Q / 20));
    const aS = (sw / 2) * Math.SQRT2; // shelf slope S = 1
    const sA = Math.sqrt(A);
    let b0, b1, b2, a0, a1, a2;
    switch (spec.type) {
      case 'lowpass':
        b0 = (1 - cw) / 2; b1 = 1 - cw; b2 = (1 - cw) / 2;
        a0 = 1 + aQdB; a1 = -2 * cw; a2 = 1 - aQdB;
        break;
      case 'highpass':
        b0 = (1 + cw) / 2; b1 = -(1 + cw); b2 = (1 + cw) / 2;
        a0 = 1 + aQdB; a1 = -2 * cw; a2 = 1 - aQdB;
        break;
      case 'bandpass':
        b0 = aQ; b1 = 0; b2 = -aQ;
        a0 = 1 + aQ; a1 = -2 * cw; a2 = 1 - aQ;
        break;
      case 'lowshelf':
        b0 = A * ((A + 1) - (A - 1) * cw + 2 * aS * sA);
        b1 = 2 * A * ((A - 1) - (A + 1) * cw);
        b2 = A * ((A + 1) - (A - 1) * cw - 2 * aS * sA);
        a0 = (A + 1) + (A - 1) * cw + 2 * aS * sA;
        a1 = -2 * ((A - 1) + (A + 1) * cw);
        a2 = (A + 1) + (A - 1) * cw - 2 * aS * sA;
        break;
      case 'highshelf':
        b0 = A * ((A + 1) + (A - 1) * cw + 2 * aS * sA);
        b1 = -2 * A * ((A - 1) + (A + 1) * cw);
        b2 = A * ((A + 1) + (A - 1) * cw - 2 * aS * sA);
        a0 = (A + 1) - (A - 1) * cw + 2 * aS * sA;
        a1 = 2 * ((A - 1) - (A + 1) * cw);
        a2 = (A + 1) - (A - 1) * cw - 2 * aS * sA;
        break;
      case 'peaking':
        b0 = 1 + aQ * A; b1 = -2 * cw; b2 = 1 - aQ * A;
        a0 = 1 + aQ / A; a1 = -2 * cw; a2 = 1 - aQ / A;
        break;
      case 'notch':
        b0 = 1; b1 = -2 * cw; b2 = 1;
        a0 = 1 + aQ; a1 = -2 * cw; a2 = 1 - aQ;
        break;
      default: // allpass: magnitude 1
        return 0;
    }
    const w = (2 * Math.PI * f) / rate;
    const c1 = Math.cos(w), s1 = Math.sin(w), c2 = Math.cos(2 * w), s2 = Math.sin(2 * w);
    const num = (b0 + b1 * c1 + b2 * c2) ** 2 + (b1 * s1 + b2 * s2) ** 2;
    const den = (a0 + a1 * c1 + a2 * c2) ** 2 + (a1 * s1 + a2 * s2) ** 2;
    return 10 * Math.log10((num || 1e-18) / (den || 1e-18));
  }

  // Summed magnitude in dB of every stage of every band at frequency f.
  function bandsDb(bands, f) {
    let db = 0;
    for (const b of bands) {
      if (!b) continue;
      for (const sp of stageSpecs(b)) db += biquadDb(sp, f, MODE_RESP_RATE);
    }
    return db;
  }

  // Simple sliders -> 6 full EQ bands with the same sound. sectionKind is 'mic' or 'speaker'.
  function simpleToFull(simpleEq, sectionKind) {
    const s = simpleEq || {};
    const gainOf = (k) => Number(s[k]) || 0;
    let bells = SIMPLE_BANDS.filter((b) => b.type === 'bell').map((b) => ({
      type: b.type, freq: b.freq, gain: gainOf(b.key), q: b.q, slope: 12, enabled: true
    }));
    const flat = bells.findIndex((b) => b.gain === 0); // bells are in frequency order
    if (flat >= 0) {
      bells.splice(flat, 1);
    } else {
      // No flat bell: merge the adjacent pair with the nearest gains (tie: the lower pair).
      let best = 0;
      for (let i = 1; i < bells.length - 1; i++) {
        if (Math.abs(bells[i].gain - bells[i + 1].gain) < Math.abs(bells[best].gain - bells[best + 1].gain)) best = i;
      }
      const a = bells[best], b = bells[best + 1];
      bells.splice(best, 2, {
        type: 'bell', freq: Math.sqrt(a.freq * b.freq), gain: (a.gain + b.gain) / 2,
        q: MODE_MERGE_Q, slope: 12, enabled: true
      });
    }
    const airBand = SIMPLE_BANDS.find((b) => b.key === 'air');
    const bands = [
      { type: 'highpass', freq: HPF_FREQ, gain: 0, q: 0.707, slope: 12, enabled: !!s.hpf },
      ...bells,
      { type: airBand.type, freq: airBand.freq, gain: gainOf('air'), q: airBand.q, slope: 12, enabled: true }
    ];
    if (sectionKind === 'speaker') return bands.map((b) => ({ ...b, link: true, r: rOf(b) }));
    return bands;
  }

  // Full EQ -> Simple sliders that give the same level at each SIMPLE_CENTRES frequency.
  function fullToSimple(eq) {
    const ch = channelBands(eq);
    const isHpOn = (b) => !!b && b.enabled && b.type === 'highpass' && Number(b.freq) >= MODE_HPF_MIN_FREQ;
    const hpf = ch.L.some(isHpOn) || ch.R.some(isHpOn);
    const keys = SIMPLE_BANDS.map((b) => b.key);
    const target = {};
    for (const k of keys) {
      target[k] = (bandsDb(ch.L, SIMPLE_CENTRES[k]) + bandsDb(ch.R, SIMPLE_CENTRES[k])) / 2;
    }
    const lo = SIMPLE_GAIN_RANGE[0], hi = SIMPLE_GAIN_RANGE[1];
    const g = {};
    for (const k of keys) g[k] = clamp(target[k], lo, hi);
    const hpStage = { type: 'highpass', freq: HPF_FREQ, gain: 0, q: 0.707, slope: 12, enabled: true };
    // The Simple bands overlap, so solve: move each slider by its error at its centre.
    for (let it = 0; it < MODE_SOLVE_ITERS; it++) {
      const chain = effective({ eqSimple: true, simpleEq: { hpf, ...g }, compSimple: true, simpleComp: SIMPLE_COMP_DEFAULT }).eq;
      if (hpf) chain.push(hpStage);
      const S = {};
      for (const k of keys) S[k] = bandsDb(chain, SIMPLE_CENTRES[k]);
      for (const k of keys) g[k] = clamp(g[k] + target[k] - S[k], lo, hi);
    }
    const out = { ...SIMPLE_EQ_DEFAULT, hpf };
    for (const k of keys) {
      const v = clamp(Math.round(g[k] * 2) / 2, lo, hi);
      out[k] = v === 0 ? 0 : v; // no -0
    }
    return out;
  }

  const COLLAPSE_KEYS = ['micSec', 'micEq', 'micComp', 'spkSec', 'spkEq', 'spkComp'];
  const collapsed = () => Object.fromEntries(COLLAPSE_KEYS.map((k) => [k, false]));

  const clone = (o) => JSON.parse(JSON.stringify(o));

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
      monitor: { enabled: false, deviceId: '', volume: 0.5 },
      shirt: { cut: 'standard', colour: 'slate_blue', accentFollows: true }
    },
    speaker: {
      gate: { enabled: false, threshold: -50 },
      eq: DEFAULT_EQ.map((b) => ({ ...b, link: true, r: rOf(b) })),
      comp: { ...COMP_DEFAULT },
      eqSimple: true,
      simpleEq: { ...SIMPLE_EQ_DEFAULT },
      compSimple: true,
      simpleComp: { ...SIMPLE_COMP_DEFAULT },
      goodies: clone(GOODIES_DEFAULT),
      shirt: { cut: 'cropped_tie', colour: 'burgundy', accentFollows: true }
    }
  };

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

  // Pan matrix of the goodies stage: m[c][o], c = input channel (L 0, R 1), o = output
  // (L 0, R 1). Per input channel with pan p (spec pan law): to the left output
  // min(1, 1 - p), to the right output min(1, 1 + p). Volume and phase flip scale the row.
  function panMatrix(g) {
    return [g.L, g.R].map((ch) => {
      const p = clamp(Number(ch.pan) || 0, GOODIES_PAN_RANGE[0], GOODIES_PAN_RANGE[1]);
      const vol = clamp(Number(ch.volume) || 0, GOODIES_VOL_RANGE_DB[0], GOODIES_VOL_RANGE_DB[1]);
      const k = (ch.phase ? -1 : 1) * dbToLin(vol);
      return [k * Math.min(1, 1 - p), k * Math.min(1, 1 + p)];
    });
  }

  // Full 2x2 gains the goodies stage applies. Off gives identity. Mono (applied last)
  // averages the two outputs after pan, volume and phase, so both outputs carry the same signal.
  function goodiesMatrix(g) {
    if (!g || !g.enabled) return [[1, 0], [0, 1]];
    const m = panMatrix(g);
    if (!g.mono) return m;
    return m.map((row) => {
      const v = MONO_GAIN * (row[0] + row[1]);
      return [v, v];
    });
  }

  // Per-channel bands of an EQ (docs/FLANNELSTRIP-SPEC.md, "Parameters" row
  // eq.band[1..6].r.* / eq.band[1..6].link). L[i] is the band. R[i] is the band when it is
  // linked (link not false, or no r object), else the band with its r fields on top.
  // A band with no link key (the Mic strip, Simple EQ bands) counts as linked.
  function channelBands(eq) {
    const L = [];
    const R = [];
    for (let i = 0; i < BAND_COUNT; i++) {
      const b = eq[i];
      L.push(b);
      R.push(b && b.link === false && isPlain(b.r) ? { ...b, ...b.r } : b);
    }
    return { L, R };
  }

  function level(analyser, buf) {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    return 10 * Math.log10(sum / buf.length + 1e-12);
  }

  // Builds: input -> gate -> 6-band parametric EQ -> compressor -> makeup -> [goodies] -> wet -> out,
  // with a dry path to out for bypass. cfg is one normalized section
  // (settings.mic or settings.speaker): { gate, eq, comp, goodies? }.
  // The goodies stage exists only when cfg.goodies is an object (the Speaker strip).
  // docs/FLANNELSTRIP-SPEC.md, "Parameters" and the pan law paragraph. Goodies chain:
  //   makeup -> gIn -> split(2); per input channel c: phase gain -> volume gain ->
  //   pan gain to L and pan gain to R -> merge(2) -> split(2) -> mono gains (one per
  //   matrix cell) -> merge(2) -> gOn -> wet
  //   makeup -> gOff -> wet   (gOn 1 / gOff 0 when enabled; the reverse routes around the stage)
  // L/R split (Speaker strip only; exists when a cfg.eq band has an r object at build time).
  // docs/FLANNELSTRIP-SPEC.md, "Parameters" row eq.band[1..6].r.* / eq.band[1..6].link:
  //   gate -> hpf -> split(2); output 0 -> stagesL (6 bands x 4 stages) -> merge input 0,
  //   output 1 -> stagesR (6 bands x 4 stages) -> merge input 1; merge(2) -> comp
  //   The split is always there in this mode. A linked band sets the same values on both
  //   cascades, so it sounds as one shared cascade. The Mic strip keeps one cascade.
  function buildChain(ctx, input, cfg) {
    const inAnalyser = ctx.createAnalyser();
    inAnalyser.fftSize = 2048;
    const outAnalyser = ctx.createAnalyser();
    outAnalyser.fftSize = 4096;

    // Keeps a node at 2 channels (Speaker strip).
    const two = (n) => { n.channelCount = 2; n.channelCountMode = 'explicit'; return n; };
    const split = Array.isArray(cfg.eq) && cfg.eq.some((b) => isPlain(b) && isPlain(b.r));

    const gate = ctx.createGain();
    // Simple-EQ high-pass at 100 Hz. Set to all-pass when off.
    const hpf = ctx.createBiquadFilter();
    // stages is the one Mic cascade, or the L cascade in split mode.
    const stages = [];
    for (let i = 0; i < BAND_COUNT * MAX_STAGES; i++) stages.push(ctx.createBiquadFilter());
    const stagesR = [];
    if (split) {
      for (let i = 0; i < BAND_COUNT * MAX_STAGES; i++) stagesR.push(ctx.createBiquadFilter());
    }
    const comp = ctx.createDynamicsCompressor();
    const makeup = ctx.createGain();
    const wet = ctx.createGain();
    const dry = ctx.createGain();
    const out = ctx.createGain();

    // Goodies stage (Speaker strip only). Gains are indexed by the matrix cell they set.
    let goodies = null;
    if (isPlain(cfg.goodies)) {
      const gIn = two(ctx.createGain());
      const gOff = two(ctx.createGain());
      const gOn = two(ctx.createGain());
      two(out);
      const split1 = ctx.createChannelSplitter(2);
      const merge1 = ctx.createChannelMerger(2);
      const split2 = ctx.createChannelSplitter(2);
      const merge2 = ctx.createChannelMerger(2);
      goodies = { gOn, gOff, phase: [], vol: [], pan: [[], []], mono: [[], []] };
      makeup.connect(gIn);
      gIn.connect(split1);
      for (let c = 0; c < 2; c++) {
        const ph = ctx.createGain();
        const vo = ctx.createGain();
        split1.connect(ph, c, 0);
        ph.connect(vo);
        goodies.phase.push(ph);
        goodies.vol.push(vo);
        for (let o = 0; o < 2; o++) {
          const pg = ctx.createGain();
          vo.connect(pg);
          pg.connect(merge1, 0, o);
          goodies.pan[c].push(pg);
        }
      }
      merge1.connect(split2);
      for (let c = 0; c < 2; c++) {
        for (let o = 0; o < 2; o++) {
          const mg = ctx.createGain();
          split2.connect(mg, c, 0);
          mg.connect(merge2, 0, o);
          goodies.mono[c].push(mg);
        }
      }
      merge2.connect(gOn);
      gOn.connect(wet);
      makeup.connect(gOff);
      gOff.connect(wet);
    } else {
      makeup.connect(wet);
    }

    input.connect(inAnalyser);
    input.connect(gate);
    gate.connect(hpf);
    if (split) {
      // EQ split nodes are made after the goodies nodes, so the goodies keep the first merger indices.
      two(gate);
      two(hpf);
      two(comp);
      const eqSplit = ctx.createChannelSplitter(2);
      const eqMerge = ctx.createChannelMerger(2);
      hpf.connect(eqSplit);
      eqSplit.connect(stages[0], 0, 0);
      eqSplit.connect(stagesR[0], 1, 0);
      for (let i = 0; i < stages.length - 1; i++) {
        stages[i].connect(stages[i + 1]);
        stagesR[i].connect(stagesR[i + 1]);
      }
      stages[stages.length - 1].connect(eqMerge, 0, 0);
      stagesR[stagesR.length - 1].connect(eqMerge, 0, 1);
      eqMerge.connect(comp);
    } else {
      hpf.connect(stages[0]);
      for (let i = 0; i < stages.length - 1; i++) stages[i].connect(stages[i + 1]);
      stages[stages.length - 1].connect(comp);
    }
    comp.connect(makeup);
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

    function setCascade(nodes, eq) {
      eq.forEach((b, i) => {
        // A disabled band, or an unused stage, is all-pass, which leaves the signal unchanged.
        stageSpecs(b).forEach((sp, s) => {
          const n = nodes[i * MAX_STAGES + s];
          n.type = sp.type;
          n.frequency.value = sp.freq;
          n.Q.value = sp.q;
          n.gain.value = sp.gain;
        });
      });
    }

    // In split mode L and R come from channelBands, so a link change works live with no rebuild.
    function applyEq(eq) {
      if (!split) {
        setCascade(stages, eq);
        return;
      }
      const ch = channelBands(eq);
      setCascade(stages, ch.L);
      setCascade(stagesR, ch.R);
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
      if (goodies && isPlain(c.goodies)) applyGoodies(c.goodies);
    }

    // Sets every goodies gain from the settings. Same math as panMatrix and goodiesMatrix.
    function applyGoodies(g) {
      const on = !!g.enabled;
      goodies.gOn.gain.value = on ? 1 : 0;
      goodies.gOff.gain.value = on ? 0 : 1;
      [g.L, g.R].forEach((ch, c) => {
        const vol = clamp(Number(ch.volume) || 0, GOODIES_VOL_RANGE_DB[0], GOODIES_VOL_RANGE_DB[1]);
        const p = clamp(Number(ch.pan) || 0, GOODIES_PAN_RANGE[0], GOODIES_PAN_RANGE[1]);
        goodies.phase[c].gain.value = ch.phase ? -1 : 1;
        goodies.vol[c].gain.value = dbToLin(vol);
        goodies.pan[c][0].gain.value = Math.min(1, 1 - p);
        goodies.pan[c][1].gain.value = Math.min(1, 1 + p);
        for (let o = 0; o < 2; o++) {
          goodies.mono[c][o].gain.value = g.mono ? MONO_GAIN : (c === o ? 1 : 0);
        }
      });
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

  // Shirt art. Names match the files in extension/assets/shirts and extension/assets/icons.
  const SHIRT_CUTS = ['standard', 'cropped_tie'];
  const SHIRT_COLOURS = ['slate_blue', 'burgundy', 'mustard', 'dusty_rose', 'washed_black'];
  const SHIRT_HUES = {
    slate_blue: '#4a5f7a', burgundy: '#7a2634', mustard: '#d9a21b',
    dusty_rose: '#c98a8e', washed_black: '#3b3b3d'
  };

  // Accent from a shirt colour. Pure: no DOM, no storage.
  const MIN_CONTRAST = 4.5; // PLACEHOLDER (owner to set)
  const GREY_SAT_MIN = 0.12; // PLACEHOLDER (owner to set)
  const L_STEP = 0.01; // PLACEHOLDER (owner to set)
  const SLATE_ACCENT = { dark: '#8fa9cc', light: '#3d5a80' };
  const SLATE_INK = { dark: '#11151a', light: '#ffffff' }; // same as --accent-slate-ink in popup.css

  function hexToRgb(hex) {
    let h = String(hex).replace('#', '');
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    const l = (mx + mn) / 2;
    let h = 0, s = 0;
    if (d > 0) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (mx === r) h = ((g - b) / d + 6) % 6;
      else if (mx === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }
  function hslToRgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    const k = Math.floor((((h % 360) + 360) % 360) / 60);
    const [r, g, b] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][k];
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
  }
  function relLuminance(hex) {
    const [r, g, b] = hexToRgb(hex).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrastRatio(hexA, hexB) {
    const a = relLuminance(hexA), b = relLuminance(hexB);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }
  function shirtAccent(hex, theme) {
    const t = theme === 'light' ? 'light' : 'dark';
    const [baseH, baseS, baseL] = rgbToHsl(hexToRgb(SLATE_ACCENT[t]));
    const [h, s] = rgbToHsl(hexToRgb(hex));
    const hue = s < GREY_SAT_MIN ? baseH : h;
    const ink = SLATE_INK[t];
    let l = baseL;
    let out = rgbToHex(hslToRgb(hue, baseS, l));
    while (contrastRatio(out, ink) < MIN_CONTRAST && (t === 'light' ? l > 0 : l < 1)) {
      l = t === 'light' ? Math.max(0, l - L_STEP) : Math.min(1, l + L_STEP);
      out = rgbToHex(hslToRgb(hue, baseS, l));
    }
    return out;
  }

  root.PrePresenter = {
    BAND_COUNT,
    logBins,
    responseDb,
    effective,
    simpleToFull,
    fullToSimple,
    compSimpleToFull,
    compFullToSimple,
    SIMPLE_CENTRES,
    bandsDb,
    simpleCompParams,
    goodiesMatrix,
    panMatrix,
    channelBands,
    GOODIES_DEFAULT,
    SIMPLE_BANDS,
    COLLAPSE_KEYS,
    BAND_TYPES,
    BAND_OPTIONS,
    HISTORY_MS,
    HISTORY_LEN,
    SHIRT_CUTS,
    SHIRT_COLOURS,
    SHIRT_HUES,
    shirtAccent,
    contrastRatio,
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
      // Speaker bands saved without an r object (0.1.3) get r as a copy of their own left
      // settings, not of the default band (docs/FLANNELSTRIP-SPEC.md, "Parameters": "as left band").
      const saved = isPlain(s) && isPlain(s.speaker) && Array.isArray(s.speaker.eq) ? s.speaker.eq : [];
      out.speaker.eq.forEach((b, i) => {
        const sb = saved[i];
        if (!(isPlain(sb) && isPlain(sb.r))) b.r = rOf(b);
      });
      for (const sec of ['mic', 'speaker']) {
        const sh = out[sec].shirt;
        if (!SHIRT_CUTS.includes(sh.cut)) sh.cut = DEFAULTS[sec].shirt.cut;
        if (!SHIRT_COLOURS.includes(sh.colour)) sh.colour = DEFAULTS[sec].shirt.colour;
      }
      return out;
    },
    buildChain
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
