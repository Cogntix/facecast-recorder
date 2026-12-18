// Floating controller. Excluded from capture by the main process (setContentProtection).
const $ = (s) => document.querySelector(s);
const PAUSE = '<svg viewBox="0 0 24 24"><path d="M9 5v14M15 5v14"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z" fill="currentColor"/></svg>';
['pause', 'mute', 'face', 'cam', 'corner', 'shape', 'size', 'stop'].forEach(id => {
  $('#' + id).onclick = () => fc.ctrlAction(id);
});
const fmt = (s) => { s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const CORNER_XY = { 'top-left': [8, 8], 'top-right': [16, 8], 'bottom-left': [8, 16], 'bottom-right': [16, 16] };
const SHAPE_SVG = { circle: '<circle cx="12" cy="12" r="7"/>', rounded: '<rect x="5" y="5" width="14" height="14" rx="4"/>', square: '<rect x="5" y="5" width="14" height="14" rx="0.5"/>' };
const NAMES = { 'top-left': 'top left', 'top-right': 'top right', 'bottom-left': 'bottom left', 'bottom-right': 'bottom right', circle: 'circle', rounded: 'rounded', square: 'square', S: 'small', M: 'medium', L: 'large' };
let prev = null, sayTimer = null;
function say(text) {
  $('#say').textContent = text; $('#bar').classList.add('saying');
  clearTimeout(sayTimer); sayTimer = setTimeout(() => $('#bar').classList.remove('saying'), 1600);
}
fc.onState(st => {
  // show what each click changed, so it's clear the button worked
  if (prev) {
    if (st.paused !== prev.paused) say(st.paused ? 'Paused' : 'Recording');
    else if (st.micMuted !== prev.micMuted) say(st.micMuted ? 'Mic muted' : 'Mic on');
    else if (st.camOn !== prev.camOn) say(st.camOn ? 'Camera on' : 'Camera off');
    else if (st.facePreview !== prev.facePreview) say(st.facePreview ? 'Face preview shown' : 'Face preview hidden');
    else if (st.corner !== prev.corner) say('Face: ' + NAMES[st.corner]);
    else if (st.shape !== prev.shape) say('Shape: ' + NAMES[st.shape]);
    else if (st.size !== prev.size) say('Size: ' + NAMES[st.size]);
  }
  prev = st;
  const xy = CORNER_XY[st.corner] || [16, 16];
  $('#cornerDot').setAttribute('cx', xy[0]); $('#cornerDot').setAttribute('cy', xy[1]);
  $('#shapeIco').innerHTML = SHAPE_SVG[st.shape] || SHAPE_SVG.circle;
  $('#sizeT').textContent = st.size || 'M';
  ['corner', 'shape', 'size', 'face'].forEach(id => { $('#' + id).disabled = !st.camOn; $('#' + id).style.opacity = st.camOn ? '' : '.35'; });
  $('#time').textContent = fmt(st.elapsed);
  $('#bar').classList.toggle('paused', st.paused);
  $('#bar').classList.toggle('slow', !!st.slow);
  $('#pause').innerHTML = st.paused ? PLAY : PAUSE;
  $('#pause').title = st.paused ? 'Resume' : 'Pause';
  $('#mute').classList.toggle('off', st.micMuted);
  $('#mute').title = st.micMuted ? 'Unmute microphone' : 'Mute microphone';
  $('#cam').classList.toggle('off', !st.camOn);
  $('#face').classList.toggle('off', !st.facePreview);
  $('#lvl').style.width = Math.round((st.level || 0) * 100) + '%';
  $('#meter').classList.toggle('bad', st.micState === 'silent');
  $('#meter').title = st.micState === 'silent' ? 'No sound from the microphone' : st.micMuted ? 'Microphone muted' : 'Microphone level';
});
