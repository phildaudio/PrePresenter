// Mode carry: Simple EQ <-> Parametric EQ keeps the sound.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadPrePresenter } from './load-chain.mjs';

const PP = loadPrePresenter();
const SLIDERS = ['bass', 'body', 'honky', 'clarity', 'consonants', 'air'];
const BELLS = ['bass', 'body', 'honky', 'clarity', 'consonants'];
const SIMPLE_EQ_DEFAULT = { hpf: false, bass: 0, body: 0, honky: 0, clarity: 0, consonants: 0, air: 0 };
const R_KEYS = ['type', 'freq', 'gain', 'q', 'slope', 'enabled'];
const rOf = (b) => Object.fromEntries(R_KEYS.map((k) => [k, b[k]]));
const plain = (o) => JSON.parse(JSON.stringify(o));

// Deterministic fixtures: gains on the 0.5 dB grid from -12 to +12, at least one flat bell.
function fixtures() {
  let seed = 11;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const grid = () => Math.round(rnd() * 48) / 2 - 12;
  const out = [];
  for (const hpf of [false, true]) {
    // Edge cases: extremes with one flat bell in each slot.
    for (const flatKey of BELLS) {
      for (const sign of [-1, 1]) {
        const s = { hpf };
        for (const k of SLIDERS) s[k] = 12 * sign;
        s[flatKey] = 0;
        out.push(s);
        const alt = { hpf };
        SLIDERS.forEach((k, i) => { alt[k] = (i % 2 ? 12 : -12) * sign; });
        alt[flatKey] = 0;
        out.push(alt);
      }
    }
    for (let n = 0; n < 60; n++) {
      const s = { hpf };
      for (const k of SLIDERS) s[k] = grid();
      s[BELLS[Math.floor(rnd() * BELLS.length)]] = 0;
      out.push(s);
    }
  }
  return out;
}

test('round trip from Simple keeps each slider within 0.5 dB and keeps hpf', () => {
  let worst = 0;
  let worstCase = null;
  for (const kind of ['mic', 'speaker']) {
    for (const s of fixtures()) {
      const back = PP.fullToSimple(PP.simpleToFull(s, kind));
      assert.equal(back.hpf, s.hpf, `hpf for ${JSON.stringify(s)} (${kind})`);
      for (const k of SLIDERS) {
        const err = Math.abs(back[k] - s[k]);
        if (err > worst) { worst = err; worstCase = { kind, s, back }; }
        assert.ok(err <= 0.5, `${k}: ${s[k]} -> ${back[k]} for ${JSON.stringify(s)} (${kind})`);
      }
    }
  }
  console.log(`mode-carry: largest round-trip error ${worst} dB${worstCase ? ' ' + JSON.stringify(worstCase) : ''}`);
});

test('flat: default full EQ gives flat Simple, default Simple gives flat full EQ', () => {
  const d = PP.defaults();
  for (const eq of [d.mic.eq, d.speaker.eq]) {
    assert.deepEqual(plain(PP.fullToSimple(eq)), SIMPLE_EQ_DEFAULT);
  }
  for (const kind of ['mic', 'speaker']) {
    const bands = PP.simpleToFull(SIMPLE_EQ_DEFAULT, kind);
    assert.equal(bands.length, 6);
    for (const b of bands) assert.equal(b.gain, 0);
    assert.equal(bands[0].enabled, false);
  }
});

test('merge: five bells not flat gives 6 bands with the right types', () => {
  const s = { hpf: true, bass: 3, body: -2, honky: 4, clarity: 4.5, consonants: -6, air: 2 };
  const bands = PP.simpleToFull(s, 'mic');
  assert.equal(bands.length, 6);
  assert.equal(bands[0].type, 'highpass');
  for (let i = 1; i <= 4; i++) assert.equal(bands[i].type, 'bell');
  assert.equal(bands[5].type, 'highshelf');
  // honky and clarity have the nearest gains: one bell at their geometric mean.
  assert.ok(Math.abs(bands[3].freq - Math.sqrt(800 * 2500)) < 1e-9);
  assert.equal(bands[3].gain, 4.25);
  for (const b of bands) assert.equal(b.slope, 12);
});

test('mic bands have no link or r; speaker bands are linked with r = rOf(band)', () => {
  const s = { hpf: true, bass: 3, body: 0, honky: -4, clarity: 2, consonants: 1, air: -3 };
  for (const b of PP.simpleToFull(s, 'mic')) {
    assert.ok(!('link' in b), 'mic band has link');
    assert.ok(!('r' in b), 'mic band has r');
  }
  for (const b of PP.simpleToFull(s, 'speaker')) {
    assert.equal(b.link, true);
    assert.deepEqual(plain(b.r), plain(rOf(b)));
  }
});

test('unlinked speaker: an r gain different from L gives the mean of L and R', () => {
  const s = { ...SIMPLE_EQ_DEFAULT, bass: 8 };
  const eq = PP.simpleToFull(s, 'speaker');
  const i = eq.findIndex((b) => b.type === 'bell' && b.freq === 200);
  eq[i].link = false;
  eq[i].r.gain = 0;
  const got = PP.fullToSimple(eq);
  assert.ok(Math.abs(got.bass - 4) <= 0.5, `bass ${got.bass}`);
  const mean = PP.fullToSimple(PP.simpleToFull({ ...SIMPLE_EQ_DEFAULT, bass: 4 }, 'speaker'));
  assert.ok(Math.abs(got.bass - mean.bass) <= 0.5, `bass ${got.bass} vs ${mean.bass}`);
});

