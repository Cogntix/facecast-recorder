// Branded installer ("--setup") and uninstaller ("--uninstall") that run inside FaceCast itself,
// so they look like the app instead of a classic Windows wizard.
// The setup .exe is a small self-extractor that unpacks FaceCast to %TEMP% and starts it with --setup.
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile, spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const EXE = 'FaceCast Recorder.exe';
const APP_ID = 'com.facecast.recorder';
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + APP_ID;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { windowsHide: true }, (e, out, err) => (e ? rej(new Error(err || e.message)) : res(out))));

module.exports.start = function start({ MODE, BRAND, UI, isWin, registerProtocols }) {
  let win = null;
  let installedTo = null;
  const sourceDir = process.env.FACECAST_SETUP_SRC || path.dirname(process.execPath);
  const defaultDir = process.env.FACECAST_SETUP_TARGET || path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), 'Programs', 'FaceCast Recorder');
  const send = (ch, p) => { if (win && !win.isDestroyed()) win.webContents.send(ch, p); };

  function createWindow() {
    // Transparent, frameless window: the rounded card and its shadow are drawn by the page itself,
    // so the corners look the same on Windows 10 and 11 (no white or square corners showing through).
    const M = 18; // room for the shadow
    const w = (MODE === 'setup' ? 920 : 780) + M * 2, h = (MODE === 'setup' ? 580 : 500) + M * 2;
    win = new BrowserWindow({
      width: w, height: h, resizable: false, maximizable: false, frame: false, show: false,
      transparent: true, hasShadow: false, backgroundColor: '#00000000',
      title: MODE === 'setup' ? `${BRAND.name} Setup` : `Uninstall ${BRAND.name}`,
      icon: path.join(ROOT, 'assets', 'icon.png'),
      webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true }
    });
    Menu.setApplicationMenu(null);
    win.loadURL(`${UI}setup.html?mode=${MODE}`);
    win.once('ready-to-show', () => { win.show(); win.focus(); });
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    win.on('closed', () => { win = null; });
  }

  // ---------- helpers ----------
  function listFiles(dir) {
    const out = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p); else if (e.isFile()) out.push({ p, size: fs.statSync(p).size });
      }
    };
    walk(dir);
    return out;
  }
  async function removeDir(dir, tries = 8) {
    for (let i = 0; i < tries; i++) {
      try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch (e) { if (i === tries - 1) throw e; await sleep(600); }
    }
  }
  // Real sizes: what was downloaded (passed by the setup launcher) and what the files take once installed.
  let installBytes = null;
  function measureInstall() {
    if (installBytes != null) return installBytes;
    const prev = process.noAsar; process.noAsar = true;
    try { installBytes = listFiles(sourceDir).reduce((s, f) => s + f.size, 0); } catch { installBytes = 0; } finally { process.noAsar = prev; }
    return installBytes;
  }
  const dlArg = process.argv.find(a => a.startsWith('--download-size='));
  const downloadBytes = dlArg ? parseInt(dlArg.split('=')[1], 10) || null : null;
  function freeSpace(dir) {
    let d = path.resolve(dir);
    while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d);
    try { const s = fs.statfsSync(d); return s.bavail * s.bsize; } catch { return null; }
  }
  function existingInstall() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(defaultDir, 'install.json'), 'utf8'));
      return { dir: defaultDir, version: j.version };
    } catch { return fs.existsSync(path.join(defaultDir, EXE)) ? { dir: defaultDir, version: null } : null; }
  }
  // Delete a folder after this process exits (it may be the folder we are running from).
  function deleteAfterExit(dirs) {
    const safe = dirs.filter(Boolean).filter(d => /FaceCast/i.test(d) && path.resolve(d).split(path.sep).length > 3);
    if (!safe.length) return;
    if (isWin) {
      const cmd = `ping 127.0.0.1 -n 4 > nul & ` + safe.map(d => `rmdir /s /q "${d}"`).join(' & ');
      spawn('cmd.exe', ['/d', '/c', cmd], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else {
      spawn('sh', ['-c', `sleep 3; ${safe.map(d => `rm -rf "${d}"`).join('; ')}`], { detached: true, stdio: 'ignore' }).unref();
    }
  }

  // ---------- install ----------
  async function install({ dir, desktop }) {
    const target = path.resolve(dir);
    const progress = (pct, text) => send('setup:progress', { pct, text });
    if (target.toLowerCase().startsWith(path.resolve(sourceDir).toLowerCase())) throw new Error('Choose a different folder.');
    progress(2, 'Closing FaceCast if it is open…');
    await sleep(900); // the running app received our single-instance signal and is closing

    const need = measureInstall(), free = freeSpace(target);
    if (free != null && need && free < need * 1.05) throw new Error(`Not enough free space: FaceCast needs ${Math.round(need / 1048576)} MB and the drive has ${Math.round(free / 1048576)} MB.`);
    progress(5, 'Preparing the folder…');
    if (fs.existsSync(target)) {
      const entries = fs.readdirSync(target);
      if (entries.length && !entries.includes(EXE)) throw new Error(`"${target}" already contains other files. Choose an empty folder.`);
      await removeDir(target);
    }
    fs.mkdirSync(target, { recursive: true });

    // copy files with byte-level progress (asar files are copied as plain files)
    process.noAsar = true;
    try {
      const files = listFiles(sourceDir);
      const total = files.reduce((s, f) => s + f.size, 0) || 1;
      let done = 0, last = 0;
      for (const f of files) {
        const dest = path.join(target, path.relative(sourceDir, f.p));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        await new Promise((res, rej) => {
          const rs = fs.createReadStream(f.p, { highWaterMark: 1 << 20 });
          const ws = fs.createWriteStream(dest);
          rs.on('data', (c) => {
            done += c.length;
            const now = Date.now();
            if (now - last > 80) { last = now; progress(8 + (done / total) * 82, `Copying files… ${Math.round(done / total * 100)}%`); }
          });
          rs.on('error', rej); ws.on('error', rej); ws.on('finish', res);
          rs.pipe(ws);
        });
      }
      fs.writeFileSync(path.join(target, 'install.json'), JSON.stringify({ version: app.getVersion(), installedAt: new Date().toISOString(), by: BRAND.by }, null, 2));
      const exe = path.join(target, EXE);

      progress(92, 'Adding shortcuts…');
      if (isWin) {
        const opts = { target: exe, cwd: target, description: 'Record demos with your face. Edit them by chatting.', icon: exe, iconIndex: 0, appUserModelId: APP_ID };
        const startMenu = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${BRAND.name}.lnk`);
        shell.writeShortcutLink(startMenu, 'create', opts);
        const desk = path.join(app.getPath('desktop'), `${BRAND.name}.lnk`);
        if (desktop) shell.writeShortcutLink(desk, 'create', opts);
        else if (fs.existsSync(desk)) fs.unlinkSync(desk);
      }

      progress(96, 'Registering with Windows…');
      if (isWin) {
        const kb = Math.round(total / 1024);
        const values = [
          ['DisplayName', 'REG_SZ', BRAND.name], ['DisplayVersion', 'REG_SZ', app.getVersion()],
          ['Publisher', 'REG_SZ', BRAND.by], ['DisplayIcon', 'REG_SZ', `"${exe}",0`],
          ['InstallLocation', 'REG_SZ', target], ['UninstallString', 'REG_SZ', `"${exe}" --uninstall`],
          ['QuietUninstallString', 'REG_SZ', `"${exe}" --uninstall`],
          ['URLInfoAbout', 'REG_SZ', BRAND.url], ['HelpLink', 'REG_SZ', BRAND.url],
          ['EstimatedSize', 'REG_DWORD', String(kb)], ['NoModify', 'REG_DWORD', '1'], ['NoRepair', 'REG_DWORD', '1']
        ];
        for (const [name, type, data] of values) await run('reg', ['add', UNINSTALL_KEY, '/v', name, '/t', type, '/d', data, '/f']);
      }
    } finally { process.noAsar = false; }
    installedTo = target;
    progress(100, 'Done');
    return { dir: target };
  }

  // ---------- uninstall ----------
  async function uninstall({ removeSettings }) {
    const dir = process.env.FACECAST_UNINSTALL_DIR || path.dirname(process.execPath);
    const progress = (pct, text) => send('setup:progress', { pct, text });
    if (!fs.existsSync(path.join(dir, EXE)) && !process.env.FACECAST_UNINSTALL_DIR) throw new Error('FaceCast does not seem to be installed in ' + dir);
    progress(10, 'Closing FaceCast…');
    await sleep(900);
    progress(35, 'Removing shortcuts…');
    for (const lnk of [
      path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${BRAND.name}.lnk`),
      path.join(app.getPath('desktop'), `${BRAND.name}.lnk`)
    ]) { try { fs.unlinkSync(lnk); } catch { /* not there */ } }
    progress(60, 'Removing from Windows settings…');
    if (isWin) { try { await run('reg', ['delete', UNINSTALL_KEY, '/f']); } catch { /* already gone */ } }
    progress(85, 'Removing program files…');
    const userData = path.join(app.getPath('appData'), BRAND.name);
    pendingDelete = [dir, removeSettings ? userData : null];
    progress(100, 'Done');
    return { dir, keptRecordings: path.join(app.getPath('videos'), 'FaceCast') };
  }
  let pendingDelete = null;

  // ---------- IPC ----------
  ipcMain.handle('setup:info', () => {
    const existing = MODE === 'setup' ? existingInstall() : null;
    const dir = existing ? existing.dir : defaultDir;
    return {
      mode: MODE, version: app.getVersion(), brand: BRAND, defaultDir: dir, existing: !!existing,
      recordings: path.join(app.getPath('videos'), 'FaceCast'),
      downloadBytes, installBytes: MODE === 'setup' ? measureInstall() : null, freeBytes: freeSpace(dir)
    };
  });
  ipcMain.handle('setup:space', (_e, dir) => freeSpace(dir));
  ipcMain.handle('setup:pickDir', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose where to install FaceCast', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    return /FaceCast Recorder$/i.test(p) ? p : path.join(p, 'FaceCast Recorder');
  });
  ipcMain.handle('setup:install', async (_e, opts) => {
    try { return await install(opts); } catch (e) { throw new Error(String(e.message || e)); }
  });
  let launched = false;
  ipcMain.handle('setup:launch', () => {
    launched = true;
    if (installedTo && isWin) {
      spawn(path.join(installedTo, EXE), [`--cleanup-setup=${sourceDir}`], { detached: true, stdio: 'ignore', cwd: installedTo }).unref();
    }
    app.quit();
  });
  ipcMain.handle('uninstall:run', async (_e, opts) => uninstall(opts));
  ipcMain.handle('installer:minimize', () => win && win.minimize());
  let cleaned = false;
  function cleanupOnExit() {
    if (cleaned) return; cleaned = true;
    if (MODE === 'setup' && !launched && /FaceCast Recorder Setup/i.test(path.basename(sourceDir))) deleteAfterExit([sourceDir]);
    if (MODE === 'uninstall' && pendingDelete) deleteAfterExit(pendingDelete);
  }
  ipcMain.handle('installer:close', () => { cleanupOnExit(); app.quit(); });
  app.on('will-quit', cleanupOnExit);

  app.whenReady().then(() => { registerProtocols(); createWindow(); });
  app.on('window-all-closed', () => app.quit());
  return { focus: () => win && win.focus() };
};
