/* FaceCast Recorder — main window logic */
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const S = {
  settings: null, prefs: {},
  sources: [], selected: null, region: null,
  displayStream: null, camStream: null, micStream: null,
  actx: null, micNode: null, analyser: null, level: 0, lastSoundAt: 0, micStartedAt: 0,
  rec: null, busy: false,
  library: [], current: null, attachments: [], estTimer: null, editing: false
};
const comp = new Compositor($('#preview'));

// ---------------- helpers ----------------
function toast(msg, kind = '', ms = 4500, actions) {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  const body = document.createElement('div'); body.className = 'toast-body';
  const t = document.createElement('div'); t.textContent = msg; body.appendChild(t);
  if (actions && actions.length) {
    const row = document.createElement('div'); row.className = 'toast-actions';
    actions.forEach(a => { const b = document.createElement('button'); b.textContent = a.label; b.onclick = () => { a.fn(); el.remove(); }; row.appendChild(b); });
    body.appendChild(row);
  }
  el.appendChild(body);
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// "Save a copy" anywhere. The dialog opens in the recording's folder; afterwards the copy is shown in its folder.
async function saveCopy(file) {
  let r;
  try { r = await fc.saveAs(file); } catch (e) { toast('Could not save the copy: ' + cleanIpcError(e), 'err', 9000); return; }
  if (!r) return;
  if (r.same) { toast('That is the original file. It is already saved there.', ''); return; }
  fc.reveal(r.dest);
  toast(`Saved a copy:\n${r.dest}`, 'ok', 10000, [{ label: 'Play video', fn: () => fc.openPath(r.dest) }, { label: 'Show in folder', fn: () => fc.reveal(r.dest) }]);
}
const fmtDur = (s) => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const fmtSize = (b) => b > 1e9 ? (b / 1e9).toFixed(2) + ' GB' : b > 1e6 ? (b / 1e6).toFixed(1) + ' MB' : Math.round(b / 1e3) + ' KB';
const fmtMoney = (x) => x <= 0 ? '$0.00' : x < 0.01 ? '$' + x.toFixed(4) : '$' + x.toFixed(2);
const fmtSecs = (s) => s < 60 ? Math.max(1, Math.round(s)) + ' s' : Math.floor(s / 60) + ' min ' + Math.round(s % 60) + ' s';
const fmtNum = (n) => Math.round(n).toLocaleString();
const BITRATE = { 480: 2.5e6, 720: 5e6, 1080: 8e6 };
function bitrateFor(W, H) {
  const q = S.prefs.quality; const base = BITRATE[q] || 8e6;
  const ref = (q * 16 / 9) * q;
  return Math.round(base * Math.max(0.35, Math.min(1.2, (W * H) / ref)));
}
function pickMime() {
  const c = ['video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return c.find(m => MediaRecorder.isTypeSupported(m)) || '';
}
let prefsTimer = null;
function savePrefs() { clearTimeout(prefsTimer); prefsTimer = setTimeout(() => fc.setSettings({ prefs: S.prefs }), 300); }
function setPref(k, v) {
  S.prefs[k] = v; comp.setOptions({ [k]: v }); savePrefs(); syncPrefUI();
  // while recording, the live face preview window moves and resizes with the face
  if (S.rec && (k === 'corner' || k === 'size') && S.faceWin && !S.faceWin.closed) fc.faceLayout({ corner: S.prefs.corner, size: S.prefs.size });
}

// ---------------- navigation ----------------
function show(view) {
  $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.view === view || (view === 'studio' && b.dataset.view === 'library')));
  if (view === 'library') loadLibrary();
  if (view === 'settings') { renderSettings(); Brand.render(); }
  if (view !== 'studio' && window.Studio) Studio.leave();
}
$$('.nav-item').forEach(b => b.onclick = () => show(b.dataset.view));

// ---------------- prefs UI ----------------
function bindSeg(sel, key, parse = (v) => v) {
  $$(sel + ' button').forEach(b => b.onclick = () => setPref(key, parse(b.dataset.v)));
}
bindSeg('#shapeSeg', 'shape');
bindSeg('#sizeSeg', 'size');
bindSeg('#qualitySeg', 'quality', Number);
$$('#cornerPick button').forEach(b => b.onclick = () => setPref('corner', b.dataset.v));
// Turning "Your face" off really turns the camera off (its light goes out), not just hides it.
$('#camOn').onchange = async (e) => { setPref('camOn', e.target.checked); await startCamera(); camStatus(); };
function camStatus() {
  const pill = $('#camPill'); if (!pill) return;
  const on = !!(S.camStream && S.prefs.camOn);
  pill.textContent = on ? 'Camera on' : 'Camera off';
  pill.classList.toggle('ok', on);
}
$('#blurOn').onchange = (e) => setPref('blur', e.target.checked);
$('#mirror').onchange = (e) => setPref('mirror', e.target.checked);
$('#blurStrength').oninput = (e) => setPref('blurStrength', Number(e.target.value));
$('#sysAudio').onchange = async (e) => { setPref('systemAudio', e.target.checked); if (S.selected) await acquireDisplay(); };

