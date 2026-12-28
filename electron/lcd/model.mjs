// Decides what the LCD says, from the same items and rules as the tray icon.
// The result is plain data for draw.js: when it hasn't changed, neither has
// the picture.
import {
  summarizeItems, effectiveItemStatus, computeConnectionStatus, isStale,
} from '../../src/lib/connectionStatus.js';

export const RED_ROWS = 5;
export const TILES = 12;
const PAGE_MS = 8000;

export function formatDuration(ms) {
  const mins = Math.max(0, Math.floor(ms / 60_000));
  if (mins < 1) return '<1m';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ${mins % 60}m`;
  return `${Math.floor(hours / 24)}d`;
}

const nameOf = (item) => item.payload?.label || item.payload?.id || item.sourceLabel || item.topicKey;

function reasonFor(item, now) {
  const p = item.payload || {};
  if (item.messageType === 'process_status') return p.detail || 'Reported an error';
  if (isStale(item, now)) {
    const at = Date.parse(p.checkedAt || item.lastReceivedTracked || p.lastReceived);
    return Number.isNaN(at) ? 'Never reported' : `No report for ${formatDuration(now - at)}`;
  }
  if (p.error) return String(p.error);
  if (p.type === 'dated_file_exists') return 'File is missing';
  if (p.ageSeconds != null) return `Last updated ${formatDuration(p.ageSeconds * 1000)} ago`;
  if (p.type === 'file_mtime' || p.type === 'db_currency') return 'No data found';
  return 'Not responding';
}

function latencyText(p) {
  if (p.packetLoss > 0) return `${Math.round(p.packetLoss)}% loss`;
  return p.latencyMs != null ? `${Math.round(p.latencyMs)} ms` : null;
}

function itemValue(item, status) {
  const p = item.payload || {};
  if (status === 'grey') return 'No data';
  if (status === 'blue') return 'Seen';
  if (item.messageType === 'process_status') return status === 'green' ? 'OK' : 'Warning';
  if (status !== 'green') return 'Late';
  if (p.ageSeconds != null) return `${formatDuration(p.ageSeconds * 1000)} old`;
  return latencyText(p) || 'OK';
}

function subjectValue(subject, now) {
  if (!subject.total) return 'No data';
  if (subject.downCount) return `${subject.downCount} of ${subject.total} down`;
  if (subject.ackedCount) return 'Seen';
  const up = subject.items
    .filter((i) => !i.originOffline && computeConnectionStatus(i, now) === 'green' && i.payload?.latencyMs != null)
    .map((i) => i.payload.latencyMs);
  return up.length ? `${Math.round(up.reduce((a, b) => a + b, 0) / up.length)} ms` : 'OK';
}

const SERVER_VALUES = { green: 'Online', yellow: 'Checks missing', red: 'Internet down', brown: 'Not reporting' };
const TILE_ORDER = ['orange', 'yellow', 'brown', 'green', 'blue', 'grey'];

function page(list, size, now) {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const at = Math.floor(now / PAGE_MS) % pages;
  return { shown: list.slice(at * size, (at + 1) * size), page: at + 1, pages };
}

export function createLcdModel() {
  // key → when it went red. `exact` is false if it already was when first
  // seen, so that the time is only a minimum.
  const redSince = new Map();
  const known = new Set();

  function track(entries, now) {
    for (const { key, status } of entries) {
      if (status !== 'red') redSince.delete(key);
      else if (!redSince.has(key)) redSince.set(key, { at: now, exact: known.has(key) });
      known.add(key);
    }
  }

  return function build(items, connectionState, now) {
    const clock = new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    // Old data must never look healthy, so nothing is shown from it.
    if (connectionState === 'black') return { screen: 'message', tone: 'red', title: 'Broker unreachable', detail: 'Trying to reconnect', clock };
    if (connectionState !== 'live') return { screen: 'message', tone: 'grey', title: 'Connecting to broker', detail: 'No current data', clock };

    const sum = summarizeItems(Object.values(items || {}), now);
    const entries = [
      ...sum.subjects.map((s) => ({
        key: `subject/${s.subjectId}`, name: s.subjectLabel, value: subjectValue(s, now),
        status: s.status === 'green' && s.ackedCount ? 'blue' : s.status,
        reason: `Down from ${s.downCount} of ${s.total} location${s.total === 1 ? '' : 's'}`,
      })),
      ...sum.servers.map((s) => ({
        key: s.topicKey, name: s.label, value: SERVER_VALUES[s.status], status: s.status,
        reason: 'Site internet looks down',
      })),
      ...sum.regularItems.map((i) => {
        const status = effectiveItemStatus(i, now);
        return { key: i.topicKey, name: nameOf(i), source: i.sourceLabel, status, value: itemValue(i, status), reason: reasonFor(i, now) };
      }),
    ];
    track(entries, now);
    if (!entries.length) return { screen: 'message', tone: 'grey', title: 'Waiting for data', detail: 'Connected to the broker', clock };

    const count = (...statuses) => entries.filter((e) => statuses.includes(e.status)).length;
    const counts = {
      red: count('red'), yellow: count('yellow', 'orange'), green: count('green'),
      other: count('blue', 'brown', 'grey'),
    };

    if (counts.red) {
      const red = entries.filter((e) => e.status === 'red')
        .sort((a, b) => redSince.get(b.key).at - redSince.get(a.key).at || a.name.localeCompare(b.name));
      const { shown, ...paging } = page(red, RED_ROWS, now);
      return {
        screen: 'red', clock, counts, ...paging,
        rows: shown.map((e) => {
          const since = redSince.get(e.key);
          return {
            name: e.name,
            detail: e.source && e.source !== e.name ? `${e.source}: ${e.reason}` : e.reason,
            time: formatDuration(now - since.at) + (since.exact ? '' : '+'),
          };
        }),
      };
    }

    const tiles = entries.sort((a, b) =>
      TILE_ORDER.indexOf(a.status) - TILE_ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
    const { shown, ...paging } = page(tiles, TILES, now);
    return {
      screen: 'tiles', clock, counts, ...paging,
      tone: sum.aggregate,
      title: counts.yellow ? `${counts.yellow} warning${counts.yellow === 1 ? '' : 's'}`
        : sum.aggregate === 'green' ? 'All systems OK' : 'No current data',
      tiles: shown.map(({ name, value, status }) => ({ name, value, status })),
    };
  };
}
