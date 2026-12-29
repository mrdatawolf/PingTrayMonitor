import test from 'node:test';
import assert from 'node:assert/strict';
import { createLcdModel, formatDuration } from '../electron/lcd/model.mjs';
import { lcdHistory, STRIP_WIDTH } from '../electron/lcd/history.mjs';
import { buildHistory, trimToRecorded } from '../src/lib/history.js';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const MIN = 60_000;
const ago = (ms, now = NOW) => new Date(now - ms).toISOString();
const check = (id, over = {}, item = {}) => [`p/s/checks/${id}`, {
  topicKey: `p/s/checks/${id}`, messageType: 'connection_status', sourceLabel: 'Site',
  payload: { id, label: id, type: 'icmp', available: true, latencyMs: 12.4, checkedAt: ago(0), refreshMinutes: 60, ...over },
  ...item,
}];
const items = (...list) => Object.fromEntries(list);

test('old data is never shown without a live connection', () => {
  const build = createLcdModel();
  for (const state of ['grey', 'black']) {
    assert.equal(build(items(check('a')), state, NOW).screen, 'message');
  }
  assert.equal(build({}, 'live', NOW).title, 'Waiting for data');
});

test('healthy checks are tiles', () => {
  const m = createLcdModel()(items(check('a'), check('b', { packetLoss: 5 })), 'live', NOW);
  assert.equal(m.title, 'All systems OK');
  assert.deepEqual(m.tiles.map((t) => t.value), ['12 ms', '5% loss']);
});

test('red checks are listed with how long they have been down', () => {
  const build = createLcdModel();
  build(items(check('a'), check('b', { available: false })), 'live', NOW);
  const down = items(check('a', { available: false }), check('b', { available: false }));
  build(down, 'live', NOW + MIN);
  const m = build(down, 'live', NOW + 6 * MIN);
  assert.equal(m.screen, 'problems');
  assert.deepEqual(m.rows.map((r) => [r.name, r.time]), [['a', '5m'], ['b', '6m+']]);
  assert.equal(m.rows[0].detail, 'Site: Not responding');
  // Up and down again starts over.
  build(items(check('a')), 'live', NOW + 7 * MIN);
  assert.equal(build(items(check('a', { available: false })), 'live', NOW + 8 * MIN).rows[0].time, '<1m');
});

test('a check that stopped reporting goes red', () => {
  const m = createLcdModel()(items(check('a', { refreshMinutes: 1, checkedAt: ago(10 * MIN) })), 'live', NOW);
  assert.equal(m.rows[0].detail, 'Site: No report for 10m');
});

test('acknowledged problems are not red', () => {
  const m = createLcdModel()(items(check('a', { available: false }, { acknowledged: true }), check('b')), 'live', NOW);
  assert.equal(m.screen, 'tiles');
  assert.deepEqual(m.tiles.map((t) => t.status), ['green', 'blue']);
});

test('warnings take over the screen, below anything red', () => {
  const build = createLcdModel();
  const late = check('late', { refreshMinutes: 1, checkedAt: ago(4 * MIN) });
  const m = build(items(check('ok'), late), 'live', NOW);
  assert.deepEqual([m.screen, m.tone, m.title], ['problems', 'orange', '1 warning']);
  assert.deepEqual(m.rows.map((r) => [r.name, r.detail]), [['late', 'Site: No report for 4m']]);
  const both = build(items(check('ok'), late, check('z', { available: false })), 'live', NOW);
  assert.equal(both.title, '1 down, 1 warning');
  assert.deepEqual(both.rows.map((r) => r.name), ['z', 'late']);
});

test('one of several locations down is a warning', () => {
  const at = (loc, available) => [`connections/s/${loc}/x/1`, {
    topicKey: `connections/s/${loc}/x/1`, messageType: 'connections_status',
    payload: { id: loc, subjectId: 's', subjectLabel: 'Fiber', type: 'icmp', available, checkedAt: ago(0), refreshMinutes: 60 },
  }];
  const m = createLcdModel()(items(at('a', true), at('b', true), at('c', false)), 'live', NOW);
  assert.deepEqual(m.rows.map((r) => [r.name, r.status, r.detail]), [['Fiber', 'orange', 'Down from 1 of 3 locations']]);
});

