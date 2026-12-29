// Decides what the LCD says, from the same items and rules as the tray icon.
// The result is plain data for draw.js: when it hasn't changed, neither has
// the picture.
import {
  summarizeItems, effectiveItemStatus, computeConnectionStatus, isStale,
} from '../../src/lib/connectionStatus.js';

export const PROBLEM_ROWS = 5;
export const TILES = 12;
export const HISTORY_ROWS = 6;
// What to go through while nothing is wrong.
export const VIEWS = ['details', 'both', 'history'];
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
  if (item.messageType === 'process_status') {
    return p.detail || (item.computedStatus === 'red' ? 'Reported an error' : 'Reported a warning');
  }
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
const PROBLEM_ORDER = ['red', 'orange', 'yellow'];
const TILE_ORDER = ['brown', 'green', 'blue', 'grey'];

const levelOf = (status) => (status === 'red' ? 'down' : PROBLEM_ORDER.includes(status) ? 'warning' : null);

const pageAt = (now) => Math.floor(now / PAGE_MS);
const pageCount = (list, size) => Math.max(1, Math.ceil(list.length / size));

function page(list, size, n) {
  const pages = pageCount(list, size);
  const at = n % pages;
  return { shown: list.slice(at * size, (at + 1) * size), page: at + 1, pages };
}

export function createLcdModel() {
  // key → since when it's been down, or a warning. `exact` is false if it
  // already was when first seen, so that the time is only a minimum.
  const since = new Map();
  const known = new Set();

  function track(entries, now) {
    for (const { key, status } of entries) {
      const level = levelOf(status);
      if (!level) since.delete(key);
      else if (since.get(key)?.level !== level) since.set(key, { level, at: now, exact: known.has(key) });
      known.add(key);
    }
  }

  // `history` is from lcdHistory (history.mjs), or null while there is none;
  // the tiles are shown then, whatever the view. `hideFull` leaves out the
  // rows that say 100%.
  return function build(items, connectionState, now, history = null, { view = 'both', hideFull = false } = {}) {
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
        reason: s.status === 'red' ? 'Site internet looks down' : `Not reporting: ${s.missing.map((c) => c.label).join(', ')}`,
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

    const problems = entries.filter((e) => levelOf(e.status));
    if (problems.length) {
      problems.sort((a, b) => PROBLEM_ORDER.indexOf(a.status) - PROBLEM_ORDER.indexOf(b.status)
        || since.get(b.key).at - since.get(a.key).at || a.name.localeCompare(b.name));
      const { shown, ...paging } = page(problems, PROBLEM_ROWS, pageAt(now));
      return {
        screen: 'problems', clock, counts, ...paging,
        tone: counts.red ? 'red' : 'orange',
        title: [
          counts.red && `${counts.red} down`,
          counts.yellow && `${counts.yellow} warning${counts.yellow === 1 ? '' : 's'}`,
        ].filter(Boolean).join(', '),
        rows: shown.map((e) => {
          const { at, exact } = since.get(e.key);
          return {
            name: e.name,
            status: e.status,
            detail: e.source && e.source !== e.name ? `${e.source}: ${e.reason}` : e.reason,
            time: formatDuration(now - at) + (exact ? '' : '+'),
          };
        }),
      };
    }

    // Nothing is wrong: every tile, then every history row, and again, or
    // only one of them.
    const tiles = entries.sort((a, b) =>
      TILE_ORDER.indexOf(a.status) - TILE_ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
    const rows = (history?.rows || []).filter((r) => !hideFull || r.uptime !== '100%');
    const historyPages = history && view !== 'details' ? pageCount(rows, HISTORY_ROWS) : 0;
    const tilePages = historyPages && view === 'history' ? 0 : pageCount(tiles, TILES);
    const pages = tilePages + historyPages;
    const at = pageAt(now) % pages;
    const general = { clock, counts, page: at + 1, pages, tone: sum.aggregate };
    if (at >= tilePages) {
      return {
        ...general, screen: 'history', title: history.title,
        rows: page(rows, HISTORY_ROWS, at - tilePages).shown,
        ...(rows.length ? {} : { note: `All ${history.rows.length} at 100% uptime` }),
      };
    }
    return {
      ...general, screen: 'tiles',
      title: sum.aggregate === 'green' ? 'All systems OK' : 'No current data',
      tiles: page(tiles, TILES, at).shown.map(({ name, value, status }) => ({ name, value, status })),
    };
  };
}
