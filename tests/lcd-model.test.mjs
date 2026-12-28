import test from 'node:test';
import assert from 'node:assert/strict';
import { createLcdModel, formatDuration } from '../electron/lcd/model.mjs';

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
  assert.equal(m.screen, 'red');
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

test('long lists are paged', () => {
  const build = createLcdModel();
  const many = items(...Array.from({ length: 12 }, (_, i) => check(`c${i}`, { available: false })));
  const names = [0, 1, 2].flatMap((i) => build(many, 'live', NOW + i * 8000).rows.map((r) => r.name));
  assert.equal(new Set(names).size, 12);
});

test('durations', () => {
  assert.deepEqual([0, 5 * MIN, 125 * MIN, 72 * 60 * MIN].map(formatDuration), ['<1m', '5m', '2h 5m', '3d']);
});