function syncPrefUI() {
  const p = S.prefs;
  const mark = (sel, v) => $$(sel + ' button').forEach(b => b.classList.toggle('on', String(b.dataset.v) === String(v)));
  mark('#shapeSeg', p.shape); mark('#sizeSeg', p.size); mark('#qualitySeg', p.quality); mark('#cornerPick', p.corner);
  $('#camOn').checked = !!p.camOn; $('#blurOn').checked = !!p.blur; $('#mirror').checked = p.mirror !== false;
  $('#blurStrength').value = p.blurStrength || 12; $('#blurStrength').disabled = !p.blur;
  $('#sysAudio').checked = !!p.systemAudio;
}

setInterval(() => {
  const [W, H] = comp.outputSize();
  $('#outSizeBadge').textContent = `${W} × ${H}` + (S.region ? ' · area' : '');
  $('#previewWrap').parentElement.style.setProperty('--ar', (W / H).toFixed(4)); // the frame takes the video's own shape
  const mbMin = bitrateFor(W, H) * 60 / 8 / 1e6;
  let hint = `Output ${W} × ${H} at 30 fps · about ${Math.round(mbMin)} MB per minute`;
  const [sw, sh] = comp.sourceSize();
  const srcH = S.region ? sh * S.region.h : sh;
  if (S.selected && srcH < S.prefs.quality * 0.9) hint += `\nYour source is ${Math.round(srcH)}p tall, so it will be upscaled.`;
  $('#qualityHint').textContent = hint;
}, 500);

// ---------------- sources ----------------
// The list of screens and windows keeps itself up to date: thumbnails refresh every few seconds,
// new windows appear and closed ones disappear, without rebuilding the list (no flicker).
async function loadSources(quiet) {
  let list;
  try { list = await fc.listSources(); }
  catch (e) { if (!quiet) toast('Could not list screens: ' + e.message, 'err'); return; }
  S.sources = list;
  if (S.selected) { const m = list.find(x => x.id === S.selected.id); if (m) S.selected = m; }
  const box = $('#sources');
  if (!list.length) { box.innerHTML = '<div class="muted">No screens found.</div>'; return; }
  box.querySelectorAll('.muted').forEach(el => el.remove());
  const screens = list.filter(x => x.isScreen), wins = list.filter(x => !x.isScreen);
  const have = new Map([...box.querySelectorAll('.source')].map(el => [el.dataset.id, el]));
  [...screens, ...wins].forEach((src, i) => {
    let b = have.get(src.id);
    if (!b) {
      b = document.createElement('button');
      b.className = 'source'; b.dataset.id = src.id;
      b.innerHTML = '<div class="thumb"><img alt=""><div class="noimg"></div></div><div class="tag"></div><div class="name"></div>';
      b.onclick = () => selectSource(S.sources.find(x => x.id === b.dataset.id) || src);
    } else have.delete(src.id);
    const img = b.querySelector('img');
    if (src.thumb) { if (img.getAttribute('src') !== src.thumb) img.src = src.thumb; img.style.display = ''; b.querySelector('.noimg').style.display = 'none'; }
    else { img.style.display = 'none'; b.querySelector('.noimg').style.display = ''; }
    b.querySelector('.tag').textContent = src.isScreen ? 'Screen' : 'Window';
    b.querySelector('.name').textContent = src.isScreen ? (screens.length > 1 ? `Screen ${screens.indexOf(src) + 1}` : 'Entire screen') : src.name;
    b.title = src.name;
    b.classList.toggle('selected', !!(S.selected && S.selected.id === src.id));
    if (box.children[i] !== b) box.insertBefore(b, box.children[i] || null);
  });
  have.forEach(el => el.remove()); // windows that were closed
}
setInterval(() => {
  const onRecord = $('#view-record').classList.contains('active');
  if (onRecord && !S.rec && !S.busy && !S.acquiring && !document.hidden) loadSources(true);
}, 3000);
$('#btnRefresh').onclick = loadSources;

async function selectSource(src, keepRegion = false) {
  S.selected = src;
  if (!keepRegion) clearRegion();
  $$('.source').forEach(el => el.classList.toggle('selected', el.dataset.id === src.id));
  await acquireDisplay();
}

// Serialised: a capture that is still starting is awaited, never raced.
async function acquireDisplay() {
  while (S.acquiring) { try { await S.acquiring; } catch { /* ignore */ } }
  S.acquiring = acquireDisplayNow();
  try { await S.acquiring; } finally { S.acquiring = null; }
}
async function acquireDisplayNow() {
  if (!S.selected) return;
  $('#btnRecord').disabled = true;
  if (S.displayStream) S.displayStream.getTracks().forEach(t => t.stop());
  S.displayStream = null;
  try {
    await fc.prepareCapture({ id: S.selected.id, systemAudio: !!S.prefs.systemAudio });
    const ask = () => navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30, max: 30 } }, audio: !!S.prefs.systemAudio });
    let stream;
    try { stream = await ask(); }
    catch (first) { await sleep(500); stream = await ask(); } // one quiet retry before telling the user
    S.displayStream = stream;
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (S.rec) { toast('The recorded window was closed. Recording stopped.', 'err'); stopRecording(); }
      else if (S.displayStream === stream) { toast('That window was closed. Pick another screen or window.', ''); S.selected = null; S.displayStream = null; comp.setScreenStream(null); loadSources(true); }
    });
    await comp.setScreenStream(stream);
  } catch (e) {
    console.error(e);
    toast('Could not capture that screen or window: ' + (e.message || e.name), 'err');
  } finally {
    $('#btnRecord').disabled = false;
  }
}

