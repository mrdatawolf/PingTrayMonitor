// Unified data-layer API for the renderer. In Electron, everything is
// delegated to the main process over the `window.electron` IPC bridge. In a
// browser (GitHub Pages), there is no main process — settings live in
// localStorage and the MQTT runtime (mqttClient.js) connects directly over
// wss. Components should use this module instead of touching
// `window.electron` or localStorage directly.
import { createMqttRuntime } from './mqttClient';
import { createDemoRuntime } from './demoRuntime';
import { useMonitorStore, useSettingsStore } from '../store';

export const isElectron = typeof window !== 'undefined' && !!window.electron;

// Baked in at build time by vite.demo.config.js (see `npm run build:demo` /
// start.sh --demo) — a self-contained build that fabricates its own data
// instead of connecting to a real MQTT broker.
export const isDemo = import.meta.env.VITE_DEMO_MODE === 'true';

const STORAGE_KEY = 'pingtray.settings';

const WEB_DEFAULT_SETTINGS = {
  theme: 'dark',
  removedTopics: [],
  acknowledgedTopics: [],
  mqttHost: '',
  mqttPort: 1883,
  mqttWsPort: 9001,
  mqttWsPath: '/ws',
  mqttProtocol: 'wss', // browsers can't open raw TCP, and https pages require wss
  mqttUsername: '',
  mqttPassword: '',
  sources: [],
};

function loadWebSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore — fall back to defaults */ }
  return null;
}

function saveWebSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch { /* localStorage unavailable — settings won't persist */ }
}

let webRuntime = null;

// Connects the data layer and wires live updates into the monitor/settings
// stores. Call once when the app mounts.
export function init() {
  const { setItems, setConnectionState, setRemovedTopics } = useMonitorStore.getState();
  const { setSettings, setTheme } = useSettingsStore.getState();

  if (isElectron) {
    window.electron.getItems().then(({ items, connectionState, removedTopics }) => {
      setItems(items || {});
      setConnectionState(connectionState);
      setRemovedTopics(removedTopics || []);
    });
    window.electron.getSettings().then((s) => { if (s) setSettings(s); });
    window.electron.getTheme().then((t) => { if (t) setTheme(t); });

    window.electron.onItems((items) => setItems(items));
    window.electron.onConnection((state) => setConnectionState(state));
    window.electron.onRemovedTopics((topics) => setRemovedTopics(topics));
    return;
  }

  const stored = loadWebSettings();
  const settings = { ...WEB_DEFAULT_SETTINGS, ...(stored || {}), mqttProtocol: 'wss' };
  setSettings(settings);
  setTheme(settings.theme);

  const runtimeHandlers = {
    onItems: (items) => setItems(items),
    onConnectionState: (state) => setConnectionState(state),
    onRemovedTopics: (removedTopics) => {
      setRemovedTopics(removedTopics);
      saveWebSettings({ ...loadWebSettings(), removedTopics });
    },
    onAcknowledged: (acknowledgedTopics) => {
      saveWebSettings({ ...loadWebSettings(), acknowledgedTopics });
    },
  };

  webRuntime = isDemo
    ? createDemoRuntime(runtimeHandlers)
    : createMqttRuntime(settings, settings.removedTopics, runtimeHandlers, settings.acknowledgedTopics);

  const snapshot = webRuntime.getSnapshot();
  setItems(snapshot.items);
  setConnectionState(snapshot.connectionState);
  setRemovedTopics(snapshot.removedTopics);
}

// Lets the main process switch the popup's page (e.g. tray menu → Settings).
// No-op outside Electron.
export function onNavigate(cb) {
  if (isElectron) window.electron.onNavigate?.(cb);
}

export async function saveSettings(newSettings) {
  if (isElectron) return window.electron.saveSettings(newSettings);

  const merged = { ...loadWebSettings(), ...newSettings, mqttProtocol: 'wss' };
  saveWebSettings(merged);
  webRuntime?.reconnect(merged);
  return { ok: true };
}

export function removeItem(topicKey) {
  if (isElectron) return window.electron.removeItem(topicKey);
  webRuntime?.removeItem(topicKey);
}

export function removeItems(topicKeys) {
  if (isElectron) return window.electron.removeItems(topicKeys);
  webRuntime?.removeItems(topicKeys);
}

export function setAcknowledged(topicKey, on) {
  if (isElectron) return window.electron.setAcknowledged(topicKey, on);
  webRuntime?.setAcknowledged(topicKey, on);
}

export function restoreItem(topicKey) {
  if (isElectron) return window.electron.restoreItem(topicKey);
  webRuntime?.restoreItem(topicKey);
}

export async function setTheme(mode) {
  const theme = mode === 'light' ? 'light' : 'dark';
  if (isElectron) return window.electron.setTheme(theme);

  saveWebSettings({ ...loadWebSettings(), theme });
  return { ok: true, theme };
}

export async function getAutostart() {
  if (isElectron) return window.electron.getAutostart();
  return false;
}

export async function setAutostart(enabled) {
  if (isElectron) return window.electron.setAutostart(enabled);
  return { ok: true, enabled: false };
}

// The Arduino LCD, which only the desktop app can drive:
// { enabled, status, view, hideFull, port, problem: null | { message, hint } }.
export const NO_LCD = { enabled: false, status: 'Off', view: 'both', hideFull: true, port: '', problem: null };

export async function getLcd() {
  if (isElectron) return window.electron.getLcd();
  return NO_LCD;
}

// Turning it on takes a few seconds, and only works if a display answers.
export async function setLcd(enabled) {
  if (isElectron) return window.electron.setLcd(enabled);
  return NO_LCD;
}

// Its serial port, or '' to find it. While on, only changes if a display answers.
export async function setLcdPort(port) {
  if (isElectron) return window.electron.setLcdPort(port);
  return NO_LCD;
}

// The serial ports there are: [{ path, name, isUno }].
export async function getLcdPorts() {
  return isElectron ? window.electron.getLcdPorts() : [];
}

// What it goes through while all is green: 'details', 'both' or 'history'.
export async function setLcdView(view) {
  if (isElectron) return window.electron.setLcdView(view);
  return NO_LCD;
}

// Whether its history leaves out checks at 100% uptime.
export async function setLcdHideFull(on) {
  if (isElectron) return window.electron.setLcdHideFull(on);
  return NO_LCD;
}

// Whether history leaves out unrecorded time at its start, in the History
// window and on the LCD.
export async function getHistoryTrim() {
  return isElectron ? window.electron.getHistoryTrim() : false;
}

export async function setHistoryTrim(on) {
  return isElectron ? window.electron.setHistoryTrim(on) : false;
}
