// PrePresenter service worker. Owns the single tab-capture session and the
// offscreen document that processes it. Active tab is kept in storage.session
// so it survives the worker being stopped.

async function getActive() {
  const { activeTabId = null } = await chrome.storage.session.get('activeTabId');
  return activeTabId;
}

async function setActive(id) {
  await chrome.storage.session.set({ activeTabId: id });
}

async function ensureOffscreen() {
  if (!(await chrome.offscreen.hasDocument())) {
    await chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['USER_MEDIA'],
      justification: 'Apply EQ and compression to the captured tab audio'
    });
  }
}

async function stopTab() {
  if (await chrome.offscreen.hasDocument()) {
    // Closing the document ends the capture and returns the tab's audio to normal.
    await chrome.offscreen.closeDocument();
  }
  await setActive(null);
}

async function startTab(tabId) {
  if ((await getActive()) !== null) await stopTab();
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  await ensureOffscreen();
  const { settings } = await chrome.storage.local.get('settings');
  const res = await chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'start',
    streamId,
    settings
  });
  if (!res || !res.ok) {
    await stopTab();
    throw new Error((res && res.error) || 'Offscreen processing failed');
  }
  await setActive(tabId);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'start-tab') {
    startTab(msg.tabId).then(
      () => sendResponse({ ok: true }),
      (e) => sendResponse({ ok: false, error: String(e && e.message ? e.message : e) })
    );
    return true;
  }
  if (msg.type === 'stop-tab') {
    stopTab().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === 'status') {
    getActive().then((activeTabId) => sendResponse({ activeTabId }));
    return true;
  }
  return false;
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== 'toggle-bypass') return;
  const { settings } = await chrome.storage.local.get('settings');
  const next = Object.assign({}, settings || {}, { bypass: !(settings && settings.bypass) });
  await chrome.storage.local.set({ settings: next });
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  if ((await getActive()) === null) return;
  chrome.runtime.sendMessage({
    target: 'offscreen',
    type: 'settings',
    value: changes.settings.newValue
  }).catch(() => {});
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (tabId === (await getActive())) await stopTab();
});

// PrePresenter always opens in its own window. The toolbar icon has no popup, so a
// click either focuses the open window or creates it. The window ID is kept in
// storage.session so it survives the worker being stopped.
const POPOUT_KEY = 'popoutWindowId';
const POPOUT_URL = 'popup/popup.html?window=1';

async function getPopout() {
  const stored = await chrome.storage.session.get(POPOUT_KEY);
  return stored[POPOUT_KEY] ?? null;
}

async function setPopout(id) {
  await chrome.storage.session.set({ [POPOUT_KEY]: id });
}

// Concurrent clicks share one open, so a double-click cannot create two windows.
let popoutOpening = null;

function openPopout() {
  if (!popoutOpening) {
    popoutOpening = openPopoutOnce().finally(() => {
      popoutOpening = null;
    });
  }
  return popoutOpening;
}

async function openPopoutOnce() {
  const id = await getPopout();
  if (id !== null) {
    try {
      await chrome.windows.update(id, { focused: true });
      return;
    } catch (_) {
      await setPopout(null);
    }
  }
  const win = await chrome.windows.create({
    url: chrome.runtime.getURL(POPOUT_URL),
    type: 'popup',
    width: 800,
    height: 920,
    focused: true
  });
  await setPopout(win.id);
}

chrome.action.onClicked.addListener(() => {
  openPopout();
});

chrome.windows.onRemoved.addListener(async (id) => {
  if (id === (await getPopout())) await setPopout(null);
});