function clearRegion() { S.region = null; comp.setCrop(null); $('#areaInfo').classList.add('hidden'); }
$('#btnClearArea').onclick = clearRegion;
$('#btnArea').onclick = async () => {
  let src = S.selected;
  if (!src || !src.isScreen) {
    src = S.sources.find(s => s.isScreen);
    if (!src) return toast('No screen to select an area on.', 'err');
    await selectSource(src);
  }
  const r = await fc.pickRegion(src.displayId);
  if (!r) return;
  S.region = r; comp.setCrop(r);
  $('#areaInfo').classList.remove('hidden');
};

// ---------------- devices ----------------
async function unlockDeviceLabels() {
  for (const c of [{ audio: true, video: true }, { audio: true }, { video: true }]) {
    try { const s = await navigator.mediaDevices.getUserMedia(c); s.getTracks().forEach(t => t.stop()); return; } catch { /* try next */ }
  }
}
async function listDevices() {
  const devs = await navigator.mediaDevices.enumerateDevices();
  const cams = devs.filter(d => d.kind === 'videoinput'), mics = devs.filter(d => d.kind === 'audioinput' && d.deviceId !== 'communications');
  const fill = (sel, list, noneLabel, current) => {
    sel.innerHTML = '';
    list.forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || `${noneLabel.split(' ')[1]} ${i + 1}`; sel.appendChild(o); });
    const o = document.createElement('option'); o.value = 'none'; o.textContent = noneLabel; sel.appendChild(o);
    sel.value = list.some(d => d.deviceId === current) ? current : (list[0] ? list[0].deviceId : 'none');
  };
  fill($('#camSelect'), cams, 'No camera', S.prefs.camId);
  fill($('#micSelect'), mics, 'No microphone', S.prefs.micId);
}
$('#camSelect').onchange = () => { S.prefs.camId = $('#camSelect').value; savePrefs(); startCamera(); };
$('#micSelect').onchange = () => { S.prefs.micId = $('#micSelect').value; savePrefs(); startMic(); };
navigator.mediaDevices.addEventListener('devicechange', async () => {
  if (S.rec) return;
  const cam = $('#camSelect').value, mic = $('#micSelect').value;
  await listDevices();
  if ($('#camSelect').value !== cam) startCamera();
  if ($('#micSelect').value !== mic) startMic();
});

async function startCamera() {
  if (S.camStream) S.camStream.getTracks().forEach(t => t.stop());
  S.camStream = null;
  const id = $('#camSelect').value;
  if (!id || id === 'none' || !S.prefs.camOn) { await comp.setCameraStream(null); camStatus(); return; }
  try {
    S.camStream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: id }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
    await comp.setCameraStream(S.camStream);
  } catch (e) {
    toast('Camera could not start. Is another app using it?\n' + (e.message || e.name), 'err');
    await comp.setCameraStream(null);
  }
  camStatus();
}

function ensureAudioCtx() {
  if (!S.actx) S.actx = new AudioContext({ sampleRate: 48000 });
  if (S.actx.state === 'suspended') S.actx.resume();
  return S.actx;
}
async function startMic() {
  if (S.micStream) S.micStream.getTracks().forEach(t => t.stop());
  if (S.micNode) { try { S.micNode.disconnect(); } catch { /* */ } }
  S.micStream = null; S.micNode = null; S.analyser = null; S.level = 0;
  const id = $('#micSelect').value;
  if (!id || id === 'none') { updateMicStatus(); return; }
  try {
    S.micStream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: id }, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const ctx = ensureAudioCtx();
    S.micNode = ctx.createMediaStreamSource(S.micStream);
    S.analyser = ctx.createAnalyser(); S.analyser.fftSize = 1024;
    S.micNode.connect(S.analyser);
    S.micStartedAt = performance.now(); S.lastSoundAt = 0;
  } catch (e) {
    toast('Microphone could not start: ' + (e.message || e.name), 'err');
  }
}

const meterBuf = new Float32Array(1024);
setInterval(() => {
  if (S.analyser) {
    S.analyser.getFloatTimeDomainData(meterBuf);
    let sum = 0; for (let i = 0; i < meterBuf.length; i++) sum += meterBuf[i] * meterBuf[i];
    const rms = Math.sqrt(sum / meterBuf.length);
    const lvl = Math.min(1, Math.max(0, (20 * Math.log10(rms + 1e-8) + 60) / 60)); // -60..0 dB → 0..1
    S.level = S.level * 0.6 + lvl * 0.4;
    if (rms > 0.01) S.lastSoundAt = performance.now();
  } else S.level = 0;
  $('#micMeter').style.width = Math.round(S.level * 100) + '%';
  updateMicStatus();
}, 60);

