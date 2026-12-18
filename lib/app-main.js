// Normal app mode: recorder, library, studio (AI editing with versions), settings.
const {
  app, BrowserWindow, ipcMain, desktopCapturer, screen, session, dialog, shell, globalShortcut, Menu
} = require('electron');
const path = require('path');
const fs = require('fs');

const settings = require('./settings');
const media = require('./media');
const ai = require('./ai');
const projects = require('./projects');
const log = require('./log');
const { buildEdit, denoiseChain } = require('./editplan');
const analyze = require('./analyze');
const planops = require('./planops');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

module.exports.start = function start({ BRAND, UI, isWin, registerProtocols, allowMedia, mediaUrl }) {
  let mainWin = null, ctrlWin = null, regionWin = null, outlineWin = null;
  let pendingSource = null, recFile = null, rendering = false, lastSources = new Map();

  // ---------- windows ----------
  function createMainWindow() {
    mainWin = new BrowserWindow({
      width: 1320, height: 860, minWidth: 1080, minHeight: 700,
      backgroundColor: '#FFFFFF', title: BRAND.name,
      icon: path.join(ROOT, 'assets', 'icon.png'), autoHideMenuBar: true,
      webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
    });
    Menu.setApplicationMenu(null);
    mainWin.loadURL(UI + 'index.html');
    mainWin.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith(UI + 'face.html')) {
        // live face preview while recording: small, always on top, excluded from capture,
        // on the monitor being recorded, in the corner where the face is placed in the video.
        // An opaque window: a transparent one repaints with a flicker on Windows at 30 fps.
        const q = new URL(url).searchParams;
        const b = faceBounds(q.get('corner') || 'bottom-right', q.get('size') || 'M');
        return { action: 'allow', overrideBrowserWindowOptions: {
          ...b,
          frame: false, transparent: false, backgroundColor: '#111111', hasShadow: true, resizable: false, roundedCorners: true,
          minimizable: false, maximizable: false, alwaysOnTop: true, skipTaskbar: true, title: 'Face preview',
          webPreferences: { contextIsolation: true, backgroundThrottling: false } } };
      }
      if (/^https:\/\//.test(url)) shell.openExternal(url);
      return { action: 'deny' };
    });
    mainWin.webContents.on('did-create-window', (w, { url }) => {
      if (url.startsWith(UI + 'face.html')) { faceWin = w; w.on('closed', () => { faceWin = null; }); w.setContentProtection(true); w.setAlwaysOnTop(true, 'screen-saver'); w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); }
    });
    mainWin.on('closed', () => { mainWin = null; closeController(); closeOutline(); });
  }

  function createController() {
    closeController();
    const wa = recArea();
    // transparent window so only the rounded bar (and its soft shadow) is visible: no square corners
    const w = 510 + 24, h = 60 + 24;
    ctrlWin = new BrowserWindow({
      width: w, height: h, x: Math.round(wa.x + (wa.width - w) / 2), y: wa.y + wa.height - h - 12,
      frame: false, resizable: false, maximizable: false, minimizable: false, alwaysOnTop: true, skipTaskbar: true,
      show: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true, backgroundThrottling: false }
    });
    ctrlWin.setAlwaysOnTop(true, 'screen-saver');
    ctrlWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    ctrlWin.setContentProtection(true); // Windows WDA_EXCLUDEFROMCAPTURE: never in the video
    ctrlWin.loadURL(UI + 'controller.html');
    ctrlWin.once('ready-to-show', () => ctrlWin && ctrlWin.showInactive());
    ctrlWin.on('closed', () => { ctrlWin = null; });
  }
  function closeController() { if (ctrlWin && !ctrlWin.isDestroyed()) ctrlWin.close(); ctrlWin = null; }

  const displayFor = (id) => screen.getAllDisplays().find(d => String(d.id) === String(id)) || screen.getPrimaryDisplay();
  // The monitor being recorded: the controller and the live face preview go there, not to the main monitor.
  let recDisplay = null;
  function targetDisplay(region) {
    try {
      if (region && region.displayId != null) return displayFor(region.displayId);
      const src = pendingSource && lastSources.get(pendingSource.id);
      if (src && src.display_id) { const d = screen.getAllDisplays().find(x => String(x.id) === String(src.display_id)); if (d) return d; }
      // a window: use the monitor the FaceCast window is on (where you pressed Record)
      if (mainWin) return screen.getDisplayMatching(mainWin.getBounds());
    } catch (e) { log.error('target display', e); }
    return screen.getPrimaryDisplay();
  }
  const recArea = () => (recDisplay || screen.getPrimaryDisplay()).workArea;
  let faceWin = null;
  const FACE_PX = { S: 160, M: 200, L: 250 };
  function faceBounds(corner, size) {
    const wa = recArea(), px = FACE_PX[size] || 200, m = 24;
    const x = corner.endsWith('left') ? wa.x + m : wa.x + wa.width - px - m;
    const y = corner.startsWith('top') ? wa.y + m : wa.y + wa.height - px - 110; // above the controller
    return { width: px, height: px, x: Math.round(x), y: Math.round(y) };
  }

  function openRegionPicker(displayId) {
    return new Promise(resolve => {
      if (regionWin && !regionWin.isDestroyed()) regionWin.close();
      const d = displayFor(displayId);
      regionWin = new BrowserWindow({
        x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
        frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, resizable: false, movable: false,
        fullscreenable: false, hasShadow: false, enableLargerThanScreen: true,
        webPreferences: { preload: path.join(ROOT, 'preload.js'), contextIsolation: true }
      });
      regionWin.setAlwaysOnTop(true, 'screen-saver');
      regionWin.setContentProtection(true);
      regionWin.loadURL(UI + 'region.html');
      let done = false;
      const finish = (v) => { if (done) return; done = true; ipcMain.removeListener('region:done', onDone); if (regionWin && !regionWin.isDestroyed()) regionWin.close(); regionWin = null; resolve(v); };
      const onDone = (_e, r) => {
        if (!r || r.w < 20 || r.h < 20) return finish(null);
        finish({ x: r.x / d.bounds.width, y: r.y / d.bounds.height, w: r.w / d.bounds.width, h: r.h / d.bounds.height, displayId: d.id });
      };
      ipcMain.on('region:done', onDone);
      regionWin.on('closed', () => finish(null));
    });
  }

  function showOutline(region) {
    closeOutline();
    if (!region) return;
    const d = displayFor(region.displayId), pad = 3;
    outlineWin = new BrowserWindow({
      x: Math.round(d.bounds.x + region.x * d.bounds.width) - pad, y: Math.round(d.bounds.y + region.y * d.bounds.height) - pad,
      width: Math.round(region.w * d.bounds.width) + pad * 2, height: Math.round(region.h * d.bounds.height) + pad * 2,
      frame: false, transparent: true, alwaysOnTop: true, skipTaskbar: true, focusable: false, resizable: false,
      movable: false, hasShadow: false, enableLargerThanScreen: true, webPreferences: { contextIsolation: true }
    });
    outlineWin.setAlwaysOnTop(true, 'screen-saver');
    outlineWin.setIgnoreMouseEvents(true);
    outlineWin.setContentProtection(true);
    outlineWin.loadURL('data:text/html,' + encodeURIComponent('<html><body style="margin:0;background:transparent;overflow:hidden"><div style="position:fixed;inset:0;border:3px dashed #E8323C;box-sizing:border-box;border-radius:6px"></div></body></html>'));
    outlineWin.on('closed', () => { outlineWin = null; });
  }
  function closeOutline() { if (outlineWin && !outlineWin.isDestroyed()) outlineWin.close(); outlineWin = null; }

  function setupCapture() {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((_wc, perm, cb) => cb(['media', 'display-capture', 'clipboard-sanitized-write'].includes(perm)));
    ses.setPermissionCheckHandler((_wc, perm) => ['media', 'display-capture'].includes(perm));
    ses.setDisplayMediaRequestHandler(async (_req, callback) => {
      try {
        // use the source object from the list the user picked from; only look again if it is missing
        let src = pendingSource && lastSources.get(pendingSource.id);
        for (let i = 0; !src && pendingSource && i < 3; i++) {
          const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 1, height: 1 } });
          src = sources.find(s => s.id === pendingSource.id);
          if (!src) await new Promise(r => setTimeout(r, 300));
        }
        if (!src) { log.error('capture source not found', pendingSource); return callback({}); }
        const resp = { video: src };
        if (pendingSource.systemAudio && isWin) resp.audio = 'loopback';
        callback(resp);
      } catch { callback({}); }
    });
  }

  const toMain = (ch, p) => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(ch, p); };
  const toCtrl = (ch, p) => { if (ctrlWin && !ctrlWin.isDestroyed()) ctrlWin.webContents.send(ch, p); };
  const cleanErr = (e) => String((e && e.message) || e).replace(/^Error: /, '');

  // ---------- brand kit + bundled noise model ----------
  const brandDir = () => path.join(app.getPath('userData'), 'brand');
  const cacheDir = () => path.join(app.getPath('userData'), 'cache');
  const modelPath = () => path.join(ROOT, 'assets', 'models', 'speech.rnnn').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
  const brandCache = new Map();
  async function brandAttachments() {
    const out = [];
    for (const n of planops.BRAND_NAMES) {
      const p = path.join(brandDir(), n);
      if (!fs.existsSync(p)) continue;
      const key = p + fs.statSync(p).mtimeMs;
      if (!brandCache.has(key)) brandCache.set(key, await media.describeFile(p));
      out.push(brandCache.get(key));
    }
    return out;
  }
  async function allAtts(proj) { return [...(proj.attachments || []), ...(await brandAttachments())]; }
  function brandForAI() { const b = settings.get().brand; return { ...b, hasLogo: fs.existsSync(path.join(brandDir(), planops.BRAND_LOGO)) }; }
  function brandView() {
    const b = settings.get().brand, d = brandDir();
    allowMedia(d);
    const u = (n) => { const p = path.join(d, n); return fs.existsSync(p) ? mediaUrl(p) + '?v=' + Math.round(fs.statSync(p).mtimeMs) : null; };
    return { ...b, logoUrl: u(planops.BRAND_LOGO), introUrl: u(planops.BRAND_INTRO), outroUrl: u(planops.BRAND_OUTRO) };
  }

  // ---------- what the AI can see: cached snapshots and transcript per recording ----------
  const mediaKey = (file) => { const st = fs.statSync(file); return crypto.createHash('sha1').update(file + st.mtimeMs + st.size).digest('hex').slice(0, 16); };
  const visionFrameCount = (d) => Math.max(8, Math.min(24, Math.ceil(d / 5)));
  async function frameCache(file) {
    const dir = path.join(cacheDir(), 'frames-' + mediaKey(file));
    const idx = path.join(dir, 'index.json');
    if (fs.existsSync(idx)) {
      const list = JSON.parse(fs.readFileSync(idx, 'utf8'));
      return list.map(f => ({ t: f.t, b64: fs.readFileSync(path.join(dir, f.name)).toString('base64') }));
    }
    fs.mkdirSync(dir, { recursive: true });
    const info = await media.probe(file);
    const n = visionFrameCount(info.duration), out = [];
    for (let i = 0; i < n; i++) {
      toMain('task:progress', { task: 'frames', pct: (i / n) * 100, text: `Taking snapshot ${i + 1} of ${n} for the AI…` });
      const t = Math.min(info.duration - 0.1, (info.duration / n) * (i + 0.5));
      const name = `f${i}.jpg`;
      await media.runFfmpeg(['-y', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '5', path.join(dir, name)], 0).catch(() => {});
      if (fs.existsSync(path.join(dir, name))) out.push({ t, name });
    }
    fs.writeFileSync(idx, JSON.stringify(out));
    return out.map(f => ({ t: f.t, b64: fs.readFileSync(path.join(dir, f.name)).toString('base64') }));
  }
  const transcriptPath = (file) => path.join(cacheDir(), 'transcript-' + mediaKey(file) + '.json');
  function readTranscript(file) { try { return JSON.parse(fs.readFileSync(transcriptPath(file), 'utf8')); } catch { return null; } }
  function writeTranscript(file, t) { if (t && t.length) { fs.mkdirSync(cacheDir(), { recursive: true }); fs.writeFileSync(transcriptPath(file), JSON.stringify(t)); } }

  // ---------- projects (AI editing) ----------
  function withUrls(atts) {
    return (atts || []).filter(a => fs.existsSync(a.path)).map(a => { allowMedia(path.dirname(a.path)); return { ...a, url: mediaUrl(a.path) }; });
  }
  async function versionView(file, v) {
    const p = path.join(path.dirname(file), v.file);
    const exists = fs.existsSync(p);
    return { ...v, path: p, exists, url: exists ? mediaUrl(p) : null, thumb: exists ? await media.thumbData(p) : null };
  }
  async function projectView(file) {
    allowMedia(path.dirname(file));
    const info = await media.probe(file);
    const proj = projects.load(file);
    const atts = withUrls(await allAtts(proj));
    const versions = [];
    for (const v of proj.versions) versions.push(await versionView(file, v));
    return {
      file, name: path.basename(file, path.extname(file)), url: mediaUrl(file), info,
      thumb: await media.thumbData(file),
      messages: proj.messages, attachments: atts.filter(a => !planops.BRAND_NAMES.includes(a.name)), versions,
      brand: brandView(), hasBrandLogo: brandForAI().hasLogo,
      vision: proj.vision !== false, visionFrames: visionFrameCount(info.duration), hasTranscript: !!readTranscript(file),
      plan: projects.hydratePlan(proj.plan, atts)
    };
  }

  // what the render is doing, in words (for the progress strip)
  function renderStage(plan, pct) {
    if (pct >= 99) return 'Finishing the file…';
    const parts = [];
    if (plan.cuts.length || plan.trim.start != null || plan.trim.end != null) parts.push('cuts');
    if (plan.denoise) parts.push('noise removal');
    if (plan.normalize) parts.push('volume levelling');
    if (plan.overlays.length || plan.texts.length) parts.push('logo and titles');
    if (plan.intro || plan.outro) parts.push('intro/outro');
    if (plan.music) parts.push('music');
    return 'Rendering' + (parts.length ? ' ' + parts.join(', ') : ' the video') + '…';
  }

  // ---------- IPC ----------
  function registerIpc() {
    ipcMain.handle('app:info', () => ({ version: app.getVersion(), brand: BRAND, logFile: log.path() }));
    ipcMain.handle('sources:list', async () => {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 400, height: 225 } });
      lastSources = new Map(sources.map(x => [x.id, x]));
      const hideApp = !!settings.get().hideAppInRecording;
      return sources.filter(s => !/^(FaceCast controller|Face preview)$/i.test(s.name) && !(hideApp && /FaceCast Recorder/i.test(s.name))).map(s => ({ id: s.id, name: s.name, displayId: s.display_id, isScreen: s.id.startsWith('screen:'), thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL() }));
    });
    ipcMain.handle('capture:prepare', (_e, src) => { pendingSource = src; return true; });
    ipcMain.handle('region:pick', async (_e, displayId) => {
      if (mainWin) mainWin.minimize();
      await new Promise(r => setTimeout(r, 350));
      const res = await openRegionPicker(displayId);
      if (mainWin) { mainWin.restore(); mainWin.focus(); }
      return res;
    });

    ipcMain.handle('rec:begin', (_e, { ext, region }) => {
      const dir = settings.get().saveDir;
      fs.mkdirSync(dir, { recursive: true });
      const t = new Date(), pad = n => String(n).padStart(2, '0');
      const base = `FaceCast ${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}-${pad(t.getMinutes())}-${pad(t.getSeconds())}`;
      const p = path.join(dir, base + '.' + (ext || 'webm'));
      recFile = { path: p, stream: fs.createWriteStream(p) };
      // The main window appears in the video unless you chose to hide it (Settings). The controller,
      // face preview and area outline are tools and are always hidden from the recording.
      if (mainWin) mainWin.setContentProtection(!!settings.get().hideAppInRecording);
      recDisplay = targetDisplay(region);
      log.info('recording on display', recDisplay.id, recDisplay.bounds);
      createController();
      if (region) showOutline(region);
      log.info('recording started', p);
      return p;
    });
    ipcMain.on('rec:chunk', (_e, buf) => { if (recFile) recFile.stream.write(Buffer.from(buf)); });
    ipcMain.handle('rec:end', async (_e, durationHint) => {
      closeController(); closeOutline();
      if (mainWin) { mainWin.setContentProtection(false); mainWin.restore(); mainWin.focus(); }
      if (!recFile) return null;
      const f = recFile; recFile = null;
      await new Promise(r => f.stream.end(r));
      const t0 = Date.now();
      try {
        const out = await media.toMp4(f.path, p => toMain('rec:convert-progress', { pct: p, eta: p > 3 ? (Date.now() - t0) / 1000 * (100 - p) / p : null }), durationHint);
        log.info('recording saved', out, 'in', (Date.now() - t0) / 1000, 's with', await media.pickEncoder());
        return out;
      }
      catch (e) { log.error('mp4 conversion failed', e); return f.path; }
    });
    ipcMain.handle('win:minimize', () => { if (mainWin) mainWin.minimize(); });
    ipcMain.on('ctrl:action', (_e, a) => toMain('ctrl:action', a));
    ipcMain.on('rec:state', (_e, s) => toCtrl('rec:state', s));
    ipcMain.handle('face:layout', (_e, { corner, size }) => {
      if (faceWin && !faceWin.isDestroyed()) faceWin.setBounds(faceBounds(corner || 'bottom-right', size || 'M'), false);
      return true;
    });

    // library: originals only; versions live under their original
    ipcMain.handle('lib:list', async () => {
      const dir = settings.get().saveDir;
      allowMedia(dir);
      const all = await media.listRecordings(dir, mediaUrl);
      const versionOf = projects.versionFilesIn(dir);
      return all.filter(i => !versionOf.has(path.basename(i.file).toLowerCase())).map(i => {
        const p = projects.load(i.file);
        return { ...i, versions: p.versions.filter(v => fs.existsSync(path.join(dir, v.file))).length };
      });
    });
    ipcMain.handle('lib:rename', (_e, { file, name }) => {
      const clean = String(name).replace(/[\\/:*?"<>|]/g, '').trim();
      if (!clean) throw new Error('Name is empty');
      const dest = path.join(path.dirname(file), clean + path.extname(file));
      if (fs.existsSync(dest)) throw new Error('A recording with that name already exists');
      fs.renameSync(file, dest);
      media.dropThumb(file);
      projects.renameProject(file, dest);
      return dest;
    });
    ipcMain.handle('lib:delete', async (_e, file) => {
      const proj = projects.load(file);
      const vfiles = proj.versions.map(v => path.join(path.dirname(file), v.file)).filter(p => fs.existsSync(p));
      const { response } = await dialog.showMessageBox(mainWin, {
        type: 'warning', buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Delete recording',
        message: `Delete "${path.basename(file)}"${vfiles.length ? ` and its ${vfiles.length} edited version${vfiles.length > 1 ? 's' : ''}` : ''}?`,
        detail: 'Files go to the Recycle Bin.'
      });
      if (response !== 0) return false;
      for (const p of [file, ...vfiles]) { await shell.trashItem(p).catch(() => {}); media.dropThumb(p); }
      projects.removeProject(file);
      return true;
    });
    ipcMain.handle('lib:reveal', (_e, file) => shell.showItemInFolder(file));
    ipcMain.handle('lib:openFolder', () => shell.openPath(settings.get().saveDir));

    // settings
    ipcMain.handle('settings:get', () => settings.publicView());
    ipcMain.handle('settings:set', (_e, patch) => settings.update(patch));
    ipcMain.handle('settings:pickFolder', async () => {
      const r = await dialog.showOpenDialog(mainWin, { properties: ['openDirectory', 'createDirectory'] });
      if (r.canceled || !r.filePaths[0]) return null;
      settings.update({ saveDir: r.filePaths[0] });
      return r.filePaths[0];
    });
    ipcMain.handle('ai:test', async () => {
      const pv = settings.get().provider;
      try {
        const r = await ai.testKey(settings.get());
        settings.addSpend(pv, r.cost, r.usage); settings.setKeyStatus(pv, true);
        return r;
      } catch (e) { log.error('key test', e); settings.setKeyStatus(pv, false, cleanErr(e)); throw new Error(cleanErr(e)); }
    });
    ipcMain.handle('ai:resetSpend', () => { settings.resetSpend(settings.get().provider); return settings.publicView(); });
    ipcMain.handle('shell:openExternal', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
    ipcMain.handle('log:open', () => { if (log.path()) shell.showItemInFolder(log.path()); });

    // studio
    ipcMain.handle('project:open', (_e, file) => projectView(file));
    ipcMain.handle('project:addAttachments', async (_e, file) => {
      const r = await dialog.showOpenDialog(mainWin, {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Images, music, video', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'mp4', 'mov', 'webm', 'mkv', 'avi'] }]
      });
      if (r.canceled) return { added: [], skipped: [] };
      const proj = projects.load(file);
      const added = [], skipped = [];
      for (const p of r.filePaths) {
        const d = await media.describeFile(p);
        if (d.kind === 'other') { skipped.push(`${d.name}: unsupported type`); continue; }
        if (planops.BRAND_NAMES.includes(d.name.toLowerCase())) { skipped.push(`${d.name}: this name is reserved for the brand kit; rename the file`); continue; }
        if (proj.attachments.some(a => a.name.toLowerCase() === d.name.toLowerCase())) { skipped.push(`${d.name}: a file with this name is already attached`); continue; }
        proj.attachments.push(d); added.push(d.name);
      }
      projects.save(file, proj);
      return { added, skipped, attachments: withUrls(proj.attachments) };
    });
    ipcMain.handle('project:removeAttachment', (_e, { file, name }) => {
      const proj = projects.load(file);
      proj.attachments = proj.attachments.filter(a => a.name !== name);
      projects.save(file, proj);
      return withUrls(proj.attachments);
    });
    ipcMain.handle('project:estimate', async (_e, { file, prompt }) => {
      const proj = projects.load(file);
      const info = await media.probe(file);
      const tr = proj.vision !== false ? readTranscript(file) : null;
      return ai.estimate({ info, file, prompt, attachments: await allAtts(proj), settings: settings.get(), currentPlan: proj.plan, history: proj.messages.filter(m => m.role === 'user').map(m => m.text), brand: brandForAI(),
        frameCount: proj.vision !== false ? visionFrameCount(info.duration) : 0, transcriptChars: tr ? tr.reduce((n, x) => n + x.text.length + 14, 0) : 0 });
    });
    ipcMain.handle('project:chat', async (_e, { file, prompt }) => {
      const proj = projects.load(file);
      const info = await media.probe(file);
      const history = proj.messages.filter(m => m.role === 'user').map(m => m.text);
      proj.messages.push({ role: 'user', text: prompt, at: Date.now() });
      projects.save(file, proj);
      const t0 = Date.now();
      try {
        let frames = null, transcript = null;
        if (proj.vision !== false) {
          frames = await frameCache(file);
          transcript = readTranscript(file);
          toMain('task:progress', { task: 'chat', pct: 50, text: `Sending your request with ${frames.length} snapshots${transcript ? ' and the transcript' : ''}…` });
        }
        const r = await ai.requestPlan({ info, file, prompt, attachments: await allAtts(proj), settings: settings.get(), currentPlan: proj.plan, history, brand: brandForAI(), frames, transcript });
        proj.plan = projects.serializePlan(r.plan);
        settings.addSpend(settings.get().provider, r.cost, r.usage); settings.setKeyStatus(settings.get().provider, true);
        proj.messages.push({ role: 'assistant', text: r.reply, plan: proj.plan, steps: r.plan.steps, unsupported: r.plan.unsupported, usage: r.usage, cost: r.cost, seconds: (Date.now() - t0) / 1000, model: r.model, at: Date.now() });
        log.info('ai edit ok', { file: path.basename(file), usage: r.usage });
      } catch (e) {
        log.error('ai edit failed', e);
        if (/401|403|invalid.*key|api key/i.test(String(e && e.message))) settings.setKeyStatus(settings.get().provider, false, cleanErr(e));
        proj.messages.push({ role: 'assistant', error: cleanErr(e), at: Date.now() });
      }
      projects.save(file, proj);
      return { messages: proj.messages, plan: projects.hydratePlan(proj.plan, withUrls(await allAtts(proj))) };
    });
    ipcMain.handle('project:setPlan', async (_e, { file, plan, note }) => {
      const proj = projects.load(file);
      proj.plan = plan;
      if (note) proj.messages.push({ role: 'note', text: note, at: Date.now() });
      projects.save(file, proj);
      return { messages: proj.messages, plan: projects.hydratePlan(proj.plan, withUrls(await allAtts(proj))) };
    });
    ipcMain.handle('project:setVision', (_e, { file, on }) => {
      const proj = projects.load(file); proj.vision = !!on; projects.save(file, proj); return proj.vision;
    });
    ipcMain.handle('project:brandPart', async (_e, { file, part, on }) => {
      const proj = projects.load(file);
      const avail = (await brandAttachments()).map(a => a.name);
      proj.plan = planops.setBrandPart(proj.plan, settings.get().brand, part, on, avail);
      const names = { logo: 'logo watermark', intro: 'intro card', outro: 'outro card', titles: 'brand colours on titles' };
      proj.messages.push({ role: 'note', text: `${on ? 'Added' : 'Removed'} ${names[part]}`, at: Date.now() });
      projects.save(file, proj);
      return { messages: proj.messages, plan: projects.hydratePlan(proj.plan, withUrls(await allAtts(proj))) };
    });
    // "Save a copy": choose any folder; starts in the recording's own folder
    ipcMain.handle('lib:saveAs', async (_e, file) => {
      const r = await dialog.showSaveDialog(mainWin, { title: 'Save a copy of the video', defaultPath: file, buttonLabel: 'Save copy', filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
      if (r.canceled || !r.filePath) return null;
      let dest = r.filePath;
      if (!/\.mp4$/i.test(dest)) dest += '.mp4';
      if (path.resolve(dest).toLowerCase() === path.resolve(file).toLowerCase()) return { dest, same: true };
      await fs.promises.copyFile(file, dest);
      log.info('saved copy', dest);
      return { dest };
    });
    ipcMain.handle('shell:openPath', (_e, p) => shell.openPath(p));
    // quick tools: noise removal level and brand on/off (no AI needed)
    ipcMain.handle('project:setDenoise', async (_e, { file, level }) => {
      const proj = projects.load(file);
      proj.plan = { ...projects.EMPTY_PLAN, ...(proj.plan || {}), denoise: level || null };
      proj.messages.push({ role: 'note', text: level ? `Background noise removal: ${level}` : 'Background noise removal off', at: Date.now() });
      projects.save(file, proj);
      return { messages: proj.messages, plan: projects.hydratePlan(proj.plan, withUrls(await allAtts(proj))) };
    });
    ipcMain.handle('project:setBrand', async (_e, { file, on }) => {
      const proj = projects.load(file);
      const avail = (await brandAttachments()).map(a => a.name);
      if (on && !avail.includes(planops.BRAND_LOGO)) throw new Error('Add your logo in Settings > Brand first.');
      proj.plan = planops.setBrand(proj.plan, settings.get().brand, on, avail);
      proj.messages.push({ role: 'note', text: on ? 'Brand applied: watermark and cards' : 'Brand removed', at: Date.now() });
      projects.save(file, proj);
      return { messages: proj.messages, plan: projects.hydratePlan(proj.plan, withUrls(await allAtts(proj))) };
    });
    // audio track data: loudness before and after noise removal, plus the parts where noise was removed
    ipcMain.handle('project:waveform', async (_e, { file, level }) => {
      fs.mkdirSync(cacheDir(), { recursive: true });
      const st = fs.statSync(file);
      const key = crypto.createHash('sha1').update(file + st.mtimeMs + st.size + (level || 'none') + 'w2').digest('hex').slice(0, 16);
      const cachePath = path.join(cacheDir(), `wave-${key}.json`);
      if (fs.existsSync(cachePath)) return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      const info = await media.probe(file);
      if (!info.hasAudio) return { step: 0.05, orig: [], clean: null, removed: [] };
      const prog = (pct, text) => toMain('task:progress', { task: 'wave', pct, text });
      const orig = await media.waveform(file, '', info.duration, p => prog(level ? p / 2 : p, 'Reading the audio…'));
      let clean = null, removed = [];
      if (level) {
        const chain = denoiseChain(level, modelPath()).replace(/^,/, '');
        clean = await media.waveform(file, chain, info.duration, p => prog(50 + p / 2, 'Measuring what noise removal changes…'));
        // removed noise = clearly quieter after cleaning, in parts that were not silent before
        const n = Math.min(orig.db.length, clean.db.length);
        let cur = null;
        for (let i = 0; i < n; i++) {
          const drop = orig.db[i] - clean.db[i];
          const hit = drop >= 6 && orig.db[i] > -60;
          const t = i * 0.05;
          if (hit) { if (!cur) cur = { start: t, end: t + 0.05, maxDrop: drop }; else { cur.end = t + 0.05; cur.maxDrop = Math.max(cur.maxDrop, drop); } }
          else if (cur && t - cur.end > 0.2) { if (cur.end - cur.start >= 0.3) removed.push(cur); cur = null; }
        }
        if (cur && cur.end - cur.start >= 0.3) removed.push(cur);
        removed = removed.map(r => ({ start: +r.start.toFixed(2), end: +r.end.toFixed(2), drop: Math.round(r.maxDrop) }));
      }
      const res = { step: 0.05, orig: orig.db, clean: clean ? clean.db : null, removed };
      fs.writeFileSync(cachePath, JSON.stringify(res));
      prog(100, 'Done');
      return res;
    });
    // cleaned voice track for the live preview (cached)
    ipcMain.handle('project:voicePreview', async (_e, { file, level }) => {
      fs.mkdirSync(cacheDir(), { recursive: true });
      allowMedia(cacheDir());
      const st = fs.statSync(file);
      const key = crypto.createHash('sha1').update(file + st.mtimeMs + st.size + level).digest('hex').slice(0, 16);
      const out = path.join(cacheDir(), `voice-${key}.m4a`);
      if (!fs.existsSync(out)) {
        const tmp = out + '.part.m4a';
        const info = await media.probe(file);
        await media.runFfmpeg(['-y', '-i', file, '-vn', '-af', 'aresample=48000,aformat=channel_layouts=stereo' + denoiseChain(level, modelPath()), '-c:a', 'aac', '-b:a', '160k', tmp], info.duration,
          p => toMain('task:progress', { task: 'voice', pct: p, text: `Cleaning the voice (${level})…` }));
        fs.renameSync(tmp, out);
      }
      return mediaUrl(out);
    });

    // ---------- Auto edit ----------
    ipcMain.handle('project:autoEditInfo', async (_e, { file, useFrames, useAudio }) => {
      const info = await media.probe(file);
      const s = settings.get();
      const frames = useFrames ? analyze.frameCount(info.duration) : 0;
      const cloud = (useFrames || useAudio) ? ai.autoEstimate({ settings: s, duration: info.duration, frames, useAudio: useAudio && info.hasAudio }) : null;
      return { duration: info.duration, hasAudio: info.hasAudio, frames: analyze.frameCount(info.duration), localSeconds: Math.max(2, info.duration * 0.06), cloud,
        provider: s.provider, providerLabel: settings.PROVIDERS[s.provider].label, hasKey: !!s.apiKey || s.provider === 'custom',
        audioSupported: s.provider === 'gemini' || s.provider === 'openai' };
    });
    ipcMain.handle('project:autoEdit', async (_e, { file, useFrames, useAudio }) => {
      const prog = (pct, text) => toMain('autoedit:progress', { file, pct, text });
      const t0 = Date.now();
      const proj = projects.load(file);
      const info = await media.probe(file);
      prog(2, 'Listening for pauses, noise and loudness…');
      const local = await analyze.analyzeLocal(file, p => prog(2 + p * 0.38, 'Checking pauses, noise and loudness…'));
      const brand = brandForAI();
      const localSug = analyze.localSuggestions(local, { brand, hasLogo: brand.hasLogo, plan: proj.plan || {} });
      let ai_ = null, aiError = null;
      if (useFrames || useAudio) {
        const work = fs.mkdtempSync(path.join(app.getPath('temp'), 'facecast-auto-'));
        try {
          prog(45, 'Taking snapshots of the video…');
          const frames = useFrames ? await analyze.extractFrames(file, info.duration, analyze.frameCount(info.duration), work) : [];
          let audioPath = null;
          if (useAudio && info.hasAudio && ['gemini', 'openai'].includes(settings.get().provider)) {
            prog(55, 'Preparing the audio…');
            audioPath = await analyze.extractAudio(file, work);
            if (fs.statSync(audioPath).size > 15e6) { audioPath = null; aiError = 'The audio is too long to send in one go, so only frames were used.'; }
          }
          prog(62, `Asking ${settings.PROVIDERS[settings.get().provider].label.replace(/ \(.*\)/, '')} to review it…`);
          ai_ = await ai.analyzeWithAI({ settings: settings.get(), info, local, localSuggestions: localSug, frames, audioPath, brand });
          settings.addSpend(settings.get().provider, ai_.cost, ai_.usage); settings.setKeyStatus(settings.get().provider, true);
          writeTranscript(file, ai_.transcript); // lets the chat AI use what was said, too
        } catch (e) {
          log.error('auto edit ai', e);
          aiError = cleanErr(e);
        } finally { try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* */ } }
      }
      prog(100, 'Done');
      let n = 0;
      const items = [...localSug, ...((ai_ && ai_.suggestions) || [])].map(x => ({ ...x, id: 's' + (++n) }));
      const saves = items.filter(i => i.checked).reduce((sum, i) => {
        const a = i.action;
        if (a.type === 'cut') return sum + a.ranges.reduce((t, r) => t + r.end - r.start, 0);
        if (a.type === 'trim_start') return sum + a.to;
        if (a.type === 'trim_end') return sum + (info.duration - a.from);
        return sum;
      }, 0);
      const msg = { role: 'suggestions', items, summary: (ai_ && ai_.summary) || '', aiError, usedAI: !!ai_, usage: ai_ ? ai_.usage : null, cost: ai_ ? ai_.cost : 0, model: ai_ ? ai_.model : null, seconds: (Date.now() - t0) / 1000, saves, applied: null, at: Date.now() };
      const fresh = projects.load(file);
      fresh.messages.push(msg);
      projects.save(file, fresh);
      return { messages: fresh.messages };
    });
    ipcMain.handle('project:applySuggestions', async (_e, { file, index, ids }) => {
      const proj = projects.load(file);
      const msg = proj.messages[index];
      if (!msg || msg.role !== 'suggestions') throw new Error('Those suggestions are no longer available.');
      const chosen = msg.items.filter(i => ids.includes(i.id) && i.action && i.action.type !== 'none');
      const info = await media.probe(file);
      const avail = (await brandAttachments()).map(a => a.name);
      proj.plan = planops.applyActions(proj.plan, chosen.map(c => c.action), { duration: info.duration, brand: settings.get().brand, available: avail });
      proj.plan.steps = chosen.map(c => c.title);
      msg.applied = ids;
      proj.messages.push({ role: 'note', text: `Applied ${chosen.length} Auto edit suggestion${chosen.length === 1 ? '' : 's'}`, at: Date.now() });
      projects.save(file, proj);
      return { messages: proj.messages, plan: projects.hydratePlan(proj.plan, withUrls(await allAtts(proj))) };
    });

    // ---------- brand kit ----------
    ipcMain.handle('brand:get', () => brandView());
    ipcMain.handle('brand:pickLogo', async () => {
      const r = await dialog.showOpenDialog(mainWin, { title: 'Choose your logo', properties: ['openFile'], filters: [{ name: 'Logo image', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
      if (r.canceled || !r.filePaths[0]) return null;
      fs.mkdirSync(brandDir(), { recursive: true });
      const out = path.join(brandDir(), planops.BRAND_LOGO);
      await media.runFfmpeg(['-y', '-i', r.filePaths[0], '-vf', "scale='min(1200,iw)':-2", '-frames:v', '1', out], 0);
      return brandView();
    });
    ipcMain.handle('brand:removeLogo', () => {
      for (const n of planops.BRAND_NAMES) { try { fs.unlinkSync(path.join(brandDir(), n)); } catch { /* none */ } }
      return brandView();
    });
    ipcMain.handle('brand:saveCards', (_e, { intro, outro }) => {
      fs.mkdirSync(brandDir(), { recursive: true });
      const w = (n, d) => { if (d) fs.writeFileSync(path.join(brandDir(), n), Buffer.from(d.replace(/^data:image\/png;base64,/, ''), 'base64')); else { try { fs.unlinkSync(path.join(brandDir(), n)); } catch { /* */ } } };
      w(planops.BRAND_INTRO, intro); w(planops.BRAND_OUTRO, outro);
      return brandView();
    });
    ipcMain.handle('project:clearChat', (_e, file) => {
      const proj = projects.load(file);
      proj.messages = []; proj.plan = null;
      projects.save(file, proj);
      return true;
    });
    ipcMain.handle('project:renderEstimate', async (_e, file) => {
      const info = await media.probe(file);
      const f = settings.renderFactors()[String(settings.nearestHeight(Math.min(info.height || 1080, 2160)))];
      return { seconds: Math.max(2, info.duration * f.factor), learned: f.learned };
    });
    ipcMain.handle('project:saveVersion', async (_e, file) => {
      if (rendering) throw new Error('A version is already being saved.');
      const proj = projects.load(file);
      const atts = await allAtts(proj);
      const plan = projects.hydratePlan(proj.plan, atts);
      if (!plan || projects.isIdentity(plan)) throw new Error('There is nothing to save yet: the edit is the same as the original.');
      const missing = atts.filter(a => !fs.existsSync(a.path)).map(a => a.name);
      if (missing.length) throw new Error('These attached files were moved or deleted: ' + missing.join(', '));
      const info = await media.probe(file);
      const n = projects.nextVersionNumber(proj);
      const output = projects.versionPath(file, n);
      rendering = true;
      try {
        const job = await buildEdit({ file, info, plan, probe: media.probe, fontFile: media.fontFile(), tmpDir: app.getPath('temp'), output, modelPath: modelPath() });
        log.info('render', { output, graph: job.graph });
        const t1 = Date.now();
        const eta = (pct) => pct > 3 ? Math.max(0, (Date.now() - t1) / 1000 * (100 - pct) / pct) : null;
        try {
          await media.encodeWithFallback(job.argsFor, job.totalSeconds, pct => toMain('render:progress', { pct, stage: renderStage(plan, pct), eta: eta(pct) }), job.outHeight);
        } finally { job.cleanup(); }
        const renderSeconds = (Date.now() - t1) / 1000;
        settings.recordRender(job.outHeight, renderSeconds, job.totalSeconds);
        // the request that produced the current plan (not a later failed one)
        const planIdx = proj.messages.map(m => !!m.plan).lastIndexOf(true);
        const lastPrompt = [...proj.messages.slice(0, planIdx < 0 ? proj.messages.length : planIdx)].reverse().find(m => m.role === 'user');
        const v = { n, file: path.basename(output), prompt: lastPrompt ? lastPrompt.text : '', summary: plan.summary, createdAt: Date.now(), duration: job.totalSeconds, plan: proj.plan, renderSeconds };
        const fresh = projects.load(file); // chat may have moved on meanwhile
        fresh.versions.push(v);
        fresh.messages.push({ role: 'note', text: `Saved as version ${n}`, version: n, at: Date.now() });
        projects.save(file, fresh);
        return { version: await versionView(file, v), messages: fresh.messages };
      } catch (e) {
        log.error('render failed', e);
        try { fs.unlinkSync(output); } catch { /* none */ }
        throw new Error('Saving the version failed. ' + cleanErr(e).split('\n')[0] + ' (details in the log file)');
      } finally { rendering = false; }
    });
    ipcMain.handle('project:deleteVersion', async (_e, { file, n }) => {
      const proj = projects.load(file);
      const v = proj.versions.find(x => x.n === n);
      if (!v) return false;
      const p = path.join(path.dirname(file), v.file);
      const { response } = await dialog.showMessageBox(mainWin, { type: 'warning', buttons: ['Delete', 'Cancel'], defaultId: 1, cancelId: 1, message: `Delete version ${n}?`, detail: 'The file goes to the Recycle Bin. The original is not affected.' });
      if (response !== 0) return false;
      if (fs.existsSync(p)) await shell.trashItem(p).catch(() => {});
      media.dropThumb(p);
      proj.versions = proj.versions.filter(x => x.n !== n);
      projects.save(file, proj);
      return true;
    });
  }

  // ---------- startup ----------
  app.whenReady().then(() => {
    if (isWin) app.setAppUserModelId('com.facecast.recorder');
    log.init(path.join(app.getPath('userData'), 'logs'));
    log.info('start', app.getVersion());
    settings.init(app);
    allowMedia(settings.get().saveDir);
    registerProtocols();
    setupCapture();
    registerIpc();
    createMainWindow();
    globalShortcut.register('CommandOrControl+Shift+R', () => toMain('ctrl:action', 'toggle-record'));
    globalShortcut.register('CommandOrControl+Shift+P', () => toMain('ctrl:action', 'pause'));
    // remove the installer's temporary folder after a fresh install
    const cl = process.argv.find(a => a.startsWith('--cleanup-setup='));
    const dir = cl ? cl.split('=').slice(1).join('=') : '';
    if (dir && /FaceCast Recorder Setup/i.test(path.basename(dir))) setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* later */ } }, 4000);
  });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());

  return { focus: () => { if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); } } };
};
