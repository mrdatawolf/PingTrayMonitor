// Runs in a hidden window (see controller.mjs), which loads this file as text:
// it can't import anything. Draws a model from model.mjs on a canvas.
/* eslint-disable no-unused-vars */
const COLORS = {
  red: '#ff4d4f', orange: '#fa8c16', yellow: '#faad14', green: '#52c41a',
  blue: '#4096ff', brown: '#a8703a', grey: '#7a7a7a', silent: '#a8703a',
};
const INK = '#f2f5f7', DIM = '#9aa5b1', PANEL = '#20262d';
const canvas = document.createElement('canvas');
const g = canvas.getContext('2d', { willReadFrequently: true });

function text(s, x, y, size, color, { align = 'left', bold = false, max = 0 } = {}) {
  g.font = `${bold ? 'bold ' : ''}${size}px sans-serif`;
  g.fillStyle = color;
  g.textAlign = align;
  g.textBaseline = 'middle';
  let t = String(s);
  if (max && g.measureText(t).width > max) {
    while (t && g.measureText(`${t}…`).width > max) t = t.slice(0, -1);
    t = `${t.trimEnd()}…`;
  }
  g.fillText(t, x, y);
}

function header(m, title, color, ink) {
  g.fillStyle = color;
  g.fillRect(0, 0, canvas.width, 40);
  text(title, 12, 21, 23, ink, { bold: true, max: 340 });
  text(m.clock, canvas.width - 12, 21, 20, ink, { align: 'right' });
}

function footer(m) {
  const y = canvas.height - 13;
  let x = 12;
  const { red, yellow, green, other } = m.counts;
  for (const [n, what, color] of [[red, 'down', 'red'], [yellow, 'warning', 'yellow'], [green, 'OK', 'green'], [other, 'other', 'grey']]) {
    if (!n) continue;
    g.fillStyle = COLORS[color];
    g.fillRect(x, y - 5, 10, 10);
    text(`${n} ${what}`, x + 16, y, 15, DIM);
    x += 16 + g.measureText(`${n} ${what}`).width + 18;
  }
  if (m.pages > 1) text(`${m.page}/${m.pages}`, canvas.width - 12, y, 15, DIM, { align: 'right' });
}

const screens = {
  message(m) {
    const w = canvas.width, h = canvas.height;
    g.fillStyle = COLORS[m.tone];
    g.fillRect(0, 0, w, 10);
    g.fillRect(0, h - 10, w, 10);
    text(m.title, w / 2, h / 2 - 22, 36, m.tone === 'red' ? COLORS.red : INK, { align: 'center', bold: true, max: w - 24 });
    text(m.detail, w / 2, h / 2 + 22, 20, DIM, { align: 'center', max: w - 24 });
    if (m.clock) text(m.clock, w / 2, h - 40, 20, DIM, { align: 'center' });
  },

  problems(m) {
    header(m, m.title, m.tone === 'red' ? '#b3202a' : COLORS.orange, m.tone === 'red' ? '#ffffff' : '#101010');
    // The fewer there are, the bigger.
    const n = m.pages > 1 ? 5 : m.rows.length;
    const [step, name, detail] = n <= 2 ? [125, 34, 21] : n === 3 ? [83, 27, 18] : [50, 20, 14];
    m.rows.forEach((r, i) => {
      const y = 45 + i * step, h = step - 4, color = COLORS[r.status];
      g.fillStyle = PANEL;
      g.fillRect(6, y, canvas.width - 12, h);
      g.fillStyle = color;
      g.fillRect(6, y, 7, h);
      text(r.time, canvas.width - 14, y + h * 0.33, name, color, { align: 'right', bold: true });
      const timeWidth = g.measureText(r.time).width;
      text(r.name, 22, y + h * 0.33, name, INK, { bold: true, max: canvas.width - 48 - timeWidth });
      text(r.detail, 22, y + h * 0.76, detail, DIM, { max: canvas.width - 40 });
    });
    footer(m);
  },

  history(m) {
    header(m, m.title, COLORS[m.tone] || COLORS.grey, m.tone === 'grey' ? '#ffffff' : '#101010');
    if (m.note) text(m.note, canvas.width / 2, 168, 30, INK, { align: 'center', bold: true, max: canvas.width - 24 });
    m.rows.forEach((r, i) => {
      const y = 45 + i * 42;
      g.fillStyle = PANEL;
      g.fillRect(6, y, canvas.width - 12, 39);
      text(r.name, 18, y + 11, 16, INK, { bold: true, max: 260 });
      const nameEnd = 18 + Math.min(260, g.measureText(r.name).width);
      text(r.uptime, canvas.width - 18, y + 11, 16, INK, { align: 'right', bold: true });
      const detailEnd = canvas.width - 18 - g.measureText(r.uptime).width - 10;
      text(r.detail, detailEnd, y + 11, 13, DIM, { align: 'right', max: detailEnd - nameEnd - 10 });
      // What's left dark wasn't recorded.
      g.fillStyle = '#000000';
      g.fillRect(18, y + 21, canvas.width - 36, 14);
      for (const [x, w, status] of r.strip) {
        g.fillStyle = COLORS[status];
        g.fillRect(18 + x, y + 21, w, 14);
      }
    });
    footer(m);
  },

  tiles(m) {
    header(m, m.title, COLORS[m.tone] || COLORS.grey, m.tone === 'grey' ? '#ffffff' : '#101010');
    m.tiles.forEach((t, i) => {
      const x = 6 + (i % 3) * 157, y = 45 + Math.floor(i / 3) * 63;
      g.fillStyle = PANEL;
      g.fillRect(x, y, 154, 59);
      g.fillStyle = COLORS[t.status] || COLORS.grey;
      g.fillRect(x, y, 6, 59);
      text(t.name, x + 14, y + 17, 14, DIM, { max: 134 });
      text(t.value, x + 14, y + 41, 21, INK, { bold: true, max: 134 });
    });
    footer(m);
  },
};

// Returns the picture as base64 of little-endian RGB565 pixels.
function draw(model, width, height) {
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  g.fillStyle = '#000000';
  g.fillRect(0, 0, width, height);
  screens[model.screen](model);
  const { data } = g.getImageData(0, 0, width, height);
  const out = new Uint8Array(width * height * 2);
  for (let i = 0, o = 0; i < data.length; i += 4) {
    const c = ((data[i] & 0xf8) << 8) | ((data[i + 1] & 0xfc) << 3) | (data[i + 2] >> 3);
    out[o++] = c & 255;
    out[o++] = c >> 8;
  }
  let s = '';
  for (let i = 0; i < out.length; i += 8192) s += String.fromCharCode(...out.subarray(i, i + 8192));
  return btoa(s);
}
