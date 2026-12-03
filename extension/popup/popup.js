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
  const SPK_CAP = 50; // 10 s at the 200 ms levels interval

  const dbText = (v) => `${v > 0 ? '+' : ''}${Number(v).toFixed(2)} dB`;
  const hzText = (f) => (f >= 1000 ? `${(f / 1000).toFixed(2)} kHz` : `${Math.round(f)} Hz`);
  const toLogPos = (f) => Math.round((1000 * Math.log(f / 20)) / Math.log(1000));
  const fromLogPos = (p) => 20 * Math.pow(1000, p / 1000);
  const snap = (v, step) => Number((Math.round(v / step) * step).toFixed(4));
  const clone = (o) => JSON.parse(JSON.stringify(o));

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
    const out = document.createElement('output');
    out.textContent = fmt(Number(value));
    input.addEventListener('input', () => {
      const v = Number(input.value);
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

  // cfg is a normalized section (settings.mic or settings.speaker): gate.
  function renderFilters(container, cfg) {
    container.replaceChildren(
      check('Noise gate', cfg.gate.enabled, (v) => { cfg.gate.enabled = v; }),
      slider('Threshold', -90, -20, 1, cfg.gate.threshold, (v) => `${v} dB`, (v) => { cfg.gate.threshold = v; })
    );
  }

  function renderComp(container, comp) {
    container.replaceChildren();
    const knob = (label, min, max, step, value, fmt, onChange) =>
      PPKnob.create({
        label, min, max, step, value, fmt,
        onChange: (v) => { onChange(v); changed(); }
      }).el;
    container.append(
      knob('Threshold', -60, 0, 1, comp.threshold, (v) => `${v} dB`, (v) => { comp.threshold = v; }),
      knob('Ratio', 1, 20, 0.5, comp.ratio, (v) => `${v}:1`, (v) => { comp.ratio = v; }),
      knob('Attack', 1, 500, 1, comp.attack * 1000, (v) => `${v} ms`, (v) => { comp.attack = v / 1000; }),
      knob('Release', 50, 1000, 5, comp.release * 1000, (v) => `${v} ms`, (v) => { comp.release = v / 1000; }),
      knob('Makeup', 0, 24, 0.5, comp.makeup, dbText, (v) => { comp.makeup = v; })
    );
  }

  function renderMonitor() {
    const m = settings.mic.monitor;
    const box = $('monitor');
    box.replaceChildren();
    const sel = document.createElement('select');
    sel.addEventListener('change', () => { m.deviceId = sel.value; changed(); });
    box.append(
      check('Monitor to headphones', m.enabled, (v) => { m.enabled = v; }),
      slider('Volume', 0, 1, 0.01, m.volume, (v) => `${Math.round(v * 100)}%`, (v) => { m.volume = v; }),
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
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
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
    settings = PP.normalize(presets[name]);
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

  async function toggleTab() {
    const st = await chrome.runtime.sendMessage({ type: 'status' });
    let res;
    if (speakerActive(st)) {
      res = await chrome.runtime.sendMessage({ type: 'stop-tab' });
    } else {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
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
    eqMounts.mic.setSpectrum(rtaState.mic);
    eqMounts.spk.setSpectrum(rtaState.spk);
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

  function renderAll() {
    $('bypass').checked = !!settings.bypass;
    $('eqStep').value = String(settings.ui.eqStep);
    syncRtaButton();
    renderFilters($('micGate'), settings.mic);
    eqMounts.mic.setSection(settings.mic, settings.ui.eqStep);
    renderComp($('micComp'), settings.mic.comp);
    renderMonitor();
    renderFilters($('spkGate'), settings.speaker);
    eqMounts.spk.setSection(settings.speaker, settings.ui.eqStep);
    renderComp($('spkComp'), settings.speaker.comp);
    renderChips();
  }

  async function init() {
    eqMounts = {
      mic: PPEq.mount($('micEq'), { onChange: changed }),
      spk: PPEq.mount($('spkEq'), { onChange: changed })
    };
    const { settings: stored } = await chrome.storage.local.get('settings');
    settings = PP.normalize(stored);
    renderAll();
    refreshTab();

    $('bypass').addEventListener('change', () => {
      settings.bypass = $('bypass').checked;
      changed();
    });
    $('eqStep').addEventListener('change', () => {
      settings.ui.eqStep = Number($('eqStep').value);
      eqMounts.mic.setSection(settings.mic, settings.ui.eqStep);
      eqMounts.spk.setSection(settings.speaker, settings.ui.eqStep);
      changed();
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
        eqMounts.mic.setSpectrum(null);
        eqMounts.spk.setSpectrum(null);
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