function micState() {
  if (!S.analyser) return 'none';
  if (S.rec && S.rec.micMuted) return 'muted';
  const now = performance.now();
  if (S.lastSoundAt && now - S.lastSoundAt < 3000) return 'ok';
  if (now - S.micStartedAt < 3000) return 'waiting';
  return 'silent';
}
function updateMicStatus() {
  const st = micState(), el = $('#micStatus');
  el.className = 'hint ' + (st === 'ok' ? 'ok' : st === 'silent' ? 'bad' : '');
  const pill = $('#micPill');
  pill.className = 'status-pill ' + ({ ok: 'ok', silent: 'warn', muted: 'warn' }[st] || '');
  pill.textContent = { none: 'Off', ok: 'Hearing you', waiting: 'Listening', silent: 'No sound', muted: 'Muted' }[st];
  el.textContent = { none: 'No microphone selected', ok: 'Mic is picking up sound', waiting: 'Speak to test your mic', silent: 'No sound from this mic. Check it is not muted.', muted: 'Muted' }[st];
}

// ---------------- recording ----------------
$('#btnRecord').onclick = () => (S.rec ? stopRecording() : startRecording());

async function countdown() {
  const ov = $('#countdown'); ov.classList.remove('hidden');
  for (const n of [3, 2, 1]) { $('#countNum').textContent = n; await sleep(1000); }
  ov.classList.add('hidden');
}

async function startRecording() {
  if (S.rec || S.busy) return;
  if (!S.selected) return toast('Pick a screen, window or area first.', 'err');
  while (S.acquiring) { try { await S.acquiring; } catch { /* ignore */ } }
  if (!S.displayStream || S.displayStream.getVideoTracks()[0].readyState === 'ended') await acquireDisplay();
  if (!S.displayStream) return;
  if (typeof MediaRecorder === 'undefined') return toast('Recording is not supported on this system.', 'err');
  S.busy = true;
  try {
    await countdown();
    comp.lockSize(true);
    const [W, H] = comp.outputSize();
    const ctx = ensureAudioCtx();
    const dest = ctx.createMediaStreamDestination();
    let hasAudio = false, micGain = null, sysNode = null;
    if (S.micNode) { micGain = ctx.createGain(); S.micNode.connect(micGain); micGain.connect(dest); hasAudio = true; }
    const sysTrack = S.displayStream.getAudioTracks()[0];
    if (sysTrack) { sysNode = ctx.createMediaStreamSource(new MediaStream([sysTrack])); sysNode.connect(dest); hasAudio = true; }
    const tracks = [comp.outputTrack()];
    if (hasAudio) tracks.push(dest.stream.getAudioTracks()[0]);
    const mimeType = pickMime();
    const rec = new MediaRecorder(new MediaStream(tracks), { mimeType, videoBitsPerSecond: bitrateFor(W, H), audioBitsPerSecond: 160000 });
    const r = { rec, micGain, sysNode, dest, chain: Promise.resolve(), startedAt: 0, pausedTotal: 0, pausedAt: null, micMuted: false, timer: null };
    rec.ondataavailable = (e) => { if (e.data && e.data.size) r.chain = r.chain.then(async () => fc.recChunk(await e.data.arrayBuffer())); };
    r.stopped = new Promise(res => { rec.onstop = res; });
    rec.onerror = (e) => { toast('Recording error: ' + (e.error && e.error.message), 'err'); stopRecording(); };

    await fc.minimize();
    await sleep(450);
    const outlineRegion = S.region && S.selected.isScreen ? { ...S.region, displayId: S.region.displayId } : null;
    await fc.recBegin({ ext: 'webm', region: outlineRegion });
    rec.start(1000);
    r.startedAt = performance.now();
    if (S.prefs.facePreview !== false) openFacePreview();
    S.rec = r;
    document.body.classList.add('is-recording');
    r.timer = setInterval(sendState, 200);
    $('#btnRecord').innerHTML = '<span class="rec-dot"></span>Stop recording';
  } catch (e) {
    console.error(e);
    comp.lockSize(false); comp.releaseOutput();
    toast('Could not start recording: ' + e.message, 'err');
  } finally { S.busy = false; }
}

function elapsed() {
  const r = S.rec; if (!r) return 0;
  const now = performance.now();
  return (now - r.startedAt - r.pausedTotal - (r.pausedAt ? now - r.pausedAt : 0)) / 1000;
}

function sendState() {
  if (!S.rec) return;
  fc.sendState({
    elapsed: elapsed(), paused: S.rec.rec.state === 'paused', micMuted: S.rec.micMuted,
    camOn: !!S.prefs.camOn, corner: S.prefs.corner, shape: S.prefs.shape, size: S.prefs.size,
    level: S.rec.micMuted ? 0 : S.level, micState: micState(), slow: comp.fps > 0 && comp.fps < 22,
    facePreview: !!(S.faceWin && !S.faceWin.closed)
  });
}

