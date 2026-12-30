// Keeps the LCD showing the current state while it's enabled: finds the Uno,
// redraws when something changed, and tries again when it's unplugged.
import { realpathSync } from 'node:fs';
import { UnoLcd, findUno, explain } from './uno.mjs';
import { createLcdModel, VIEWS } from './model.mjs';
import { lcdHistory } from './history.mjs';

const TICK_MS = 1000;
const RETRY_MS = 15_000;
const HISTORY_REFRESH_MS = 5 * 60_000; // reading a day of it takes a moment
const QUIT_MS = 2000; // the most that quitting waits for the display

// Linux has several names for a port, such as those in /dev/serial/by-id.
function samePort(a, b) {
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  return real(a) === real(b);
}

// getState() returns { items, connectionState }, and getHistory() a promise of
// the last HISTORY_MS from the history store. drawSource is draw.js as text.
// BrowserWindow is Electron's; openLcd and find are replaced in tests.
export function createLcdController({
  getState, getHistory, drawSource, BrowserWindow, log = () => {}, openLcd = UnoLcd.open, find = findUno,
}) {
  const build = createLcdModel();
  let wanted = false;    // enabled, or being checked for that
  let enabled = false;
  let port = '';         // '' finds the Uno by itself
  let problem = null;    // why the last check failed: { message, hint }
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

  async function open(path) {
    let opened = null; // onClose is also called when opening fails
    opened = await openLcd(path || null, { onClose: () => { if (lcd === opened) lcd = null; } });
    return opened;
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
      lcd = await open(port);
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

  // Runs `fn` when nothing else is using the display, and holds off updates.
  async function exclusive(fn) {
    while (busy) await work;
    busy = true;
    const run = fn().finally(() => { busy = false; });
    work = run.catch(() => {});
    return run;
  }

  function start() {
    enabled = true;
    retryAt = 0;
    clearInterval(timer);
    timer = setInterval(tick, TICK_MS);
  }

  // Turns on without a check, and keeps trying: for when it was on before.
  function resume() {
    wanted = true;
    setStatus('Connecting');
    start();
    tick();
  }

  // Turns on only if a display answers; otherwise `problem` says why not.
  async function enable() {
    if (wanted) return;
    wanted = true;
    problem = null;
    await exclusive(async () => {
      if (!wanted) return;
      setStatus('Checking');
      try {
        lcd = await open(port);
      } catch (err) {
        log(`LCD: check failed: ${err.message}`);
        if (wanted) problem = explain(err);
        wanted = false;
        setStatus('Off');
        return;
      }
      if (!wanted) return; // turned off meanwhile, which closes it
      shown = null;
      setStatus(`Connected (${lcd.path})`);
      start();
    });
  }

  async function disable() {
    wanted = false;
    enabled = false;
    problem = null;
    clearInterval(timer);
    await exclusive(async () => {
      if (wanted) return; // turned on again meanwhile
      await release();
      setStatus('Off');
    });
  }

  // While on, moves to the new port only if a display answers there.
  async function setPort(next) {
    const path = String(next ?? '').trim();
    problem = null;
    await exclusive(async () => {
      if (!enabled) { port = path; return; }
      try {
        const target = path || await find();
        if (!lcd || !target || !samePort(target, lcd.path)) {
          const opened = await open(path);
          const old = lcd;
          lcd = opened;
          shown = null;
          await old?.close();
          setStatus(`Connected (${opened.path})`);
        }
        port = path;
      } catch (err) {
        log(`LCD: check failed: ${err.message}`);
        problem = explain(err);
      }
    });
  }

  return {
    resume,
    enable,
    disable,
    setPort,
    // One of VIEWS. Shows at the next tick.
    setView: (next) => { view = VIEWS.includes(next) ? next : 'both'; },
    // Whether history leaves out what's at 100%.
    setHideFull: (on) => { hideFull = !!on; },
    // Reads the history again at the next tick.
    reloadHistory: () => { historyAt = 0; },
    getStatus: () => ({ enabled, status, view, hideFull, port, problem }),
    // Resolves when it's safe to quit.
    stop: () => Promise.race([disable(), new Promise((r) => setTimeout(r, QUIT_MS))]),
  };
}
