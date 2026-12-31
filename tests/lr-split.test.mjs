// Tests for the Speaker L/R split. Contract: docs/FLANNELSTRIP-SPEC.md ("Parameters" row
// eq.band[1..6].r.* / eq.band[1..6].link: as left band, link on by default).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPrePresenter } from './load-chain.mjs';

const EPS = 1e-9; // PLACEHOLDER (owner to set)

const PP = loadPrePresenter();
// Values from the vm context have other prototypes. A JSON round trip makes them plain.
const plain = (v) => JSON.parse(JSON.stringify(v));
const R_KEYS = ['type', 'freq', 'gain', 'q', 'slope', 'enabled'];
const leftFields = (b) => Object.fromEntries(R_KEYS.map((k) => [k, b[k]]));
const MAX_STAGES = 4; // same as MAX_STAGES in shared/audio-chain.js

test('defaults: speaker bands are linked with r = left fields; mic bands have no link or r', () => {
  const d = plain(PP.defaults());
  assert.equal(d.speaker.eq.length, PP.BAND_COUNT);
  for (const b of d.speaker.eq) {
    assert.equal(b.link, true);
    assert.deepEqual(b.r, leftFields(b));
  }
  for (const b of d.mic.eq) {
    assert.equal('link' in b, false);
    assert.equal('r' in b, false);
  }
});

test('normalize: 0.1.3 speaker bands get link true and r as a copy of their own left band', () => {
  const band = (type, freq, q, enabled) => ({ type, freq, gain: 0, q, slope: 12, enabled });
  const eq013 = () => [
    band('highpass', 90, 0.707, false),
    { ...band('bell', 300, 2, true), gain: 3 },
    band('bell', 800, 1, true),
    band('bell', 2500, 1, true),
    band('bell', 6000, 1, true),
    band('highshelf', 10000, 0.707, true)
  ];
  const old = {
    bypass: false,
    mic: { gate: { enabled: true, threshold: -45 }, eq: eq013() },
    speaker: { gate: { enabled: false, threshold: -50 }, eq: eq013() }
  };
  const n = plain(PP.normalize(old));
  for (const b of n.speaker.eq) {
    assert.equal(b.link, true);
    assert.deepEqual(b.r, leftFields(b));
  }
  assert.equal(n.speaker.eq[1].freq, 300);
  assert.equal(n.speaker.eq[1].r.freq, 300);
  assert.equal(n.speaker.eq[1].r.gain, 3);
  for (const b of n.mic.eq) {
    assert.equal('link' in b, false);
    assert.equal('r' in b, false);
  }
});

test('normalize: a saved unlinked band keeps its own r', () => {
  const s = plain(PP.defaults());
  s.speaker.eq[2].link = false;
  s.speaker.eq[2].r.freq = 1000;
  const n = plain(PP.normalize(s));
  assert.equal(n.speaker.eq[2].link, false);
  assert.equal(n.speaker.eq[2].r.freq, 1000);
  assert.equal(n.speaker.eq[2].freq, 800);
});

test('channelBands: linked band gives R = L; unlinked band uses r on R only', () => {
  const eq = plain(PP.defaults()).speaker.eq;
  eq[2].link = false;
  eq[2].r.freq = 1000;
  const { L, R } = plain(PP.channelBands(eq));
  assert.equal(L.length, PP.BAND_COUNT);
  assert.equal(R.length, PP.BAND_COUNT);
  for (let i = 0; i < PP.BAND_COUNT; i++) {
    assert.deepEqual(L[i], eq[i]);
    if (i !== 2) assert.deepEqual(R[i], L[i]);
  }
  assert.equal(R[2].freq, 1000);
  assert.equal(L[2].freq, 800);
  // A band with no link key (Simple EQ, Mic) counts as linked.
  const mic = plain(PP.defaults()).mic.eq;
  const m = plain(PP.channelBands(mic));
  assert.deepEqual(m.R, m.L);
});

// Graph check. Same pattern as tests/goodies.test.mjs: load the file in its own context with timers.
function loadWithTimers() {
  const path = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'shared', 'audio-chain.js');
  const sandbox = { setInterval, clearInterval };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(path, 'utf8'), sandbox, { filename: path });
  return sandbox.PrePresenter;
}

function stubContext() {
  const count = { splitter: 0, merger: 0, biquad: 0 };
  const biquads = [];
  const param = () => ({ value: 0, setTargetAtTime() {} });
  const node = (extra = {}) => ({
    targets: [],
    connect(t) { this.targets.push(t); return t; },
    disconnect() {},
    gain: param(), frequency: param(), Q: param(), detune: param(),
    threshold: param(), ratio: param(), attack: param(), release: param(),
    getFloatTimeDomainData() {}, getFloatFrequencyData() {},
    fftSize: 0, frequencyBinCount: 64,
    ...extra
  });
  return {
    count, biquads, sampleRate: 48000, currentTime: 0,
    createGain: () => node(),
    createAnalyser: () => node(),
    createBiquadFilter: () => { count.biquad++; const b = node(); biquads.push(b); return b; },
    createDynamicsCompressor: () => node(),
    createChannelSplitter: () => { count.splitter++; return node(); },
    createChannelMerger: () => { count.merger++; return node(); }
  };
}

function node0() {
  return { connect() {}, disconnect() {} };
}

test('graph: speaker builds two cascades and one more split/merge pair; unlinked band sets R only', () => {
  const P = loadWithTimers();
  const d = P.defaults();
  const cascade = P.BAND_COUNT * MAX_STAGES;
  const chains = [];
  try {
    const micCtx = stubContext();
    chains.push(P.buildChain(micCtx, node0(), d.mic));
    const spkCtx = stubContext();
    chains.push(P.buildChain(spkCtx, node0(), d.speaker));
    // Both counts include the hpf biquad.
    assert.equal(micCtx.count.biquad, cascade + 1);
    assert.equal(spkCtx.count.biquad, 2 * cascade + 1);
    // 2 for the goodies, 1 for the EQ split.
    assert.equal(spkCtx.count.splitter - micCtx.count.splitter, 3);
    assert.equal(spkCtx.count.merger - micCtx.count.merger, 3);

    // Band 3 (index 2) unlinked, R freq 1000. Biquad order: hpf, stagesL, stagesR.
    const s = P.defaults().speaker;
    s.eqSimple = false;
    s.eq[2].link = false;
    s.eq[2].r.freq = 1000;
    const ctx = stubContext();
    const chain = P.buildChain(ctx, node0(), s);
    chains.push(chain);
    const firstL = ctx.biquads[1 + 2 * MAX_STAGES];
    const firstR = ctx.biquads[1 + cascade + 2 * MAX_STAGES];
    assert.ok(Math.abs(firstR.frequency.value - 1000) < EPS);
    assert.ok(Math.abs(firstL.frequency.value - 800) < EPS);

    // Link again through update(): both cascades get the left freq with no rebuild.
    s.eq[2].link = true;
    chain.update(s);
    assert.ok(Math.abs(firstR.frequency.value - 800) < EPS);
    assert.ok(Math.abs(firstL.frequency.value - 800) < EPS);
  } finally {
    chains.forEach((c) => c.dispose());
  }
});
