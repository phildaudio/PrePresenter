// Tests for the Speaker goodies stage. Contract: docs/FLANNELSTRIP-SPEC.md
// ("Parameters" table and the pan law paragraph).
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
const spec = () => ({
  enabled: false,
  L: { pan: -1, volume: 0, phase: false },
  R: { pan: 1, volume: 0, phase: false },
  mono: false
});
const goodies = (over = {}) => ({ ...spec(), enabled: true, ...over });
const matrix = (g) => plain(PP.goodiesMatrix(g));
function assertMatrix(actual, expected) {
  assert.equal(actual.length, 2);
  for (let c = 0; c < 2; c++) {
    for (let o = 0; o < 2; o++) {
      assert.ok(Math.abs(actual[c][o] - expected[c][o]) < EPS, `m[${c}][${o}] = ${actual[c][o]}, want ${expected[c][o]}`);
    }
  }
}

test('defaults: speaker has the spec goodies, mic has none', () => {
  const d = PP.defaults();
  assert.deepEqual(plain(d.speaker.goodies), spec());
  assert.equal(d.mic.goodies, undefined);
  assert.deepEqual(plain(PP.GOODIES_DEFAULT), spec());
});

test('normalize: 0.1.3 settings without goodies get the spec default on the speaker only', () => {
  const old = {
    bypass: false,
    mic: { gate: { enabled: true, threshold: -45 } },
    speaker: { gate: { enabled: false, threshold: -50 } }
  };
  const n = PP.normalize(old);
  assert.deepEqual(plain(n.speaker.goodies), spec());
  assert.equal(n.mic.goodies, undefined);
  assert.equal(n.mic.gate.threshold, -45);
});

test('identity: default and enabled-with-defaults are both identity', () => {
  assertMatrix(matrix(spec()), [[1, 0], [0, 1]]);
  assertMatrix(matrix(goodies()), [[1, 0], [0, 1]]);
});

test('hard pan: L pan +1 sends all to the right, pan 0 sends to both', () => {
  assertMatrix(matrix(goodies({ L: { pan: 1, volume: 0, phase: false } })), [[0, 1], [0, 1]]);
  assertMatrix(matrix(goodies({ L: { pan: 0, volume: 0, phase: false } })), [[1, 1], [0, 1]]);
});

test('volume: -6.0206 dB is about 0.5, and out-of-range values clamp', () => {
  const row = (v) => matrix(goodies({ L: { pan: -1, volume: v, phase: false } }))[0][0];
  assert.ok(Math.abs(row(-6.0206) - 0.5) < 1e-4);
  assert.ok(Math.abs(row(-100) - Math.pow(10, -24 / 20)) < EPS);
  assert.ok(Math.abs(row(100) - Math.pow(10, 6 / 20)) < EPS);
});

test('phase flip: L.phase negates row L and leaves row R', () => {
  assertMatrix(matrix(goodies({ L: { pan: -1, volume: 0, phase: true } })), [[-1, 0], [0, 1]]);
});

test('mono sum: averages L and R after pan', () => {
  assertMatrix(matrix(goodies({ mono: true })), [[0.5, 0.5], [0.5, 0.5]]);
  assertMatrix(
    matrix(goodies({ mono: true, L: { pan: 1, volume: 0, phase: false }, R: { pan: 1, volume: 0, phase: false } })),
    [[0.5, 0.5], [0.5, 0.5]]
  );
});

// Graph check. load-chain.mjs gives the chain no timers, and buildChain uses setInterval,
// so this test loads the file in its own context with the timers added.
function loadWithTimers() {
  const path = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'shared', 'audio-chain.js');
  const sandbox = { setInterval, clearInterval };
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(path, 'utf8'), sandbox, { filename: path });
  return sandbox.PrePresenter;
}

function stubContext() {
  const count = { splitter: 0, merger: 0 };
  const mergers = [];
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
    count, mergers, sampleRate: 48000, currentTime: 0,
    createGain: () => node(),
    createAnalyser: () => node(),
    createBiquadFilter: () => node(),
    createDynamicsCompressor: () => node(),
    createChannelSplitter: () => { count.splitter++; return node(); },
    createChannelMerger: () => { count.merger++; const m = node(); mergers.push(m); return m; }
  };
}

test('graph: speaker builds 3 splitters and 3 mergers more than mic (2 goodies + 1 L/R EQ split, item 4); enabled false sets gOn to 0', () => {
  const P = loadWithTimers();
  const d = P.defaults();
  const chains = [];
  try {
    const micCtx = stubContext();
    chains.push(P.buildChain(micCtx, node0(), d.mic));
    const spkCtx = stubContext();
    chains.push(P.buildChain(spkCtx, node0(), d.speaker));
    assert.equal(spkCtx.count.splitter - micCtx.count.splitter, 3);
    assert.equal(spkCtx.count.merger - micCtx.count.merger, 3);
    // gOn is the node the second merger feeds.
    const gOn = spkCtx.mergers[1].targets[0];
    assert.equal(gOn.gain.value, 0);

    const on = P.defaults().speaker;
    on.goodies.enabled = true;
    const onCtx = stubContext();
    chains.push(P.buildChain(onCtx, node0(), on));
    assert.equal(onCtx.mergers[1].targets[0].gain.value, 1);
  } finally {
    chains.forEach((c) => c.dispose());
  }
});

function node0() {
  return { connect() {}, disconnect() {} };
}
