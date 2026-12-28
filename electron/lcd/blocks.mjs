// Encodes pictures for the LCD sketch on the Arduino Uno. Ported from Super13
// (super13/displays/arduino.py); the format is described at the top of its
// arduino/super13/super13.ino. Pictures are Uint16Arrays of RGB565 pixels.

const CELL = 16;               // pictures are compared in squares of this many pixels
export const BLOCK_ROWS = 48;  // the most rows sent in one block

export const rgb565 = (r, g, b) => ((r & 0xf8) << 8) | ((g & 0xfc) << 3) | (b >> 3);

// The bytes that draw the box { x, y, w, h } of a picture `width` pixels wide.
export function packBlock(picture, width, { x, y, w, h }) {
  const count = w * h;
  const out = new Uint8Array(3 * count + 16);
  let n = 0;
  out[n++] = 0x42; // 'B'
  for (const v of [x, y, w, h]) { out[n++] = v >> 8; out[n++] = v & 255; }

  const at = (i) => picture[(y + Math.floor(i / w)) * width + x + (i % w)];
  const seen = new Uint16Array(64);
  let last = 0;
  let literal = -1; // where the open list of new colors starts
  let i = 0;
  while (i < count) {
    const c = at(i);
    if (c === last) {
      const start = i;
      while (i < count && at(i) === c) i++;
      let run = i - start;
      literal = -1;
      while (run) {
        const part = Math.min(run, 65536);
        if (part <= 62) {
          out[n++] = part - 1;
        } else if (part <= 318) {
          out[n++] = 62;
          out[n++] = part - 63;
        } else {
          out[n++] = 63;
          out[n++] = (part - 1) >> 8;
          out[n++] = (part - 1) & 255;
        }
        run -= part;
      }
      continue;
    }
    const place = (((c >> 8) * 5 + (c & 255) * 11) & 255) >> 2;
    if (seen[place] === c) {
      out[n++] = 0x40 | place;
      literal = -1;
    } else {
      seen[place] = c;
      const r = ((c >> 11) - (last >> 11) + 2) & 31;
      const g = (((c >> 5) & 63) - ((last >> 5) & 63) + 2) & 63;
      const b = ((c & 31) - (last & 31) + 2) & 31;
      if (r < 4 && g < 4 && b < 4) {
        out[n++] = 0x80 | (r << 4) | (g << 2) | b;
        literal = -1;
      } else {
        if (literal < 0 || out[literal] === 0xff) {
          literal = n;
          out[n++] = 0xc0;
        } else {
          out[literal]++;
        }
        out[n++] = c >> 8;
        out[n++] = c & 255;
      }
    }
    last = c;
    i++;
  }

  let a = 0;
  let b = 0;
  for (let k = 1; k < n; k++) { a = (a + out[k]) & 255; b = (b + a) & 255; }
  out[n++] = a;
  out[n++] = b;
  return out.subarray(0, n);
}

// Boxes covering every difference between two pictures of the same size. With
// no old picture, that's all of it.
export function changedBoxes(old, picture, width, height) {
  const boxes = [];
  if (!old) {
    for (let y = 0; y < height; y += BLOCK_ROWS) {
      boxes.push({ x: 0, y, w: width, h: Math.min(BLOCK_ROWS, height - y) });
    }
    return boxes;
  }

  const wide = Math.ceil(width / CELL);
  const high = Math.ceil(height / CELL);
  const dirty = new Uint8Array(wide * high);
  for (let i = 0; i < picture.length; i++) {
    if (old[i] !== picture[i]) {
      dirty[Math.floor(Math.floor(i / width) / CELL) * wide + Math.floor((i % width) / CELL)] = 1;
    }
  }

  // Join cells into boxes: along each row (a gap of one cell costs less than
  // another block), then with a box of the same width just above.
  const done = [];
  let above = new Map();
  for (let y = 0; y < high; y++) {
    const here = new Map();
    const is = (x) => x < wide && dirty[y * wide + x];
    for (let x = 0; x < wide;) {
      if (!is(x)) { x++; continue; }
      const left = x;
      while (is(x) || (x < wide && is(x + 1))) x++;
      const key = `${left},${x}`;
      let box = above.get(key);
      above.delete(key);
      if (box && (y + 1 - box.top) * CELL > BLOCK_ROWS) { done.push(box); box = null; }
      box = box || { left, right: x, top: y };
      box.bottom = y + 1;
      here.set(key, box);
    }
    done.push(...above.values());
    above = here;
  }
  done.push(...above.values());

  // Trim each box to the pixels that really differ.
  for (const box of done.sort((p, q) => p.top - q.top || p.left - q.left)) {
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = box.top * CELL; y < Math.min(height, box.bottom * CELL); y++) {
      for (let x = box.left * CELL; x < Math.min(width, box.right * CELL); x++) {
        if (old[y * width + x] === picture[y * width + x]) continue;
        x0 = Math.min(x0, x); x1 = Math.max(x1, x);
        y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
    }
    boxes.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
  }
  return boxes;
}
