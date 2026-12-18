// FFmpeg / FFprobe helpers: probing, MP4 conversion, thumbnails, progress.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');

const unpacked = p => p && p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);

function ffmpegPath() {
  if (process.env.FACECAST_FFMPEG) return process.env.FACECAST_FFMPEG;
  if (process.platform === 'win32') return unpacked(require('ffmpeg-static'));
  return 'ffmpeg'; // development on Linux/macOS: system ffmpeg
}
function ffprobePath() {
  if (process.env.FACECAST_FFPROBE) return process.env.FACECAST_FFPROBE;
  if (process.platform === 'win32') return unpacked(require('ffprobe-static').path);
  return 'ffprobe';
}

const VIDEO_EXT = ['.mp4', '.webm', '.mkv', '.mov'];
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];
const AUDIO_EXT = ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac'];
const ATTACH_VIDEO_EXT = ['.mp4', '.mov', '.webm', '.mkv', '.avi'];

function kindOf(p) {
  const e = path.extname(p).toLowerCase();
  if (IMAGE_EXT.includes(e)) return 'image';
  if (AUDIO_EXT.includes(e)) return 'audio';
  if (ATTACH_VIDEO_EXT.includes(e)) return 'video';
  return 'other';
}

function mimeFor(p) {
  const e = path.extname(p).toLowerCase();
  return { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.jpg': 'image/jpeg', '.png': 'image/png' }[e] || 'application/octet-stream';
}

const probeCache = new Map();
function probe(file) {
  return new Promise((resolve, reject) => {
    let st; try { st = fs.statSync(file); } catch (e) { return reject(e); }
    const key = file + '|' + st.mtimeMs + '|' + st.size;
    if (probeCache.has(key)) return resolve(probeCache.get(key));
    execFile(ffprobePath(), ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { maxBuffer: 10 * 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) return reject(new Error('Could not read media file: ' + path.basename(file)));
      try {
        const j = JSON.parse(stdout);
        const v = (j.streams || []).find(s => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
        const a = (j.streams || []).find(s => s.codec_type === 'audio');
        let duration = parseFloat(j.format && j.format.duration);
        if (!isFinite(duration)) duration = parseFloat((v && v.duration) || (a && a.duration)) || 0;
        let fps = 30;
        if (v && v.avg_frame_rate && v.avg_frame_rate.includes('/')) {
          const [n, d] = v.avg_frame_rate.split('/').map(Number);
          if (n && d) fps = n / d;
        }
        const info = {
          duration, hasVideo: !!v, hasAudio: !!a,
          width: v ? v.width : 0, height: v ? v.height : 0,
          vcodec: v ? v.codec_name : null, acodec: a ? a.codec_name : null, fps
        };
        probeCache.set(key, info);
        resolve(info);
      } catch (e) { reject(e); }
    });
  });
}

// Runs ffmpeg, reporting progress (0-100) from -progress output.
function runFfmpeg(args, totalSeconds, onPct) {
  return new Promise((resolve, reject) => {
    const full = ['-hide_banner', '-nostats', '-progress', 'pipe:1', ...args];
    const p = spawn(ffmpegPath(), full, { windowsHide: true });
    let errTail = '';
    let buf = '';
    p.stdout.on('data', d => {
      buf += d.toString();
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      for (const l of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(l);
        if (m && totalSeconds > 0 && onPct) onPct(Math.max(0, Math.min(99.5, (parseInt(m[1], 10) / 1e6) / totalSeconds * 100)));
      }
    });
    p.stderr.on('data', d => { errTail = (errTail + d.toString()).slice(-4000); });
    p.on('error', reject);
    p.on('close', code => {
      if (code === 0) { if (onPct) onPct(100); resolve(); }
      else reject(new Error('FFmpeg failed (code ' + code + '):\n' + errTail.split('\n').slice(-12).join('\n')));
    });
  });
}

// ---------- video encoder: hardware when the PC has one, else x264 ----------
let encoderPromise = null;
function pickEncoder() {
  if (encoderPromise) return encoderPromise;
  encoderPromise = (async () => {
    const candidates = process.platform === 'win32' ? ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_mf'] : [];
    for (const enc of candidates) {
      try {
        await runFfmpeg(['-y', '-f', 'lavfi', '-i', 'color=c=black:s=640x360:r=30', '-t', '0.3', '-pix_fmt', 'yuv420p', ...encoderArgs(enc, 360), '-f', 'null', '-'], 0);
        return enc;
      } catch { /* not available on this PC */ }
    }
    return 'libx264';
  })();
  return encoderPromise;
}
// Constant 30 fps, keyframe every 2 s (smooth playback and quick seeking everywhere).
function encoderArgs(enc, height) {
  const h = height || 1080;
  const rate = h >= 1000 ? 8e6 : h >= 700 ? 5e6 : 2.5e6;
  const common = ['-g', '60', '-pix_fmt', 'yuv420p'];
  if (enc === 'libx264') return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', ...common];
  const extra = { h264_nvenc: ['-preset', 'p4'], h264_qsv: ['-preset', 'faster'], h264_amf: ['-quality', 'speed'], h264_mf: [] }[enc] || [];
  return ['-c:v', enc, ...extra, '-b:v', String(rate), '-maxrate', String(Math.round(rate * 1.5)), '-bufsize', String(rate * 2), ...common];
}
// Runs an encode with the best encoder, falling back to x264 if the hardware one fails mid-way.
async function encodeWithFallback(buildArgs, totalSeconds, onPct, height) {
  const enc = await pickEncoder();
  try { return await runFfmpeg(buildArgs(encoderArgs(enc, height)), totalSeconds, onPct); }
  catch (e) {
    if (enc === 'libx264') throw e;
    if (onPct) onPct(0);
    return runFfmpeg(buildArgs(encoderArgs('libx264', height)), totalSeconds, onPct);
  }
}

// WebM from MediaRecorder -> MP4 at a constant 30 fps. The browser records with a variable frame rate
// and few keyframes, which makes some players stutter (the face bubble looks "broken"), so we always re-encode.
async function toMp4(webm, onPct, durationHint) {
  const out = webm.replace(/\.webm$/i, '.mp4');
  let info = null;
  try { info = await probe(webm); } catch { /* duration often missing in live WebM */ }
  const total = info && info.duration > 0 ? info.duration : (durationHint || 0);
  const height = info && info.height ? info.height : 1080;
  const tmp = out + '.part.mp4';
  await encodeWithFallback((v) => ['-y', '-fflags', '+genpts', '-i', webm, '-vf', 'fps=30', ...v,
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-af', 'aresample=async=1000', '-movflags', '+faststart', tmp], total, onPct, height);
  const ok = fs.existsSync(tmp) && fs.statSync(tmp).size > 1024;
  if (!ok) throw new Error('MP4 conversion produced no output');
  fs.renameSync(tmp, out);
  try { fs.unlinkSync(webm); } catch { /* keep going */ }
  return out;
}

function thumbDir(dir) { return path.join(dir, '.thumbs'); }
function thumbFor(file) { return path.join(thumbDir(path.dirname(file)), path.basename(file) + '.jpg'); }
function dropThumb(file) { try { fs.unlinkSync(thumbFor(file)); } catch { /* none */ } }

function makeThumb(file, at) {
  const t = thumbFor(file);
  fs.mkdirSync(path.dirname(t), { recursive: true });
  return new Promise(resolve => {
    execFile(ffmpegPath(), ['-y', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', t], { windowsHide: true }, () => resolve(fs.existsSync(t) ? t : null));
  });
}

async function listRecordings(dir, toUrl) {
  fs.mkdirSync(dir, { recursive: true });
  const files = fs.readdirSync(dir)
    .filter(f => VIDEO_EXT.includes(path.extname(f).toLowerCase()))
    .map(f => path.join(dir, f))
    .map(p => ({ p, st: fs.statSync(p) }))
    .filter(x => x.st.isFile())
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  const out = [];
  for (const { p, st } of files) {
    let info = { duration: 0, width: 0, height: 0 };
    try { info = await probe(p); } catch { /* still list it */ }
    let thumb = thumbFor(p);
    if (!fs.existsSync(thumb)) thumb = await makeThumb(p, Math.min(1, (info.duration || 2) / 2));
    let thumbData = null;
    if (thumb && fs.existsSync(thumb)) thumbData = 'data:image/jpeg;base64,' + fs.readFileSync(thumb).toString('base64');
    out.push({
      file: p, name: path.basename(p, path.extname(p)), ext: path.extname(p).slice(1).toLowerCase(),
      size: st.size, mtime: st.mtimeMs, duration: info.duration, width: info.width, height: info.height,
      url: toUrl(p), thumb: thumbData, edited: /\(edited( \d+)?\)$/.test(path.basename(p, path.extname(p)))
    });
  }
  return out;
}

async function describeFile(p) {
  const kind = kindOf(p);
  const d = { path: p, name: path.basename(p), kind, size: fs.statSync(p).size };
  if (kind === 'audio' || kind === 'video' || kind === 'image') {
    try {
      const i = await probe(p);
      if (kind !== 'image') d.duration = Math.round(i.duration * 10) / 10;
      if (kind !== 'audio') { d.width = i.width; d.height = i.height; }
      d.hasAudio = i.hasAudio;
    } catch { /* unknown */ }
  }
  return d;
}

function fontFile() {
  const candidates = process.platform === 'win32'
    ? ['C:\\Windows\\Fonts\\segoeuib.ttf', 'C:\\Windows\\Fonts\\arialbd.ttf', 'C:\\Windows\\Fonts\\arial.ttf']
    : ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/System/Library/Fonts/Supplemental/Arial.ttf'];
  return candidates.find(f => fs.existsSync(f)) || candidates[candidates.length - 1];
}

async function thumbData(file, at) {
  let t = thumbFor(file);
  if (!fs.existsSync(t)) {
    let d = 2; try { d = (await probe(file)).duration; } catch { /* */ }
    t = await makeThumb(file, at != null ? at : Math.min(1, d / 2));
  }
  return t && fs.existsSync(t) ? 'data:image/jpeg;base64,' + fs.readFileSync(t).toString('base64') : null;
}

// Loudness envelope (dB per 50 ms) for the audio track; optional filter chain (e.g. noise removal) first.
function waveform(file, filterPrefix, totalSeconds, onPct) {
  return new Promise((resolve, reject) => {
    const af = `${filterPrefix ? filterPrefix + ',' : ''}aresample=8000,aformat=sample_fmts=s16:channel_layouts=mono`;
    const p = spawn(ffmpegPath(), ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', af, '-f', 's16le', '-'], { windowsHide: true });
    const STEP = 400; // 50 ms at 8 kHz
    const out = [];
    let carry = Buffer.alloc(0), sum = 0, n = 0, err = '';
    p.stdout.on('data', (chunk) => {
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const usable = buf.length - (buf.length % 2);
      for (let i = 0; i < usable; i += 2) {
        const v = buf.readInt16LE(i) / 32768;
        sum += v * v; n++;
        if (n === STEP) { out.push(Math.max(-90, Math.round(10 * Math.log10(sum / STEP + 1e-12) * 10) / 10)); sum = 0; n = 0; }
      }
      carry = buf.subarray(usable);
      if (onPct && totalSeconds) onPct(Math.min(99, (out.length * 0.05) / totalSeconds * 100));
    });
    p.stderr.on('data', d => { err = (err + d).slice(-2000); });
    p.on('error', reject);
    p.on('close', (code) => code === 0 ? resolve({ step: 0.05, db: out }) : reject(new Error('Could not read the audio: ' + err.split('\n').slice(-3).join(' '))));
  });
}

module.exports = { waveform, pickEncoder, encoderArgs, encodeWithFallback, thumbData, probe, runFfmpeg, toMp4, listRecordings, describeFile, dropThumb, fontFile, mimeFor, kindOf, ffmpegPath };
