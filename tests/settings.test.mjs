import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPrePresenter } from './load-chain.mjs';

const PP = loadPrePresenter();

test('defaults() has the top-level keys bypass, ui, mic and speaker', () => {
  const d = PP.defaults();
  assert.deepEqual(Object.keys(d).sort(), ['bypass', 'mic', 'speaker', 'ui'].sort());
});

test('defaults() gives mic and speaker EQ with BAND_COUNT bands', () => {
  const d = PP.defaults();
  assert.equal(d.mic.eq.length, PP.BAND_COUNT);
  assert.equal(d.speaker.eq.length, PP.BAND_COUNT);
});

test('defaults() gate state: mic on, speaker off', () => {
  const d = PP.defaults();
  assert.equal(d.mic.gate.enabled, true);
  assert.equal(d.speaker.gate.enabled, false);
});

// A 0.1.3 settings object: the full EQ and compressor, with no eqSimple or compSimple keys.
function fixture013() {
  const s = PP.defaults();
  for (const sec of ['mic', 'speaker']) {
    delete s[sec].eqSimple;
    delete s[sec].compSimple;
  }
  s.mic.comp.threshold = -30; // default is -24
  s.speaker.comp.threshold = -18; // default is -24
  return s;
}

test('normalize() keeps every changed 0.1.3 value', () => {
  const out = PP.normalize(fixture013());
  assert.equal(out.mic.comp.threshold, -30);
  assert.equal(out.speaker.comp.threshold, -18);
});

test('normalize() sets eqSimple and compSimple to false for a 0.1.3 fixture', () => {
  const out = PP.normalize(fixture013());
  assert.equal(out.mic.eqSimple, false);
  assert.equal(out.mic.compSimple, false);
  assert.equal(out.speaker.eqSimple, false);
  assert.equal(out.speaker.compSimple, false);
});
