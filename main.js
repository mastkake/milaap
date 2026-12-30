'use strict';
// Milaap: window, files, export and updates. Created by Happy Arora.
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, powerSaveBlocker, screen, Menu } = require('electron');
const path = require('path'), fs = require('fs'), fsp = fs.promises, os = require('os');
const { Readable } = require('stream'), { Worker } = require('worker_threads');

if (process.env.MILAAP_USER_DATA) app.setPath('userData', process.env.MILAAP_USER_DATA); // used by the tests
const SRC = path.join(__dirname, 'src'), DATA = app.getPath('userData'), CACHE = path.join(DATA, 'mix-cache'), LOG = path.join(DATA, 'milaap.log'), SESSION = path.join(DATA, 'session.json');
const AUDIO = ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'webm', 'mp4'];
let win = null, mix = null, exporting = null, blocker = null, updater = null, closing = false, pendingOpen = null, crashes = 0;

// ---------- log ----------
function log(...a) {
  const line = new Date().toISOString() + ' ' + a.map((x) => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n';
  try { fs.mkdirSync(DATA, { recursive: true }); if (fs.existsSync(LOG) && fs.statSync(LOG).size > 1e6) fs.renameSync(LOG, LOG + '.old'); fs.appendFileSync(LOG, line); } catch { /* a full disk must not stop the app */ }
}
process.on('uncaughtException', (e) => log('uncaught', e));
process.on('unhandledRejection', (e) => log('unhandled', e instanceof Error ? e : String(e)));

// ---------- one window only ----------
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', (_e, argv) => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); openArgs(argv); } });
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.wav': 'audio/wav' };
async function serve(req) {
  const u = new URL(req.url); let file;
  if (u.pathname.startsWith('/mix/')) file = path.join(CACHE, path.basename(u.pathname)); else file = path.normalize(path.join(SRC, decodeURIComponent(u.pathname)));
  if (!file.startsWith(SRC + path.sep) && !file.startsWith(CACHE + path.sep)) return new Response('', { status: 403 });
  try {
    const type = TYPES[path.extname(file)] || 'application/octet-stream', size = (await fsp.stat(file)).size;
    if (!u.pathname.startsWith('/mix/')) return new Response(await fsp.readFile(file), { headers: { 'content-type': type, 'cache-control': 'no-store' } });
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.get('range') || ''), a = m ? +m[1] : 0, b = m && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    if (a >= size) return new Response('', { status: 416, headers: { 'content-range': 'bytes */' + size } });
    const s = fs.createReadStream(file, { start: a, end: b }); s.on('error', () => {});
    return new Response(Readable.toWeb(s), { status: m ? 206 : 200, headers: { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(b - a + 1), ...(m ? { 'content-range': `bytes ${a}-${b}/${size}` } : {}) } });
  } catch { return new Response('', { status: 404 }); }
}

// ---------- window ----------
function createWindow() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1360, area.width), height: Math.min(900, area.height), minWidth: 900, minHeight: 600, show: false, backgroundColor: '#0a0b0f', title: 'Milaap', icon: path.join(SRC, 'icon.png'),
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#0a0b0f', symbolColor: '#f5f8fd', height: 46 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false }
  });
  Menu.setApplicationMenu(null);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', (_e, d) => { log('window crashed', d); if (closing || d.reason === 'clean-exit') return; if (++crashes > 3) { dialog.showErrorBox('Milaap has a problem', 'The app keeps stopping. Close other heavy apps, then open Milaap again.'); app.quit(); return; } dropMix(); win.reload(); });
  win.on('close', (e) => {
    if (exporting && !closing) {
      const r = dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Keep exporting', 'Stop and close'], defaultId: 0, cancelId: 0, title: 'Milaap', message: 'Your mix is still being exported.', detail: 'If you close now, the file will not be finished.' });
      if (r === 0) { e.preventDefault(); return; } stopExport();
    }
    closing = true;
  });
  win.on('closed', () => { win = null; });
  win.loadURL('app://milaap/index.html');
}
const send = (ch, d) => { if (win && !win.isDestroyed()) win.webContents.send(ch, d); };
function openArgs(argv) {
  const f = argv.slice(1).filter((a) => !a.startsWith('-') && /\.[a-z0-9]+$/i.test(a) && fs.existsSync(a)); const p = f.find((a) => /\.milaap$/i.test(a)), s = f.filter((a) => AUDIO.includes(path.extname(a).slice(1).toLowerCase()));
  if (p || s.length) { const d = { project: p, songs: s }; if (win && !win.webContents.isLoading()) send('open', d); else pendingOpen = d; }
}

