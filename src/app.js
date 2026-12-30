/* global MilaapEngine */
'use strict';
{
const E = MilaapEngine, api = window.milaap, $ = (id) => document.getElementById(id), COL = [['#5fd6ec', '#4a7fd6', '#5fcde4'], ['#ff5c9d', '#e0146b', '#f0247c'], ['#b79bff', '#7a55d0', '#9a78ea']], TXT = ['#5fcde4', '#ff6fa8', '#b79bff'];
const NAMES = { smooth: 'Smooth', bass: 'Bass swap', echo: 'Echo out', ramp: 'Speed ramp', cut: 'Hard cut' }, MAX_SONGS = 30, MAX_MIN = 30;
const TELL = {
  UNSUPPORTED: 'could not be opened. It may be damaged, copy-protected or not really a song file. Try saving it as MP3 first.', BAD_TYPE: 'is not a song type Milaap can open. Use MP3, WAV, M4A, FLAC or OGG.', EMPTY: 'is an empty file.', TOO_BIG: 'is too big. Use a file under 450 MB.', TOO_LONG_SONG: 'is longer than ' + MAX_MIN + ' minutes. Cut it shorter first.', TOO_SHORT: 'is too short. Use at least 8 seconds of music.', SILENT: 'has no sound in it.',
  MISSING: 'was moved, renamed or deleted.', LOCKED: 'is locked. Close other apps that use it, or check that you have permission to open it.', DISK_FULL: 'Your disk is full. Free some space, then try again.', TOO_LONG: 'This mix is longer than 6 hours. Remove some songs.', BAD_PROJECT: 'That project file is damaged or was not made by Milaap.', BUSY: 'An export is already running. Let it finish first.', MEMORY: 'needs more memory than this computer has free. Close other apps and try again.', UNKNOWN: 'Something went wrong. Please try again. If it keeps happening, use Help, then Open log folder.'
};
const pool = new Map(); // every song heard in this session, so undo is instant
let S = { songs: [], blends: {}, mode: 'full' }, sel = 0, plan = null, undo = [], redo = [], file = null, name = 'My mix', saved = '', loading = 0, mixing = null, exporting = false, made = { key: '', url: '', id: '' }, now = 0, wantPlay = null, up = { state: 'off' }, version = '', nextId = 1, busyAdd = Promise.resolve();
const audio = $('audio'), vol = $('vol'), fmt = (t) => { t = Math.max(0, Math.floor(t + 1e-6)); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = String(t % 60).padStart(2, '0'); return h ? h + ':' + String(m).padStart(2, '0') + ':' + s : m + ':' + s; };
const base = (p) => p.replace(/^.*[\\/]/, ''), title = (p) => base(p).replace(/\.[^.]+$/, '').replace(/_/g, ' ') || 'Song', el = (t, a, ...k) => { const e = document.createElement(t); for (const [n, v] of Object.entries(a || {})) if (n.startsWith('on')) e.addEventListener(n.slice(2), v); else if (n === 'class') e.className = v; else if (v === true) e.setAttribute(n, ''); else if (v !== false && v != null) e.setAttribute(n, v); e.append(...k); return e; };
const icon = (d) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); for (const [a, b] of [['viewBox', '0 0 20 20'], ['width', 18], ['height', 18], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', 1.6], ['stroke-linecap', 'round'], ['aria-hidden', 'true']]) s.setAttribute(a, b); const p = document.createElementNS(s.namespaceURI, 'path'); p.setAttribute('d', d); s.append(p); return s; };
class Oops extends Error { constructor(code) { super(code); this.code = code; } }
const ask = async (p) => { const r = await p; if (!r.ok) throw new Oops(r.code); return r.data; };
const codeOf = (e) => (e instanceof Oops ? e.code : e && e.message === 'CANCELLED' ? 'CANCELLED' : e && (e.name === 'RangeError' || /memory|allocation/i.test(e.message || '')) ? 'MEMORY' : TELL[e && e.message] ? e.message : 'UNKNOWN');

// ---------- messages ----------
const raise = () => { const b = $('toasts'); if (b.matches(':popover-open')) b.hidePopover(); b.showPopover(); }; // keeps messages in front of any open window
function toast(text, o = {}) {
  for (const t of $('toasts').children) if (t.dataset.text === text) t.remove();
  const t = el('div', { class: 'toast' + (o.err ? ' err' : ''), role: o.err ? 'alert' : null, 'data-text': text }, el('p', {}, text)); const close = () => t.remove();
  if (o.action) t.append(el('button', { class: 'mini', onclick: () => { close(); o.act(); } }, o.action)); t.append(el('button', { class: 'ic', 'aria-label': 'Close message', onclick: close }, icon('M5 5l10 10M15 5L5 15')));
  $('toasts').append(t); raise(); while ($('toasts').children.length > 4) $('toasts').firstChild.remove(); setTimeout(close, o.err || o.action ? 14000 : 5000);
}
function report(e, who) { const c = codeOf(e); if (c === 'CANCELLED') return; if (c === 'UNKNOWN') api.log(e && (e.stack || e.message) || e); const general = ['DISK_FULL', 'TOO_LONG', 'BAD_PROJECT', 'BUSY', 'UNKNOWN'].includes(c); toast(general ? TELL[c] : '“' + (who || 'This file') + '” ' + TELL[c], { err: true }); }
window.addEventListener('error', (e) => { api.log('error ' + e.message + ' ' + (e.error && e.error.stack)); }); window.addEventListener('unhandledrejection', (e) => { api.log('rejection ' + (e.reason && e.reason.stack || e.reason)); });
function dialogBox(head, body, buttons) { const d = $('dlg'); d.replaceChildren(el('h2', {}, head), ...body, el('div', { class: 'row' }, ...buttons.map(([t, f, main]) => el('button', { class: main ? 'primary' : 'pill', onclick: () => { d.close(); if (f) f(); } }, t)))); if (!d.open) d.showModal(); }

// ---------- background worker, restarted if it ever stops ----------
let W = null, calls = new Map(), callNo = 0, onChunk = null;
function worker() { if (W) return W; W = new Worker('worker.js'); W.onmessage = (e) => { const m = e.data; if (m.chunk) { if (onChunk) onChunk(m); return; } const c = calls.get(m.re); if (!c) return; calls.delete(m.re); if (m.error) c.no(new Error(m.error)); else c.ok(m); }; W.onerror = (e) => { e.preventDefault(); api.log('worker ' + e.message); killWorker('UNKNOWN'); }; return W; }
function killWorker(code) { if (W) W.terminate(); W = null; const c = [...calls.values()]; calls.clear(); for (const x of c) x.no(new Oops(code)); }
const job = (m, move) => new Promise((ok, no) => { m.n = ++callNo; calls.set(m.n, { ok, no }); try { worker().postMessage(m, move || []); } catch (e) { calls.delete(m.n); no(e); } });

// ---------- opening songs ----------
const lengthOf = (buf) => new Promise((ok) => { const a = new Audio(), u = URL.createObjectURL(new Blob([buf])); const end = (v) => { clearTimeout(t); a.removeAttribute('src'); URL.revokeObjectURL(u); ok(v); }; const t = setTimeout(() => end(0), 5000); a.preload = 'metadata'; a.onloadedmetadata = () => end(a.duration); a.onerror = () => end(0); a.src = u; });
async function decode(path) {
  const buf = await ask(api.read(path)), secs = await lengthOf(buf); if (Number.isFinite(secs) && secs > MAX_MIN * 60) throw new Oops('TOO_LONG_SONG');
  let b; try { b = await new OfflineAudioContext(2, 1, E.SR).decodeAudioData(buf); } catch (e) { throw e.name === 'RangeError' ? e : new Oops('UNSUPPORTED'); }
  if (b.duration > MAX_MIN * 60) throw new Oops('TOO_LONG_SONG');
  const L = new Float32Array(b.getChannelData(0)), R = b.numberOfChannels > 1 ? new Float32Array(b.getChannelData(1)) : new Float32Array(L);
  for (let c = 2; c < b.numberOfChannels; c++) { if (c === 3) continue; const x = b.getChannelData(c); for (let i = 0; i < L.length; i++) { const v = 0.6 * x[i]; if (c === 2 || c % 2 === 0) L[i] += v; if (c === 2 || c % 2) R[i] += v; } } // surround sound to stereo
  for (const x of [L, R]) for (let i = 0; i < x.length; i++) if (!(x[i] > -8 && x[i] < 8)) x[i] = 0;
  return [L, R];
}
let epoch = 0, askTrim = true; try { askTrim = localStorage.getItem('askTrim') !== 'no'; } catch { /* not important */ }
const setAsk = (v) => { askTrim = v; try { localStorage.setItem('askTrim', v ? 'yes' : 'no'); } catch { /* not important */ } };
function addSongs(paths, extra, ask) { // one file at a time keeps memory low. ask: offer a trim before each song goes in
  const mine = epoch;
  const run = async () => {
    const list = paths.filter(Boolean); let added = 0, dup = 0, left = list.length, rest = false; if (!left || mine !== epoch) return 0; loading += left; draw();
    for (const [i, p] of list.entries()) {
      if (mine !== epoch) break;
      try {
        const x = extra && extra[i]; if (!x && S.songs.some((s) => s.path.toLowerCase() === p.toLowerCase())) { dup++; continue; }
        if (S.songs.length >= MAX_SONGS) { toast('A mix can hold up to ' + MAX_SONGS + ' songs.'); break; }
        const old = [...pool.values()].find((q) => q.path === p); let an = old && old.an; if (!an) { const [L, R] = await decode(p); an = (await job({ type: 'analyze', L, R }, [L.buffer, R.buffer])).an; }
        let cut = null;
        if (ask && askTrim && !rest && mine === epoch) { cut = await trimBox({ path: p, name: title(p), an }, { adding: true, from: an.start, to: an.end, at: i + 1, of: list.length }); if (mine !== epoch) break; if (cut === 'skip') { toast('“' + title(p) + '” was not added.'); continue; } if (cut === 'rest') { rest = true; cut = null; } }
        if (mine !== epoch) break;
        const s = { id: x && x.id || 's' + nextId++ + '-' + Date.now().toString(36), path: p, name: title(p), an, from: cut ? cut.from : x && x.from != null ? x.from : null, to: cut ? cut.to : x && x.to != null ? x.to : null }; pool.set(s.id, s);
        change(() => S.songs.push({ id: s.id, path: p, from: s.from, to: s.to }), !!extra || added > 0); added++;
        if (!an.beatOk) toast('No clear beat found in “' + s.name + '”, so it will use simple fades.');
      } catch (e) { report(e, title(p)); } finally { loading--; left--; draw(); }
    }
    loading = Math.max(0, loading - left); if (dup) toast(dup === 1 ? 'That song is already in the mix.' : dup + ' of those songs are already in the mix.'); draw(); return added;
  };
  return (busyAdd = busyAdd.then(run, run)).catch((e) => { loading = 0; report(e); draw(); return 0; });
}
const choose = async (o) => { try { return await addSongs(await ask(api.pick()), null, !(o && o.quick)); } catch (e) { report(e); return 0; } };

// ---------- state, undo and the plan ----------
const pair = (i) => S.songs[i].id + '|' + S.songs[i + 1].id, clone = (x) => JSON.parse(JSON.stringify(x)), snapshot = () => ({ app: 'milaap', v: 1, name, mode: S.mode, songs: S.songs.map((s) => ({ ...s })), blends: clone(S.blends) });
function change(fn, quiet) { const before = clone(S); fn(); if (!quiet) { undo.push(before); if (undo.length > 100) undo.shift(); redo = []; } replan(); }
function step(from, to) { if (!from.length) return; to.push(clone(S)); S = from.pop(); replan(); }
let saveT = 0;
function replan() {
  try {
    const items = S.songs.map((s) => { const an = pool.get(s.id).an; let from = s.from, to = s.to; if (S.mode === 'best' && from == null && to == null) [from, to] = E.bestPart(an, 75); return { an, from, to }; });
    plan = items.length ? E.makePlan(items, items.slice(1).map((_, i) => S.blends[pair(i)] || {})) : null;
  } catch (e) { api.log('plan ' + e.stack); plan = null; }
  sel = Math.max(0, Math.min(sel, S.songs.length - 2)); now = plan ? Math.min(now, plan.length) : 0; if (stale() && !audio.paused) audio.pause();
  clearTimeout(saveT); saveT = setTimeout(() => api.saveSession({ ...snapshot(), file, saved }), 600); draw();
}
const keyOf = () => JSON.stringify([S.mode, S.songs, S.songs.slice(1).map((_, i) => S.blends[pair(i)] || 0)]), stale = () => made.key !== keyOf() || !made.url;
const setBlend = (o) => change(() => { S.blends[pair(sel)] = { ...(S.blends[pair(sel)] || {}), ...o }; });

// ---------- making the mix ----------
async function make() {
  if (!plan) throw new Oops('CANCELLED'); if (!stale()) return made; const key = keyOf(); if (mixing && mixing.key === key) return mixing.promise; if (mixing) { mixing.stop = true; await mixing.promise.catch(() => {}); if (!plan) throw new Oops('CANCELLED'); return make(); }
  const me = { key, stop: false, p: 0 }, P = plan, songs = S.songs.map((s) => pool.get(s.id)); mixing = me;
  me.promise = (async () => {
    let id = null, who = '';
    try {
      id = await ask(api.mixBegin(P.length)); let chain = Promise.resolve(), bad = null;
      onChunk = (m) => { if (m.id !== id) return; me.p = Math.min(0.99, m.done / E.SR / P.length); drawBusy(); chain = chain.then(() => (bad ? null : ask(api.mixAppend(id, m.chunk)))).catch((e) => { bad = bad || e; }); };
      await job({ type: 'begin', id, plan: { ...P, songs: P.songs.map(({ an, ...r }) => r) } });
      for (const s of songs) { if (me.stop) throw new Oops('CANCELLED'); who = s; const [L, R] = await decode(s.path); if (Math.abs(L.length / E.SR - s.an.duration) > 0.5) throw new Oops('CHANGED'); if (me.stop) throw new Oops('CANCELLED'); await job({ type: 'song', id, L, R }, [L.buffer, R.buffer]); await chain; if (bad) { who = ''; throw bad; } }
      const url = await ask(api.mixEnd(id)); made = { key, url, id }; audio.src = url; return made;
    } catch (e) {
      if (id) api.mixCancel(); const c = codeOf(e);
      if (['MISSING', 'CHANGED'].includes(c) && who) { toast('“' + who.name + '” ' + (c === 'MISSING' ? TELL.MISSING : 'has changed since you added it.'), { err: true, action: 'Find it', act: () => relink(who) }); e.told = true; } else if (who && !['CANCELLED', 'DISK_FULL', 'UNKNOWN'].includes(c)) { report(e, who.name); e.told = true; }
      throw e;
    } finally { onChunk = null; if (mixing === me) mixing = null; draw(); }
  })();
  draw(); return me.promise;
}
async function relink(s) { try { const p = await ask(api.locate(s.name)); if (!p) return; const [L, R] = await decode(p), an = (await job({ type: 'analyze', L, R }, [L.buffer, R.buffer])).an; for (const q of pool.values()) if (q.path === s.path && q !== s) Object.assign(q, { path: p, an, name: title(p) }); const was = s.path; Object.assign(s, { path: p, an, name: title(p) }); change(() => S.songs.forEach((x) => { if (x.path === was) { x.path = p; x.from = x.to = null; } }), true); undo = []; redo = []; toast('Found “' + s.name + '”.'); } catch (e) { report(e, s.name); } }
async function playFrom(t) {
  if (!plan) { choose(); return; } wantPlay = t; draw();
  try { await make(); if (wantPlay === null) return; const at = Math.min(wantPlay, plan.length - 0.05); wantPlay = null; if (audio.readyState < 1) await new Promise((ok, no) => { audio.onloadedmetadata = ok; audio.addEventListener('error', () => no(new Error('audio')), { once: true }); }); audio.currentTime = at; now = at; await audio.play(); }
  catch (e) { wantPlay = null; if (e.name === 'AbortError') return; if (e.name === 'NotAllowedError' || e.name === 'NotSupportedError' || e.message === 'audio') { made.key = ''; toast('Could not play sound. Check that speakers or headphones are connected, then try again.', { err: true }); } else if (!e.told) report(e); } finally { draw(); }
}
function toggle() { if (wantPlay !== null) { wantPlay = null; draw(); return; } if (!audio.paused) { audio.pause(); return; } playFrom(plan && now >= plan.length - 0.2 ? 0 : now); }
async function autoMix() {
  await busyAdd; if (S.songs.length < 2) { const had = S.songs.length; await choose({ quick: true }); if (S.songs.length < 2) { if (S.songs.length && S.songs.length !== had) toast('Add one more song, then press Auto mix.'); return; } }
  change(() => { S.blends = {}; }); sel = 0; now = 0; try { await make(); ready = true; toast('Your mix is ready.', { action: 'Play', act: () => playFrom(0) }); } catch (e) { if (!e.told) report(e); } draw();
}
let ready = false;
async function exportMix() {
  if (exporting) { api.exportCancel(); return; } if (!plan) return; const format = $('format').value;
  exporting = true; exp = 0; draw(); try { const m = await make(), out = await ask(api.exportMix({ id: m.id, format, name, secs: plan.length })); toast('Saved “' + base(out) + '”.', { action: 'Show file', act: () => api.reveal(out).then((r) => { if (!r.ok) toast('That file is no longer there.', { err: true }); }) }); }
  catch (e) { if (codeOf(e) === 'LOCKED') toast('Could not save there. The file may be open in another app, or the folder may be protected. Choose another name or folder.', { err: true }); else if (codeOf(e) === 'MISSING' && !e.told) { made.key = ''; toast('That folder is not available. Choose another one.', { err: true }); } else if (!e.told) report(e); } finally { exporting = false; draw(); }
}
let exp = 0; api.onExport((p) => { exp = p; drawBusy(); });
function bestOrder() { // smallest jumps in speed and key, starting from the slowest song
  if (S.songs.length < 3) { toast('Best order needs three or more songs.'); return; } const left = S.songs.map((s) => ({ s, an: pool.get(s.id).an })), out = []; let i = left.reduce((b, x, k) => (x.an.bpm < left[b].an.bpm ? k : b), 0);
  while (left.length) { const c = left.splice(i, 1)[0]; out.push(c.s); let bs = 1e9; left.forEach((x, k) => { const v = Math.abs(E.foldRatio(c.an.bpm, x.an.bpm).r - 1) * 10 + (1 - E.matchKey(c.an, x.an).fit) * 0.6; if (v < bs) { bs = v; i = k; } }); }
  if (out.every((s, k) => s === S.songs[k])) { toast('Your songs are already in the best order.'); return; } change(() => { S.songs = out; }); toast('Songs sorted for the smoothest flow.', { action: 'Undo', act: () => step(undo, redo) });
}
const move = (a, b) => { if (b < 0 || b >= S.songs.length || a === b) return; change(() => { const [x] = S.songs.splice(a, 1); S.songs.splice(b, 0, x); }); }, remove = (i) => { const n = pool.get(S.songs[i].id).name; change(() => S.songs.splice(i, 1)); toast('Removed “' + n + '”.', { action: 'Undo', act: () => step(undo, redo) }); };

// ---------- projects ----------
const dirty = () => S.songs.length && JSON.stringify(snapshot()) !== saved;
function guard(then) { if (!dirty()) return then(); dialogBox('Save this mix first?', [el('p', {}, 'Your changes to “' + name + '” are not in a project file yet.')], [['Cancel'], ['Don’t save', then], ['Save', async () => { if (await save()) then(); }, true]]); }
async function save(as) { try { const f0 = as ? null : file; if (!f0 && !S.songs.length) { toast('Add songs before saving.'); return false; } const d = snapshot(), f = await ask(api.saveProject(d, f0)); file = f; name = title(f); saved = JSON.stringify(snapshot()); await ask(api.saveProject(snapshot(), f)); toast('Project saved.'); draw(); return true; } catch (e) { if (codeOf(e) === 'LOCKED') toast('Could not save there. Choose another folder.', { err: true }); else report(e); return false; } }
function reset() { epoch++; if (closeTrim) closeTrim('skip'); audio.pause(); if (mixing) mixing.stop = true; wantPlay = null; S = { songs: [], blends: {}, mode: 'full' }; undo = []; redo = []; file = null; name = 'My mix'; saved = ''; now = 0; sel = 0; ready = false; replan(); }
async function load(d, f) {
  reset(); name = typeof d.name === 'string' ? d.name.slice(0, 100) : 'My mix'; file = f || null; const want = d.songs.filter((s) => s && typeof s.path === 'string' && typeof s.id === 'string').slice(0, MAX_SONGS), num = (v) => (Number.isFinite(v) ? v : null);
  S.mode = d.mode === 'best' ? 'best' : 'full'; const bl = {}; for (const [k, b] of Object.entries(d.blends || {})) if (b && typeof b === 'object') { const o = {}; if (E.STYLES.includes(b.style)) o.style = b.style; if ([2, 4, 8, 16].includes(b.bars)) o.bars = b.bars; if (Number.isFinite(b.nudge)) o.nudge = b.nudge; if (b.matchKey === false) o.matchKey = false; bl[k] = o; } S.blends = bl;
  await addSongs(want.map((s) => s.path), want.map((s) => ({ id: s.id, from: num(s.from), to: num(s.to) }))); undo = []; redo = []; replan();
}
const open = (f) => guard(async () => { try { const r = await ask(api.openProject(f)); await load(r.data, r.file); saved = JSON.stringify(snapshot()); draw(); } catch (e) { report(e, f ? title(f) : 'That project'); } });

// ---------- trim ----------
let closeTrim = null;
const fine = (t) => fmt(t) + '.' + Math.floor((t + 1e-6) * 10 % 10);
/* Shows one song's wave with two handles. Answers {from, to}, null for the whole song, 'rest' or 'skip'. */
function trimBox(q, o) {
  return new Promise((done) => {
    const a = q.an, D = a.duration, d = $('trimdlg'), min = Math.min(8, D), i = o.color || 0, au = new Audio(); let f = Math.max(0, Math.min(o.from, D - min)), t = Math.min(D, Math.max(o.to, f + min)), url = '', drag = null, over = false, raf = 0, opening = null; if (!audio.paused) audio.pause(); wantPlay = null;
    const c = el('canvas', { width: 1200, height: 260, 'aria-hidden': 'true' }), len = el('b', {}), pic = icon('M6 4l10 6-10 6z'), pt = el('span', {}, 'Play this part'), play = el('button', { class: 'pill lblb', onclick: () => listen() }, pic, pt), again = el('input', { type: 'checkbox' }); again.checked = askTrim; again.onchange = () => setAsk(again.checked);
    const rng = (n, get, set) => { const out = el('output', {}), r = el('input', { type: 'range', min: 0, max: D, step: 0.1, 'aria-label': n, oninput: () => { set(+r.value); show(); } }); return { row: el('label', { class: 'rng' }, n, r, out), sync: () => { r.value = get(); out.textContent = fine(get()); } }; };
    const setF = (v) => { f = Math.max(0, Math.min(v, t - min)); if (!au.paused) au.currentTime = f; }, setT = (v) => { t = Math.min(D, Math.max(v, f + min)); }, R1 = rng('Start', () => f, setF), R2 = rng('End', () => t, setT);
    const show = () => { R1.sync(); R2.sync(); len.textContent = fmt(t - f) + ' of ' + fmt(D); const g = c.getContext('2d'), n = a.peaks.length, m = Math.max(...a.peaks) || 1, x = (v) => 12 + v / D * 1176; g.clearRect(0, 0, 1200, 260); g.fillStyle = 'rgba(255,255,255,.1)'; g.fillRect(x(f), 0, x(t) - x(f), 260); a.peaks.forEach((v, k) => { const s = k / n * D, h = Math.max(3, v / m * 220); g.fillStyle = s >= f && s <= t ? COL[i % 3][2] : '#465268'; g.fillRect(x(s), 130 - h / 2, 1.4, h); }); g.fillStyle = '#fff'; for (const v of [f, t]) { g.fillRect(x(v) - 2, 0, 4, 260); g.beginPath(); g.roundRect(x(v) - 10, 105, 20, 50, 8); g.fill(); } if (url && au.currentTime > f && au.currentTime < t) { g.fillStyle = '#f0247c'; g.fillRect(x(au.currentTime) - 1.5, 0, 3, 260); } };
    const face = () => { const on = !au.paused; pic.firstChild.setAttribute('d', on ? 'M7 4v12M13 4v12' : 'M6 4l10 6-10 6z'); pt.textContent = on ? 'Pause' : 'Play this part'; };
    const run = () => { cancelAnimationFrame(raf); if (over) return; if (!au.paused) { if (au.currentTime >= t) { au.pause(); au.currentTime = f; } show(); raf = requestAnimationFrame(run); } };
    async function listen() { if (!au.paused) { au.pause(); return; } try { if (!url) { opening = opening || ask(api.read(q.path)); const b = await opening; if (over) return; if (!url) { url = URL.createObjectURL(new Blob([b])); au.src = url; } } if (au.currentTime < f || au.currentTime >= t - 0.1) au.currentTime = f; au.volume = +vol.value; await au.play(); run(); } catch (e) { opening = null; if (!over && e.name !== 'AbortError') { if (e instanceof Oops) report(e, q.name); else toast('Could not play sound. Check that speakers or headphones are connected, then try again.', { err: true }); } } }
    au.onplay = au.onpause = () => { if (!over) { face(); show(); } };
    const at = (e) => { const b = c.getBoundingClientRect(); return ((e.clientX - b.left) / b.width * 1200 - 12) / 1176 * D; };
    c.onpointerdown = (e) => { const v = at(e); drag = Math.abs(v - f) <= Math.abs(v - t) ? setF : setT; c.setPointerCapture(e.pointerId); drag(v); show(); }; c.onpointermove = (e) => { if (drag) { drag(at(e)); show(); } }; c.onpointerup = c.onpointercancel = () => { drag = null; };
    const end = (v) => { if (over) return; over = true; closeTrim = null; cancelAnimationFrame(raf); au.pause(); au.removeAttribute('src'); if (url) URL.revokeObjectURL(url); d.oncancel = d.onkeydown = d.onclose = null; if (d.open) d.close(); done(v); }; closeTrim = end;
    d.oncancel = (e) => { e.preventDefault(); end('skip'); }; d.onclose = () => end('skip'); d.onkeydown = (e) => { if (e.key === ' ' && !/^(button|input)$/i.test(e.target.tagName)) { e.preventDefault(); listen(); } };
    const picked = () => end(f <= a.start + 0.05 && t >= a.end - 0.05 && o.adding ? null : { from: f, to: t }), more = o.adding && o.at < o.of;
    d.replaceChildren(el('h2', {}, 'Trim “' + q.name + '”'), el('p', {}, (o.of > 1 ? 'Song ' + o.at + ' of ' + o.of + '. ' : '') + (o.adding ? 'Drag the white handles to choose the part that goes in the timeline.' : 'Drag the white handles to choose which part goes in the mix.')), c, R1.row, R2.row, el('div', { class: 'row listen' }, play, el('span', { class: 'dim' }, 'Selected ', len), el('span', { class: 'grow' }), o.adding ? el('label', { class: 'check' }, again, 'Ask for every new song') : ''),
      el('div', { class: 'row' }, el('button', { class: 'pill', onclick: () => end('skip') }, o.adding ? 'Don’t add' : 'Cancel'), more ? el('button', { class: 'pill', onclick: () => end('rest') }, 'Add all whole') : '', el('button', { class: 'pill', onclick: () => end(null) }, o.adding ? 'Add whole song' : 'Use whole song'), el('button', { class: 'primary', id: 'trimok', onclick: picked }, o.adding ? 'Add this part' : 'Apply')));
    show(); if (!d.open) d.showModal(); if ($('toasts').children.length) raise(); $('trimok').focus();
  });
}
async function trim(i) {
  const s = S.songs[i], q = pool.get(s.id), P = plan && plan.songs[i]; if (!P || closeTrim) return; const v = await trimBox(q, { from: P.a, to: P.b, color: i }); if (v === 'skip') return;
  const k = S.songs.findIndex((x) => x.id === s.id); if (k >= 0) change(() => { S.songs[k].from = v ? v.from : 0; S.songs[k].to = v ? v.to : q.an.duration; });
}

// ---------- drawing ----------
const X = (t) => (plan ? t / plan.length : 0);
function drawBusy() { const p = mixing ? mixing.p : 0; $('autobar').style.width = mixing ? p * 100 + '%' : 0; $('autotext').textContent = loading ? 'Listening to songs' : mixing ? 'Mixing ' + Math.round(p * 100) + '%' : ready && !stale() ? 'Mix again' : 'Auto mix'; $('expbar').style.width = exporting ? exp * 100 + '%' : 0; $('exptext').textContent = exporting ? (exp ? 'Cancel, ' + Math.round(exp * 100) + '%' : 'Preparing') : 'Export mix'; $('help').textContent = loading ? 'Finding the speed and key of each song' : mixing ? (p < 0.5 ? 'Lining up the beats' : 'Blending the songs together') : S.songs.length < 2 ? 'New here? Add your songs and press Auto mix. That is all.' : !stale() ? 'Your mix is ready. Press play to listen.' : 'Press Auto mix, or play to hear your changes.'; }
let queued = 0; const draw = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; paint(); }); };
function paint() {
  const n = S.songs.length, B = plan && plan.blends[sel], words = ['No songs yet', 'One song', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  $('headline').textContent = n < 2 ? words[n] : (words[n] || n) + ' songs, one flow'; $('title').textContent = name + (file && dirty() ? ' (edited)' : ''); $('drop').hidden = n > 0; $('track').hidden = !n; $('auto').disabled = !!loading || !!mixing || exporting; $('order').hidden = n < 3; $('export').disabled = !n || (exporting && !exp); $('export').classList.toggle('idle', !n); $('play').disabled = !n; $('hear').disabled = n < 2; $('total').textContent = plan ? 'of ' + fmt(plan.length) : '';
  for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', b.dataset.mode === S.mode); drawBusy(); drawPlay(); drawUpdate();
  $('songs').replaceChildren(...S.songs.map((s, i) => { const q = pool.get(s.id), a = q.an, P = plan && plan.songs[i]; const li = el('li', { draggable: 'true', tabindex: 0, 'aria-label': q.name + ', song ' + (i + 1) + '. Alt and arrow keys move it.', title: q.name, ondragstart: (e) => { e.dataTransfer.setData('text/milaap', String(i)); e.dataTransfer.effectAllowed = 'move'; li.classList.add('drag'); }, ondragend: () => li.classList.remove('drag'), ondragover: (e) => { if ([...e.dataTransfer.types].includes('text/milaap')) { e.preventDefault(); li.classList.add('into'); } }, ondragleave: () => li.classList.remove('into'), ondrop: (e) => { const d = e.dataTransfer.getData('text/milaap'); if (d !== '') { e.preventDefault(); e.stopPropagation(); move(+d, i); } }, onkeydown: (e) => { const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0; if (e.altKey && d) { e.preventDefault(); move(i, i + d); requestAnimationFrame(() => requestAnimationFrame(() => { const l = $('songs').children[Math.max(0, Math.min(n - 1, i + d))]; if (l) l.focus(); })); } else if (e.key === 'Delete' && e.target === li) remove(i); } },
    el('span', { class: 'sw', style: 'background:' + COL[i % 3][2] }, String(i + 1)), el('span', { class: 'nm' }, el('b', {}, q.name), el('small', {}, (a.beatOk ? Math.round(a.bpm) + ' BPM, ' : 'No clear beat, ') + a.key + ', ' + fmt(P ? P.b - P.a : a.duration))), el('button', { class: 'ic', 'aria-label': 'Trim ' + q.name, title: 'Trim', onclick: () => trim(i) }, icon('M6 3v11h11M3 6h11v11')), el('button', { class: 'ic', 'aria-label': 'Remove ' + q.name, title: 'Remove', onclick: () => remove(i) }, icon('M5 5l10 10M15 5L5 15'))); return li; }));
  paintTrack(); $('bbody').hidden = !B; $('binfo').textContent = B ? (B.sync ? B.bars + (B.bars === 1 ? ' bar, ' : ' bars, ') : '') + (B.len < 0.1 ? 'instant' : B.len.toFixed(1) + ' seconds') : ''; $('btitle').textContent = B ? 'Blend ' + (sel + 1) + ': ' + pool.get(S.songs[sel].id).name + ' into ' + pool.get(S.songs[sel + 1].id).name : 'Add two songs to edit the blend';
  $('fits').replaceChildren(); $('note').textContent = B ? '' : 'You will see here how close the speed, key and loudness are.'; if (!B) return;
  const c1 = COL[sel % 3][2], c2 = COL[(sel + 1) % 3][2], shape = E.shapeFor(B), o = S.blends[pair(sel)] || {}, curve = (side, k) => { let d = 'M0 84'; for (let i = 0; i <= 60; i++) d += 'L' + i * 200 / 60 + ' ' + (82 - 78 * shape(i / 60)[side][k]).toFixed(1); return d + 'L200 84Z'; };
  $('bands').innerHTML = ['Bass', 'Vocals and melody', 'Highs'].map((t, k) => `<div>${t}<svg viewBox="0 0 200 84" preserveAspectRatio="none" role="img" aria-label="${t} level of both songs"><path d="${curve('a', k)}" fill="${c1}" fill-opacity=".9"/><path d="${curve('b', k)}" fill="${c2}" fill-opacity=".82"/></svg></div>`).join('');
  $('styles').replaceChildren(...E.STYLES.map((s) => el('button', { 'aria-pressed': String(s === B.style), title: s === B.auto ? 'Recommended for these songs' : null, onclick: () => setBlend({ style: s }) }, NAMES[s] + (s === B.auto ? ' ★' : ''))));
  $('bars').textContent = B.sync || B.len > 0.1 ? B.bars + (B.bars === 1 ? ' bar' : ' bars') : 'None'; $('nudge').textContent = (o.nudge || 0) > 0 ? '+' + o.nudge : String(o.nudge || 0); for (const b of document.querySelectorAll('[data-o^=bars]')) b.disabled = ['cut', 'echo'].includes(B.style); $('mk').checked = o.matchKey !== false; $('mk').disabled = !B.sync; $('all').hidden = n < 3;
  const a = pool.get(S.songs[sel].id).an, b = pool.get(S.songs[sel + 1].id).an, gap = Math.abs(B.ratio - 1), diff = Math.abs(a.bpm - b.bpm), lv = Math.abs(a.lufs - b.lufs), pct = (v) => Math.round(Math.max(0.06, Math.min(1, v)) * 100) + '%';
  const rows = [['Speed', a.beatOk && b.beatOk ? (diff < 0.6 ? 'Same speed' : Math.round(diff) + ' BPM apart') : 'No clear beat', a.beatOk && b.beatOk ? pct(1 - gap * 3) : '6%', '#5fcde4'], ['Key', B.shift ? 'Matched, ' + (B.shift > 0 ? 'raised' : 'lowered') + ' 1 step' : B.fit > 0.5 ? 'Close match' : B.fit > 0.1 ? 'Fair match' : 'Different keys', pct((B.fit + 0.6) / 1.5), '#9a78ea'], ['Loudness', lv < 1.5 ? 'Same' : 'Evened out', pct(1 - lv / 40), '#f0247c']];
  $('fits').replaceChildren(...rows.map(([t, d, w, c]) => el('div', {}, el('div', { class: 'row' }, el('b', {}, t), el('span', { class: 'dim' }, d)), el('div', { class: 'bar' }, el('i', { style: 'width:' + w + ';background:' + c }))))); $('note').textContent = B.notes.length ? B.notes[0] + '.' : '★ marks the style that suits these songs.';
}
function paintTrack() {
  const c = $('wave'), box = $('track').getBoundingClientRect(), marks = $('marks'); marks.replaceChildren(); if (!plan || !box.width) return; const r = devicePixelRatio || 1, w = box.width, h = box.height; c.width = Math.round(w * r); c.height = Math.round(h * r); const g = c.getContext('2d'); g.scale(r, r); g.lineCap = 'round'; g.lineWidth = Math.max(2.2, Math.min(4.6, w / 270)); const gapX = g.lineWidth * 1.7, hb = h - 66, mid = hb / 2 + 14, top = Math.max(20, hb / 2 - 22), ez = (v) => { v = Math.max(0, Math.min(1, v)); return v * v * (3 - 2 * v); };
  plan.songs.forEach((s, i) => {
    const jin = plan.blends[i - 1], jo = plan.blends[i], an = s.an, m = Math.max(...an.peaks) || 1, t0 = jin ? jin.t0 : 0, t1 = jo ? jo.t1 : plan.length, gr = g.createLinearGradient(0, mid - top, 0, mid + top); gr.addColorStop(0, COL[i % 3][0]); gr.addColorStop(1, COL[i % 3][1]); g.strokeStyle = gr; g.beginPath();
    for (let x = Math.ceil(X(t0) * w / gapX) * gapX + gapX / 2; x < X(t1) * w; x += gapX) { const t = x / w * plan.length, a = jin && jin.len > 0.2 ? ez((t - jin.t0) / jin.len) : 1, o = jo && jo.len > 0.2 ? ez((t - jo.t0) / jo.len) : 0; let q; if (jin && t < jin.t1) q = jin.b0 + (t - jin.t0) / jin.len * (jin.b1 - jin.b0); else if (jo && t > jo.t0) q = jo.a0 + (t - jo.t0) / jo.len * (jo.a1 - jo.a0); else q = s.bodyFrom + t - s.bodyT; const k = Math.min(an.peaks.length - 1, Math.max(0, Math.floor(q / an.duration * an.peaks.length))), v = Math.max(2, Math.pow(an.peaks[k] / m, 0.8) * top * (0.12 + 0.88 * a) * (1 - 0.88 * o)), y = mid - (1 - a) * top * 0.72 + o * top * 0.72; g.moveTo(x, y - v); g.lineTo(x, y + v); } g.stroke();
    const na = el('span', { style: `left:${(jin ? X(jin.t1) : 0) * 100}%;width:${Math.max(0, X(jo ? jo.t0 : plan.length) - (jin ? X(jin.t1) : 0)) * 100}%;color:${TXT[i % 3]};padding:0 8px;text-align:${i ? jo ? 'center' : 'right' : 'left'}` }, pool.get(S.songs[i].id).name); marks.append(na);
  });
  const bp = plan.songs.map((s) => s.an.bpm), lo = Math.min(...bp), hi = Math.max(...bp), yb = (b) => h - 10 - (hi - lo < 1 ? 18 : 6 + (b - lo) / (hi - lo) * 28); g.beginPath(); g.moveTo(0, yb(bp[0])); plan.blends.forEach((j, i) => { const a = X(j.t0) * w, b = X(j.t1) * w, m = (a + b) / 2; g.lineTo(a, yb(bp[i])); g.bezierCurveTo(m, yb(bp[i]), m, yb(bp[i + 1]), b, yb(bp[i + 1])); }); g.lineTo(w, yb(bp[bp.length - 1])); g.strokeStyle = '#f5f8fd'; g.lineWidth = 2; g.stroke(); g.lineTo(w, h); g.lineTo(0, h); g.closePath(); g.fillStyle = 'rgba(255,255,255,.12)'; g.fill();
  plan.songs.forEach((s, i) => { const a = i ? X(plan.blends[i - 1].t1) : 0, b = plan.blends[i] ? X(plan.blends[i].t0) : 1; if ((b - a) * w > 74 && s.an.beatOk) marks.append(el('i', { style: `left:${(a * w + 8).toFixed(0)}px;${yb(bp[i]) < h - 32 ? '' : `bottom:${(h - yb(bp[i]) + 4).toFixed(0)}px`}` }, Math.round(s.an.bpm) + ' BPM')); });
  plan.blends.forEach((j, i) => { const px = Math.max(26, j.len / plan.length * w), cx = (j.t0 + j.t1) / 2 / plan.length * w; marks.append(el('button', { 'aria-pressed': String(i === sel), 'aria-label': 'Blend ' + (i + 1) + ', ' + NAMES[j.style], title: NAMES[j.style], style: `left:${cx - px / 2}px;width:${px}px`, onclick: (e) => { e.stopPropagation(); sel = i; draw(); } }, px > 80 ? NAMES[j.style] : px > 40 ? NAMES[j.style].split(' ')[0] : '')); }); drawPlay();
}
function drawPlay() { const on = !audio.paused || wantPlay !== null; $('playicon').setAttribute('d', on ? 'M5 3h4v16H5zM13 3h4v16h-4z' : 'M6 2.5v17L19.5 11z'); $('play').setAttribute('aria-label', on ? 'Pause' : 'Play'); $('now').textContent = fmt(now); $('head').hidden = !plan; if (plan) { $('head').style.left = X(now) * 100 + '%'; $('headtime').textContent = fmt(now); } }
function drawUpdate() { const b = $('update'); b.hidden = !['ready', 'downloading'].includes(up.state); b.textContent = up.state === 'ready' ? 'Update ' + up.version + ' is ready' : 'Getting update ' + Math.round((up.p || 0) * 100) + '%'; }
(function tick() { if (!audio.paused && !audio.seeking) { now = audio.currentTime; drawPlay(); } requestAnimationFrame(tick); })();

// ---------- menus, keys and events ----------
const installUpdate = () => { if (up.state !== 'ready') return; dialogBox('Update ' + up.version + ' is ready', [el('p', {}, 'Milaap will close, update and open again. Your mix is kept.')], [['Later, when I close the app'], ['Update now', async () => { await api.saveSession({ ...snapshot(), file, saved }); const r = await api.updateInstall(); if (!r.ok) toast(TELL[r.code] || TELL.UNKNOWN, { err: true }); }, true]]); };
async function checkUpdate() { toast('Checking for updates.'); const r = await api.updateCheck(), s = r.ok ? r.data : { state: 'error' }; if (s.state === 'ready') installUpdate(); else toast({ off: 'Updates are not connected in this copy yet.', latest: 'You have the latest version, ' + version + '.', error: 'Could not check for updates. Check your internet connection and try again.', downloading: 'A new version is downloading. You will see a button when it is ready.' }[s.state] || 'You have the latest version, ' + version + '.'); }
const keysHelp = () => dialogBox('Keyboard shortcuts', [el('table', {}, ...[['Play or pause', 'Space'], ['Back or forward 5 seconds', 'Left, Right'], ['Add songs', 'Ctrl + I'], ['Auto mix', 'Ctrl + M'], ['Export mix', 'Ctrl + E'], ['Undo, redo', 'Ctrl + Z, Ctrl + Y'], ['Save, open project', 'Ctrl + S, Ctrl + O'], ['Move a selected song', 'Alt + Up, Alt + Down']].map((r) => el('tr', {}, el('td', {}, r[0]), el('td', {}, r[1]))))], [['Close', null, true]]);
const howTo = () => dialogBox('How to make a mix', [el('p', {}, '1. Drop two or more songs into the window, or press Add songs. Trim each one if you like, or add it whole.'), el('p', {}, '2. Press the big pink Auto mix button. Milaap matches speed, key and loudness for you.'), el('p', {}, '3. Press play to listen, then Export mix to save it.'), el('p', {}, 'Want to change a join? Click it on the timeline and pick another style. If the drums sound off, use Shift beat.')], [['Got it', null, true]]);
const about = () => dialogBox('Milaap ' + version, [el('p', {}, 'Created by Happy Arora'), el('p', {}, 'Joins your songs into one mix, like a DJ. Only mix and share music that you have the right to use.'), el('p', { class: 'dim' }, 'Uses Electron, LAME for JavaScript (LGPL) and the Onest and Unbounded fonts (OFL).')], [['Close', null, true]]);
const MENUS = { File: () => [['New mix', () => guard(reset), 'Ctrl+N'], ['Open project', () => open(), 'Ctrl+O'], ['Save project', () => save(), 'Ctrl+S', !S.songs.length], ['Save project as', () => save(true), 'Ctrl+Shift+S', !S.songs.length], ['Add songs', choose, 'Ctrl+I'], [askTrim ? 'Stop asking to trim new songs' : 'Ask to trim new songs', () => { setAsk(!askTrim); toast(askTrim ? 'Milaap will offer a trim for each new song.' : 'New songs will go in whole. You can still trim them from the song list.'); }], ['Export mix', exportMix, 'Ctrl+E', !S.songs.length || exporting]], Edit: () => [['Undo', () => step(undo, redo), 'Ctrl+Z', !undo.length], ['Redo', () => step(redo, undo), 'Ctrl+Y', !redo.length], ['Remove all songs', () => change(() => { S.songs = []; }), '', !S.songs.length]], Mix: () => [['Auto mix', autoMix, 'Ctrl+M', !!mixing || !!loading], ['Best order', bestOrder, '', S.songs.length < 3], [S.mode === 'full' ? 'Use best parts only' : 'Use full songs', () => setMode(S.mode === 'full' ? 'best' : 'full'), '', !S.songs.length], ['Reset all blends', () => change(() => { S.blends = {}; }), '', S.songs.length < 2]], Help: () => [['How to make a mix', howTo], ['Keyboard shortcuts', keysHelp], ['Check for updates', checkUpdate], ['Open log folder', () => api.logs()], ['About Milaap', about]] };
const setMode = (m) => { if (m !== S.mode) change(() => { S.mode = m; }); };
let openMenu = null; const closeMenu = () => { if (openMenu) { openMenu.querySelector('.menu').remove(); openMenu.firstChild.setAttribute('aria-expanded', 'false'); openMenu = null; } };
for (const [t, items] of Object.entries(MENUS)) { const show = () => { closeMenu(); openMenu = box; box.firstChild.setAttribute('aria-expanded', 'true'); box.append(el('div', { class: 'menu' }, ...items().map(([n, f, k, off]) => el('button', { disabled: !!off, onclick: () => { closeMenu(); f(); } }, n, el('kbd', {}, k || ''))))); }; const box = el('div', {}, el('button', { 'aria-expanded': 'false', 'aria-haspopup': 'true', onclick: (e) => { e.stopPropagation(); if (openMenu === box) closeMenu(); else show(); }, onpointerenter: () => { if (openMenu && openMenu !== box) show(); } }, t)); $('menus').append(box); }
document.addEventListener('pointerdown', (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); });
$('add').onclick = $('drop').onclick = choose; $('auto').onclick = autoMix; $('order').onclick = bestOrder; $('play').onclick = toggle; $('hear').onclick = () => { if (plan && plan.blends[sel]) playFrom(Math.max(0, plan.blends[sel].t0 - 4)); }; $('export').onclick = exportMix; $('update').onclick = installUpdate; $('all').onclick = () => { const o = { ...(S.blends[pair(sel)] || {}), style: plan.blends[sel].style, nudge: 0 }; change(() => S.songs.slice(1).forEach((_, i) => { S.blends[pair(i)] = { ...o, nudge: (S.blends[pair(i)] || {}).nudge || 0 }; })); toast('Every blend now uses ' + NAMES[o.style] + '.'); }; $('mk').onchange = (e) => setBlend({ matchKey: e.target.checked });
for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => setMode(b.dataset.mode);
for (const b of document.querySelectorAll('[data-o]')) b.onclick = () => { const o = S.blends[pair(sel)] || {}, B = plan.blends[sel]; if (b.dataset.o.startsWith('nudge')) { const v = (o.nudge || 0) + (b.dataset.o.endsWith('+') ? 1 : -1); if (Math.abs(v) <= 4) setBlend({ nudge: v }); return; } const L = [2, 4, 8, 16], at = L.findIndex((x) => x >= B.bars), k = Math.max(0, Math.min(3, at + (b.dataset.o.endsWith('+') ? 1 : -1))); setBlend({ bars: L[k] }); requestAnimationFrame(() => { if (plan.blends[sel] && plan.blends[sel].bars < L[k]) toast('These songs are too short for a longer blend.'); }); };
$('track').onclick = (e) => { if (!plan) return; const r = $('track').getBoundingClientRect(), t = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * plan.length; now = t; if (!stale() && !audio.paused) audio.currentTime = Math.min(t, plan.length - 0.05); drawPlay(); };
vol.oninput = () => { audio.volume = +vol.value; try { localStorage.setItem('vol', vol.value); } catch { /* not important */ } }; try { const v = parseFloat(localStorage.getItem('vol')); if (v >= 0 && v <= 1) vol.value = v; } catch { /* not important */ } audio.volume = +vol.value;
audio.onplay = audio.onpause = drawPlay; audio.onended = () => { now = plan ? plan.length : 0; drawPlay(); }; new ResizeObserver(draw).observe($('track'));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { closeMenu(); return; } if ($('dlg').open || $('trimdlg').open) return; const k = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) { const f = { n: () => guard(reset), o: () => open(), s: () => save(e.shiftKey), i: choose, e: () => S.songs.length && !exporting && exportMix(), m: () => !mixing && !loading && !exporting && autoMix(), z: () => (e.shiftKey ? step(redo, undo) : step(undo, redo)), y: () => step(redo, undo) }[k]; if (f) { e.preventDefault(); f(); } return; }
  if (/^(input|select|textarea)$/i.test(e.target.tagName) && e.target.type !== 'checkbox') return; if (e.key === ' ' && !/^(button|input)$/i.test(e.target.tagName)) { e.preventDefault(); if (plan) toggle(); } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && plan && !e.altKey) { now = Math.max(0, Math.min(plan.length - 0.05, now + (e.key === 'ArrowLeft' ? -5 : 5))); if (!stale() && !audio.paused) audio.currentTime = now; drawPlay(); }
});
const isFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files'); let over = 0;
addEventListener('dragover', (e) => { if (isFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }); addEventListener('dragenter', (e) => { if (isFiles(e)) { over++; document.body.classList.add('over'); } }); addEventListener('dragleave', (e) => { if (isFiles(e) && --over <= 0) { over = 0; document.body.classList.remove('over'); } });
addEventListener('drop', (e) => { e.preventDefault(); over = 0; document.body.classList.remove('over'); if (!isFiles(e)) return; const p = [...e.dataTransfer.files].map(api.pathOf).filter(Boolean), pr = p.find((x) => /\.milaap$/i.test(x)); if (pr) open(pr); else if (p.length) addSongs(p, null, true); else toast('Save the song to your computer first, then drop the file here.'); });
api.onUpdate((u) => { up = u; draw(); }); const opened = (o) => { if (!o) return; if (o.project) open(o.project); else if (o.songs.length) addSongs(o.songs, null, true); }; api.onOpen(opened);
(async () => { paint(); try { const r = await ask(api.start()); version = r.version; const u = await api.updateState(); if (u.ok) up = u.data; if (r.session && r.session.songs.length) { await load(r.session, typeof r.session.file === 'string' ? r.session.file : null); saved = typeof r.session.saved === 'string' ? r.session.saved : ''; } if (r.crashed) toast('Milaap had to restart itself. Your mix was kept.'); opened(r.open); draw(); } catch (e) { report(e); } document.body.dataset.started = '1'; })();
window.milaapTest = { get state() { return { songs: S.songs.length, loading, mixing: !!mixing, exporting, stale: stale(), made, now, paused: audio.paused, blends: plan && plan.blends.map((b) => ({ style: b.style, bars: b.bars, sync: b.sync, t0: b.t0, t1: b.t1, shift: b.shift })), length: plan && plan.length, names: S.songs.map((s) => pool.get(s.id).name), file, name }; }, addSongs, make, load };
}
