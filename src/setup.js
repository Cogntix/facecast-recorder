// Branded installer / uninstaller screens.
const $ = (s) => document.querySelector(s);
const mode = new URLSearchParams(location.search).get('mode') || 'setup';
let info = null, dir = null;

const TIPS = [
  'The floating controller never shows up in your video, so your demos stay clean.',
  'Drag a box with Select area to record just part of your screen.',
  'Move your face bubble to any corner, even while recording.',
  'Ask the AI for edits in plain words. You see them live before saving.',
  'Every saved edit becomes a new version. The original never changes.',
  'No account and no cloud: recordings stay on this PC.'
];

function showPage(id) { document.querySelectorAll('.page').forEach(p => p.classList.toggle('hidden', p.id !== id)); }
function setProgress(pct, text) {
  pct = Math.max(0, Math.min(100, pct));
  $('#pctNum').textContent = Math.round(pct);
  $('#ringFill').style.strokeDashoffset = String(326.7 * (1 - pct / 100));
  if (text) $('#stepText').textContent = text;
}
let tipTimer = null;
function startTips() {
  let i = 0;
  const next = () => { const t = $('#tip'); t.style.opacity = 0; setTimeout(() => { t.textContent = TIPS[i++ % TIPS.length]; t.style.opacity = 1; }, 250); };
  next(); tipTimer = setInterval(next, 4000);
}
fc.onSetupProgress(({ pct, text }) => setProgress(pct, text));

$('#minBtn').onclick = () => fc.installerMinimize();
$('#closeBtn').onclick = () => fc.installerClose();
$('#doneClose').onclick = () => fc.installerClose();
$('#errClose').onclick = () => fc.installerClose();
$('#cancelBtn').onclick = () => fc.installerClose();

// chat widget: typing -> reply -> saved, on a loop
const chatW = document.querySelector('.w-chat');
const phases = [['', 1600], ['st-done', 1400], ['st-saved', 2600]];
let ph = 0;
(function cycle() { chatW.className = 'w w-chat ' + phases[ph][0]; setTimeout(cycle, phases[ph][1]); ph = (ph + 1) % phases.length; })();

// fake timer on the showcase widget
let sec = 12;
setInterval(() => { sec = (sec + 1) % 3600; $('#fakeTime').textContent = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`; }, 1000);

// Real numbers: download size (from the setup file), space the installed files take, free space on the drive.
// same units as Windows Explorer (1 MB = 1,048,576 bytes)
function mb(b) { return b >= 1073741824 ? (b / 1073741824).toFixed(1) + ' GB' : Math.round(b / 1048576) + ' MB'; }
function showSizes(free) {
  const parts = [];
  if (info.downloadBytes) parts.push(`Download <b>${mb(info.downloadBytes)}</b>`);
  if (info.installBytes) parts.push(`Needs <b>${mb(info.installBytes)}</b> on disk`);
  if (free != null) parts.push(`${mb(free)} free`);
  const el = $('#sizeText');
  el.innerHTML = parts.join(' · ');
  const short = free != null && info.installBytes && free < info.installBytes * 1.05;
  el.classList.toggle('bad', !!short);
  if (short) el.innerHTML += '<br>Not enough free space on this drive. Choose another folder.';
  $('#installBtn').disabled = !!short;
}

async function doInstall() {
  showPage('pProgress');
  $('#prEyebrow').textContent = 'Installing';
  $('#prTitle').textContent = 'Installing FaceCast…';
  setProgress(0, 'Starting…');
  startTips();
  try {
    await fc.setupInstall({ dir, desktop: $('#optDesktop').checked });
    clearInterval(tipTimer);
    setProgress(100, 'Done');
    $('#dTitle').textContent = 'FaceCast is ready';
    $('#dText').textContent = 'Find it in the Start menu' + ($('#optDesktop').checked ? ' or on your desktop.' : '.');
    showPage('pDone');
  } catch (e) {
    clearInterval(tipTimer);
    $('#errText').textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    $('#retryBtn').onclick = doInstall;
    showPage('pError');
  }
}

async function doUninstall() {
  showPage('pProgress');
  $('#prEyebrow').textContent = 'Uninstalling';
  $('#prTitle').textContent = 'Removing FaceCast…';
  setProgress(0, 'Starting…');
  try {
    await fc.uninstallRun({ removeSettings: $('#optSettings').checked });
    $('#dTitle').textContent = 'FaceCast has been removed';
    $('#dText').innerHTML = '';
    $('#dText').append('Thanks for using it. Your recordings are still in ', Object.assign(document.createElement('b'), { textContent: info.recordings }), '.');
    $('#openBtn').classList.add('hidden');
    $('#doneClose').classList.remove('ghost'); $('#doneClose').classList.add('red');
    showPage('pDone');
  } catch (e) {
    $('#errText').textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    $('#retryBtn').onclick = doUninstall;
    showPage('pError');
  }
}

(async function init() {
  info = await fc.setupInfo();
  $('#footVer').textContent = `FaceCast Recorder ${info.version}`;
  if (mode === 'uninstall') {
    document.body.classList.add('uninstall');
    document.title = 'Uninstall FaceCast Recorder';
    $('#tbTitle').textContent = 'Uninstall';
    $('#recDir').textContent = info.recordings;
    $('#uninstallBtn').onclick = doUninstall;
    showPage('pUninstall');
    return;
  }
  dir = info.defaultDir;
  $('#tbTitle').textContent = 'FaceCast Recorder Setup';
  $('#wEyebrow').textContent = `Version ${info.version}`;
  $('#dirText').textContent = dir;
  showSizes(info.freeBytes);
  $('#dirBtn').onclick = async () => { const d = await fc.setupPickDir(); if (d) { dir = d; $('#dirText').textContent = d; showSizes(await fc.setupSpace(d)); } };
  $('#installBtn').onclick = doInstall;
  $('#openBtn').onclick = () => fc.setupLaunch();
  showPage('pWelcome');
})();
