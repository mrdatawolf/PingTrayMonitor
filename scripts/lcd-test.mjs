// Draws a test picture on the LCD, then updates parts of it.
// Usage: npm run lcd:test [-- /dev/ttyACM1]
import { UnoLcd } from '../electron/lcd/uno.mjs';
import { rgb565 } from '../electron/lcd/blocks.mjs';

const lcd = await UnoLcd.open(process.argv[2]);
const { width, height } = lcd;
console.log(`Connected to ${lcd.path}: ${width}x${height}`);

const picture = new Uint16Array(width * height);
const box = (x, y, w, h, color) => {
  for (let row = y; row < y + h; row++) picture.fill(color, row * width + x, row * width + x + w);
};
const show = async (what) => {
  const start = performance.now();
  const { blocks, bytes } = await lcd.show(picture);
  console.log(`${what}: ${Math.round(performance.now() - start)} ms, ${blocks} blocks, ${bytes} bytes`);
};

const GREEN = rgb565(82, 196, 26), YELLOW = rgb565(250, 173, 20), RED = rgb565(255, 77, 79);
const TILE = rgb565(38, 45, 53);

// Color bars, a gradient, and a 4x2 grid of status tiles.
const bars = [[255, 255, 255], [255, 255, 0], [0, 255, 255], [0, 255, 0], [255, 0, 255], [255, 0, 0], [0, 0, 255], [0, 0, 0]];
bars.forEach((c, i) => box(i * width / 8, 0, width / 8, 60, rgb565(...c)));
for (let x = 0; x < width; x++) {
  const v = Math.round(x * 255 / (width - 1));
  box(x, 64, 1, 28, rgb565(v, v, v));
}
const tile = (i, color) => {
  const x = 8 + (i % 4) * 118, y = 104 + Math.floor(i / 4) * 108;
  box(x, y, 110, 100, TILE);
  box(x, y, 8, 100, color);
};
for (let i = 0; i < 8; i++) tile(i, GREEN);
await show('Full picture');

for (const [i, color] of [[2, YELLOW], [2, RED], [5, RED], [2, GREEN]]) {
  tile(i, color);
  await show(`Tile ${i + 1}`);
  await new Promise((r) => setTimeout(r, 700));
}
await show('No change');
await lcd.close();
