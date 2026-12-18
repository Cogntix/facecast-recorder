// FaceCast Recorder — Electron main process.
// Modes: normal app, "--setup" (branded installer UI), "--uninstall" (branded uninstaller UI).
const {
  app, BrowserWindow, ipcMain, desktopCapturer, screen, protocol, net,
  session, dialog, shell, globalShortcut, Menu
} = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { Readable } = require('stream');

const MODE = process.argv.includes('--setup') ? 'setup' : process.argv.includes('--uninstall') ? 'uninstall' : 'app';
const isWin = process.platform === 'win32';
const UI = 'app://facecast/src/';
const BRAND = { name: 'FaceCast Recorder', by: 'Cogntix', url: 'https://cogntix.com' };

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true } }
]);

// ---------- instance handling ----------
// The lock lives in the normal user-data folder. Setup and uninstall take it first, which tells a running
// FaceCast to close (see 'second-instance'), then switch to their own temporary data folder.
const gotLock = app.requestSingleInstanceLock({ mode: MODE });
if (MODE !== 'app') {
  app.setPath('userData', path.join(app.getPath('temp'), `facecast-${MODE}-data`));
} else if (!gotLock) {
  app.quit();
}
app.on('second-instance', (_e, argv, _cwd, data) => {
  const other = (data && data.mode) || (argv.includes('--setup') ? 'setup' : argv.includes('--uninstall') ? 'uninstall' : 'app');
  if (MODE === 'app' && other !== 'app') { app.exit(0); return; } // installer/uninstaller needs our files
  if (api && api.focus) api.focus();
});

// ---------- protocols (shared) ----------
const allowedMediaRoots = new Set();
function registerProtocols() {
  const appRoot = __dirname;
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
    const full = path.normalize(path.join(appRoot, rel));
    if (!full.startsWith(appRoot)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(full).toString());
  });

  // media://local/<encoded absolute path>, with byte ranges for seeking and CORS for canvas/audio use.
  protocol.handle('media', async (req) => {
    const cors = { 'Access-Control-Allow-Origin': '*' };
    try {
      const u = new URL(req.url);
      const full = path.resolve(decodeURIComponent(u.pathname.replace(/^\/+/, '')));
      const ok = [...allowedMediaRoots].some(r => full.toLowerCase().startsWith(path.resolve(r).toLowerCase()));
      if (!ok || !fs.existsSync(full)) return new Response('Not found', { status: 404, headers: cors });
      const size = fs.statSync(full).size;
      const type = require('./lib/media').mimeFor(full);
      const range = req.headers.get('range');
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        const start = m && m[1] ? parseInt(m[1], 10) : 0;
        let end = m && m[2] ? parseInt(m[2], 10) : size - 1;
        if (end >= size) end = size - 1;
        if (start > end) return new Response(null, { status: 416, headers: { ...cors, 'Content-Range': `bytes */${size}` } });
        return new Response(Readable.toWeb(fs.createReadStream(full, { start, end })), { status: 206, headers: { ...cors, 'Content-Type': type, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes' } });
      }
      return new Response(Readable.toWeb(fs.createReadStream(full)), { status: 200, headers: { ...cors, 'Content-Type': type, 'Content-Length': String(size), 'Accept-Ranges': 'bytes' } });
    } catch (e) {
      return new Response(String(e), { status: 500, headers: cors });
    }
  });
}
function allowMedia(dir) { allowedMediaRoots.add(dir); }
function mediaUrl(p) { return 'media://local/' + encodeURIComponent(path.resolve(p)); }

const shared = { MODE, BRAND, UI, isWin, registerProtocols, allowMedia, mediaUrl };
let api = null;
if (MODE === 'app') { if (gotLock) api = require('./lib/app-main').start(shared); }
else api = require('./lib/installer').start(shared);