// ---- live face preview while recording (only you see it) ----
function openFacePreview() {
  if (!S.camStream || !S.prefs.camOn) return;
  if (S.faceWin && !S.faceWin.closed) return;
  S.faceWin = window.open('face.html?corner=' + encodeURIComponent(S.prefs.corner || 'bottom-right') + '&size=' + encodeURIComponent(S.prefs.size || 'M'), 'facePreview');
  let ctx = null;
  comp.onFrame = () => {
    const w = S.faceWin;
    if (!w || w.closed) return;
    if (!ctx) { const cv = w.document && w.document.getElementById('c'); if (!cv) return; ctx = cv.getContext('2d', { alpha: false }); }
    comp.drawPreviewTo(ctx, 400);
  };
}
function closeFacePreview() {
  comp.onFrame = null;
  if (S.faceWin && !S.faceWin.closed) S.faceWin.close();
  S.faceWin = null;
}

function togglePause() {
  const r = S.rec; if (!r) return;
  if (r.rec.state === 'recording') { r.rec.pause(); r.pausedAt = performance.now(); }
  else if (r.rec.state === 'paused') { r.rec.resume(); r.pausedTotal += performance.now() - r.pausedAt; r.pausedAt = null; }
  sendState();
}

async function stopRecording() {
  const r = S.rec; if (!r || S.busy) return;
  r.duration = elapsed();
  S.busy = true; S.rec = null;
  clearInterval(r.timer);
  closeFacePreview();
  try {
    if (r.rec.state !== 'inactive') r.rec.stop();
    await r.stopped;
    await r.chain;
  } catch (e) { console.error(e); }
  comp.releaseOutput(); comp.lockSize(false);
  try { if (r.micGain) { S.micNode.disconnect(r.micGain); r.micGain.disconnect(); } if (r.sysNode) r.sysNode.disconnect(); } catch { /* */ }
  $('#btnRecord').innerHTML = '<span class="rec-dot"></span>Start recording';
  document.body.classList.remove('is-recording');
  const conv = $('#converting');
  conv.classList.remove('hidden'); $('#convFill').style.width = '0%'; $('#convText').textContent = 'Starting…';
  let file = null;
  try { file = await fc.recEnd(r.duration); } catch (e) { toast('Saving failed: ' + cleanIpcError(e), 'err', 9000); }
  conv.classList.add('hidden');
  S.busy = false;
  if (file) showSaved(file);
}
fc.onConvertProgress(({ pct, eta }) => {
  $('#convFill').style.width = Math.round(pct) + '%';
  $('#convText').textContent = `${Math.round(pct)}%` + (eta != null ? ` · about ${fmtSecs(eta)} left` : '');
});

// ---- "Recording saved" sheet right after stopping ----
async function showSaved(file) {
  await loadLibrary();
  const it = S.library.find(i => i.file === file) || { file, name: file.split(/[\\/]/).pop(), duration: 0, size: 0 };
  $('#savedName').textContent = it.name;
  $('#savedPath').textContent = file;
  $('#savedMeta').textContent = `${fmtDur(it.duration)} · ${fmtSize(it.size)}${it.height ? ' · ' + it.height + 'p' : ''}`;
  const v = $('#savedVideo'); v.src = it.url || ''; v.currentTime = 0; v.play().catch(() => {});
  $('#savedModal').classList.remove('hidden');
  const close = () => { v.pause(); v.removeAttribute('src'); v.load(); $('#savedModal').classList.add('hidden'); };
  $('#savedEdit').onclick = () => { close(); Studio.open(file); };
  $('#savedCopy').onclick = () => saveCopy(file);
  $('#savedReveal').onclick = () => fc.reveal(file);
  $('#savedPlay').onclick = () => fc.openPath(file);
  $('#savedDone').onclick = () => { close(); show('library'); };
}

const CORNERS = ['top-left', 'top-right', 'bottom-right', 'bottom-left'];
const SHAPES = ['circle', 'rounded', 'square'];
const SIZES = ['S', 'M', 'L'];
const cycle = (arr, v) => arr[(arr.indexOf(v) + 1) % arr.length];
fc.onCtrlAction(a => {
  if (a === 'toggle-record') return S.rec ? stopRecording() : (S.busy ? null : startRecording());
  if (!S.rec) return;
  if (a === 'pause') togglePause();
  else if (a === 'stop') stopRecording();
  else if (a === 'mute') { S.rec.micMuted = !S.rec.micMuted; if (S.rec.micGain) S.rec.micGain.gain.value = S.rec.micMuted ? 0 : 1; }
  else if (a === 'cam') {
    setPref('camOn', !S.prefs.camOn); $('#camOn').checked = !!S.prefs.camOn;
    if (!S.prefs.camOn) { closeFacePreview(); startCamera(); }
    else startCamera().then(() => { if (S.prefs.facePreview !== false && S.rec) openFacePreview(); });
  }
  else if (a === 'face') {
    const open = S.faceWin && !S.faceWin.closed;
    S.prefs.facePreview = !open; savePrefs();
    if (open) closeFacePreview(); else openFacePreview();
  }
  else if (a === 'corner') setPref('corner', cycle(CORNERS, S.prefs.corner));
  else if (a === 'shape') setPref('shape', cycle(SHAPES, S.prefs.shape));
  else if (a === 'size') setPref('size', cycle(SIZES, S.prefs.size));
  sendState();
});

