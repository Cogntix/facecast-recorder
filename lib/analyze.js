// Auto edit, step 1: analysis on this PC (one FFmpeg pass) and optional frames/audio for the cloud AI.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const media = require('./media');

const fmt = (s) => { s = Math.max(0, s); const m = Math.floor(s / 60); return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };

function runCapture(args, totalSeconds, onPct) {
  return new Promise((resolve, reject) => {
    const p = spawn(media.ffmpegPath(), ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args], { windowsHide: true });
    let err = '', buf = '';
    p.stdout.on('data', d => {
      buf += d.toString(); const lines = buf.split(/\r?\n/); buf = lines.pop();
      for (const l of lines) { const m = /^out_time_(?:us|ms)=(\d+)/.exec(l); if (m && onPct && totalSeconds) onPct(Math.min(99, parseInt(m[1], 10) / 1e6 / totalSeconds * 100)); }
    });
    p.stderr.on('data', d => { err += d.toString(); if (err.length > 4e6) err = err.slice(-2e6); });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(err) : reject(new Error('Analysis failed: ' + err.split('\n').slice(-6).join(' '))));
  });
}

function parseSilences(log) {
  const out = []; let start = null;
  const re = new RegExp(`\\[silencedetect @ [^\\]]+\\] silence_(start|end): (-?[\\d.]+)`, 'g');
  let m;
  while ((m = re.exec(log))) {
    if (m[1] === 'start') start = Math.max(0, parseFloat(m[2]));
    else if (start != null) { out.push({ start, end: parseFloat(m[2]) }); start = null; }
  }
  return { list: out, open: start };
}

// One decode pass: two silence detectors (-35 dB "quiet" and -55 dB "truly silent"), loudness, frozen screen.
async function analyzeLocal(file, onPct) {
  const info = await media.probe(file);
  const D = info.duration;
  const parts = [];
  const maps = [];
  if (info.hasAudio) {
    parts.push('[0:a]aresample=16000,asplit=2[a1][a2]', '[a1]silencedetect=noise=-35dB:d=0.6,anullsink', '[a2]loudnorm=print_format=json[al]');
    maps.push('-map', '[al]');
  }
  if (info.hasVideo) { parts.push('[0:v]fps=4,scale=320:-2,freezedetect=n=0.003:d=4[vv]'); maps.push('-map', '[vv]'); }
  const log = await runCapture(['-i', file, '-filter_complex', parts.join(';'), ...maps, '-f', 'null', '-'], D, p => onPct && onPct(p * 0.85));
  const close = (r) => { const l = r.list.slice(); if (r.open != null && D - r.open > 0.3) l.push({ start: r.open, end: D }); return l; };
  const quiet = info.hasAudio ? close(parseSilences(log)) : [];
  // second, audio-only pass (fast): what is truly silent? Little true silence between sentences = background noise.
  let silent = [];
  if (info.hasAudio) {
    const log2 = await runCapture(['-i', file, '-vn', '-af', 'aresample=16000,silencedetect=noise=-55dB:d=0.6', '-f', 'null', '-'], D, p => onPct && onPct(85 + p * 0.15));
    silent = close(parseSilences(log2));
  }

  let loud = null;
  const j = /\{\s*"input_i"[\s\S]*?\}/.exec(log);
  if (j) { try { const o = JSON.parse(j[0]); loud = { i: parseFloat(o.input_i), tp: parseFloat(o.input_tp), lra: parseFloat(o.input_lra) }; } catch { /* none */ } }

  const freezes = []; let fs0 = null;
  for (const m of log.matchAll(/freeze_(start|end): ([\d.]+)/g)) {
    if (m[1] === 'start') fs0 = parseFloat(m[2]); else if (fs0 != null) { freezes.push({ start: fs0, end: parseFloat(m[2]) }); fs0 = null; }
  }
  if (fs0 != null) freezes.push({ start: fs0, end: D });

  const total = (l) => l.reduce((s, r) => s + (r.end - r.start), 0);
  return { duration: D, hasAudio: info.hasAudio, width: info.width, height: info.height, quiet, silent, quietTotal: total(quiet), silentTotal: total(silent), loudness: loud, freezes };
}