test('hpf rule: an enabled high-pass at 59 Hz gives false, at 60 Hz gives true', () => {
  for (const kind of ['mic', 'speaker']) {
    const eq = PP.defaults()[kind].eq;
    eq[0].enabled = true;
    eq[0].freq = 59;
    assert.equal(PP.fullToSimple(eq).hpf, false);
    eq[0].freq = 60;
    assert.equal(PP.fullToSimple(eq).hpf, true);
  }
  // R of an unlinked speaker band counts too.
  const eq = PP.defaults().speaker.eq;
  eq[0].link = false;
  eq[0].r.enabled = true;
  eq[0].r.freq = 60;
  assert.equal(PP.fullToSimple(eq).hpf, true);
});

test('biquad math: a bell gives its gain at its centre', () => {
  for (const g of [-12, -3, 0, 6, 12]) {
    const db = PP.bandsDb([{ type: 'bell', freq: 1000, gain: g, q: 1, slope: 12, enabled: true }], 1000);
    assert.ok(Math.abs(db - g) < 1e-6, `${g} -> ${db}`);
  }
});

// Compressor mode carry.
test('comp: Simple to Full to Simple keeps amount within 0.01, autoGain kept', () => {
  for (const autoGain of [true, false]) {
    for (let i = 0; i <= 100; i++) {
      const sc = { amount: i / 100, autoGain };
      const back = PP.compFullToSimple(PP.compSimpleToFull(sc), sc);
      assert.ok(Math.abs(back.amount - sc.amount) <= 0.01, `${sc.amount} -> ${back.amount}`);
      assert.equal(back.autoGain, autoGain);
      assert.deepEqual(Object.keys(back).sort(), ['amount', 'autoGain']);
    }
  }
});

test('comp: Simple to Full equals simpleCompParams apart from makeup, makeup on the 0.5 grid', () => {
  for (const autoGain of [true, false]) {
    for (let i = 0; i <= 100; i++) {
      const sc = { amount: i / 100, autoGain };
      const raw = PP.simpleCompParams(sc);
      const full = PP.compSimpleToFull(sc);
      assert.deepEqual(Object.keys(full).sort(), ['attack', 'makeup', 'ratio', 'release', 'threshold']);
      for (const k of ['threshold', 'ratio', 'attack', 'release']) assert.equal(full[k], raw[k], k);
      assert.equal(full.makeup % 0.5, 0, `makeup ${full.makeup}`);
      assert.ok(Math.abs(full.makeup - raw.makeup) <= 0.25, `makeup ${full.makeup} vs ${raw.makeup}`);
    }
  }
});

test('comp: Full to Simple keeps autoGain and clamps out-of-range input', () => {
  const base = { attack: 0.01, release: 0.25, makeup: 0 };
  for (const autoGain of [true, false]) {
    const sc = { amount: 0.3, autoGain };
    assert.equal(PP.compFullToSimple({ ...base, threshold: -60, ratio: 20 }, sc).amount, 1);
    assert.equal(PP.compFullToSimple({ ...base, threshold: 0, ratio: 1 }, sc).amount, 0);
    assert.equal(PP.compFullToSimple({ ...base, threshold: -24, ratio: 3 }, sc).autoGain, autoGain);
  }
});

test('comp: helpers do not change their input and give equal results twice', () => {
  const sc = { amount: 0.37, autoGain: true };
  const comp = { threshold: -30, ratio: 5.5, attack: 0.02, release: 0.4, makeup: 3 };
  const scBefore = plain(sc);
  const compBefore = plain(comp);
  const a = plain(PP.compSimpleToFull(sc));
  assert.deepEqual(plain(sc), scBefore);
  assert.deepEqual(plain(PP.compSimpleToFull(sc)), a);
  const b = plain(PP.compFullToSimple(comp, sc));
  assert.deepEqual(plain(comp), compBefore);
  assert.deepEqual(plain(sc), scBefore);
  assert.deepEqual(plain(PP.compFullToSimple(comp, sc)), b);
});

test('comp: auto gain curve gives 0 / 1 / 2.5 / 4 dB and makeup never decreases as amount rises', () => {
  const makeup = (amount, autoGain = true) => PP.simpleCompParams({ amount, autoGain }).makeup;
  const near = (got, want) => assert.ok(Math.abs(got - want) <= 1e-9, `${got} vs ${want}`);
  near(makeup(0.25), 1);
  near(makeup(0.5), 2.5);
  near(makeup(0.75), 4);
  near(makeup(0.375), 1.75);
  assert.equal(makeup(0.5, false), 0);
  let prev = -Infinity;
  for (let i = 0; i <= 100; i++) {
    const m = makeup(i / 100);
    assert.ok(m >= prev, `makeup fell at amount ${i / 100}: ${m} < ${prev}`);
    prev = m;
  }
});
