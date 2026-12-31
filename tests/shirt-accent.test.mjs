import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPrePresenter } from './load-chain.mjs';

const PP = loadPrePresenter();
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'assets');
const INK = { dark: '#11151a', light: '#ffffff' };
const SLATE = { dark: '#8fa9cc', light: '#3d5a80' };
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

test('accent has contrast >= 4.5 with ink for each colour and theme', () => {
  for (const c of PP.SHIRT_COLOURS) {
    for (const theme of ['dark', 'light']) {
      const acc = PP.shirtAccent(PP.SHIRT_HUES[c], theme);
      const cr = PP.contrastRatio(acc, INK[theme]);
      console.log(`contrast ${c} ${theme} ${acc} ${cr.toFixed(2)}`);
      assert.ok(cr >= 4.5, `${c} ${theme} ${acc} ${cr}`);
    }
  }
});

test('slate hue gives the base accent within 1 step per channel', () => {
  for (const theme of ['dark', 'light']) {
    const got = rgb(PP.shirtAccent(PP.SHIRT_HUES.slate_blue, theme));
    const want = rgb(SLATE[theme]);
    got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 1, `${theme} ch${i} ${v} vs ${want[i]}`));
  }
});

test('washed black gives the slate hue', () => {
  for (const theme of ['dark', 'light']) {
    const got = rgb(PP.shirtAccent(PP.SHIRT_HUES.washed_black, theme));
    const want = rgb(SLATE[theme]);
    got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 1));
  }
});

test('shirt defaults', () => {
  const d = PP.defaults();
  assert.deepEqual(d.mic.shirt, { cut: 'standard', colour: 'slate_blue', accentFollows: true });
  assert.deepEqual(d.speaker.shirt, { cut: 'cropped_tie', colour: 'burgundy', accentFollows: true });
});

test('normalize fills shirt for 0.1.3 settings and resets bad values', () => {
  const old = PP.defaults();
  delete old.mic.shirt;
  delete old.speaker.shirt;
  const n = PP.normalize(old);
  assert.deepEqual(n.mic.shirt, PP.defaults().mic.shirt);
  assert.deepEqual(n.speaker.shirt, PP.defaults().speaker.shirt);
  const bad = PP.defaults();
  bad.mic.shirt.colour = 'pink';
  bad.speaker.shirt.cut = 'poncho';
  const b = PP.normalize(bad);
  assert.equal(b.mic.shirt.colour, 'slate_blue');
  assert.equal(b.speaker.shirt.cut, 'cropped_tie');
  assert.equal(b.speaker.shirt.colour, 'burgundy');
  assert.equal('goodies' in b.mic, false);
});

test('every cut and colour has an SVG and a PNG icon', () => {
  for (const cut of PP.SHIRT_CUTS) {
    for (const c of PP.SHIRT_COLOURS) {
      assert.ok(existsSync(resolve(root, 'shirts', `${cut}_${c}.svg`)), `${cut}_${c}.svg`);
      assert.ok(existsSync(resolve(root, 'icons', `flannel_${cut}_${c}.png`)), `flannel_${cut}_${c}.png`);
    }
  }
});
