/* Milaap audio engine. Plain JavaScript with no dependencies.
   Runs in a Web Worker inside the app and in Node for the tests.
   Copyright (c) Happy Arora. */
(function (root) {
  'use strict';
  const SR = 44100;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  // ---------- FFT ----------
  const plans = {};
  function plan(n) {
    if (plans[n]) return plans[n];
    const cos = new Float32Array(n / 2), sin = new Float32Array(n / 2), rev = new Uint32Array(n);
    for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b); rev[i] = r; }
    return (plans[n] = { cos, sin, rev });
  }
  function fft(re, im) {
    const n = re.length, { cos, sin, rev } = plan(n);
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let s = 2; s <= n; s <<= 1) {
      const h = s >> 1, st = n / s;
      for (let i = 0; i < n; i += s) for (let j = 0, k = 0; j < h; j++, k += st) {
        const a = i + j, b = a + h, c = cos[k], d = -sin[k];
        const xr = re[b] * c - im[b] * d, xi = re[b] * d + im[b] * c;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }

  // ---------- filters ----------
  function biquad(type, f, q) {
    const w = 2 * Math.PI * f / SR, c = Math.cos(w), a = Math.sin(w) / (2 * q), a0 = 1 + a;
    const b1 = type === 'lp' ? 1 - c : -(1 + c), b0 = type === 'lp' ? (1 - c) / 2 : (1 + c) / 2;
    return [b0 / a0, b1 / a0, b0 / a0, -2 * c / a0, (1 - a) / a0];
  }
  function run(x, k, back) {
    const [b0, b1, b2, a1, a2] = k; let x1 = 0, x2 = 0, y1 = 0, y2 = 0; const n = x.length;
    for (let j = 0; j < n; j++) {
      const i = back ? n - 1 - j : j, v = x[i];
      const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v; y2 = y1; y1 = Math.abs(y) < 1e-20 ? 0 : y; x[i] = y;
    }
    return x;
  }
  const zeroPhase = (x, type, f) => { const k = biquad(type, f, Math.SQRT1_2), y = Float32Array.from(x); return run(run(y, k, false), k, true); };

  // ---------- loudness (ITU-R BS.1770 style, gated) ----------
  function loudness(L, R) {
    const block = Math.round(SR * 0.4), en = [];
    const kw = (x) => {
      const y = Float32Array.from(x); run(y, biquad('hp', 38, 0.5));
      // gentle high shelf, about +4 dB above 1.7 kHz
      const h = Float32Array.from(y); run(h, biquad('hp', 1500, 0.5));
      for (let i = 0; i < y.length; i++) y[i] += 0.58 * h[i];
      return y;
    };
    const a = kw(L), b = kw(R);
    for (let i = 0; i + block <= a.length; i += block >> 1) {
      let s = 0; for (let j = i; j < i + block; j += 2) s += a[j] * a[j] + b[j] * b[j];
      en.push(s * 2 / block);
    }
    const db = (e) => -0.691 + 10 * Math.log10(e + 1e-12), avg = (v) => v.reduce((p, c) => p + c, 0) / (v.length || 1);
    const g = en.filter((e) => db(e) > -70); if (!g.length) return -70;
    const th = db(avg(g)) - 10; return db(avg(g.filter((e) => db(e) > th)));
  }

  // ---------- analysis ----------
  const HOP = 256, DS = 2, ASR = SR / DS, FPS = ASR / HOP;
  function onsetEnvelopes(mono) {
    const N = 1024, w = new Float32Array(N), frames = Math.max(1, Math.floor(mono.length / HOP));
    for (let i = 0; i < N; i++) w[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N);
    const edges = []; for (let b = 0; b <= 24; b++) edges.push(Math.round(2 * Math.pow(N / 2 / 2, b / 24)));
    const full = new Float32Array(frames), low = new Float32Array(frames), energy = new Float32Array(frames);
    let prev = new Float32Array(24); const re = new Float32Array(N), im = new Float32Array(N);
    for (let f = 0; f < frames; f++) {
      const o = f * HOP - N / 2; let e = 0;
      for (let i = 0; i < N; i++) { const v = mono[o + i] || 0; re[i] = v * w[i]; im[i] = 0; e += v * v; }
      fft(re, im); const cur = new Float32Array(24); let s = 0, lo = 0;
      for (let b = 0; b < 24; b++) {
        let p = 0; const a = edges[b], z = Math.max(a + 1, edges[b + 1]);
        for (let k = a; k < z; k++) p += re[k] * re[k] + im[k] * im[k];
        cur[b] = Math.log1p(200 * Math.sqrt(p / (z - a)) / N * 8);
        const d = cur[b] - prev[b]; if (d > 0 && f) { s += d; if (a <= 8) lo += d; }
      }
      full[f] = s; low[f] = lo; energy[f] = e / N; prev = cur;
    }
    const detrend = (x) => { // remove slow level so quiet and loud parts count alike
      const r = Math.round(FPS * 0.5), y = new Float32Array(x.length); let s = 0;
      for (let i = 0; i < Math.min(r, x.length); i++) s += x[i];
      for (let i = 0; i < x.length; i++) { if (i + r < x.length) s += x[i + r]; if (i - r - 1 >= 0) s -= x[i - r - 1]; const c = Math.min(x.length, i + r + 1) - Math.max(0, i - r); y[i] = Math.max(0, x[i] - s / c); }
      return y;
    };
    return { full: detrend(full), low: detrend(low), energy };
  }
  function comb(env, bpm, i0, i1, wantPhase) { // strength of a beat pulse at this tempo
    let tot = 0, ph = 0, mean = 0; for (let i = i0; i < i1; i++) mean += env[i]; mean /= i1 - i0 || 1;
    const mags = [];
    for (const h of [1, 2, 4]) {
      const w = 2 * Math.PI * h * bpm / 60 / FPS, c = Math.cos(w), s = Math.sin(w); let cr = Math.cos(w * i0), ci = Math.sin(w * i0), re = 0, im = 0;
      for (let i = i0; i < i1; i++) { const e = env[i] - mean; re += e * cr; im -= e * ci; const t = cr * c - ci * s; ci = cr * s + ci * c; cr = t; }
      mags.push(Math.hypot(re, im)); if (h === 1) ph = Math.atan2(im, re);
    }
    tot = mags[0] + 0.5 * mags[1] + 0.35 * mags[2];
    return wantPhase ? { tot, ph, mags } : tot;
  }
  function gridPhase(env, bpm, i0, i1) { // best beat offset in frames, by summing the envelope on the grid
    const per = 60 / bpm * FPS, steps = Math.ceil(per * 2); let best = -1, off = 0; const sc = [];
    for (let k = 0; k < steps; k++) {
      let s = 0; const st = Math.ceil(i0 / per) * per + k * per / steps;
      for (let t = st; t < i1 - 1; t += per) { const j = Math.floor(t), f = t - j; s += env[j] * (1 - f) + env[j + 1] * f + 0.5 * (env[Math.max(0, j - 1)] + env[Math.min(env.length - 1, j + 2)]) * 0.5; }
      sc.push(s); if (s > best) { best = s; off = st; }
    }
    return { off, best, mean: sc.reduce((a, b) => a + b, 0) / steps };
  }
  function tempo(full, low) {
    const n = full.length, mix = new Float32Array(n);
    let a = 0, b = 0; for (let i = 0; i < n; i++) { a += full[i]; b += low[i]; }
    for (let i = 0; i < n; i++) mix[i] = full[i] / (a / n + 1e-9) + low[i] / (b / n + 1e-9);
    const win = Math.min(n, Math.round(FPS * 24)), step = Math.max(1, Math.round(win / 2)), list = [];
    for (let i = 0; i + win <= n; i += step) list.push([i, i + win]); if (!list.length) list.push([0, n]);
    const use = list.length > 14 ? list.filter((_, i) => i % Math.ceil(list.length / 14) === 0) : list;
    const score = {}; let top = 0;
    for (let q = 66; q <= 184; q += 0.25) {
      let s = 0; for (const [x, y] of use) s += comb(mix, q, x, y);
      score[q] = s * Math.exp(-0.5 * Math.pow(Math.log2(q / 122) / 0.62, 2)); if (score[q] > top) top = score[q];
    }
    const peaks = Object.keys(score).map(Number).filter((q) => score[q] > 0.35 * top && score[q] >= (score[q - 0.25] || 0) && score[q] >= (score[q + 0.25] || 0));
    // check candidates by how sharply hits land on a grid of that tempo
    let best = null;
    for (const p of peaks) {
      let r = p, rs = -1; for (let q = p - 0.3; q <= p + 0.3; q += 0.02) { let s = 0; for (const [x, y] of use) s += comb(mix, q, x, y); if (s > rs) { rs = s; r = q; } }
      let g = 0, m = 0; for (const [x, y] of use) { const z = gridPhase(mix, r, x, y); g += z.best / ((y - x) / (60 / r * FPS)); m += z.mean / ((y - x) / (60 / r * FPS)); }
      const sharp = (g - m) / (m + 1e-9), val = score[p] / top * Math.sqrt(Math.max(0, sharp));
      if (!best || val > best.val) best = { bpm: r, val, sharp };
    }
    return { bpm: best ? best.bpm : 120, sharp: best ? best.sharp : 0, mix };
  }
  function localGrid(an, t0, t1) { // exact tempo and beat time around one region, so live drummers and drift are handled
    const env = an.env, n = env.length; let i0 = clamp(Math.round(t0 * FPS), 0, n - 2), i1 = clamp(Math.round(t1 * FPS), i0 + 2, n);
    if (i1 - i0 < FPS * 6) { i0 = clamp(i1 - Math.round(FPS * 6), 0, n - 2); i1 = Math.min(n, i0 + Math.round(FPS * 6)); }
    let bpm = an.bpm, s = -1;
    for (let q = an.bpm * 0.985; q <= an.bpm * 1.015; q += 0.03) { const v = comb(env, q, i0, i1); if (v > s) { s = v; bpm = q; } }
    if (Math.abs(bpm - an.bpm) < 0.12) bpm = an.bpm;
    const g = gridPhase(env, bpm, i0, i1), per = 60 / bpm;
    let t = g.off / FPS; // line this up with the song's bar count
    const k = Math.round((t - an.beat0) / (60 / an.bpm)); return { bpm, per, t, index: k };
  }
  function downbeat(an, mono) { // which of the four beats starts a bar
    const per = 60 / an.bpm, sc = [0, 0, 0, 0], N = Math.floor((an.duration - an.beat0) / per), fr = (t) => clamp(Math.round(t * FPS), 0, an.energy.length - 1);
    const lowAt = (t) => { let m = 0; for (let i = fr(t - 0.03); i <= fr(t + 0.05); i++) m = Math.max(m, an.low[i]); return m; };
    const lv = []; for (let b = 0; b < N; b++) { let s = 0, c = 0; for (let i = fr(an.beat0 + b * per); i < fr(an.beat0 + (b + 1) * per); i++) { s += an.energy[i]; c++; } lv.push(10 * Math.log10(s / (c || 1) + 1e-7)); }
    let lm = 0; const lows = []; for (let b = 0; b < N; b++) { const v = lowAt(an.beat0 + b * per); lows.push(v); lm += v; } lm = lm / N + 1e-9;
    for (let b = 0; b < N; b++) sc[b % 4] += 0.6 * lows[b] / lm / N * 4;
    // section changes land on bar lines, so trust the sharpest jumps in level most
    const first = Math.max(0, lv.findIndex((v) => v > Math.max(...lv) - 35)), j = lv.map((_, b) => { if (b < first + 5 || b + 4 >= N) return 0; const p = Math.max(lv[b - 1], lv[b - 2], lv[b - 3]), m = (lv[b - 1] + lv[b - 2] + lv[b - 3] + lv[b - 4]) / 4, q = (lv[b] + lv[b + 1] + lv[b + 2] + lv[b + 3]) / 4; return Math.min(14, Math.max(0, q - m)) + 0.5 * Math.min(12, Math.max(0, lv[b] - p)); });
    for (let b = 1; b + 1 < N; b++) if (j[b] > 3 && j[b] >= j[b - 1] && j[b] >= j[b + 1]) {
      let p = 0, q = 0, np = 0, nq = 0; for (let k = 1; k <= 8; k++) { if (b - k >= 0) { p += lv[b - k]; np++; } if (b + k - 1 < N) { q += lv[b + k - 1]; nq++; } }
      sc[b % 4] += j[b] * (0.5 + Math.max(0, q / nq - p / np)) / 12; // a change that lasts counts for more than a single stab
    }
    // chords usually change on the first beat too
    const ch = []; for (let b = 0; b < N; b++) { const t = an.beat0 + b * per + 0.04, c = chroma(mono, t, t + 8192 / ASR + 0.002); ch.push(c); }
    const cd = [0, 0, 0, 0], cn = [0, 0, 0, 0]; for (let b = 1; b < N; b++) { cd[b % 4] += 1 - corr(ch[b], ch[b - 1]); cn[b % 4]++; }
    const cm = cd.map((v, i) => v / (cn[i] || 1)), ca = (cm[0] + cm[1] + cm[2] + cm[3]) / 4 + 1e-6; for (let i = 0; i < 4; i++) sc[i] += 5 * (cm[i] / ca - 1);
    an.barScore = sc.map((v) => +v.toFixed(2));
    return sc.indexOf(Math.max(...sc));
  }
  function chroma(mono, t0, t1) {
    const N = 8192, re = new Float32Array(N), im = new Float32Array(N), c = new Float64Array(12);
    const a = Math.floor(t0 * ASR), b = Math.min(mono.length, Math.floor(t1 * ASR)), st = Math.max(N / 2, Math.floor((b - a) / 160));
    for (let o = a; o + N <= b; o += st) {
      for (let i = 0; i < N; i++) { re[i] = mono[o + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); im[i] = 0; }
      fft(re, im); const f = new Float64Array(12); let mx = 0; const mag = (k) => Math.hypot(re[k], im[k]);
      for (let k = 30; k < 780; k++) { // 80 Hz to 2.1 kHz, spectral peaks only
        const m = mag(k); if (m < mag(k - 1) || m < mag(k + 1)) continue;
        const p = 69 + 12 * Math.log2(k * ASR / N / 440), q = ((Math.round(p) % 12) + 12) % 12; f[q] += Math.sqrt(m) * (1 - Math.abs(p - Math.round(p))); }
      for (const v of f) mx = Math.max(mx, v); if (mx > 0) for (let i = 0; i < 12; i++) c[i] += f[i] / mx;
    }
    return Array.from(c);
  }
  const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88], MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function corr(a, b) { let x = 0, y = 0; for (let i = 0; i < 12; i++) { x += a[i]; y += b[i]; } x /= 12; y /= 12; let n = 0, p = 0, q = 0; for (let i = 0; i < 12; i++) { const u = a[i] - x, v = b[i] - y; n += u * v; p += u * u; q += v * v; } return n / (Math.sqrt(p * q) + 1e-9); }
  const rot = (c, s) => c.map((_, i) => c[((i - s) % 12 + 12) % 12]);
  function keyOf(c) { let b = -2, k = ''; for (let i = 0; i < 12; i++) for (const [m, n] of [[MAJ, ' major'], [MIN, ' minor']]) { const v = corr(c, rot(m, i)); if (v > b) { b = v; k = NOTES[i] + n; } } return k; }

  function analyze(L, R) {
    const n = L.length, mono = new Float32Array(Math.floor(n / DS)), duration = n / SR; let peak = 0;
    for (let i = 0; i < mono.length; i++) { const a = i * 2; mono[i] = (L[a] + L[a + 1] + R[a] + R[a + 1]) / 4; }
    for (let i = 0; i < n; i++) { const v = Math.max(Math.abs(L[i]), Math.abs(R[i])); if (v > peak) peak = v; }
    if (duration < 8) throw new Error('TOO_SHORT');
    if (!(peak > 0.002)) throw new Error('SILENT');
    const { full, low, energy } = onsetEnvelopes(mono);
    // sound starts and ends (skips silence)
    const th = 1e-5 * peak * peak; let s = 0, e = energy.length - 1; while (s < e && energy[s] < th) s++; while (e > s && energy[e] < th) e--;
    const start = Math.max(0, s / FPS - 0.02), end = Math.min(duration, (e + 2) / FPS); if (end - start < 8) throw new Error('TOO_SHORT');
    const t = tempo(full, low), per = 60 / t.bpm, g = gridPhase(t.mix, t.bpm, 0, t.mix.length);
    const an = { duration, start, end, bpm: t.bpm, steady: t.sharp, beatOk: t.sharp > 0.35, beat0: (g.off / FPS) % per, env: t.mix, low, energy };
    if (Math.abs(an.bpm - Math.round(an.bpm)) < 0.06) { an.bpm = Math.round(an.bpm); an.beat0 = (gridPhase(t.mix, an.bpm, 0, t.mix.length).off / FPS) % (60 / an.bpm); }
    an.beat0 += downbeat(an, mono) * 60 / an.bpm;
    an.key = keyOf(chroma(mono, start, end));
    an.chromaIn = chroma(mono, start, Math.min(end, start + 25)); an.chromaOut = chroma(mono, Math.max(start, end - 25), end);
    an.lufs = loudness(L, R);
    const px = 600, peaks = new Array(px).fill(0); // small picture of the wave for the screen
    for (let i = 0; i < energy.length; i++) { const k = Math.min(px - 1, Math.floor(i / energy.length * px)); peaks[k] = Math.max(peaks[k], energy[i]); }
    an.peaks = peaks.map((v) => +Math.sqrt(v).toFixed(4));
    return an;
  }

  // ---------- planning ----------
  const STYLES = ['smooth', 'bass', 'echo', 'ramp', 'cut'];
  const foldRatio = (a, b) => { let r = b / a, f = 1; if (r > 1.45) { f = 0.5; r /= 2; } else if (r < 0.69) { f = 2; r *= 2; } return { r, f }; };
  function matchKey(a, b) { const base = corr(a.chromaOut, b.chromaIn); let best = 0, bs = base; for (const s of [1, -1]) { const v = corr(rot(a.chromaOut, s), b.chromaIn); if (v > base + 0.12 && v > bs) { bs = v; best = s; } } return { shift: best, fit: bs, base }; }
  function suggest(a, b) {
    if (!a.beatOk || !b.beatOk) return 'echo';
    const { r } = foldRatio(a.bpm, b.bpm), d = Math.abs(r - 1); return d > 0.27 ? 'echo' : d > 0.075 ? 'ramp' : 'bass';
  }
  function bestPart(an, secs) { // loudest stretch, starting on a phrase
    if (an.end - an.start <= secs * 1.25) return [an.start, an.end];
    const bar = 240 / an.bpm, bars = Math.max(8, Math.round(secs / bar / 4) * 4), en = (t0, t1) => { let s = 0, c = 0; for (let i = Math.floor(t0 * FPS); i < Math.min(an.energy.length, t1 * FPS); i++) { s += Math.sqrt(an.energy[i]); c++; } return c ? s / c : 0; };
    let best = -1, at = an.start; for (let t = an.beat0; t + bars * bar <= an.end + 0.05; t += 4 * bar) { if (t < an.start - 0.05) continue; const v = en(t, t + bars * bar) + 0.25 * (en(t, t + bar * 2) - en(t - bar * 2, t)); if (v > best) { best = v; at = t; } }
    return [at, Math.min(an.end, at + bars * bar)];
  }
  /* songs: [{an, from, to}]  blends: [{style, bars, nudge, matchKey}]
     returns a timeline that the renderer follows exactly */
  function makePlan(songs, blends) {
    const S = songs.map((s) => {
      let a = clamp(s.from == null ? s.an.start : s.from, 0, s.an.duration - 1), b = clamp(s.to == null ? s.an.end : s.to, a + 1, s.an.duration);
      return { an: s.an, a, b, segs: [], len: b - a };
    });
    const J = [];
    for (let i = 0; i + 1 < S.length; i++) {
      const A = S[i], B = S[i + 1], o = blends[i] || {}, notes = []; let style = STYLES.includes(o.style) ? o.style : suggest(A.an, B.an);
      const { r, f } = foldRatio(A.an.bpm, B.an.bpm), beaty = A.an.beatOk && B.an.beatOk;
      let sync = style !== 'echo' && style !== 'cut';
      if (sync && !beaty) { sync = false; notes.push('No clear beat, so this is a plain fade'); }
      if (sync && Math.abs(r - 1) > 0.36) { sync = false; notes.push('Speeds are too far apart to match, so this is a plain fade'); }
      const barA = 240 / A.an.bpm, barB = 240 / B.an.bpm; let bars = [2, 4, 8, 16].includes(o.bars) ? o.bars : style === 'ramp' ? 8 : Math.abs(r - 1) < 0.03 ? 8 : 4;
      const roomA = A.b - Math.max(A.a, A.inEnd || A.a), roomB = B.len * (i + 2 < S.length ? 0.45 : 0.7);
      const need = (n) => n * barA * (f === 0.5 ? 0.5 : 1) <= roomA * 0.8 && n * barB * (f === 2 ? 0.5 : 1) <= roomB;
      while (bars > 1 && !need(bars)) bars /= 2;
      // f=0.5: song B counts twice as fast as A, so one A beat lines up with two B beats
      const beats = bars * 4, stepA = f === 2 ? 2 : 1, stepB = f === 0.5 ? 2 : 1, nudge = clamp(Math.round(o.nudge || 0), -4, 4);
      const j = { i, style, bars, beats, sync, notes, ratio: r, shift: 0, bpmA: A.an.bpm, bpmB: B.an.bpm, auto: suggest(A.an, B.an) };
      const mk = matchKey(A.an, B.an); j.fit = mk.fit;
      if (sync && o.matchKey !== false && mk.shift && bars >= 2) j.shift = mk.shift;
      j.keyShift = mk.shift;
      if (sync) {
        const lenA = beats * 60 / A.an.bpm * stepA, lenB = beats * 60 / B.an.bpm * stepB;
        const ga = localGrid(A.an, A.b - lenA - 6, A.b), gb = localGrid(B.an, B.a, B.a + lenB + 6);
        const at = (g, k) => g.t + (k - g.index) * g.per;
        let kEnd = Math.floor((A.b - g0(ga)) / ga.per + 1e-6); kEnd -= ((kEnd % 4) + 4) % 4; // last bar line before the end
        let k0 = kEnd - beats * stepA; while (at(ga, k0) < Math.max(A.a, A.inEnd || 0) && kEnd * ga.per + g0(ga) + ga.per * 4 < A.b) { k0 += 4; kEnd += 4; }
        let m0 = Math.ceil((B.a - 0.06 - g0(gb)) / gb.per); m0 += (4 - ((m0 % 4) + 4) % 4) % 4; m0 += nudge; while (at(gb, m0) < 0) m0 += 4;
        const t0 = Math.max(at(ga, k0), A.a);
        j.a0 = t0; j.a1 = Math.min(at(ga, kEnd), A.an.duration); j.b0 = at(gb, m0); j.b1 = Math.min(at(gb, m0 + beats * stepB), B.an.duration);
        // output beat lengths glide from song A's speed to song B's
        const pa = (j.a1 - j.a0) / beats, pb = (j.b1 - j.b0) / beats, cum = [0];
        for (let k = 0; k < beats; k++) { const x = (k + 0.5) / beats, v = 1 / pa + (1 / pb - 1 / pa) * x; cum.push(cum[k] + 1 / v); }
        j.cum = cum; j.len = cum[beats];
      } else {
        const g = beaty ? localGrid(A.an, A.b - 12, A.b) : null, h = beaty ? localGrid(B.an, B.a, B.a + 12) : null; let a1 = A.b, b0 = B.a;
        if (g) { let k = Math.floor((A.b - g0(g)) / g.per + 1e-6); k -= ((k % 4) + 4) % 4; const t = g.t + (k - g.index) * g.per; if (A.b - t < barA * 1.2 && t > A.a + 4) a1 = t; }
        if (h) { let k = Math.ceil((B.a - 0.06 - g0(h)) / h.per); k += (4 - ((k % 4) + 4) % 4) % 4; const t = h.t + (k + nudge - h.index) * h.per; if (t >= 0 && t - B.a < barB * 2.2) b0 = t; }
        const fade = style === 'cut' ? 0.03 : style === 'echo' ? 0.03 : Math.min(8, bars * barA, roomA * 0.4, roomB);
        j.a0 = a1 - fade; j.a1 = a1; j.b0 = b0; j.b1 = b0 + fade; j.len = fade; j.cum = null; j.beat = beaty ? 60 / A.an.bpm : 0.5;
      }
      A.outStart = j.a0; A.outEnd = j.a1; B.inStart = j.b0; B.inEnd = j.b1; J.push(j);
    }
    let t = 0;
    S.forEach((s, i) => {
      s.bodyFrom = i ? s.inEnd : s.a; s.bodyTo = i < J.length ? s.outStart : s.b; if (s.bodyTo < s.bodyFrom) { s.bodyTo = s.bodyFrom; J[i].a0 = s.bodyFrom; }
      s.t0 = i ? J[i - 1].t0 : 0; s.bodyT = t; t += s.bodyTo - s.bodyFrom; if (J[i]) { J[i].t0 = t; t += J[i].len; J[i].t1 = t; } s.t1 = t;
      s.gain = Math.pow(10, clamp(-12 - s.an.lufs, -12, 15) / 20);
    });
    return { songs: S, blends: J, length: t };
  }
  const g0 = (g) => g.t - g.index * g.per;

  // ---------- time stretch: overlapping grains that follow the beat map ----------
  function warp(x, outLen, pos, pitch) {
    const [L, R] = x, n = L.length, W = Math.round(SR * 0.07) & ~1, H = W / 2, SEEK = Math.round(SR * 0.0105), o = [new Float32Array(outLen + W), new Float32Array(outLen + W)];
    const win = new Float32Array(W); for (let i = 0; i < W; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i + 0.5) / W);
    const rd = (c, p) => { const i = Math.floor(p), f = p - i; if (i < 1 || i + 2 >= n) return i >= 0 && i < n ? c[i] : 0; const a = c[i - 1], b = c[i], d = c[i + 1], e = c[i + 2]; return b + 0.5 * f * (d - a + f * (2 * a - 5 * b + 4 * d - e + f * (3 * (b - d) + e - a))); };
    let prev = null;
    for (let t = -H; t < outLen; t += H) {
      const mid = t + H, p = pitch ? pitch(clamp(mid / outLen, 0, 1)) : 1, ideal = pos(mid / SR) * SR; let c = ideal;
      if (prev !== null) {
        // the smoothest join: compare with how the last grain would have carried on
        const cont = prev.c + H * prev.p; if (Math.abs(cont - ideal) < 1.5) c = cont; else {
          let bs = -Infinity, bd = 0; const M = H, q = 6;
          const score = (d) => { let s = 0, e = 1e-6; for (let k = -M; k < 0; k += q) { const u = Math.round(cont + k * p), v = Math.round(ideal + d + k * p); const a = (L[u] || 0) + (R[u] || 0), b = (L[v] || 0) + (R[v] || 0); s += a * b; e += b * b; } return s / Math.sqrt(e) * (1 - 0.08 * Math.abs(d) / SEEK); };
          for (let d = -SEEK; d <= SEEK; d += 4) { const s = score(d); if (s > bs) { bs = s; bd = d; } }
          const m = bd; for (let d = m - 3; d <= m + 3; d++) { const s = score(d); if (s > bs) { bs = s; bd = d; } }
          c = ideal + bd;
        }
      }
      for (let i = 0; i < W; i++) { const k = t + i; if (k < 0) continue; const s = c + (i - H) * p, w = win[i]; o[0][k] += w * rd(L, s); o[1][k] += w * rd(R, s); }
      prev = { c, p };
    }
    return [o[0].subarray(0, outLen), o[1].subarray(0, outLen)];
  }

  // ---------- blend shapes: level (dB-free, 0..1) of bass, voice and highs for both songs ----------
  const st = (x, a, b) => { const v = clamp((x - a) / (b - a), 0, 1); return v * v * (3 - 2 * v); };
  const SHAPES = {
    smooth: (x) => ({ a: [1 - st(x, 0.4, 0.6), Math.cos(st(x, 0.1, 1) * Math.PI / 2), Math.cos(st(x, 0, 0.95) * Math.PI / 2)], b: [st(x, 0.4, 0.6), Math.sin(st(x, 0, 0.9) * Math.PI / 2), Math.sin(st(x, 0, 1) * Math.PI / 2)] }),
    bass: (x) => ({ a: [1 - st(x, 0.56, 0.6), 1 - 0.3 * st(x, 0.4, 0.6) - 0.7 * st(x, 0.6, 1), 1 - st(x, 0.6, 1)], b: [st(x, 0.57, 0.61), 0.08 + 0.4 * st(x, 0, 0.4) + 0.52 * st(x, 0.4, 0.8), 0.12 + 0.88 * st(x, 0, 0.6)] }),
    ramp: (x) => ({ a: [1 - st(x, 0.68, 0.72), 1 - 0.4 * st(x, 0.42, 0.72) - 0.45 * st(x, 0.72, 0.98) - 0.15 * st(x, 0.985, 1), 1 - 0.55 * st(x, 0.57, 0.98) - 0.45 * st(x, 0.985, 1)], b: [st(x, 0.69, 0.73), 0.9 * st(x, 0.12, 0.45) + 0.1 * st(x, 0.45, 1), st(x, 0.06, 0.4)] }),
    fade: (x) => { const a = Math.cos(st(x, 0, 1) * Math.PI / 2), b = Math.sin(st(x, 0, 1) * Math.PI / 2); return { a: [a, a, a], b: [b, b, b] }; },
    cut: (x) => ({ a: [1 - x, 1 - x, 1 - x], b: [x, x, x] })
  };
  SHAPES.echo = SHAPES.cut;
  function shapeFor(j) { return j.sync || j.style === 'cut' || j.style === 'echo' ? SHAPES[j.style] : SHAPES.fade; }

  function eqMix(x, shape, side) {
    for (let c = 0; c < 2; c++) {
      const s = x[c], n = s.length, low = zeroPhase(s, 'lp', 190), lm = zeroPhase(s, 'lp', 2600); let g = shape(0)[side], g2 = g; const B = 128;
      for (let i = 0; i < n; i += B) { g2 = shape(Math.min(1, (i + B) / n))[side]; const e = Math.min(B, n - i); for (let k = 0; k < e; k++) { const f = k / B, q = i + k, l = low[q], m = lm[q] - l, h = s[q] - lm[q]; s[q] = l * (g[0] + (g2[0] - g[0]) * f) + m * (g[1] + (g2[1] - g[1]) * f) + h * (g[2] + (g2[2] - g[2]) * f); } g = g2; }
    }
    return x;
  }
  function slice(pcm, from, to, pad) { // with silence outside the file
    const a = Math.round(from * SR) - pad, n = Math.max(0, Math.round((to - from) * SR)) + 2 * pad, o = [new Float32Array(n), new Float32Array(n)];
    for (let c = 0; c < 2; c++) { const s = Math.max(0, a), e = Math.min(pcm[c].length, a + n); if (e > s) o[c].set(pcm[c].subarray(s, e), s - a); }
    return o;
  }
  function side(pcm, j, isA, gain) { // one song's part of a blend, on the shared beat map
    const from = isA ? j.a0 : j.b0, to = isA ? j.a1 : j.b1, out = Math.max(1, Math.round((j.t0 + j.len) * SR) - Math.round(j.t0 * SR)); let x;
    if (j.sync) {
      const pad = 8192, src = slice(pcm, from, to, pad), per = (to - from) / j.beats, cum = j.cum;
      const pos = (t) => { if (t <= 0) return pad / SR + t * per / cum[1]; if (t >= j.len) return pad / SR + (to - from) + (t - j.len) * per / (cum[j.beats] - cum[j.beats - 1]); let k = 0, h = j.beats; while (h - k > 1) { const m = (k + h) >> 1; if (cum[m] <= t) k = m; else h = m; } return pad / SR + (k + (t - cum[k]) / (cum[k + 1] - cum[k])) * per; };
      const sh = isA && j.shift ? j.shift : 0; x = warp(src, out, pos, sh ? (u) => Math.pow(2, sh * st(u, 0, 0.35) / 12) : null);
    } else { x = slice(pcm, from, from + out / SR, 0); x = x.map((c) => { const o = new Float32Array(out); o.set(c.subarray(0, out)); return o; }); }
    eqMix(x, shapeFor(j), isA ? 'a' : 'b');
    for (const c of x) for (let i = 0; i < out; i++) c[i] *= gain; return x;
  }
  function echoTail(pcm, j, gain) { // the last beat repeats and fades, like a DJ delay
    if (j.style !== 'echo' && j.style !== 'ramp') return null;
    const beat = j.sync ? j.cum[j.beats] - j.cum[j.beats - 1] : j.beat, n = Math.round(beat * SR), reps = j.style === 'echo' ? 7 : 5, fb = 0.56, lvl = j.style === 'echo' ? 0.6 : 0.22, src = slice(pcm, j.a1 - beat, j.a1, 0), o = [new Float32Array(n * reps), new Float32Array(n * reps)], F = Math.round(SR * 0.008);
    for (let c = 0; c < 2; c++) { const s = src[c]; run(s, biquad('hp', 320, 0.7)); for (let r = 0; r < reps; r++) for (let i = 0; i < n && i < s.length; i++) o[c][r * n + i] = s[i] * gain * lvl * Math.pow(fb, r) * Math.min(1, i / F, (n - i) / F); }
    return o;
  }

  // ---------- streaming output with a look-ahead limiter ----------
  class Limiter {
    constructor(emit) { this.emit = emit; this.A = Math.round(SR * 0.004); this.rel = Math.exp(-1 / (SR * 0.09)); this.buf = [new Float32Array(0), new Float32Array(0)]; this.g = 1; this.ceil = 0.87; }
    push(L, R, last) {
      const A = this.A, p = this.buf, n = p[0].length + L.length, x = [new Float32Array(n + (last ? A : 0)), new Float32Array(n + (last ? A : 0))];
      x[0].set(p[0]); x[0].set(L, p[0].length); x[1].set(p[1]); x[1].set(R, p[1].length); const m = x[0].length - A; if (m <= 0) { this.buf = x; return; }
      const need = new Float32Array(x[0].length); for (let i = 0; i < need.length; i++) { const v = Math.max(Math.abs(x[0][i]), Math.abs(x[1][i])); need[i] = v > this.ceil ? this.ceil / v : 1; }
      const o = new Int16Array(m * 2), dq = new Int32Array(need.length); let h = 0, t = 0; for (let i = 0; i < A; i++) { while (t > h && need[dq[t - 1]] >= need[i]) t--; dq[t++] = i; }
      const att = 1 - Math.exp(-5 / A); let g = this.g;
      for (let i = 0; i < m; i++) {
        const k = i + A; while (t > h && need[dq[t - 1]] >= need[k]) t--; dq[t++] = k; while (dq[h] < i) h++;
        const w = need[dq[h]]; g = w < g ? g + (w - g) * att : Math.min(w, 1 - (1 - g) * this.rel);
        const q = Math.min(g, need[i]); for (let c = 0; c < 2; c++) { let v = x[c][i] * q; v = v !== v ? 0 : clamp(v, -0.98, 0.98); o[i * 2 + c] = Math.round(v * 32767); }
      }
      this.g = g; this.buf = [x[0].slice(m), x[1].slice(m)]; this.emit(o);
    }
  }
  /* Feed songs one at a time, in order. Only one decoded song is held at once. */
  class Renderer {
    constructor(plan, emit) { this.plan = plan; this.i = 0; this.lim = new Limiter(emit); this.held = null; this.tail = null; this.done = 0; }
    out(x) {
      if (this.tail) { const t = this.tail, n = Math.min(x[0].length, t.o[0].length - t.at); for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) x[c][i] += t.o[c][t.at + i]; t.at += n; if (t.at >= t.o[0].length) this.tail = null; }
      this.done += x[0].length; this.lim.push(x[0], x[1], false);
    }
    add(pcm) {
      const { songs, blends } = this.plan, i = this.i++, s = songs[i], jin = blends[i - 1], jout = blends[i], g = s.gain;
      if (jin) { const b = side(pcm, jin, false, g), a = this.held; for (let c = 0; c < 2; c++) for (let k = 0; k < b[c].length; k++) b[c][k] += a.x[c][k] || 0; this.out(b); this.tail = a.tail && { o: a.tail, at: 0 }; }
      const from = Math.round(s.bodyFrom * SR), n = Math.max(0, Math.round((s.bodyT + s.bodyTo - s.bodyFrom) * SR) - Math.round(s.bodyT * SR)), CH = SR * 10, last = !jout, fin = last ? Math.min(n, Math.round(SR * 1.6)) : 0, F = Math.round(SR * 0.012);
      for (let p = 0; p < n; p += CH) {
        const m = Math.min(CH, n - p), x = [new Float32Array(m), new Float32Array(m)];
        for (let c = 0; c < 2; c++) for (let k = 0; k < m; k++) { let v = (pcm[c][from + p + k] || 0) * g; if (i === 0 && p === 0 && k < F) v *= k / F; if (fin && p + k >= n - fin) v *= Math.pow((n - p - k) / fin, 1.4); x[c][k] = v; }
        this.out(x);
      }
      this.held = jout ? { x: side(pcm, jout, true, g), tail: echoTail(pcm, jout, g) } : null;
      if (last) { if (this.tail) { const r = this.tail.o[0].length - this.tail.at; this.out([new Float32Array(r), new Float32Array(r)]); } this.lim.push(new Float32Array(0), new Float32Array(0), true); }
    }
  }

  root.MilaapEngine = { SR, STYLES, analyze, makePlan, matchKey, suggest, foldRatio, bestPart, Renderer, Limiter, SHAPES, shapeFor, warp, loudness, FPS };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.MilaapEngine;
})(typeof self !== 'undefined' ? self : globalThis);