// ---------------- library ----------------
async function loadLibrary() {
  try { S.library = await fc.listRecordings(); } catch (e) { toast('Could not read recordings: ' + e.message, 'err'); return; }
  const grid = $('#libGrid'); grid.innerHTML = '';
  $('#libCount').textContent = S.library.length ? `${S.library.length} recording${S.library.length > 1 ? 's' : ''} · open one to watch it or edit it with AI` : 'Your recordings will appear here.';
  if (!S.library.length) { grid.innerHTML = '<div class="empty"><div class="empty-art"></div><b>No recordings yet</b><span>Go to Record and press Start recording.</span></div>'; return; }
  for (const it of S.library) {
    const c = document.createElement('div'); c.className = 'card-rec';
    c.innerHTML = `<div class="thumb">${it.thumb ? `<img src="${it.thumb}">` : ''}<span class="dur">${fmtDur(it.duration)}</span>${it.versions ? `<span class="badge">${it.versions} version${it.versions > 1 ? 's' : ''}</span>` : ''}<button class="dl-btn" title="Save a copy anywhere"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg></button><span class="open-hint">Open studio</span></div><div class="body"><div class="title"></div><div class="hint"></div></div>`;
    c.querySelector('.title').textContent = it.name;
    c.querySelector('.hint').textContent = `${new Date(it.mtime).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })} · ${fmtSize(it.size)}${it.height ? ' · ' + it.height + 'p' : ''}`;
    c.onclick = () => Studio.open(it.file);
    c.querySelector('.dl-btn').onclick = (e) => { e.stopPropagation(); saveCopy(it.file); };
    grid.appendChild(c);
  }
}
$('#btnLibRefresh').onclick = loadLibrary;
$('#btnOpenFolder').onclick = () => fc.openFolder();

