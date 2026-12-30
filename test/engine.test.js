'use strict';
const test = require('node:test'), assert = require('node:assert');
const E = require('../src/engine.js'), SR = E.SR;

// a small made-up dance loop: kick, hat, snare, bass and chords. A lift every 8 bars.
function song({ bpm = 120, secs = 60, root = 0, lead = 0.2, drift = 0, level = 0.5, drums = true }) {
  const n = Math.round(secs * SR), L = new Float32Array(n), R = new Float32Array(n); let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1;
  const hit = (t, len, f) => { const a = Math.round(t * SR), m = Math.round(len * SR); for (let i = 0; i < m && a + i < n; i++) { if (a + i < 0) continue; const v = f(i / SR, i / m) * level; L[a + i] += v; R[a + i] += v; } };
  let t = lead, b = 0; const beats = [];
  while (t < secs) {
    const per = 60 / (bpm * (1 + drift * Math.sin(b / 40))), full = Math.floor(b / 32) % 2 === 1; beats.push(t);
    if (drums) { hit(t, 0.25, (x, u) => 0.9 * Math.sin(2 * Math.PI * (50 * x + 6 * (1 - Math.exp(-x * 40)))) * (1 - u) * (b % 4 ? 0.8 : 1)); if (b % 4 === 1 || b % 4 === 3) hit(t, 0.12, (x, u) => 0.4 * rnd() * (1 - u)); if (full) hit(t + per / 2, 0.05, (x, u) => 0.25 * rnd() * (1 - u)); }
    if (b % 4 === 0) for (const k of [0, 3, 7]) { const f = 220 * Math.pow(2, (root + k + [0, 5, 7, 3][Math.floor(b / 4) % 4]) / 12); hit(t, per * 4, (x) => (full ? 0.16 : 0.07) * (Math.sin(2 * Math.PI * f * x) + 0.4 * Math.sin(4 * Math.PI * f * x)) * Math.min(1, x * 50)); }
    t += per; b++;
  }
  return { pcm: [L, R], beats };
}
function render(songs, blends, opts) { const plan = E.makePlan(songs.map((s, i) => ({ an: s.an, ...(opts || [])[i] })), blends || []), parts = []; const r = new E.Renderer(plan, (c) => parts.push(c)); songs.forEach((s) => r.add(s.pcm)); const len = parts.reduce((a, p) => a + p.length, 0), o = new Int16Array(len); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return { plan, out: o }; }
const make = (o) => { const s = song(o); s.an = E.analyze(...s.pcm); return s; };
const quiet = (o, a, b) => { let m = 0; for (let i = Math.floor(a * SR); i < b * SR; i++) m = Math.max(m, Math.abs(o[i * 2])); return m / 32767; };

