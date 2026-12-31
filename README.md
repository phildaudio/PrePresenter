# PrePresenter

![PrePresenter popup](docs/popup.png)

A Chrome extension (Manifest V3) that applies EQ, compression and a noise gate to:

- **Your mic**, in Zoom web and Skype web. The meeting page receives the processed track.
- **Tab audio**, for the one tab you choose from the popup.

No build step. The extension folder is loaded as-is. Everything runs on your machine, with no network requests and no analytics. See `extension/PRIVACY.md`.

## Install

**Easiest: the release zip.** Its `manifest.json` is at the top, so there is no folder to find.

1. Download `PrePresenter-<version>.zip` from the [Releases](https://github.com/phildaudio/PrePresenter/releases) page.
2. Unzip it into a folder that you keep. Chrome loads the extension from that folder.
3. Open `chrome://extensions` and turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the unzipped folder.
5. Pin PrePresenter from Chrome's puzzle-piece button.

**From the source download (Code > Download ZIP or `git clone`):** in step 4, choose the **`extension`** folder inside the download, not the top folder. The top folder has no `manifest.json`, and Chrome then says that the manifest is missing.

Each channel is a FlannelStrip. The Mic FlannelStrip has a gate, a mono EQ, a compressor and makeup gain, with no goodies and no L/R split. The Speaker FlannelStrip is the full FlannelStrip.

### Goodies

Speaker FlannelStrip only. Off by default. Pan L and R, volume L and R, phase flip L and R, and mono sum, last.

### L/R link

Speaker EQ bands only. Linked by default. An unlinked band draws L solid and R dashed.

### Shirt picker

Each strip shows a shirt. Click the shirt button to pick a cut and a colour. The shirt does not block the controls.

### Accent

The "Accent follows shirt" switch is on by default. When off, the accent is the slate blue.

## Project layout

```
PrePresenter/
├── README.md      this file
├── docs/          screenshots
└── extension/     the folder Chrome loads (manifest.json lives here)
```

## Load and reload (development)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `extension` folder inside this project.
3. After any code change, click the reload arrow on the PrePresenter card.
4. To build the release zip, run `tools/package.sh`. It writes `dist/PrePresenter-<version>.zip`.

Chrome only. Test it on Zoom web (`zoom.us/test`) and Skype web (`web.skype.com`).

## EQ, gate and compressor

- **EQ:** 6 parametric bands per chain, drawn as a DAW-style graph. Each band is a numbered node: drag it for frequency and gain (gain is locked for high-pass, low-pass and notch), scroll over it for Q, double-click to reset its gain to 0 dB. The curve shows the summed response, and faint lines show each band. Click a number tab to select a band. The strip below holds the band's enable checkbox, type, and Freq, Gain and Q knobs. Band 1 toggles between High-pass and Low shelf, band 6 toggles between High shelf and Low-pass, and bands 2–5 have every type. High-pass and low-pass bands have a **Slope** of 12, 24, 36 or 48 dB per octave. Each step adds a second-order stage with Butterworth Q, so the Q knob only applies at 12 dB/oct. A disabled band is an all-pass, so it has no effect.
- **EQ step:** the header switch sets gain steps to 0.25 dB (default) or 0.5 dB.
- **RTA:** the header button shows a real-time spectrum of each chain's output (after the gate, EQ and compression), drawn behind the EQ curve. Off by default. The mic RTA runs during Test mic. The speaker RTA runs while a tab is processed. The offscreen document sends spectrum data only while the popup pings it, about once a second, so nothing runs with the popup closed.
- **Gate:** the mic gate is on by default. The speaker gate is off by default. Both use the same threshold, hold and release logic.
- **Compressor:** rotary knobs for threshold, ratio, attack, release and makeup. The graph below shows input (green), output (red), and the gap between them as gain reduction.
- **Presets:** chips below the columns. Click to load, right-click to delete. A dot marks a preset that auto-applies on at least one site.

## File layout

All paths below are relative to `extension/`.

| Path | Runs in | Role |
|---|---|---|
| `manifest.json` | Chrome | Permissions, content script registration, the `toggle-bypass` hotkey (Alt+Shift+B). |
| `shared/audio-chain.js` | Popup, offscreen, meeting page | Settings defaults and merge, and `buildChain()`: gate → 6-band parametric EQ → compressor → makeup, in both chains, with a bypass dry path, levels, and a 10-second history for the graphs. Exposes `globalThis.PrePresenter`. |
| `page/mic-override.js` | Meeting page (MAIN world) | Wraps `navigator.mediaDevices.getUserMedia`. Audio requests return a processed track. Also handles the headphone monitor. |
| `content/meet-content.js` | Meeting page (isolated world) | Reads settings from `chrome.storage.local` and posts them to the page script. Applies a site preset on load (top frame only). |
| `background/service-worker.js` | Extension background | Starts and stops tab capture, manages the offscreen document, handles the hotkey, and forwards settings changes. |
| `offscreen/offscreen.html`, `offscreen.js` | Offscreen document | Speaker chain: takes the captured tab stream, processes it, and plays it to the default output. Sends meter levels every 200 ms. |
| `popup/popup.html`, `popup.js`, `popup.css` | Popup | Two columns (Mic FlannelStrip, Speaker FlannelStrip), each with a gate, a 6-band parametric EQ and compressor knobs. Presets as chips below. Mic test and "Process this tab". |
| `popup/knob.js` | Popup | Rotary knob control (drag, scroll, double-click to reset). |
| `popup/eqgraph.js` | Popup | DAW-style parametric EQ: draggable band nodes, summed response curve, selected-band knob strip. |
| `popup/graph.js` | Popup | Scrolling 10-second graph: green = input, red = output after compression, grey = gain reduction. |
| `PRIVACY.md` | — | Privacy policy draft. |

## How settings flow

- All settings live under one `chrome.storage.local` key, `settings`. Its shape is in `PrePresenter.defaults()` in `shared/audio-chain.js`.
- The popup writes `settings`. The content bridge, the service worker and the offscreen document each watch it and update live. No reload is needed.
- Presets (`presets`) and the site map (`siteMap`, host → preset name) also live in `storage.local`.
- Changing a preset or auto-applying one on a site replaces `settings`, which then propagates the same way.

## Mic chain

1. The meeting page calls `getUserMedia({audio: ...})`.
2. `mic-override.js` makes the real request, then builds the chain from the raw track.
3. It returns a new `MediaStream` with the processed audio track and the original video tracks.
4. Calling `stop()` on the processed track also stops the raw track and closes the audio context.
5. Changing the mic in the meeting calls `getUserMedia` again, which creates a new chain.
6. The monitor branch sends the processed signal to `ctx.destination`, optionally set to a chosen output with `setSinkId`.

## Speaker chain (per tab)

1. The popup sends `start-tab`. The service worker calls `tabCapture.getMediaStreamId` for that tab.
2. It creates the offscreen document if needed, then sends the stream ID and settings.
3. The offscreen document opens the stream with `getUserMedia` using `chromeMediaSource: 'tab'`, runs the speaker chain, and connects the output to `ctx.destination`.
4. Stopping closes the offscreen document. That ends the capture and restores the tab's audio.
5. Only one tab can be processed at a time.

## What to check when testing

**Loading**
- The extension loads with no errors on `chrome://extensions`.
- Permissions match `manifest.json`: activeTab, tabCapture, offscreen, storage, scripting, and the two host patterns.

**Mic**
- On `zoom.us/test` or Skype's test call, the processed voice reaches the other end.
- Each slider change is heard within about a second, without rejoining.
- Changing the mic in the meeting still sends processed audio.
- Echo cancellation still works on speakers and on headphones.
- Turning off bypass or the gate behaves as expected.
- DevTools console on the meeting page shows no `[PrePresenter] mic processing skipped` warning. If it does, the call is using the raw mic.

**Speaker**
- On a YouTube tab, "Process this tab" changes the sound and keeps it audible.
- "Stop processing" restores the tab's normal audio.
- Closing the processed tab stops processing.
- Starting a second tab stops the first.

**Popup**
- Test mic meters move when you speak. The popup's test chain is separate from the meeting's.
- Saving, loading and deleting presets works. Per-site auto-apply works after reloading the meeting page.
- Alt+Shift+B toggles bypass from any tab, and the popup checkbox follows.

**Privacy**
- DevTools network panel shows no requests from the extension during use.

## Credits

The Simple Compressor's auto gain, with its 6 dB cap, is based on the auto gain in [Epaclectic](https://github.com/phildaudio/Epaclectic) by phildaudio, released under the MIT License.

## Known limits and open points

- Whether Zoom and Skype always call the wrapped `getUserMedia` (joins, mic switches, reconnects) is not yet verified. If a site bypasses it, that site's mic is unprocessed.
- Tab capture may need the popup to be opened on the target tab first. The error message appears in the popup.
- `setSinkId` for the monitor device may need a browser permission prompt.
- Meeting-page meters are not shown in the popup, since the popup cannot read the call's audio. Only the mic test and the speaker chain show meters.
- Presets are in `storage.local`, not `storage.sync`, to avoid the 8 KB per-item sync quota.
- The noise gate is a gain node driven by an analyser, not an AudioWorklet, to avoid loading a worklet file under the meeting page's CSP.
- The store listing is deferred until after testing.
