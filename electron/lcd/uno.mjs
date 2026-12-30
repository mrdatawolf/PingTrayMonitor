// The LCD shield on an Arduino Uno running Super13's sketch, over USB serial.
// Ported from Super13 (super13/displays/arduino.py).
import { packBlock, changedBoxes } from './blocks.mjs';

const BAUD = 1000000;
const SKETCH_VERSION = 1;
const HELLO = /S13 (\d+) (\d+) (\d+) (\d+)\n/;
const HELLO_MS = 6000;    // restarting the Uno takes about 3 seconds
const SILENCE_MS = 3000;  // without an answer before giving up
const ACK_BYTES = 64;     // how many bytes each '.' stands for
const SPARE = 16;         // bytes of the Uno's buffer to leave free
// The Uno's own USB chip. Copies often use one that many other devices have
// too, so those need an explicit path.
const UNOS = new Set(['2341:0043', '2341:0001', '2341:0243', '2a03:0043', '2a03:0001']);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Loaded on demand: it's a native module, and the app must still start
// where it isn't available.
const loadSerialPort = async () => {
  try {
    return (await import('serialport')).SerialPort;
  } catch (err) {
    throw problem('NO_LIBRARY', "This copy of the app can't use serial ports", err);
  }
};

const problem = (code, message, cause) => Object.assign(new Error(message, { cause }), { code });

// The USB serial ports: [{ path, name, isUno }], Unos first.
export async function listPorts() {
  const ports = await (await loadSerialPort()).list();
  return ports
    .filter((p) => p.vendorId)
    .map((p) => ({
      path: p.path,
      name: p.friendlyName || p.manufacturer || '',
      isUno: UNOS.has(`${p.vendorId}:${p.productId}`.toLowerCase()),
    }))
    .sort((a, b) => b.isUno - a.isUno);
}

export async function findUno() {
  return (await listPorts()).find((p) => p.isUno)?.path ?? null;
}

// Why UnoLcd.open() failed, and what to do about it: { message, hint }.
export function explain(err, platform = process.platform) {
  const text = err.message || String(err);
  const busy = { message: 'Another program is using that serial port', hint: 'Close it (the Arduino IDE, or another copy of this app), then try again.' };
  switch (err.code) {
    case 'NO_LIBRARY': return { message: text, hint: 'Its serial library is missing or failed to load. Install the latest version, or run "npm ci" if you start the app from its source folder.' };
    case 'NO_UNO': return { message: text, hint: 'Plug it in with a USB data cable. If it is plugged in already, it may be a copy of the Uno: pick its serial port below.' };
    case 'NO_SKETCH': return { message: text, hint: 'Check that this is the right port, then upload the Super13 screen sketch to the Arduino.' };
    case 'WRONG_SKETCH': return { message: text, hint: 'Upload the matching Super13 screen sketch to the Arduino.' };
    default:
  }
  if (/lock|busy|temporarily unavailable/i.test(text)) return busy;
  if (/permission|access (is )?denied/i.test(text)) {
    if (platform === 'win32') return busy; // how Windows says so
    return {
      message: "You don't have permission to use that serial port",
      hint: platform === 'linux' ? 'Run "sudo usermod -aG dialout $USER", then log out and in again.' : '',
    };
  }
  if (/no such file|file not found/i.test(text)) return { message: "That serial port doesn't exist", hint: 'Check that the Arduino is plugged in, or pick another port.' };
  return { message: text, hint: '' };
}

// Any error closes the connection; open a new one to carry on. `onClose` is
// called once with the reason, or with null after close().
export class UnoLcd {
  static async open(path, { onClose } = {}) {
    const SerialPort = await loadSerialPort();
    const where = path || await findUno();
    if (!where) throw problem('NO_UNO', 'No Arduino Uno found');
    const lcd = new UnoLcd(new SerialPort({ path: where, baudRate: BAUD, autoOpen: false }), onClose);
    try {
      await lcd.#start();
    } catch (err) {
      lcd.#fail(err);
      await lcd.#released; // so that it can be tried again right away
      throw err;
    }
    return lcd;
  }

  #port;
  #onClose;
  #onData = () => {};
  #reject = null;     // of whatever is being waited for
  #closed = null;     // why, once closed
  #released = Promise.resolve(); // once the port is free again
  #sent = 0;
  #used = 0;
  #room = 0;
  #shown = null;      // the picture on the display, when known
  #queue = Promise.resolve();

