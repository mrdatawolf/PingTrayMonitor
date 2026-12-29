// Keeps the LCD showing the current state while it's enabled: finds the Uno,
// redraws when something changed, and tries again when it's unplugged.
import { BrowserWindow } from 'electron';
import { UnoLcd } from './uno.mjs';
import { createLcdModel, VIEWS } from './model.mjs';
import { lcdHistory } from './history.mjs';

const TICK_MS = 1000;
const RETRY_MS = 15_000;
const HISTORY_REFRESH_MS = 5 * 60_000; // reading a day of it takes a moment
const QUIT_MS = 2000; // the most that quitting waits for the display

// getState() returns { items, connectionState }, and getHistory() a promise of
// the last HISTORY_MS from the history store. drawSource is draw.js as text.
export function createLcdController({ getState, getHistory, drawSource, log = () => {} }) {
  const build = createLcdModel();
  let enabled = false;
  let status = 'Off';
  let lcd = null;
  let win = null;
  let shown = null;      // the model on the display, as JSON
  let retryAt = 0;
  let view = 'both';
  let hideFull = true;
  let history = null;
  let historyAt = 0;
  let timer = null;
  let work = Promise.resolve();
  let busy = false;

  function setStatus(next) {
    if (next !== status) log(`LCD: ${next}`);
    status = next;
  }

  // In the background: the display carries on with what it has meanwhile.
  function refreshHistory(now) {
    if (now - historyAt < HISTORY_REFRESH_MS) return;
    historyAt = now;
    getHistory()
      .then((h) => { history = lcdHistory(h); })
      .catch((err) => { history = null; log(`LCD: couldn't read the history: ${err.message}`); });
  }

  async function canvasWindow() {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      show: false,
      skipTaskbar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
    });
    await win.loadURL('data:text/html,<meta charset="utf-8">');
    await win.webContents.executeJavaScript(`${drawSource}\n;0`);
    return win;
  }

  function dropWindow() {
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  async function show(model) {
    const json = JSON.stringify(model);
    if (json === shown) return;
    const page = await canvasWindow();
    const pixels = Buffer.from(
      await page.webContents.executeJavaScript(`draw(${json}, ${lcd.width}, ${lcd.height})`), 'base64');
    await lcd.show(new Uint16Array(pixels.buffer.slice(pixels.byteOffset, pixels.byteOffset + pixels.length)));
    shown = json;
  }

  async function update() {
    if (!enabled) return;
    const now = Date.now();
    // Built even with no display, so that it knows since when things are down.
    const { items, connectionState } = getState();
    const model = build(items, connectionState, now, history, { view, hideFull });
    if (!lcd) {
      if (now < retryAt) return;
      setStatus('Connecting');
      shown = null;
      lcd = await UnoLcd.open(null, { onClose: () => { lcd = null; } });
      if (!enabled) return;
      setStatus(`Connected (${lcd.path})`);
    }
    if (view !== 'details') refreshHistory(now);
    await show(model);
  }

  async function release() {
    try {
      // What was last drawn stays on the display, so don't leave old data.
      if (lcd) await show({ screen: 'message', tone: 'grey', title: 'Monitor stopped', detail: 'Ping Monitor is not updating this display' });
    } catch { /* it's going away anyway */ }
    await lcd?.close();
    lcd = null;
    dropWindow();
  }

  function tick() {
    if (busy) return;
    busy = true;
    work = update().catch(async (err) => {
      setStatus(err.message);
      retryAt = Date.now() + RETRY_MS;
      dropWindow();
      await lcd?.close();
      lcd = null;
    }).finally(() => { busy = false; });
  }

  async function setEnabled(on) {
    if (on === enabled) return;
    enabled = on;
    clearInterval(timer);
    if (on) {
      retryAt = 0;
      setStatus('Connecting');
      timer = setInterval(tick, TICK_MS);
      tick();
      return;
    }
    await work;
    if (enabled) return; // turned on again meanwhile
    await release();
    if (!enabled) setStatus('Off');
  }

  return {
    setEnabled,
    // One of VIEWS. Shows at the next tick.
    setView: (next) => { view = VIEWS.includes(next) ? next : 'both'; },
    // Whether history leaves out what's at 100%.
    setHideFull: (on) => { hideFull = !!on; },
    // Reads the history again at the next tick.
    reloadHistory: () => { historyAt = 0; },
    getStatus: () => ({ enabled, status, view, hideFull }),
    // Resolves when it's safe to quit.
    stop: () => Promise.race([setEnabled(false), new Promise((r) => setTimeout(r, QUIT_MS))]),
  };
}
