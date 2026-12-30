'use strict';
// Turns the finished mix into a 320 kbps MP3, away from the window so the app stays smooth.
const { parentPort, workerData } = require('worker_threads'), fs = require('fs'), path = require('path');
const lame = new Function(fs.readFileSync(path.join(__dirname, 'src', 'vendor', 'lamejs.iife.js'), 'utf8') + ';return lamejs;')();
function tag(title) { const f = (id, t) => { const b = Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(t, 'utf16le')]), h = Buffer.alloc(10); h.write(id); h.writeUInt32BE(b.length, 4); return Buffer.concat([h, b]); }; const b = Buffer.concat([f('TIT2', title), f('TENC', 'Milaap')]), h = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0]); for (let i = 0; i < 4; i++) h[6 + i] = (b.length >> (21 - 7 * i)) & 127; return Buffer.concat([h, b]); }
try {
  const { src, part, title } = workerData, i = fs.openSync(src, 'r'), o = fs.openSync(part, 'w'), size = fs.fstatSync(i).size - 44, enc = new lame.Mp3Encoder(2, 44100, 320), F = 1152 * 40, buf = Buffer.alloc(F * 4);
  const put = (b) => { let k = 0; while (k < b.length) k += fs.writeSync(o, b, k); }; put(tag(title)); let at = 0, last = 0;
  while (at < size) {
    const n = fs.readSync(i, buf, 0, Math.min(buf.length, size - at), 44 + at); if (!n) break; at += n; const m = n >> 2, L = new Int16Array(m), R = new Int16Array(m);
    for (let k = 0; k < m; k++) { L[k] = buf.readInt16LE(k * 4); R[k] = buf.readInt16LE(k * 4 + 2); }
    for (let k = 0; k < m; k += 1152) { const d = enc.encodeBuffer(L.subarray(k, k + 1152), R.subarray(k, k + 1152)); if (d.length) put(Buffer.from(d.buffer, d.byteOffset, d.byteLength)); }
    if (at / size - last > 0.01) { last = at / size; parentPort.postMessage({ p: last }); }
  }
  const d = enc.flush(); if (d.length) put(Buffer.from(d.buffer, d.byteOffset, d.byteLength)); fs.closeSync(i); fs.closeSync(o); parentPort.postMessage({ done: true });
} catch (e) { parentPort.postMessage({ error: String(e && e.message), code: e && e.code }); }