function ask(title, value) {
  return new Promise(res => {
    $('#modalTitle').textContent = title; const inp = $('#modalInput'); inp.value = value || '';
    $('#modal').classList.remove('hidden'); inp.focus(); inp.select();
    const done = (v) => { $('#modal').classList.add('hidden'); $('#modalOk').onclick = $('#modalCancel').onclick = inp.onkeydown = null; res(v); };
    $('#modalOk').onclick = () => done(inp.value.trim());
    $('#modalCancel').onclick = () => done(null);
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(inp.value.trim()); if (e.key === 'Escape') done(null); };
  });
}
const cleanIpcError = (e) => String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ---------------- settings ----------------
async function renderSettings() {
  const st = S.settings = await fc.getSettings();
  $('#saveDir').value = st.saveDir;
  $('#hideApp').checked = !!st.hideAppInRecording;
  const sel = $('#aiProvider'); sel.innerHTML = '';
  for (const [k, v] of Object.entries(st.catalog)) { const o = document.createElement('option'); o.value = k; o.textContent = v.label; sel.appendChild(o); }
  sel.value = st.provider;
  const p = st.providers[st.provider] || {};
  $('#aiModel').value = p.model || '';
  $('#customBaseUrl').value = st.customBaseUrl || '';
  $('#customUrlRow').classList.toggle('hidden', st.provider !== 'custom');
  $('#keyState').textContent = st.hasKey[st.provider] ? 'saved on this PC (encrypted)' : '';
  renderAiStatus(st);
  $('#linkGetKey').classList.toggle('hidden', !st.catalog[st.provider].keyUrl);
  const t = $('#renderTable');
  t.innerHTML = '<tr><th>Output</th><th>Render time per minute of video</th><th>Learned from</th></tr>';
  const labels = { 480: '480p', 720: '720p', 1080: '1080p', 1440: '1440p', 2160: '4K' };
  for (const [h, f] of Object.entries(st.renderFactors).filter(([h]) => +h <= 1080)) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${labels[h]}</td><td>${fmtSecs(f.factor * 60)}</td><td>${f.learned ? f.learned + ' edit' + (f.learned > 1 ? 's' : '') : 'default'}</td>`;
    t.appendChild(tr);
  }
}
const curProvider = () => $('#aiProvider').value;
$('#hideApp').onchange = async () => { await fc.setSettings({ hideAppInRecording: $('#hideApp').checked }); toast($('#hideApp').checked ? 'FaceCast will be hidden from recordings.' : 'FaceCast will show in recordings, so you can demo it.', 'ok'); loadSources(true); };
$('#aiProvider').onchange = async () => { await fc.setSettings({ provider: curProvider() }); renderSettings(); Studio.refreshSettings(); };
$('#aiModel').onchange = async () => { await fc.setSettings({ providers: { [curProvider()]: { model: $('#aiModel').value.trim() } } }); Studio.refreshSettings(); };
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(t).toLocaleDateString(); };
const money = (n) => n >= 1 ? '$' + n.toFixed(2) : n > 0 && n < 0.01 ? '<$0.01' : '$' + n.toFixed(2);
function renderAiStatus(st) {
  const pv = st.provider, name = st.catalog[pv].label.replace(/ \(.*\)/, '');
  const has = st.hasKey[pv], ks = (st.keyStatus || {})[pv];
  let state = 'none', title = 'Not connected', text = `Add your ${name} API key to start editing with AI.`;
  if (has && ks && ks.ok) { state = 'ok'; title = `Connected to ${name}`; text = `Key works · last used ${ago(ks.at)} · model ${st.providers[pv].model || 'default'}`; }
  else if (has && ks && !ks.ok) { state = 'bad'; title = 'Key not working'; text = ks.message || 'The provider refused the key.'; }
  else if (has) { state = 'unk'; title = 'Key saved, not checked yet'; text = 'Press Check to make sure it works.'; }
  $('#aiStatus').className = 'ai-status ' + state;
  $('#aiStatusTitle').textContent = title; $('#aiStatusText').textContent = text;
  $('#btnTestKey').disabled = !has; $('#btnTestKey').textContent = state === 'ok' ? 'Check again' : 'Check';
  const u = (st.usage || {})[pv] || { cost: 0, requests: 0 };
  const all = Object.values(st.usage || {}).reduce((a, x) => a + (x.cost || 0), 0);
  $('#spendNum').textContent = money(u.cost); $('#spendReq').textContent = u.requests.toLocaleString(); $('#spendAll').textContent = money(all);
  $('#spendText').textContent = u.since ? `spent since ${new Date(u.since).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : `spent with ${name}`;
  $('#btnClearKey').classList.toggle('hidden', !has);
  $('#aiKey').placeholder = has ? 'Paste a new key to change it' : 'Paste your key';
}
async function checkKey() {
  $('#aiStatus').className = 'ai-status unk'; $('#aiStatusTitle').textContent = 'Checking…'; $('#aiStatusText').textContent = 'Sending a tiny test request (costs a fraction of a cent).';
  try { await fc.testKey(); toast('Connected. Your key works.', 'ok'); }
  catch (e) { toast('The key did not work: ' + cleanIpcError(e), 'err', 9000); }
  await renderSettings();
}
$('#btnResetSpend').onclick = async () => { await fc.resetSpend(); renderSettings(); };
$('#customBaseUrl').onchange = () => fc.setSettings({ customBaseUrl: $('#customBaseUrl').value.trim() });
$('#btnSaveKey').onclick = async () => {
  const k = $('#aiKey').value.trim(); if (!k) return;
  await fc.setSettings({ provider: curProvider(), apiKey: k }); $('#aiKey').value = '';
  Studio.refreshSettings(); await checkKey();
};
$('#btnClearKey').onclick = async () => { await fc.setSettings({ provider: curProvider(), apiKey: '' }); toast('API key removed.'); renderSettings(); Studio.refreshSettings(); };
$('#linkGetKey').onclick = () => { const st = S.settings; if (st) fc.openExternal(st.catalog[curProvider()].keyUrl); };
$('#btnPickFolder').onclick = async () => { const d = await fc.pickFolder(); if (d) { $('#saveDir').value = d; toast('New recordings will be saved to ' + d, 'ok'); } };
$('#btnTestKey').onclick = checkKey;


// ---------------- brand kit ----------------
const Brand = (() => {
  let b = null, saveTimer = null, logoImg = null;
  const draw = (cv, bg, kind) => {
    const c = cv.getContext('2d'), W = cv.width, H = cv.height;
    c.fillStyle = bg; c.fillRect(0, 0, W, H);
    // soft accent glow in the corner
    const g = c.createRadialGradient(W * 0.85, H * 0.1, 0, W * 0.85, H * 0.1, W * 0.6);
    g.addColorStop(0, kind === 'intro' ? '#FFFFFF33' : b.colors.primary + '55'); g.addColorStop(1, bg + '00');
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    let y = H / 2;
    if (logoImg && logoImg.naturalWidth) {
      const s = Math.min((W * 0.36) / logoImg.naturalWidth, (H * 0.32) / logoImg.naturalHeight);
      const w = logoImg.naturalWidth * s, h = logoImg.naturalHeight * s;
      const top = b.name ? H * 0.5 - h - 40 : (H - h) / 2;
      c.drawImage(logoImg, (W - w) / 2, top, w, h);
      y = top + h + 70;
    }
    c.textAlign = 'center'; c.textBaseline = 'top'; c.fillStyle = b.colors.text;
    if (b.name) { c.font = '700 96px "Segoe UI", system-ui, sans-serif'; c.fillText(b.name, W / 2, y); y += 130; }
    if (kind === 'outro') { c.font = '400 52px "Segoe UI", system-ui, sans-serif'; c.globalAlpha = 0.85; c.fillText('Thanks for watching', W / 2, y); c.globalAlpha = 1; }
    c.fillStyle = kind === 'intro' ? b.colors.accent : b.colors.primary;
    c.fillRect(W / 2 - 90, H - 120, 180, 10);
  };
  function paint() {
    if (!b) return;
    draw($('#brIntroCv'), b.colors.primary, 'intro');
    draw($('#brOutroCv'), b.colors.accent, 'outro');
    const wm = $('#brWmLogo'); wm.src = b.logoUrl || ''; wm.style.width = b.watermark.width_pct + '%'; wm.style.opacity = b.watermark.opacity;
    const pos = b.watermark.position; wm.style.top = pos.startsWith('top') ? '6%' : ''; wm.style.bottom = pos.startsWith('bottom') ? '6%' : '';
    wm.style.left = pos.endsWith('left') ? '4%' : ''; wm.style.right = pos.endsWith('right') ? '4%' : '';
    $('#brWmPrev').classList.toggle('hidden', !b.logoUrl);
  }
  async function saveCards() {
    if (!b.logoUrl) { await fc.brandSaveCards({ intro: null, outro: null }); return; }
    await fc.brandSaveCards({ intro: b.cards.intro ? $('#brIntroCv').toDataURL('image/png') : null, outro: b.cards.outro ? $('#brOutroCv').toDataURL('image/png') : null });
  }
  function persist() {
    paint();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const { logoUrl, introUrl, outroUrl, ...rest } = b;
      await fc.setSettings({ brand: rest });
      await saveCards();
    }, 400);
  }
  async function loadLogo() {
    logoImg = null;
    if (!b.logoUrl) return;
    logoImg = new Image(); logoImg.crossOrigin = 'anonymous'; logoImg.src = b.logoUrl;
    try { await logoImg.decode(); } catch { logoImg = null; }
  }
  function fill() {
    $('#brLogo').src = b.logoUrl || ''; $('#brLogo').classList.toggle('hidden', !b.logoUrl); $('#brNoLogo').classList.toggle('hidden', !!b.logoUrl);
    $('#brRemove').classList.toggle('hidden', !b.logoUrl);
    $('#brName').value = b.name || '';
    $('#brPrimary').value = b.colors.primary; $('#brAccent').value = b.colors.accent; $('#brText').value = b.colors.text;
    $('#brPos').value = b.watermark.position;
    $('#brSize').value = b.watermark.width_pct; $('#brSizeV').textContent = b.watermark.width_pct;
    $('#brOpacity').value = Math.round(b.watermark.opacity * 100); $('#brOpacityV').textContent = Math.round(b.watermark.opacity * 100);
    $('#brIntro').checked = !!b.cards.intro; $('#brOutro').checked = !!b.cards.outro; $('#brAuto').checked = !!b.autoApply;
  }
  async function render() { b = await fc.brandGet(); await loadLogo(); fill(); paint(); }
  $('#brPick').onclick = async () => { const r = await fc.brandPickLogo(); if (r) { b = { ...b, ...r }; await loadLogo(); fill(); persist(); toast('Logo saved', 'ok'); } };
  $('#brRemove').onclick = async () => { b = { ...b, ...(await fc.brandRemoveLogo()) }; await loadLogo(); fill(); persist(); };
  $('#brName').oninput = (e) => { b.name = e.target.value.slice(0, 40); persist(); };
  $('#brPrimary').oninput = (e) => { b.colors.primary = e.target.value; persist(); };
  $('#brAccent').oninput = (e) => { b.colors.accent = e.target.value; persist(); };
  $('#brText').oninput = (e) => { b.colors.text = e.target.value; persist(); };
  $('#brPos').onchange = (e) => { b.watermark.position = e.target.value; persist(); };
  $('#brSize').oninput = (e) => { b.watermark.width_pct = +e.target.value; $('#brSizeV').textContent = e.target.value; persist(); };
  $('#brOpacity').oninput = (e) => { b.watermark.opacity = +e.target.value / 100; $('#brOpacityV').textContent = e.target.value; persist(); };
  $('#brIntro').onchange = (e) => { b.cards.intro = e.target.checked; persist(); };
  $('#brOutro').onchange = (e) => { b.cards.outro = e.target.checked; persist(); };
  $('#brAuto').onchange = (e) => { b.autoApply = e.target.checked; persist(); };
  return { render };
})();

// ---------------- start ----------------
$('#btnOpenLog').onclick = () => fc.openLog();
(async function init() {
  fc.appInfo().then(i => { $$('.appVersion').forEach(e => e.textContent = i.version); });
  S.settings = await fc.getSettings();
  S.prefs = { mirror: true, facePreview: true, ...S.settings.prefs };
  if (!(S.prefs.quality in BITRATE)) { S.prefs.quality = 1080; savePrefs(); } // 4K was removed
  comp.setOptions(S.prefs);
  comp.onBlurFailed = () => { $('#blurHint').textContent = 'Blur is not available on this PC'; toast('Background blur could not start on this PC. Recording still works without it.', 'err'); };
  syncPrefUI();
  comp.start();
  await unlockDeviceLabels();
  await listDevices();
  await Promise.all([startCamera(), startMic()]);
  await loadSources();
})();