// ---------- replies carry a plain code, never a raw system error ----------
const fail = (code, more) => Object.assign(new Error(code), { code, ...more });
function codeOf(e) { const c = e && e.code; if (['ENOSPC', 'EDQUOT'].includes(c)) return 'DISK_FULL'; if (['EBUSY', 'EPERM', 'EACCES', 'EROFS'].includes(c)) return 'LOCKED'; if (['ENOENT', 'ENODEV', 'ENXIO', 'ENOTDIR'].includes(c)) return 'MISSING'; if (typeof c === 'string' && /^[A-Z_]+$/.test(c)) return c; return 'UNKNOWN'; }
const handle = (ch, fn) => ipcMain.handle(ch, async (e, ...a) => { if (!win || e.sender !== win.webContents) return { ok: false, code: 'UNKNOWN' }; try { return { ok: true, data: await fn(...a) }; } catch (x) { const code = codeOf(x); if (code !== 'CANCELLED') log(ch, x); return { ok: false, code }; } });
async function writeSafe(file, text) { const t = file + '.tmp'; await fsp.writeFile(t, text); await fsp.rename(t, file); }

const folder = (n) => { try { return app.getPath(n); } catch { return app.getPath('home'); } };
handle('pick', async () => { const r = await dialog.showOpenDialog(win, { title: 'Add songs', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Songs', extensions: AUDIO }] }); return r.canceled ? [] : r.filePaths; });
handle('locate', async (name) => { const r = await dialog.showOpenDialog(win, { title: 'Find ' + String(name).slice(0, 80), properties: ['openFile'], filters: [{ name: 'Songs', extensions: AUDIO }] }); return r.canceled ? null : r.filePaths[0]; });
handle('read', async (file) => {
  if (typeof file !== 'string' || !AUDIO.includes(path.extname(file).slice(1).toLowerCase())) throw fail('BAD_TYPE');
  const s = await fsp.stat(file); if (!s.isFile()) throw fail('BAD_TYPE'); if (s.size < 200) throw fail('EMPTY'); if (s.size > 450e6) throw fail('TOO_BIG');
  const b = await fsp.readFile(file); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
});

// ---------- the mix is written to disk while it is made, so long mixes do not fill the memory ----------
function wavHeader(bytes) { const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + bytes, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22); h.writeUInt32LE(44100, 24); h.writeUInt32LE(176400, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(bytes, 40); return h; }
function dropMix() { if (mix && mix.fd) { const m = mix; mix = null; m.fd.close().catch(() => {}).then(() => fsp.rm(m.file, { force: true })).catch(() => {}); } busy(false); }
let jobs = 0; function busy(on) { jobs = on ? 1 : 0; const want = jobs || exporting; if (want && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension'); if (!want && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; } }
async function room(dir, bytes) { try { const s = await fsp.statfs(dir); if (s.bavail * s.bsize < bytes * 1.05 + 2e7) throw fail('DISK_FULL'); } catch (e) { if (e.code === 'DISK_FULL') throw e; } }
handle('mix:begin', async (secs) => { dropMix(); if (!(secs > 0) || secs > 6 * 3600) throw fail('TOO_LONG'); await fsp.mkdir(CACHE, { recursive: true }); await room(CACHE, secs * 176400); const file = path.join(CACHE, 'mix-' + Date.now() + '.wav'), fd = await fsp.open(file, 'w'); await fd.write(wavHeader(0)); mix = { file, fd, bytes: 0 }; busy(true); return path.basename(file); });
handle('mix:append', async (id, chunk) => { if (!mix || path.basename(mix.file) !== id) throw fail('CANCELLED'); const b = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength), m = mix; let o = 0; while (o < b.length) { const r = await m.fd.write(b, o, b.length - o, 44 + m.bytes); o += r.bytesWritten; m.bytes += r.bytesWritten; } });
handle('mix:end', async (id) => { if (!mix || path.basename(mix.file) !== id) throw fail('CANCELLED'); const m = mix; await m.fd.write(wavHeader(m.bytes), 0, 44, 0); await m.fd.close(); mix = null; busy(false); for (const f of await fsp.readdir(CACHE)) if (f !== id && !(exporting && exporting.src === f)) await fsp.rm(path.join(CACHE, f), { force: true }).catch(() => {}); return 'app://milaap/mix/' + id; });
handle('mix:cancel', async () => { dropMix(); });

// ---------- export ----------
function stopExport() { if (exporting) exporting.stop(); }
handle('export', async ({ id, format, name, secs }) => {
  if (exporting) throw fail('BUSY'); const src = path.join(CACHE, path.basename(id)); await fsp.access(src);
  const ext = format === 'wav' ? 'wav' : 'mp3', clean = String(name || 'My mix').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/[. ]+$/, '').trim().slice(0, 100) || 'My mix';
  let out = process.env.MILAAP_EXPORT_TO;
  if (!out) { const r = await dialog.showSaveDialog(win, { title: 'Export mix', defaultPath: path.join(folder('music'), clean + '.' + ext), filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }); if (r.canceled) throw fail('CANCELLED'); out = r.filePath; }
  if (path.extname(out).toLowerCase() !== '.' + ext) out += '.' + ext;
  await room(path.dirname(out), ext === 'wav' ? secs * 176400 : secs * 40000);
  const part = out + '.part';
  exporting = { src: path.basename(id), stop() {} }; busy(false); if (win) win.setProgressBar(0.01);
  try {
    if (ext === 'wav') { let stopped = false; const rs = fs.createReadStream(src), ws = fs.createWriteStream(part), total = (await fsp.stat(src)).size; let n = 0; await new Promise((ok, no) => { exporting.stop = () => { stopped = true; rs.destroy(); ws.destroy(); no(fail('CANCELLED')); }; rs.on('data', (d) => { n += d.length; send('export:progress', n / total); }); rs.on('error', no); ws.on('error', no); ws.on('finish', ok); rs.pipe(ws); }); if (stopped) throw fail('CANCELLED'); }
    else await new Promise((ok, no) => { const w = new Worker(path.join(__dirname, 'encoder.js'), { workerData: { src, part, title: clean } }); exporting.stop = () => { w.terminate(); no(fail('CANCELLED')); }; w.on('message', (m) => { if (m.done) ok(); else if (m.error) no(Object.assign(new Error(m.error), { code: m.code || 'UNKNOWN' })); else { send('export:progress', m.p); if (win) win.setProgressBar(m.p); } }); w.on('error', no); w.on('exit', (c) => { if (c) no(fail('UNKNOWN')); }); });
    await fsp.rename(part, out); return out;
  } catch (e) { await new Promise((r) => setTimeout(r, 150)); await fsp.rm(part, { force: true }).catch(() => {}); throw e; } finally { exporting = null; busy(false); if (win && !win.isDestroyed()) win.setProgressBar(-1); }
});
handle('export:cancel', async () => stopExport());
handle('reveal', async (f) => { if (fs.existsSync(f)) shell.showItemInFolder(f); else throw fail('MISSING'); });

// ---------- projects and automatic restore ----------
const cleanProject = (d) => { if (!d || d.app !== 'milaap' || !Array.isArray(d.songs)) throw fail('BAD_PROJECT'); return d; };
handle('project:save', async (data, file) => { if (!file) { const r = await dialog.showSaveDialog(win, { title: 'Save project', defaultPath: path.join(folder('documents'), String(data.name || 'My mix').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ') + '.milaap'), filters: [{ name: 'Milaap project', extensions: ['milaap'] }] }); if (r.canceled) throw fail('CANCELLED'); file = r.filePath; if (!/\.milaap$/i.test(file)) file += '.milaap'; } await writeSafe(file, JSON.stringify(data, null, 1)); return file; });
handle('project:open', async (file) => { if (!file) { const r = await dialog.showOpenDialog(win, { title: 'Open project', properties: ['openFile'], filters: [{ name: 'Milaap project', extensions: ['milaap'] }] }); if (r.canceled) throw fail('CANCELLED'); file = r.filePaths[0]; } let d; try { d = JSON.parse(await fsp.readFile(file, 'utf8')); } catch (e) { if (e instanceof SyntaxError) throw fail('BAD_PROJECT'); throw e; } return { file, data: cleanProject(d) }; });
handle('session:save', async (d) => writeSafe(SESSION, JSON.stringify(d)));
handle('start', async () => { let session = null; try { session = cleanProject(JSON.parse(await fsp.readFile(SESSION, 'utf8'))); } catch { /* first run, or a damaged file: start empty */ } const o = pendingOpen; pendingOpen = null; return { session, open: o, version: app.getVersion(), crashed: crashes > 0 }; });
handle('log', async (m) => log('window:', String(m).slice(0, 4000)));
handle('logs', async () => { log('log folder opened, Milaap ' + app.getVersion(), os.release()); shell.showItemInFolder(LOG); });

// ---------- updates from GitHub Releases ----------
let upState = { state: 'off' }; const setUp = (s) => { upState = s; send('update', s); };
function setupUpdates() {
  if (!app.isPackaged || !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml')) || /owner: *not-set/.test(fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8'))) return;
  try {
    updater = require('electron-updater').autoUpdater; updater.logger = { info: (m) => log('update', m), warn: (m) => log('update', m), error: (m) => log('update', String(m).slice(0, 600)), debug() {} };
    updater.autoDownload = true; updater.autoInstallOnAppQuit = true; setUp({ state: 'idle' });
    updater.on('checking-for-update', () => setUp({ state: 'checking' })); updater.on('update-not-available', () => setUp({ state: 'latest' }));
    updater.on('update-available', (i) => setUp({ state: 'downloading', version: i.version, p: 0 })); updater.on('download-progress', (p) => setUp({ ...upState, state: 'downloading', p: p.percent / 100 }));
    updater.on('update-downloaded', (i) => setUp({ state: 'ready', version: i.version })); updater.on('error', () => setUp({ state: 'error' }));
    const check = () => { if (!['downloading', 'ready'].includes(upState.state)) updater.checkForUpdates().catch((e) => log('update check', String(e && e.message).slice(0, 300))); };
    setTimeout(check, 6000); setInterval(check, 4 * 3600e3);
  } catch (e) { log('updater', e); updater = null; }
}
handle('update:check', async () => { if (!updater) return { state: 'off' }; if (['downloading', 'ready'].includes(upState.state)) return upState; try { await updater.checkForUpdates(); } catch { return { state: 'error' }; } return upState; });
handle('update:state', async () => upState);
handle('update:install', async () => { if (exporting) throw fail('BUSY'); if (upState.state === 'ready') { closing = true; setImmediate(() => updater.quitAndInstall(true, true)); } });

app.whenReady().then(async () => {
  protocol.handle('app', serve); await fsp.rm(CACHE, { recursive: true, force: true }).catch(() => {}); log('start', app.getVersion(), process.platform, os.release());
  openArgs(process.argv); createWindow(); setupUpdates(); app.on('activate', () => { if (!win) createWindow(); });
});
app.on('window-all-closed', () => app.quit());
