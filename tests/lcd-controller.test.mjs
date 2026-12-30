import test from 'node:test';
import assert from 'node:assert/strict';
import { createLcdController } from '../electron/lcd/controller.mjs';
import { explain } from '../electron/lcd/uno.mjs';

class FakeWindow {
  webContents = { executeJavaScript: async () => Buffer.alloc(8).toString('base64') };
  loadURL = async () => {};
  isDestroyed = () => false;
  destroy() {}
}

// Displays answer on the ports in `good`; the Uno found by itself is good[0].
function setup(good) {
  const opened = [], closed = [];
  const lcd = createLcdController({
    getState: () => ({ items: {}, connectionState: 'live' }),
    getHistory: async () => ({}),
    drawSource: '',
    BrowserWindow: FakeWindow,
    find: async () => good[0] ?? null,
    openLcd: async (path, { onClose }) => {
      const fail = (code, message) => {
        const err = Object.assign(new Error(message), { code });
        onClose(err);
        throw err;
      };
      await new Promise((r) => setTimeout(r, 5));
      const where = path || good[0];
      if (!where) fail('NO_UNO', 'No Arduino Uno found');
      if (!good.includes(where)) fail('NO_SKETCH', 'No sketch');
      opened.push(where);
      return { path: where, width: 2, height: 2, show: async () => {}, close: async () => { closed.push(where); } };
    },
  });
  return { lcd, opened, closed };
}

test('stays off, and says why, when there is no Arduino', async () => {
  const { lcd } = setup([]);
  await lcd.enable();
  const { enabled, problem, status } = lcd.getStatus();
  assert.equal(enabled, false);
  assert.equal(status, 'Off');
  assert.equal(problem.message, 'No Arduino Uno found');
  assert.ok(problem.hint);
});

test('goes on with the connection that was checked, and off again', async () => {
  const { lcd, opened, closed } = setup(['A']);
  await lcd.enable();
  assert.equal(lcd.getStatus().enabled, true);
  assert.equal(lcd.getStatus().status, 'Connected (A)');
  await lcd.disable();
  assert.deepEqual([opened, closed], [['A'], ['A']]);
  assert.equal(lcd.getStatus().status, 'Off');
});

test('a port set while off is what gets checked', async () => {
  const { lcd, opened } = setup(['A', 'B']);
  await lcd.setPort('bad');
  await lcd.enable();
  assert.equal(lcd.getStatus().enabled, false);
  await lcd.setPort(' B ');
  assert.equal(lcd.getStatus().problem, null);
  await lcd.enable();
  assert.deepEqual(opened, ['B']);
  await lcd.disable();
});

test('while on, moves only to a port that answers', async () => {
  const { lcd, opened, closed } = setup(['A', 'B']);
  await lcd.enable();
  await lcd.setPort('A'); // where it is already
  assert.deepEqual(opened, ['A']);
  await lcd.setPort('bad');
  assert.equal(lcd.getStatus().port, 'A');
  assert.equal(lcd.getStatus().enabled, true);
  assert.ok(lcd.getStatus().problem);
  assert.deepEqual(closed, []);
  await lcd.setPort('B');
  assert.deepEqual([opened, closed], [['A', 'B'], ['A']]);
  assert.equal(lcd.getStatus().port, 'B');
  await lcd.disable();
});

test('turning off during the check wins, and frees the port', async () => {
  const { lcd, opened, closed } = setup(['A']);
  const on = lcd.enable();
  await lcd.disable();
  await on;
  assert.equal(lcd.getStatus().enabled, false);
  assert.deepEqual(closed, opened);
});

test('when it was on before, stays on without an Arduino', async () => {
  const { lcd } = setup([]);
  lcd.resume();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(lcd.getStatus().enabled, true);
  assert.equal(lcd.getStatus().status, 'No Arduino Uno found');
  await lcd.disable();
});

test('explains what the serial library says', () => {
  const say = (text, platform) => explain(new Error(text), platform).message;
  assert.match(say('Error: Permission denied, cannot open /dev/ttyACM0', 'linux'), /permission/);
  assert.match(say('Opening COM3: Access denied', 'win32'), /Another program/);
  assert.match(say('Error Resource temporarily unavailable Cannot lock port', 'linux'), /Another program/);
  assert.match(say('Error: No such file or directory, cannot open /dev/ttyACM9', 'linux'), /doesn't exist/);
  assert.match(say('Opening COM9: File not found', 'win32'), /doesn't exist/);
});
