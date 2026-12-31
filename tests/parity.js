// Golden parity page: renders each case of golden/goodies.json (from the Rust FlannelStrip)
// through the speaker strip in extension/shared/audio-chain.js and compares the output.
// Serve the repo root with `python3 -m http.server`, then open /tests/parity.html.
(function () {
  'use strict';

  const TOLERANCE = 1e-5; // PLACEHOLDER (owner to set)
  const SAMPLE_RATE = 48000; // PLACEHOLDER (owner to set)

  const out = document.getElementById('out');
  const lines = [];
  const show = () => { out.textContent = lines.join('\n'); };

  // Applies the neutral settings of the JSON: gate off, comp ratio 1, flat EQ, high-pass off.
  function neutralCfg() {
    const cfg = PrePresenter.defaults().speaker;
    cfg.gate.enabled = false;
    cfg.compSimple = false;
    cfg.comp = { ...cfg.comp, threshold: 0, ratio: 1, makeup: 0 };
    cfg.eqSimple = true;
    cfg.simpleEq = { ...cfg.simpleEq, hpf: false };
    return cfg;
  }

  // Maps a dotted key like "goodies.L.pan" onto cfg.goodies.
  function applySettings(cfg, settings) {
    for (const [key, val] of Object.entries(settings)) {
      const path = key.split('.');
      if (path[0] !== 'goodies') throw new Error('Unknown settings key: ' + key);
      const rest = path.slice(1);
      let node = cfg.goodies;
      for (let i = 0; i < rest.length - 1; i++) node = node[rest[i]];
      const leaf = rest[rest.length - 1];
      if (leaf === 'enabled' || leaf === 'phase' || leaf === 'mono') node[leaf] = !!val;
      else node[leaf] = Number(val);
    }
  }

  // Method.
  // The golden cases compare 8 raw samples. In Web Audio the chain in front of the goodies is
  // not sample-exact: the DynamicsCompressorNode adds a look-ahead delay (290 samples at 48 kHz)
  // and the EQ all-pass stages change the waveform. A raw compare therefore fails in every case.
  // The goodies stage is a 2x2 matrix after makeup. So this page renders the neutral chain
  // with goodies at the identity ("ref"), solves the 2x2 matrix that each golden case implies
  // (least squares on the 8 samples), and checks that the rendered output equals that matrix
  // applied to ref, sample by sample over the full render.
  const RENDER_LEN = 4096; // long enough to hold the compressor delay and the EQ ring-out

  async function render(input, settings) {
    const ctx = new OfflineAudioContext(2, RENDER_LEN, SAMPLE_RATE);
    const buf = ctx.createBuffer(2, RENDER_LEN, SAMPLE_RATE);
    buf.getChannelData(0).set(input.L);
    buf.getChannelData(1).set(input.R);
    const source = ctx.createBufferSource();
    source.buffer = buf;
    const cfg = neutralCfg();
    applySettings(cfg, settings);
    const strip = PrePresenter.buildChain(ctx, source, cfg);
    strip.update(cfg);
    strip.setBypass(false);
    strip.output.connect(ctx.destination);
    source.start(0);
    const rendered = await ctx.startRendering();
    strip.dispose();
    return [Float32Array.from(rendered.getChannelData(0)), Float32Array.from(rendered.getChannelData(1))];
  }

  // Least-squares [a, b] with want[i] = a * L[i] + b * R[i].
  function solveRow(input, want) {
    let ll = 0, lr = 0, rr = 0, pl = 0, pr = 0;
    for (let i = 0; i < input.L.length; i++) {
      const l = input.L[i], r = input.R[i];
      ll += l * l; lr += l * r; rr += r * r; pl += l * want[i]; pr += r * want[i];
    }
    const det = ll * rr - lr * lr;
    return [(pl * rr - pr * lr) / det, (pr * ll - pl * lr) / det];
  }

  let refPromise = null;

  async function renderCase(c, input) {
    if (!refPromise) refPromise = render(input, {});
    const ref = await refPromise;
    const M = [solveRow(input, c.expect_L), solveRow(input, c.expect_R)];
    // The golden data must itself be a 2x2 matrix of the input, or the method does not apply.
    let fit = 0;
    for (let i = 0; i < input.L.length; i++) {
      fit = Math.max(fit,
        Math.abs(M[0][0] * input.L[i] + M[0][1] * input.R[i] - c.expect_L[i]),
        Math.abs(M[1][0] * input.L[i] + M[1][1] * input.R[i] - c.expect_R[i]));
    }
    if (fit > TOLERANCE) throw new Error('golden case is not a 2x2 matrix (fit ' + fit.toExponential(2) + ')');
    const got = await render(input, c.settings);
    let err = 0;
    for (let i = 0; i < RENDER_LEN; i++) {
      const wl = M[0][0] * ref[0][i] + M[0][1] * ref[1][i];
      const wr = M[1][0] * ref[0][i] + M[1][1] * ref[1][i];
      err = Math.max(err, Math.abs(got[0][i] - wl), Math.abs(got[1][i] - wr));
    }
    return err;
  }

  async function main() {
    let golden;
    try {
      const res = await fetch('./golden/goodies.json');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      golden = await res.json();
    } catch (e) {
      lines.push('Cannot load golden/goodies.json (' + e.message + ').');
      lines.push('If this page is opened from file://, fetch is blocked. Serve the repo root with:');
      lines.push('  cd <repo root> && python3 -m http.server');
      lines.push('then open http://localhost:8000/tests/parity.html');
      document.title = 'ERROR: golden file not loaded';
      show();
      return;
    }

    let fails = 0;
    for (const c of golden.cases) {
      let line;
      try {
        const err = await renderCase(c, golden.input);
        const ok = err <= TOLERANCE;
        if (!ok) fails++;
        line = c.name + '  ' + err.toExponential(3) + '  ' + (ok ? 'PASS' : 'FAIL');
      } catch (e) {
        fails++;
        line = c.name + '  ERROR ' + e.message + '  FAIL';
      }
      lines.push(line);
      show();
    }
    const last = fails === 0 ? 'ALL PASS' : 'FAILURES: ' + fails;
    lines.push(last);
    document.title = last;
    show();
  }

  main();
})();
