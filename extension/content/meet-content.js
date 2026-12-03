// Isolated-world bridge. Reads settings from chrome.storage and forwards them to
// the page-world mic override. Applies a site preset on load (top frame only).
(function () {
  'use strict';

  function send(value) {
    window.postMessage({ __pp: 'settings', value }, '*');
  }

  async function sendStored() {
    const { settings } = await chrome.storage.local.get('settings');
    send(settings);
  }

  async function applySitePreset() {
    const { presets = {}, siteMap = {} } = await chrome.storage.local.get(['presets', 'siteMap']);
    const name = siteMap[location.hostname];
    if (name && presets[name]) {
      await chrome.storage.local.set({ settings: presets[name] });
    }
  }

  window.addEventListener('message', (e) => {
    if (e.source === window && e.data && e.data.__pp === 'request') sendStored();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) send(changes.settings.newValue);
  });

  if (window === window.top) {
    applySitePreset().then(sendStored, sendStored);
  } else {
    sendStored();
  }
})();
