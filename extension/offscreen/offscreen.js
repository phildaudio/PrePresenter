// Speaker chain: processes the captured tab audio and plays it to the default output.
(function () {
  'use strict';
  const PP = globalThis.PrePresenter;

  let ctx = null;
  let chain = null;
  let stream = null;
  let timer = null;
  let specTimer = null;
  // The popup sends 'rta-ping' every second while it is open with the RTA on.
  // Spectrum data is sent only until the last ping is older than 2 seconds.
  let rtaUntil = 0;

  function stop() {
    clearInterval(timer);
    clearInterval(specTimer);
    timer = null;
    specTimer = null;
    if (chain) { chain.dispose(); chain = null; }
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    if (ctx) { ctx.close().catch(() => {}); ctx = null; }
  }

  async function start(streamId, settings) {
    stop();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
      video: false
    });
    ctx = new AudioContext();
    await ctx.resume();
    const s = PP.normalize(settings);
    // Keep the speaker path at 2 channels end to end (docs/FLANNELSTRIP-SPEC.md, goodies).
    const source = ctx.createMediaStreamSource(stream);
    source.channelCount = 2;
    source.channelCountMode = 'explicit';
    source.channelInterpretation = 'speakers';
    chain = PP.buildChain(ctx, source, s.speaker);
    chain.setBypass(!!s.bypass);
    // Tab audio is muted while captured, so this output is the only sound the user hears.
    chain.output.connect(ctx.destination);

    timer = setInterval(() => {
      if (!chain) return;
      const l = chain.levels();
      chrome.runtime.sendMessage({ type: 'levels', source: 'speaker', in: l.in, out: l.out }).catch(() => {});
    }, 200);

    specTimer = setInterval(() => {
      if (!chain || Date.now() > rtaUntil) return;
      // 128 log-spaced points of the processed output, rounded to 0.5 dB to keep messages small.
      const bins = PP.logBins(chain.spectrum(), chain.binHz, 128);
      const rounded = Array.from(bins, (v) => Math.round(v * 2) / 2);
      chrome.runtime.sendMessage({ type: 'spectrum', source: 'speaker', bins: rounded }).catch(() => {});
    }, 33);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.target !== 'offscreen') return false;
    if (msg.type === 'start') {
      start(msg.streamId, msg.settings).then(
        () => sendResponse({ ok: true }),
        (e) => { stop(); sendResponse({ ok: false, error: String(e && e.message ? e.message : e) }); }
      );
      return true;
    }
    if (msg.type === 'rta-ping') {
      rtaUntil = Date.now() + 2000;
      return false;
    }
    if (msg.type === 'settings' && chain) {
      const s = PP.normalize(msg.value);
      chain.update(s.speaker);
      chain.setBypass(!!s.bypass);
    }
    return false;
  });
})();