test('when all is green, tiles are followed by history, six at a time', () => {
  const build = createLcdModel();
  const all = items(...Array.from({ length: 13 }, (_, i) => check(`c${i}`)));
  const history = { title: 'Last 5h 0m', rows: Array.from({ length: 7 }, (_, i) => ({ name: `h${i}` })) };
  const start = Math.ceil(NOW / 32_000) * 32_000; // 4 pages of 8 seconds
  const shown = [0, 1, 2, 3, 4, 5].map((i) => build(all, 'live', start + i * 8000, history));
  assert.deepEqual(shown.map((m) => m.screen), ['tiles', 'tiles', 'history', 'history', 'tiles', 'tiles']);
  assert.deepEqual(shown.slice(2, 4).map((m) => m.rows.length), [6, 1]);
  assert.deepEqual([shown[3].page, shown[3].pages], [4, 4]);
  assert.equal(shown[2].title, 'Last 5h 0m');
  const screens = (view, h = history) => new Set([0, 1, 2, 3, 4, 5].map((i) => build(all, 'live', start + i * 8000, h, { view }).screen));
  assert.deepEqual([...screens('details')], ['tiles']);
  assert.deepEqual([...screens('history')], ['history']);
  assert.deepEqual([...screens('history', null)], ['tiles']); // none recorded yet
  for (const view of ['details', 'both', 'history']) {
    assert.equal(build(items(check('a', { available: false })), 'live', start, history, { view }).screen, 'problems');
  }
});

test('history can leave out what is at 100%', () => {
  const build = createLcdModel();
  const show = (uptimes, hideFull) => build(items(check('a')), 'live', 0,
    { title: 'Last 24 hours', rows: uptimes.map((uptime) => ({ uptime })) }, { view: 'history', hideFull });
  const uptimes = ['100%', '99.99%', 'No data', '100%'];
  assert.deepEqual(show(uptimes, true).rows.map((r) => r.uptime), ['99.99%', 'No data']);
  assert.equal(show(uptimes, false).rows.length, 4);
  const none = show(['100%', '100%'], true);
  assert.deepEqual([none.screen, none.rows, none.note], ['history', [], 'All 2 at 100% uptime']);
});

test('history rows combine locations by majority', () => {
  const from = NOW - 100 * MIN; // when recording starts
  const meta = Object.fromEntries(['a', 'b', 'c'].map((l) => [`connections/s/${l}/x/1`, {
    type: 'connections_status', label: l, groupId: 'subject:s', groupLabel: 'Fiber', subjectId: 's',
  }]));
  const [a, b, c] = Object.keys(meta);
  const rows = [{ t: from, e: 'app', v: 'start' }, { t: from, e: 'conn', v: 'live' }];
  for (let t = from; t <= NOW; t += 5 * MIN) rows.push({ t, e: 'app', v: 'tick', cs: 'live' });
  for (const k of [a, b, c]) rows.push({ t: from, k, s: 'green' });
  rows.push({ t: from + 50 * MIN, k: a, s: 'red' }, { t: from + 60 * MIN, k: b, s: 'red' });
  rows.push({ t: from + 70 * MIN, k: a, s: 'green' }, { t: from + 70 * MIN, k: b, s: 'green' });
  const full = buildHistory(rows, meta, { from: NOW - 24 * 60 * MIN, to: NOW, now: NOW });
  const { title, rows: [row, ...rest] } = lcdHistory(trimToRecorded(full));
  assert.equal(title, 'Last 1h 40m');
  assert.equal(rest.length, 0);
  assert.deepEqual([row.name, row.uptime, row.detail], ['Fiber', '90.0%', 'Down 10m, Partly down 10m']);
  assert.ok(row.strip.every(([x, w]) => x >= 0 && x + w <= STRIP_WIDTH));
  assert.equal(row.strip.at(-1)[2], 'red');
  // The bar is filled from edge to edge.
  assert.equal(Math.min(...row.strip.map(([x]) => x)), 0);
  assert.equal(Math.max(...row.strip.map(([x, w]) => x + w)), STRIP_WIDTH);
  // Untrimmed, it's a full day with the same numbers, and empty at the left.
  const day = lcdHistory(full);
  assert.deepEqual([day.title, day.rows[0].uptime], ['Last 24 hours', '90.0%']);
  assert.ok(Math.min(...day.rows[0].strip.map(([x]) => x)) > STRIP_WIDTH * 0.9);
  assert.equal(lcdHistory(trimToRecorded(buildHistory([], meta, { from, to: NOW, now: NOW }))), null);
});

test('long lists are paged', () => {
  const build = createLcdModel();
  const many = items(...Array.from({ length: 12 }, (_, i) => check(`c${i}`, { available: false })));
  const names = [0, 1, 2].flatMap((i) => build(many, 'live', NOW + i * 8000).rows.map((r) => r.name));
  assert.equal(new Set(names).size, 12);
});

test('durations', () => {
  assert.deepEqual([0, 5 * MIN, 125 * MIN, 72 * 60 * MIN].map(formatDuration), ['<1m', '5m', '2h 5m', '3d']);
});