// Suggestions FaceCast can make without any AI.
function localSuggestions(a, { brand, hasLogo, plan }) {
  const S = [];
  const D = a.duration;
  let id = 0;
  const add = (o) => S.push({ id: 'l' + (++id), source: 'pc', checked: true, ...o });
  if (a.hasAudio) {
    const first = a.quiet[0], last = a.quiet[a.quiet.length - 1];
    if (first && first.start <= 0.3 && first.end - first.start >= 1) {
      const to = Math.max(0, first.end - 0.25);
      add({ title: `Trim ${to.toFixed(1)} s of dead time at the start`, reason: 'Nothing is said before this point.', at: 0, action: { type: 'trim_start', to } });
    }
    if (last && last !== first && last.end >= D - 0.3 && last.end - last.start >= 1) {
      const from = Math.min(D, last.start + 0.3);
      add({ title: `Trim ${(D - from).toFixed(1)} s of dead time at the end`, reason: 'The recording continues after you stop talking.', at: from, action: { type: 'trim_end', from } });
    }
    const pauses = a.quiet.filter(r => r.start > 0.3 && r.end < D - 0.3 && r.end - r.start >= 1.5)
      .map(r => ({ start: r.start + 0.35, end: r.end - 0.35 }));
    if (pauses.length) {
      const saved = pauses.reduce((s, r) => s + r.end - r.start, 0);
      add({ title: `Shorten ${pauses.length} long pause${pauses.length > 1 ? 's' : ''} (saves ${saved.toFixed(1)} s)`, reason: 'Pauses over 1.5 s are cut down to a natural 0.7 s: ' + pauses.slice(0, 6).map(r => fmt(r.start)).join(', ') + (pauses.length > 6 ? '…' : ''), at: pauses[0].start, action: { type: 'cut', ranges: pauses } });
    }
    // Background noise: plenty of "quiet" time but almost none of it is truly silent.
    if (a.quietTotal >= 2 && a.silentTotal < a.quietTotal * 0.25 && !plan.denoise) {
      add({ title: 'Remove background noise', reason: 'There is a constant hum or hiss between your sentences. Uses the offline noise model (Medium).', at: null, action: { type: 'denoise', level: 'medium' } });
    }
    if (a.loudness && isFinite(a.loudness.i) && (a.loudness.i < -20 || a.loudness.i > -12) && !plan.normalize) {
      add({ title: `Even out the volume (${a.loudness.i.toFixed(0)} LUFS → −16)`, reason: a.loudness.i < -20 ? 'Your voice is quieter than most online videos.' : 'The audio is louder than most online videos and may distort.', at: null, action: { type: 'normalize' } });
    }
  }
  if (hasLogo && !(plan.overlays || []).some(o => o.file === 'brand-logo.png')) {
    add({ title: 'Add your brand watermark' + (brand.cards.intro || brand.cards.outro ? ' and cards' : ''), reason: `Your logo in the ${brand.watermark.position.replace('-', ' ')} corner${brand.cards.intro ? ', plus an intro card' : ''}${brand.cards.outro ? ' and an outro card' : ''}.`, at: null, action: { type: 'brand' }, checked: !!brand.autoApply });
  }
  if (!plan.fade_in && !plan.fade_out) add({ title: 'Add a short fade in and out', reason: 'A softer start and finish.', at: null, action: { type: 'fade' }, checked: false });
  return S;
}

// Frames (JPEG, 512 px wide) spread across the video.
async function extractFrames(file, duration, count, dir) {
  const frames = [];
  for (let i = 0; i < count; i++) {
    const t = Math.min(duration - 0.1, (duration / count) * (i + 0.5));
    const out = path.join(dir, `f${i}.jpg`);
    await new Promise(res => execFile(media.ffmpegPath(), ['-y', '-ss', t.toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=512:-2', '-q:v', '6', out], { windowsHide: true }, () => res()));
    if (fs.existsSync(out)) frames.push({ t, b64: fs.readFileSync(out).toString('base64') });
  }
  return frames;
}

// Small mono MP3 of the voice (16 kHz, 32 kbps ≈ 4 KB per second) for transcription.
async function extractAudio(file, dir) {
  const out = path.join(dir, 'voice.mp3');
  await media.runFfmpeg(['-y', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', out], 0);
  return out;
}

const frameCount = (d) => Math.max(6, Math.min(16, Math.ceil(d / 10)));

module.exports = { analyzeLocal, localSuggestions, extractFrames, extractAudio, frameCount, fmt };