  constructor(port, onClose) {
    this.#port = port;
    this.#onClose = onClose;
    this.path = port.path;
    port.on('data', (data) => this.#onData(data));
    port.on('error', (err) => this.#fail(err));
    port.on('close', () => this.#fail(new Error('The Uno was unplugged')));
  }

  #fail(err) {
    if (this.#closed) return;
    this.#closed = err || new Error('The display was closed');
    this.#shown = null;
    this.#reject?.(this.#closed);
    if (this.#port.isOpen) this.#released = new Promise((resolve) => { this.#port.close(() => resolve()); });
    this.#onClose?.(err);
  }

  // Runs `begin(resolve)`, rejecting if the connection fails meanwhile.
  #wait(begin) {
    return new Promise((resolve, reject) => {
      if (this.#closed) { reject(this.#closed); return; }
      this.#reject = reject;
      begin(resolve);
    }).finally(() => { this.#reject = null; this.#onData = () => {}; });
  }

  async #start() {
    const port = this.#port;
    const call = (method, ...args) => new Promise((resolve, reject) => {
      port[method](...args, (err) => (err ? reject(err) : resolve()));
    });
    await call('open');
    // Restart it, as its reset button does, so that it introduces itself.
    await call('set', { dtr: false, rts: false });
    await sleep(100);
    await call('flush');
    let timer;
    const hello = this.#wait((resolve) => {
      let got = '';
      this.#onData = (data) => {
        got = (got + data.toString('latin1')).slice(-400);
        const found = HELLO.exec(got);
        if (found) resolve(found.slice(1).map(Number));
      };
      timer = setTimeout(() => this.#fail(problem('NO_SKETCH', `No Super13 screen sketch answered on ${this.path}`)), HELLO_MS);
    }).finally(() => clearTimeout(timer));
    const [[version, width, height, room]] = await Promise.all([hello, call('set', { dtr: true, rts: true })]);
    if (version !== SKETCH_VERSION) {
      throw problem('WRONG_SKETCH', `The Uno has version ${version} of the screen sketch, but this needs ${SKETCH_VERSION}`);
    }
    this.width = width;
    this.height = height;
    this.#room = room;
  }

  // Draws a picture (a Uint16Array of RGB565 pixels), sending only what
  // changed. Resolves once it's on the display, with what it took.
  show(picture) {
    const run = this.#queue.then(() => this.#show(Uint16Array.from(picture)));
    this.#queue = run.catch(() => {});
    return run;
  }

  async #show(picture) {
    if (picture.length !== this.width * this.height) throw new Error('The picture is the wrong size');
    const boxes = changedBoxes(this.#shown, picture, this.width, this.height);
    this.#shown = null; // not known until it's all there
    let bytes = 0;
    for (const box of boxes) {
      const block = packBlock(picture, this.width, box);
      bytes += block.length;
      await this.#send(block);
    }
    this.#shown = picture;
    return { blocks: boxes.length, bytes };
  }

  #send(block) {
    let timer;
    return this.#wait((resolve) => {
      let at = 0;
      const listen = () => {
        clearTimeout(timer);
        timer = setTimeout(() => this.#fail(new Error('The Uno stopped answering')), SILENCE_MS);
      };
      // Never more on the way than the Uno has room for.
      const pump = () => {
        const free = this.#room - SPARE - (this.#sent - this.#used);
        const left = block.length - at;
        if (!left || free < Math.min(ACK_BYTES, left)) return;
        const part = block.subarray(at, at + free);
        at += part.length;
        this.#sent += part.length;
        this.#port.write(part);
      };
      this.#onData = (data) => {
        listen();
        for (const answer of data) {
          if (answer === 0x2e) {                 // '.'
            this.#used += ACK_BYTES;
          } else if (answer === 0x4b) {          // 'K'
            resolve();
          } else {
            this.#fail(new Error('Some data was damaged on the way to the Uno'));
            return;
          }
        }
        pump();
      };
      listen();
      pump();
    }).finally(() => clearTimeout(timer));
  }

  // Wait for this before quitting: Electron crashes if it exits while the
  // port is still closing.
  close() {
    this.#fail(null);
    return this.#released;
  }
}
