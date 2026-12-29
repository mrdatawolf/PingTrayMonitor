// Turns the recorded history (buildHistory in src/lib/history.js) into rows
// for the LCD: one per check, or per subject for multi-location ones, using
// the same majority rule as its tile.
import { combineSteps, segmentsToEvents } from '../../src/lib/history.js';
import { subjectAggregateStatus } from '../../src/lib/connectionStatus.js';
import { formatDuration } from './model.mjs';

export const HISTORY_MS = 24 * 3_600_000;
export const STRIP_WIDTH = 444; // pixels, for draw.js

// Drawn in this order, so that short problems stay visible.
const DRAW_ORDER = ['green', 'grey', 'silent', 'yellow', 'red'];

function combine(group, to) {
  if (group.series.length === 1) return group.series[0].segments;
  const steps = combineSteps(group.series.map((s) => segmentsToEvents(s.segments)), (...now) => {
    const known = now.filter((s) => s === 'green' || s === 'yellow' || s === 'red');
    if (!known.length) return now.includes('silent') ? 'silent' : now.includes('grey') ? 'grey' : null;
    const status = subjectAggregateStatus(known.filter((s) => s === 'red').length, known.length);
    return status === 'orange' ? 'yellow' : status;
  });
  return steps
    .map(({ t, s }, i) => ({ a: t, b: steps[i + 1]?.t ?? to, s }))
    .filter((seg) => seg.s && seg.b > seg.a);
}

function formatUptime(pct) {
  if (pct == null) return 'No data';
  if (pct >= 100) return '100%';
  return pct >= 99 ? `${(Math.floor(pct * 100) / 100).toFixed(2)}%` : `${(Math.floor(pct * 10) / 10).toFixed(1)}%`;
}

function row(name, segments, isSubject, { from, to }) {
  const ms = { green: 0, yellow: 0, red: 0, grey: 0, silent: 0 };
  for (const seg of segments) ms[seg.s] += seg.b - seg.a;
  const known = ms.green + ms.yellow + ms.red;
  const x = (t) => Math.round(((t - from) / (to - from)) * STRIP_WIDTH);
  const detail = [
    ms.red && `Down ${formatDuration(ms.red)}`,
    ms.yellow && `${isSubject ? 'Down from some locations' : 'Late'} ${formatDuration(ms.yellow)}`,
  ].filter(Boolean).join(', ');
  return {
    name,
    uptime: formatUptime(known ? ((known - ms.red) / known) * 100 : null),
    detail: detail || (known ? 'No downtime' : 'Not reporting'),
    strip: [...segments]
      .sort((p, q) => DRAW_ORDER.indexOf(p.s) - DRAW_ORDER.indexOf(q.s))
      .map((seg) => {
        const w = Math.max(x(seg.b) - x(seg.a), seg.s === 'green' ? 0 : 2);
        return [Math.min(x(seg.a), STRIP_WIDTH - w), w, seg.s];
      }),
  };
}

export function lcdHistory(history) {
  if (!history.coverage.length) return null;
  const span = history.to - history.from;
  // Servers are left out: when one goes silent, its checks' strips show it.
  const rows = history.groups.filter((g) => g.type !== 'heartbeat').flatMap((g) => (
    g.type === 'connections_status'
      ? [row(g.label, combine(g, history.to), g.series.length > 1, history)]
      : g.series.map((s) => row(s.label, s.segments, false, history))));
  const title = HISTORY_MS - span < 10 * 60_000 ? 'Last 24 hours' : `Last ${formatDuration(span)}`;
  return rows.length ? { title, rows } : null;
}
