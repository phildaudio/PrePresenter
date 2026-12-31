// Popup UI. Edits the shared settings object and saves it to storage.local,
// which the meeting page, the offscreen document and the service worker all watch.
// Also runs a local mic test chain and draws the two compressor graphs.
(function () {
  'use strict';
  const PP = globalThis.PrePresenter;
  const $ = (id) => document.getElementById(id);
  const LABELS = {
    bell: 'Bell', lowshelf: 'Low shelf', highshelf: 'High shelf',
    highpass: 'High-pass', lowpass: 'Low-pass', notch: 'Notch'
  };
  // Goodies ranges. Values match docs/FLANNELSTRIP-SPEC.md, "Parameters" table (PP does not export them).
  const GOODIES_PAN_RANGE = [-1, 1];
  const GOODIES_VOL_RANGE_DB = [-24, 6];
  const GOODIES_PAN_STEP = 0.05; // PLACEHOLDER (owner to set)
  const GOODIES_VOL_STEP = 0.5; // PLACEHOLDER (owner to set)
  const GOODIES_OPEN_KEY = 'prepresenter.goodiesOpen'; // PLACEHOLDER (owner to set)
  const SPK_CAP = 50; // 10 s at the 200 ms levels interval

  const dbText = (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(2)} dB`;
  const hzText = (f) => (f >= 1000 ? `${(f / 1000).toFixed(2)} kHz` : `${Math.round(f)} Hz`);
  const toLogPos = (f) => Math.round((1000 * Math.log(f / 20)) / Math.log(1000));
  const fromLogPos = (p) => 20 * Math.pow(1000, p / 1000);
  const snap = (v, step) => Number((Math.round(v / step) * step).toFixed(4));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const sec = (which) => (which === 'mic' ? settings.mic : settings.speaker);

  // One-line explanations shown on hover.
  const TIPS = {
    gate: 'Mutes the input when it falls below the threshold, so background noise stops between words.',
    gateThreshold: 'Level below which the gate closes. Raise it to cut more background noise.',
    eqSimple: 'Switch between the full 6-band EQ and the simple six-slider EQ.',
    hpf: 'Cuts rumble below 100 Hz.',
    bass: 'Warmth and chest, 100-300 Hz.',
    body: 'Fullness of the voice, 300-600 Hz.',
    honky: 'Nasal or boxy tone, 600 Hz-1 kHz. Cut to reduce it.',
    clarity: 'Presence and word clarity, 1-4 kHz.',
    consonants: 'Crispness of consonants such as s, t and k, 4-6 kHz.',
    air: 'Brightness and sparkle, 6 kHz and up.',
    compSimple: 'Switch between the full compressor and the single Compression slider.',
    compAmount: 'How hard the signal is squeezed. Higher means more compression and a more even level.',
    autoGain: 'Raises the level after compression so quiet parts come up. Adds up to about 6 dB.',
    threshold: 'Level where compression starts. Lower means more of the signal is compressed.',
    ratio: 'How much the level above the threshold is reduced.',
    attack: 'How quickly compression starts after a loud sound.',
    release: 'How quickly compression lets go after the sound drops.',
    makeup: 'Gain added after compression to bring the level back up.',
    monitor: 'Plays the processed mic to your headphones. Use headphones to avoid feedback.',
    monitorVol: 'Loudness of the headphone monitor.',
    goodiesOn: 'Turns the Goodies stage on. When it is bypassed the audio is unchanged.',
    goodiesPan: 'Where this input channel goes in the stereo image. -1 is left, +1 is right.',
    goodiesVol: 'Level of this channel, -24 to +6 dB.',
    goodiesPhase: 'Flips the polarity of this channel.',
    goodiesMono: 'Sums left and right to one signal and sends it to both sides. Applied last.'
  };
  const withTip = (el, text) => {
    if (text) el.title = text;
    return el;
  };

  let settings = PP.normalize(null);
  let eqMounts = null;
  let saveTimer = null;
  let test = null;
  let selectedPreset = null;
  const spk = { in: [], out: [] };
  // RTA state: latest speaker spectrum from the offscreen document, and the
  // smoothed display arrays for the mic test and the speaker.
  let spkSpec = null;
  const rtaState = { mic: null, spk: null };
  const RTA_FALL_DB = 0.9; // a bar falls at most this much per drawn frame
  let rtaLastDraw = 0;

  function showStatus(msg) {
    $('status').textContent = msg || '';
  }

  function applyLive() {
    if (!test) return;
    test.chain.update(settings.mic);
    test.chain.setBypass(!!settings.bypass);
  }

  function changed() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => chrome.storage.local.set({ settings }), 150);
    applyLive();
  }

  function slider(label, min, max, step, value, fmt, onChange) {
    const row = document.createElement('label');
    row.className = 'row';
    const name = document.createElement('span');
    name.textContent = label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = min;
    input.max = max;
    input.step = step;
    input.value = value;
    // Track fill for the CSS: from the 0 point (centre of a gain slider) to the value, else from the left.
    const lo = Number(min);
    const span = Number(max) - lo;
    const frac = (v) => (span > 0 ? Math.min(1, Math.max(0, (v - lo) / span)) : 0);
    const zero = lo < 0 && Number(max) > 0 ? frac(0) : 0;
    const setFill = (v) => {
      input.style.setProperty('--fill-from', String(Math.min(zero, frac(v))));
      input.style.setProperty('--fill-to', String(Math.max(zero, frac(v))));
    };
    setFill(Number(value));
    const out = document.createElement('output');
    out.textContent = fmt(Number(value));
    input.addEventListener('input', () => {
      const v = Number(input.value);
      setFill(v);
      out.textContent = fmt(v);
      onChange(v);
      changed();
    });
    row.append(name, input, out);
    return row;
  }

  function check(label, checked, onChange) {
    const row = document.createElement('label');
    row.className = 'row check';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = checked;
    input.addEventListener('change', () => {
      onChange(input.checked);
      changed();
    });
    const name = document.createElement('span');
    name.textContent = label;
    row.append(input, name);
    return row;
  }

  // Two-segment control for the Simple / full mode of an EQ or compressor. The handler body is the
  // one the old checkbox ran: set the flag, re-render, then changed().
  function segmented(isSimple, fullLabel, onChange) {
    const wrap = document.createElement('div');
    wrap.className = 'seg';
    wrap.setAttribute('role', 'group');
    [['Simple', true], [fullLabel, false]].forEach(([text, simple]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.classList.toggle('on', isSimple === simple);
      b.setAttribute('aria-pressed', String(isSimple === simple));
      b.addEventListener('click', () => {
        if (isSimple === simple) return;
        onChange(simple);
        changed();
      });
      wrap.append(b);
    });
    return wrap;
  }

  // cfg is a normalized section (settings.mic or settings.speaker): gate.
  function renderFilters(container, cfg) {
    container.replaceChildren(
      withTip(check('Noise gate', cfg.gate.enabled, (v) => { cfg.gate.enabled = v; }), TIPS.gate),
      withTip(slider('Threshold', -90, -20, 1, cfg.gate.threshold, (v) => `${v} dB`, (v) => { cfg.gate.threshold = v; }), TIPS.gateThreshold)
    );
  }

  // Full compressor (knobs) or Simple compressor (one Compression slider), per section.
  function renderCompSection(which) {
    const cfg = sec(which);
    const box = $(which === 'mic' ? 'micComp' : 'spkComp');
    const modeBox = $(which === 'mic' ? 'micCompMode' : 'spkCompMode');
    modeBox.replaceChildren(
      withTip(segmented(cfg.compSimple, 'Full', (v) => {
        // Carry the sound into the other mode.
        if (!v) cfg.comp = PP.compSimpleToFull(cfg.simpleComp);
        else cfg.simpleComp = PP.compFullToSimple(cfg.comp, cfg.simpleComp);
        cfg.compSimple = v;
        renderCompSection(which);
      }), TIPS.compSimple)
    );
    if (cfg.compSimple) {
      box.className = '';
      box.replaceChildren(
        withTip(slider('Compression', 0, 1, 0.01, cfg.simpleComp.amount, (v) => `${Math.round(v * 100)}%`, (v) => { cfg.simpleComp.amount = v; }), TIPS.compAmount),
        withTip(check('Auto gain', cfg.simpleComp.autoGain, (v) => { cfg.simpleComp.autoGain = v; }), TIPS.autoGain)
      );
      return;
    }
    const comp = cfg.comp;
    box.className = 'knobs';
    const knob = (label, tip, min, max, step, value, fmt, onChange) =>
      withTip(PPKnob.create({
        label, min, max, step, value, fmt,
        onChange: (v) => { onChange(v); changed(); }
      }).el, tip);
    box.replaceChildren(
      knob('Threshold', TIPS.threshold, -60, 0, 1, comp.threshold, (v) => `${v} dB`, (v) => { comp.threshold = v; }),
      knob('Ratio', TIPS.ratio, 1, 20, 0.5, comp.ratio, (v) => `${v}:1`, (v) => { comp.ratio = v; }),
      knob('Attack', TIPS.attack, 1, 500, 1, comp.attack * 1000, (v) => `${v} ms`, (v) => { comp.attack = v / 1000; }),
      knob('Release', TIPS.release, 50, 1000, 5, comp.release * 1000, (v) => `${v} ms`, (v) => { comp.release = v / 1000; }),
      knob('Makeup', TIPS.makeup, 0, 24, 0.5, comp.makeup, dbText, (v) => { comp.makeup = v; })
    );
  }

  // Full 6-band EQ graph, or Simple EQ (HPF toggle plus six gain sliders), per section.
  function renderEq(which) {
    const cfg = sec(which);
    const box = $(which === 'mic' ? 'micEq' : 'spkEq');
    const modeBox = $(which === 'mic' ? 'micEqMode' : 'spkEqMode');
    modeBox.replaceChildren(
      withTip(segmented(cfg.eqSimple, 'Parametric', (v) => {
        // Carry the sound into the other mode.
        if (!v) cfg.eq = PP.simpleToFull(cfg.simpleEq, which === 'spk' ? 'speaker' : 'mic');
        else cfg.simpleEq = PP.fullToSimple(cfg.eq);
        cfg.eqSimple = v;
        renderEq(which);
      }), TIPS.eqSimple)
    );
    if (!cfg.eqSimple) {
      eqMounts[which] = PPEq.mount(box, { onChange: changed, split: which === 'spk' });
      eqMounts[which].setSection(cfg, settings.ui.eqStep);
      return;
    }
    eqMounts[which] = null;
    const s = cfg.simpleEq;
    const band = (key, label) =>
      withTip(slider(label, -12, 12, 0.5, s[key], dbText, (v) => { s[key] = v; }), TIPS[key]);
    box.replaceChildren(
      withTip(check('High-pass 100 Hz', s.hpf, (v) => { s.hpf = v; }), TIPS.hpf),
      band('bass', 'Bass'),
      band('body', 'Body'),
      band('honky', 'Honky'),
      band('clarity', 'Clarity'),
      band('consonants', 'Consonants'),
      band('air', 'Air')
    );
  }

  // Set only when this popup is running in its own pop-out window.
  let ownWindowId = null;

  // In a pop-out window, shrink or grow the window to fit the current layout.
  async function fitWindow() {
    if (ownWindowId === null) return;
    await new Promise((r) => requestAnimationFrame(r));
    const frame = window.outerWidth - window.innerWidth;
    chrome.windows.update(ownWindowId, { width: document.body.offsetWidth + frame }).catch(() => {});
  }

  // Goodies open state lives in localStorage, not settings.ui.collapsed: normalize() keeps only the
  // keys in COLLAPSE_KEYS (audio-chain.js), so a new key there would be dropped on load.
  const goodiesOpen = () => {
    try { return localStorage.getItem(GOODIES_OPEN_KEY) === '1'; } catch (e) { return false; }
  };
  const setGoodiesOpen = (open) => {
    try { localStorage.setItem(GOODIES_OPEN_KEY, open ? '1' : '0'); } catch (e) { /* ignore */ }
  };
  const isCollapsed = (key) => (key === 'spkGoodies' ? !goodiesOpen() : !!settings.ui.collapsed[key]);

  // Goodies block (Speaker strip only). Controls stay usable when bypassed; they only look dimmed.
  function syncGoodies() {
    const on = !!settings.speaker.goodies.enabled;
    $('goodiesOn').checked = on;
    $('goodiesTag').textContent = on ? 'On' : 'Bypassed';
    $('goodiesTag').closest('.goodies').classList.toggle('bypassed', !on);
  }

  function renderGoodies() {
    const g = settings.speaker.goodies;
    const body = $('goodiesBody');
    body.textContent = '';
    const panFmt = (v) => `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
    const [pMin, pMax] = GOODIES_PAN_RANGE;
    const [vMin, vMax] = GOODIES_VOL_RANGE_DB;
    body.append(
      withTip(slider('Pan L', pMin, pMax, GOODIES_PAN_STEP, g.L.pan, panFmt, (v) => { g.L.pan = v; }), TIPS.goodiesPan),
      withTip(slider('Pan R', pMin, pMax, GOODIES_PAN_STEP, g.R.pan, panFmt, (v) => { g.R.pan = v; }), TIPS.goodiesPan),
      withTip(slider('Volume L', vMin, vMax, GOODIES_VOL_STEP, g.L.volume, dbText, (v) => { g.L.volume = v; }), TIPS.goodiesVol),
      withTip(slider('Volume R', vMin, vMax, GOODIES_VOL_STEP, g.R.volume, dbText, (v) => { g.R.volume = v; }), TIPS.goodiesVol),
      withTip(check('Phase flip L', g.L.phase, (v) => { g.L.phase = v; }), TIPS.goodiesPhase),
      withTip(check('Phase flip R', g.R.phase, (v) => { g.R.phase = v; }), TIPS.goodiesPhase),
      withTip(check('Mono sum', g.mono, (v) => { g.mono = v; }), TIPS.goodiesMono)
    );
    withTip($('goodiesOn'), TIPS.goodiesOn);
    syncGoodies();
  }

  // Collapsed boxes hide their body. The audio chain is not touched.
  function applyCollapse() {
    document.querySelectorAll('.min').forEach((btn) => {
      const on = isCollapsed(btn.dataset.min);
      btn.closest('[data-box]').classList.toggle('collapsed', on);
      btn.textContent = on ? '+' : '−';
      btn.title = on ? 'Expand this section' : 'Minimize this section. Audio keeps running.';
    });
    // Collapsing Mic or Speaker folds that column to a strip and narrows the layout.
    const micOff = !!settings.ui.collapsed.micSec;
    const spkOff = !!settings.ui.collapsed.spkSec;
    const main = document.querySelector('.columns');
    main.classList.toggle('mic-off', micOff);
    main.classList.toggle('spk-off', spkOff);
    document.body.classList.toggle('one-col', micOff !== spkOff);
    document.body.classList.toggle('no-col', micOff && spkOff);
    fitWindow();
  }

  function renderMonitor() {
    const m = settings.mic.monitor;
    const box = $('monitor');
    box.replaceChildren();
    const sel = document.createElement('select');
    sel.addEventListener('change', () => { m.deviceId = sel.value; changed(); });
    box.append(
      withTip(check('Monitor to headphones', m.enabled, (v) => { m.enabled = v; }), TIPS.monitor),
      withTip(slider('Volume', 0, 1, 0.01, m.volume, (v) => `${Math.round(v * 100)}%`, (v) => { m.volume = v; }), TIPS.monitorVol),
      sel
    );
    fillDeviceSelect(sel);
  }

  async function fillDeviceSelect(sel) {
    sel.replaceChildren(new Option('Default output', ''));
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      devices
        .filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default')
        .forEach((d, i) => sel.append(new Option(d.label || `Output ${i + 1}`, d.deviceId)));
    } catch (e) {
      /* enumeration can fail; the default option stays */
    }
    sel.value = settings.mic.monitor.deviceId;
    if (sel.value !== settings.mic.monitor.deviceId) sel.value = '';
  }

  // ---- Presets (chips) ----
  async function currentHost() {
    try {
      const tab = await targetTab();
      return tab && tab.url ? new URL(tab.url).hostname : '';
    } catch (e) {
      return '';
    }
  }

  async function presetStore() {
    const r = await chrome.storage.local.get(['presets', 'siteMap']);
    return { presets: r.presets || {}, siteMap: r.siteMap || {} };
  }

  async function renderChips() {
    const { presets, siteMap } = await presetStore();
    const box = $('chips');
    box.replaceChildren();
    const names = Object.keys(presets).sort();
    if (!names.length) {
      const none = document.createElement('span');
      none.className = 'hint';
      none.textContent = 'No presets yet.';
      box.append(none);
    }
    names.forEach((name) => {
      const b = document.createElement('button');
      b.className = 'chip' + (name === selectedPreset ? ' on' : '');
      b.textContent = name + (Object.values(siteMap).includes(name) ? ' •' : '');
      b.addEventListener('click', () => loadPreset(name));
      b.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        deletePreset(name);
      });
      box.append(b);
    });

    const host = await currentHost();
    if (!host) {
      $('siteInfo').textContent = 'Open a meeting tab to set a site preset.';
    } else if (siteMap[host]) {
      $('siteInfo').textContent = `"${siteMap[host]}" auto-applies on ${host}.`;
    } else {
      $('siteInfo').textContent = `No auto preset for ${host}.`;
    }
    $('siteBtn').textContent = host && selectedPreset && siteMap[host] === selectedPreset
      ? 'Remove site auto-apply'
      : 'Auto-apply on this site';
  }

  async function savePreset() {
    const name = $('presetName').value.trim();
    if (!name) return showStatus('Enter a preset name.');
    const { presets } = await presetStore();
    presets[name] = clone(settings);
    await chrome.storage.local.set({ presets });
    selectedPreset = name;
    $('presetName').value = '';
    showStatus('');
    renderChips();
  }

  async function loadPreset(name) {
    const { presets } = await presetStore();
    if (!presets[name]) return;
    selectedPreset = name;
    const collapsed = settings.ui.collapsed; // minimize state belongs to the window, not the preset
    settings = PP.normalize(presets[name]);
    settings.ui.collapsed = collapsed;
    await chrome.storage.local.set({ settings });
    renderAll();
  }

  async function deletePreset(name) {
    if (!confirm(`Delete preset "${name}"?`)) return;
    const { presets, siteMap } = await presetStore();
    delete presets[name];
    Object.keys(siteMap).forEach((h) => { if (siteMap[h] === name) delete siteMap[h]; });
    if (selectedPreset === name) selectedPreset = null;
    await chrome.storage.local.set({ presets, siteMap });
    renderChips();
  }

  async function toggleSite() {
    const host = await currentHost();
    if (!host) return showStatus('Open a meeting tab first.');
    if (!selectedPreset) return showStatus('Click a preset first.');
    const { siteMap } = await presetStore();
    if (siteMap[host] === selectedPreset) delete siteMap[host];
    else siteMap[host] = selectedPreset;
    await chrome.storage.local.set({ siteMap });
    renderChips();
  }

  // ---- Mic test (local chain) ----
  async function stopTest() {
    if (!test) return;
    clearInterval(test.timer);
    test.chain.dispose();
    test.stream.getTracks().forEach((t) => t.stop());
    await test.ctx.close().catch(() => {});
    test = null;
    $('testMic').textContent = 'Test mic';
  }

  async function toggleTest() {
    if (test) return stopTest();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = new AudioContext();
      const chain = PP.buildChain(ctx, ctx.createMediaStreamSource(stream), settings.mic);
      chain.setBypass(!!settings.bypass);
      chain.output.connect(ctx.destination);
      const sink = settings.mic.monitor.deviceId;
      if (sink && ctx.setSinkId) await ctx.setSinkId(sink).catch(() => {});
      test = { stream, ctx, chain, timer: null };
      $('testMic').textContent = 'Stop test';
      showStatus('');
    } catch (err) {
      showStatus('Mic error: ' + err.message);
    }
  }

  // ---- Speaker (tab) ----
  function speakerActive(st) {
    return !!(st && st.activeTabId !== null && st.activeTabId !== undefined);
  }

  async function refreshTab() {
    const st = await chrome.runtime.sendMessage({ type: 'status' });
    const on = speakerActive(st);
    $('tabBtn').textContent = on ? 'Stop processing' : 'Process this tab';
    $('tabState').textContent = on ? 'Processing one tab' : 'Not processing';
    if (!on) { spk.in = []; spk.out = []; spkSpec = null; }
  }

  // The tab to process: the active tab in the normal window used last. In the pop-out
  // window, the pop-out's own tab is this extension page, which Chrome cannot capture.
  async function targetTab() {
    if (ownWindowId === null) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab;
    }
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    if (!win) return undefined;
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    return tab;
  }

  const CAPTURABLE = /^https?:\/\//;

  async function toggleTab() {
    const st = await chrome.runtime.sendMessage({ type: 'status' });
    let res;
    if (speakerActive(st)) {
      res = await chrome.runtime.sendMessage({ type: 'stop-tab' });
    } else {
      const tab = await targetTab();
      if (!tab || !CAPTURABLE.test(tab.url || '')) {
        showStatus('Chrome cannot capture this page. Click a normal web page (not chrome://, the Web Store, or PrePresenter itself), then press Process this tab.');
        return;
      }
      res = await chrome.runtime.sendMessage({ type: 'start-tab', tabId: tab.id });
    }
    showStatus(res && res.ok === false ? res.error : '');
    refreshTab();
  }

  function onLevels(msg) {
    if (msg.type === 'spectrum' && msg.source === 'speaker') {
      spkSpec = Float32Array.from(msg.bins);
      return;
    }
    if (msg.type !== 'levels' || msg.source !== 'speaker') return;
    spk.in.push(msg.in);
    spk.out.push(msg.out);
    if (spk.in.length > SPK_CAP) { spk.in.shift(); spk.out.shift(); }
  }

  // ---- Graphs ----
  function drawGraphs() {
    if (test) {
      const h = test.chain.history();
      PPGraph.draw($('micGraph'), h.map((s) => s.in), h.map((s) => s.out), PP.HISTORY_LEN);
    } else {
      PPGraph.draw($('micGraph'), [], [], PP.HISTORY_LEN);
    }
    PPGraph.draw($('spkGraph'), spk.in, spk.out, SPK_CAP);
  }

  // ---- RTA (spectrum of the chain output, drawn behind the EQ curve) ----
  // Each bar moves up at once and falls by RTA_FALL_DB per drawn frame.
  function follow(prev, target) {
    if (!prev) return Float32Array.from(target);
    for (let k = 0; k < target.length; k++) prev[k] = Math.max(target[k], prev[k] - RTA_FALL_DB);
    return prev;
  }

  // Runs while the popup is open. Draws at about 30 fps.
  function rtaFrame(ts) {
    requestAnimationFrame(rtaFrame);
    if (!settings.ui.rta || ts - rtaLastDraw < 33) return;
    rtaLastDraw = ts;
    if (test) {
      const pts = PP.logBins(test.chain.spectrum(), test.chain.binHz, 128);
      rtaState.mic = follow(rtaState.mic, pts);
    } else {
      rtaState.mic = null;
    }
    rtaState.spk = spkSpec ? follow(rtaState.spk, spkSpec) : null;
    if (eqMounts.mic) eqMounts.mic.setSpectrum(rtaState.mic);
    if (eqMounts.spk) eqMounts.spk.setSpectrum(rtaState.spk);
  }

  // The offscreen document only sends spectrum data after a recent ping.
  function pingOffscreen() {
    if (!settings.ui.rta) return;
    chrome.runtime.sendMessage({ target: 'offscreen', type: 'rta-ping' }).catch(() => {});
  }

  function syncRtaButton() {
    const b = $('rtaToggle');
    b.classList.toggle('on', !!settings.ui.rta);
    b.textContent = settings.ui.rta ? 'RTA on' : 'RTA off';
  }

  // Shirt art. renderShirt paints one strip. The picker edits the strip that opened it.
  const shirtCol = (which) => document.querySelector(`.col[data-box="${which === 'mic' ? 'micSec' : 'spkSec'}"]`);
  const shirtIcon = (sh) => `../assets/icons/flannel_${sh.cut}_${sh.colour}.png`;
  let shirtOpenFor = null;

  function renderShirt(which) {
    const col = shirtCol(which);
    if (!col) return;
    const sh = sec(which).shirt;
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    col.style.setProperty('--shirt-url', `url("../assets/shirts/${sh.cut}_${sh.colour}.svg")`);
    if (sh.accentFollows) {
      col.style.setProperty('--accent', PP.shirtAccent(PP.SHIRT_HUES[sh.colour], theme));
      col.style.setProperty('--accent-ink', theme === 'light' ? '#fff' : '#11151a'); // same as --accent-slate-ink
    } else {
      col.style.removeProperty('--accent');
      col.style.removeProperty('--accent-ink');
    }
    const img = col.querySelector('.shirt-btn img');
    if (img) img.src = shirtIcon(sh);
  }

  function syncShirtPicker() {
    if (!shirtOpenFor) return;
    const sh = sec(shirtOpenFor).shirt;
    $('shirtGrid').querySelectorAll('button').forEach((b) => {
      const on = b.dataset.cut === sh.cut && b.dataset.colour === sh.colour;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('current', on);
    });
    $('shirtAccentFollows').checked = !!sh.accentFollows;
  }

  function closeShirtPicker() {
    shirtOpenFor = null;
    $('shirtPicker').hidden = true;
  }

  function openShirtPicker(which) {
    const picker = $('shirtPicker');
    const grid = $('shirtGrid');
    if (!grid.firstChild) {
      PP.SHIRT_CUTS.forEach((cut) => PP.SHIRT_COLOURS.forEach((colour) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.cut = cut;
        b.dataset.colour = colour;
        const label = `${cut.replace('_', ' ')}, ${colour.replace('_', ' ')}`;
        b.title = label;
        b.setAttribute('aria-label', label);
        const img = document.createElement('img');
        img.alt = '';
        img.src = shirtIcon({ cut, colour });
        b.appendChild(img);
        b.addEventListener('click', () => {
          if (!shirtOpenFor) return;
          const sh = sec(shirtOpenFor).shirt;
          sh.cut = cut;
          sh.colour = colour;
          renderShirt(shirtOpenFor);
          syncShirtPicker();
          changed();
        });
        grid.appendChild(b);
      }));
    }
    shirtOpenFor = which;
    syncShirtPicker();
    const btn = document.querySelector(`.shirt-btn[data-shirt="${which}"]`);
    picker.hidden = false;
    if (btn) {
      const r = btn.getBoundingClientRect();
      const left = Math.max(8, Math.min(r.left, Math.min(document.documentElement.clientWidth, document.body.getBoundingClientRect().right) - picker.offsetWidth - 8));
      picker.style.left = `${left + window.scrollX}px`;
      picker.style.top = `${r.bottom + 6 + window.scrollY}px`;
    }
  }

  function initShirt() {
    document.querySelectorAll('.shirt-btn').forEach((btn) => btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const which = btn.dataset.shirt;
      if (shirtOpenFor === which) closeShirtPicker();
      else openShirtPicker(which);
    }));
    $('shirtAccentFollows').addEventListener('change', () => {
      if (!shirtOpenFor) return;
      sec(shirtOpenFor).shirt.accentFollows = $('shirtAccentFollows').checked;
      renderShirt(shirtOpenFor);
      changed();
    });
    document.addEventListener('click', (e) => {
      if (shirtOpenFor && !$('shirtPicker').contains(e.target)) closeShirtPicker();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && shirtOpenFor) {
        const btn = document.querySelector(`.shirt-btn[data-shirt="${shirtOpenFor}"]`);
        closeShirtPicker();
        if (btn) btn.focus();
      }
    });
    document.addEventListener('themechange', () => { renderShirt('mic'); renderShirt('spk'); });
  }

  function renderAll() {
    renderShirt('mic');
    renderShirt('spk');
    syncShirtPicker();
    $('bypass').checked = !!settings.bypass;
    $('eqStep').value = String(settings.ui.eqStep);
    syncRtaButton();
    renderFilters($('micGate'), settings.mic);
    renderEq('mic');
    renderCompSection('mic');
    renderMonitor();
    renderFilters($('spkGate'), settings.speaker);
    renderEq('spk');
    renderCompSection('spk');
    renderGoodies();
    applyCollapse();
    renderChips();
  }

  async function init() {
    eqMounts = { mic: null, spk: null };
    const { settings: stored } = await chrome.storage.local.get('settings');
    settings = PP.normalize(stored);
    const inWindow = new URLSearchParams(location.search).has('window');
    if (inWindow) ownWindowId = (await chrome.windows.getCurrent()).id;
    renderAll();
    initShirt();
    refreshTab();

    document.querySelectorAll('.min').forEach((btn) => btn.addEventListener('click', () => {
      if (btn.dataset.min === 'spkGoodies') {
        setGoodiesOpen(!goodiesOpen());
        applyCollapse();
        return;
      }
      settings.ui.collapsed[btn.dataset.min] = !settings.ui.collapsed[btn.dataset.min];
      applyCollapse();
      changed();
    }));

    $('goodiesOn').addEventListener('change', () => {
      settings.speaker.goodies.enabled = $('goodiesOn').checked;
      syncGoodies();
      changed();
    });

    $('bypass').addEventListener('change', () => {
      settings.bypass = $('bypass').checked;
      changed();
    });
    $('eqStep').addEventListener('change', () => {
      settings.ui.eqStep = Number($('eqStep').value);
      if (eqMounts.mic) eqMounts.mic.setSection(settings.mic, settings.ui.eqStep);
      if (eqMounts.spk) eqMounts.spk.setSection(settings.speaker, settings.ui.eqStep);
      changed();
    });
    // Gear menu: opens on the gear button, closes on an outside click or Escape.
    const setGearOpen = (open) => {
      $('gearMenu').hidden = !open;
      $('gearBtn').setAttribute('aria-expanded', String(open));
    };
    $('gearBtn').addEventListener('click', () => setGearOpen($('gearMenu').hidden));
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.gear-wrap')) setGearOpen(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('gearMenu').hidden) {
        setGearOpen(false);
        $('gearBtn').focus();
      }
    });
    $('testMic').addEventListener('click', toggleTest);
    $('tabBtn').addEventListener('click', toggleTab);
    $('presetSave').addEventListener('click', savePreset);
    $('siteBtn').addEventListener('click', toggleSite);
    $('rtaToggle').addEventListener('click', () => {
      settings.ui.rta = !settings.ui.rta;
      syncRtaButton();
      if (settings.ui.rta) {
        pingOffscreen();
      } else {
        rtaState.mic = null;
        rtaState.spk = null;
        if (eqMounts.mic) eqMounts.mic.setSpectrum(null);
        if (eqMounts.spk) eqMounts.spk.setSpectrum(null);
      }
      changed();
    });
    requestAnimationFrame(rtaFrame);
    setInterval(pingOffscreen, 1000);

    chrome.runtime.onMessage.addListener(onLevels);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings) {
        $('bypass').checked = !!(changes.settings.newValue && changes.settings.newValue.bypass);
      }
    });
    window.addEventListener('unload', () => { if (test) stopTest(); });
    setInterval(drawGraphs, 100);
    drawGraphs();
  }

  init();
})();