for (const bpm of [72, 90, 100, 120, 128.4, 145, 174]) test('finds the speed of a ' + bpm + ' BPM song', () => {
  const s = make({ bpm }), r = s.an.bpm / bpm; assert.ok([0.5, 1, 2].some((k) => Math.abs(r - k) < 0.004), 'got ' + s.an.bpm); assert.ok(s.an.beatOk);
  const per = 60 / s.an.bpm, e = ((s.an.beat0 - 0.2) % per + per) % per; assert.ok(Math.min(e, per - e) < 0.025, 'beat is off by ' + Math.min(e, per - e));
});
test('finds the first beat of the bar', () => { for (const lead of [0.2, 0.9, 1.4]) { const s = make({ bpm: 124, lead }), bar = 240 / 124, e = ((s.an.beat0 - lead) % bar + bar) % bar; assert.ok(Math.min(e, bar - e) < 0.05, 'off by ' + e); } });
test('blend keeps both songs on the same beat', () => {
  const a = make({ bpm: 120 }), b = make({ bpm: 128, lead: 0.5 });
  for (const style of ['smooth', 'bass', 'ramp']) {
    const plan = E.makePlan([a, b], [{ style }]), j = plan.blends[0]; assert.ok(j.sync);
    const near = (x, g) => Math.min(...g.map((v) => Math.abs(v - x))); for (let k = 0; k <= j.beats; k++) { assert.ok(near(j.a0 + (j.a1 - j.a0) * k / j.beats, a.beats) < 0.03); if (k < j.beats) assert.ok(near(j.b0 + (j.b1 - j.b0) * k / j.beats, b.beats) < 0.03); }
  }
});
test('half and double speed songs line up', () => { const a = make({ bpm: 75 }), b = make({ bpm: 148 }), j = E.makePlan([a, b], [{ style: 'bass' }]).blends[0]; assert.ok(j.sync); assert.ok(Math.abs(j.ratio - 1) < 0.06); });
test('wobbly live drumming still lines up', () => { const a = make({ bpm: 110, drift: 0.006, secs: 90 }), b = make({ bpm: 112 }), j = E.makePlan([a, b], []).blends[0]; const near = (x, g) => Math.min(...g.map((v) => Math.abs(v - x))); assert.ok(near(j.a0, a.beats) < 0.05); assert.ok(near(j.a1, a.beats) < 0.05); });
test('every style renders the planned length, with no gaps, clicks or overload', () => {
  const s = [make({ bpm: 120 }), make({ bpm: 126, root: 1, lead: 0.4 }), make({ bpm: 100, root: 5 })];
  for (const style of E.STYLES) { const { plan, out } = render(s, [{ style }, { style }]); assert.ok(Math.abs(out.length / 2 / SR - plan.length) < 0.05, style + ' length'); let pk = 0; for (const v of out) pk = Math.max(pk, Math.abs(v)); assert.ok(pk < 32767 * 0.985, 'peak'); for (const j of plan.blends) for (let t = j.t0 - 1; t < j.t1 + 1; t += 0.6) assert.ok(quiet(out, t, t + 0.6) > 0.01, style + ' has a gap at ' + t); }
});
test('loud and quiet songs come out level', () => { const s = [make({ level: 0.6 }), make({ level: 0.12, bpm: 122 })], { plan, out } = render(s); const pw = (a, b) => { let e = 0, c = 0; for (let i = Math.floor(a * SR); i < b * SR; i++) { e += out[i * 2] ** 2; c++; } return 10 * Math.log10(e / c); }; const d = Math.abs(pw(5, 40) - pw(plan.blends[0].t1 + 1, plan.blends[0].t1 + 36)); assert.ok(d < 3, 'differs by ' + d + ' dB'); });
test('song without a beat gets a safe fade', () => { const n = SR * 40, L = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = 0.2 * Math.sin(2 * Math.PI * 220 * i / SR) * (0.7 + 0.3 * Math.sin(i / SR / 3)); const p = { pcm: [L, L] }; p.an = E.analyze(L, L); const b = make({}); for (const style of ['smooth', 'bass', 'ramp', 'echo', 'cut', undefined]) { const { plan, out } = render([p, b], [{ style }]); assert.ok(out.length > 0 && Number.isFinite(plan.length)); if (!p.an.beatOk) assert.ok(!plan.blends[0].sync); } });
test('silent and very short files are refused clearly', () => { assert.throws(() => E.analyze(new Float32Array(SR * 20), new Float32Array(SR * 20)), /SILENT/); const s = song({ secs: 3 }); assert.throws(() => E.analyze(...s.pcm), /TOO_SHORT/); const q = new Float32Array(SR * 30); q[SR] = 0.5; assert.throws(() => E.analyze(q, q), /TOO_SHORT/); });
test('damaged samples do not break the mix', () => { const a = make({}), b = make({}); a.pcm[0][SR * 30] = NaN; b.pcm[1][SR * 3] = Infinity; const { out } = render([a, b]); assert.ok(out.length > 0); });
test('short songs, tiny trims and long blends stay in range', () => {
  const s = [make({ secs: 12 }), make({ secs: 9.5, bpm: 130 }), make({ secs: 15, bpm: 90 })];
  for (const bars of [2, 4, 8, 16]) for (const style of E.STYLES) for (const nudge of [-4, 0, 3]) { const { plan, out } = render(s, [{ bars, style, nudge }, { bars, style, nudge }]); for (const j of plan.blends) { assert.ok(j.a0 >= 0 && j.b0 >= 0 && j.a1 >= j.a0 && j.b1 >= j.b0, JSON.stringify(j)); } for (const x of plan.songs) assert.ok(x.bodyTo >= x.bodyFrom - 1e-6); assert.ok(Math.abs(out.length / 2 / SR - plan.length) < 0.05); }
});
test('one song alone still works', () => { const a = make({ secs: 20 }), { out } = render([a]); assert.ok(Math.abs(out.length / 2 / SR - (a.an.end - a.an.start)) < 0.1); });
test('best part picks a shorter, loud section', () => { const a = make({ secs: 200 }), [x, y] = E.bestPart(a.an, 75); assert.ok(y - x > 40 && y - x < 100); });
test('speed change keeps the pitch', () => { const n = SR * 4, L = new Float32Array(n); for (let i = 0; i < n; i++) L[i] = Math.sin(2 * Math.PI * 440 * i / SR); const o = E.warp([L, L], SR * 3, (t) => t * 1.2, null)[0]; let z = 0; for (let i = SR; i < SR * 2; i++) if (o[i - 1] < 0 && o[i] >= 0) z++; assert.ok(Math.abs(z - 440) < 5, 'got ' + z); });
test('stretched drums land on the beat in the finished sound', () => {
  const n = SR * 12, L = new Float32Array(n), per = 0.5; for (let b = 0; b < 24; b++) for (let i = 0; i < 1500; i++) L[Math.round((b * per + 0.1) * SR) + i] = Math.sin(i * 0.05) * (1 - i / 1500);
  const cum = [0]; for (let k = 0; k < 16; k++) cum.push(cum[k] + per * (1 - 0.18 * (k + 0.5) / 16)); const pos = (t) => { let k = 0; while (k < 15 && cum[k + 1] <= t) k++; return 0.1 + (k + (t - cum[k]) / (cum[k + 1] - cum[k])) * per; };
  const o = E.warp([L, L], Math.round(cum[16] * SR), pos, null)[0]; for (let k = 1; k < 16; k++) { const c = Math.round(cum[k] * SR); let at = -1; for (let i = c - 1800; i < c + 1800; i++) if (Math.abs(o[i]) > 0.3) { at = i; break; } assert.ok(at > 0 && Math.abs(at - c) / SR < 0.02, 'beat ' + k + ' off by ' + ((at - c) / SR * 1000).toFixed(1) + ' ms'); }
});
module.exports = { song };
