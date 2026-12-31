// Tests that the Mic strip stays splitless and stripped: no goodies, no L/R link or r, and the
// same node graph as 0.1.3 (gate, hpf, 24 cascade stages, compressor, makeup, wet, dry, out).
// Source order: git show v0.1.3:extension/shared/audio-chain.js, lines 180-207.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Same node order as the 0.1.3 mic chain: 2 analysers, gate, hpf, 6 bands x 4 stages, compressor,
// makeup, wet, dry, out. No splitter and no merger.
const EXPECTED_MIC_NODES = [
  'analyser', 'analyser', 'gain', 'biquad',
  'biquad', 'biquad', 'biquad', 'biquad', 'biquad', 'biquad', 'biquad', 'biquad',
  'biquad', 'biquad', 'biquad', 'biquad', 'biquad', 'biquad', 'biquad', 'biquad',
  'biquad', 'biquad', 'biquad', 'biquad', 'biquad', 'biquad', 'biquad', 'biquad',
  'compressor', 'gain', 'gain', 'gain', 'gain'
];

// Values from the vm context have other prototypes. A JSON round trip makes them plain.
const plain = (v) => JSON.parse(JSON.stringify(v));
const R_KEYS = ['type', 'freq', 'gain', 'q', 'slope', 'enabled'];
const leftFields = (b) => Object.fromEntries(R_KEYS.map((k) => [k, b[k]]));

// Same loader as tests/lr-split.test.mjs (loadWithTimers), without importing tests/load-chain.mjs.
function loadWithTimers() {
  const path = resolve(ROOT, 'extension', 'shared', 'audio-chain.js');
  const sandbox = { setInterval, clearInterval };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(path, 'utf8'), sandbox, { filename: path });
  return sandbox.PrePresenter;
}

// Same stub as stubContext() in tests/lr-split.test.mjs, plus a log of each node type as it is created.
function stubContext(log) {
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
  const make = (type) => { log.push(type); return node(); };
  return {
    sampleRate: 48000, currentTime: 0,
    createGain: () => make('gain'),
    createAnalyser: () => make('analyser'),
    createBiquadFilter: () => make('biquad'),
    createDynamicsCompressor: () => make('compressor'),
    createChannelSplitter: () => make('splitter'),
    createChannelMerger: () => make('merger')
  };
}

function node0() {
  return { connect() {}, disconnect() {} };
}

test('defaults: mic has no goodies, and no mic band has link or r', () => {
  const PP = loadWithTimers();
  const d = plain(PP.defaults());
  assert.equal('goodies' in d.mic, false);
  for (const b of d.mic.eq) {
    assert.equal('link' in b, false);
    assert.equal('r' in b, false);
  }
});

test('normalize: a saved mic with goodies and band link/r is stripped to the splitless shape', () => {
  const PP = loadWithTimers();
  const s = plain(PP.defaults());
  s.mic.goodies = {
    enabled: true,
    L: { pan: -1, volume: 0, phase: false },
    R: { pan: 1, volume: 0, phase: false },
    mono: false
  };
  for (const b of s.mic.eq) {
    b.link = false;
    b.r = leftFields(b);
  }
  const n = plain(PP.normalize(s));
  assert.equal('goodies' in n.mic, false);
  for (const b of n.mic.eq) {
    assert.equal('link' in b, false);
    assert.equal('r' in b, false);
  }
});

test('graph: mic node types match 0.1.3 in order, with no splitter or merger', () => {
  const PP = loadWithTimers();
  const log = [];
  let chain = null;
  try {
    chain = PP.buildChain(stubContext(log), node0(), PP.defaults().mic);
    assert.deepEqual(log, EXPECTED_MIC_NODES);
    assert.equal(log.includes('splitter'), false);
    assert.equal(log.includes('merger'), false);
  } finally {
    if (chain) chain.dispose();
  }
});

test('popup.html: the Mic section has its EQ and no goodies or link control', () => {
  const html = readFileSync(resolve(ROOT, 'extension', 'popup', 'popup.html'), 'utf8');
  const start = html.indexOf('data-box="micSec"');
  assert.notEqual(start, -1, 'data-box="micSec" not found');
  const end = html.indexOf('</section>', start);
  assert.notEqual(end, -1, 'no </section> after data-box="micSec"');
  const micSec = html.slice(start, end);
  assert.ok(micSec.includes('id="micEq"'), 'micEq not found in the Mic section');
  assert.doesNotMatch(micSec, /goodies|link/i);
});
