// Runs in the meeting page (MAIN world). Wraps getUserMedia so that the audio
// track the page receives is the processed mic. Settings arrive from the
// isolated content script (content/meet-content.js) via window.postMessage.
(function () {
  'use strict';
  if (window.__prePresenterMic) return;
  window.__prePresenterMic = true;

  const PP = window.PrePresenter;
  if (!PP || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;

  const md = navigator.mediaDevices;
  const originalGUM = md.getUserMedia.bind(md);
  let settings = PP.normalize(null);
  const sessions = new Set();

  function applySettings(sess) {
    sess.chain.update(settings.mic);
    sess.chain.setBypass(!!settings.bypass);
    const m = settings.mic.monitor;
    sess.monitorGain.gain.value = m.enabled ? m.volume : 0;
    if (m.deviceId && sess.ctx.setSinkId && sess.sinkId !== m.deviceId) {
      sess.sinkId = m.deviceId;
      sess.ctx.setSinkId(m.deviceId).catch(() => {});
    }
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__pp !== 'settings') return;
    settings = PP.normalize(e.data.value);
    sessions.forEach(applySettings);
  });

  function processStream(stream) {
    const rawTrack = stream.getAudioTracks()[0];
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(new MediaStream([rawTrack]));
    const chain = PP.buildChain(ctx, src, settings.mic);
    const mixDest = ctx.createMediaStreamDestination();
    const monitorGain = ctx.createGain();

    chain.output.connect(mixDest);
    chain.output.connect(monitorGain);
    monitorGain.connect(ctx.destination);

    const sess = { ctx, chain, monitorGain, sinkId: null };
    const outTrack = mixDest.stream.getAudioTracks()[0];
    let closed = false;

    const close = () => {
      if (closed) return;
      closed = true;
      sessions.delete(sess);
      chain.dispose();
      rawTrack.stop();
      ctx.close().catch(() => {});
    };

    // The page stops tracks by calling stop(), which fires no event, so hook it.
    const origStop = outTrack.stop.bind(outTrack);
    outTrack.stop = function () {
      origStop();
      close();
    };
    rawTrack.addEventListener('ended', () => outTrack.stop());

    sessions.add(sess);
    applySettings(sess);
    ctx.resume().catch(() => {});

    return new MediaStream([outTrack, ...stream.getVideoTracks()]);
  }

  md.getUserMedia = async function (constraints) {
    const stream = await originalGUM(constraints);
    if (!constraints || !constraints.audio || stream.getAudioTracks().length === 0) {
      return stream;
    }
    try {
      return processStream(stream);
    } catch (err) {
      console.warn('[PrePresenter] mic processing skipped:', err);
      return stream;
    }
  };

  // Ask the isolated script for the current settings.
  window.postMessage({ __pp: 'request' }, '*');
})();
