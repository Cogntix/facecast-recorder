// Turns a validated AI edit plan into one FFmpeg command (filter graph in a script file).
const fs = require('fs');
const os = require('os');
const path = require('path');

const FPS = 30;
const even = n => Math.max(2, Math.round(n / 2) * 2);
const f3 = n => (Math.round(n * 1000) / 1000).toString();

// Quote a path for an FFmpeg filter option: forward slashes, escaped colon and quote.
function escPath(p) {
  return String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}
function ffColor(c) {
  return /^#[0-9a-fA-F]{6}$/.test(c) ? '0x' + c.slice(1) : c;
}

// Ranges to keep from the original recording: trim window minus cuts.
function keepSegments(plan, D) {
  const s0 = plan.trim.start != null ? plan.trim.start : 0;
  const e0 = plan.trim.end != null ? plan.trim.end : D;
  let segs = [[s0, Math.max(s0, e0)]];
  const cuts = [...plan.cuts].sort((a, b) => a.start - b.start);
  for (const c of cuts) {
    const next = [];
    for (const [a, b] of segs) {
      if (c.end <= a || c.start >= b) { next.push([a, b]); continue; }
      if (c.start > a) next.push([a, c.start]);
      if (c.end < b) next.push([c.end, b]);
    }
    segs = next;
  }
  segs = segs.filter(([a, b]) => b - a >= 0.05);
  if (!segs.length) throw new Error('The edit would remove the whole video. Check the trim and cut times.');
  return segs;
}

function nextOutputPath(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, path.extname(file)).replace(/ \(edited( \d+)?\)$/, '');
  let p = path.join(dir, `${base} (edited).mp4`);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base} (edited ${i}).mp4`);
  return p;
}

// Audio clean-up chains. RNNoise is a small speech-trained neural network built into FFmpeg (runs offline).
function denoiseChain(level, modelPath) {
  if (!level) return '';
  const m = `arnndn=m='${escPath(modelPath)}'`;
  if (level === 'light') return ',highpass=f=70,afftdn=nr=10:nf=-45';
  if (level === 'strong') return `,highpass=f=80,${m},afftdn=nr=12:nf=-50`;
  return `,highpass=f=70,${m}:mix=0.85`;
}
const NORMALIZE = ',loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000';

// Smooth zoom in/out (ORIGINAL timeline). Each zoom eases in and out; between zooms the frame is full size.
function zoomFilter(zooms, W, H) {
  if (!zooms || !zooms.length) return '';
  const term = (z) => {
    const r = Math.min(0.6, (z.end - z.start) / 3);
    const e = `clip(min((it-${f3(z.start)})/${f3(r)},(${f3(z.end)}-it)/${f3(r)}),0,1)`;
    return `(${f3(z.scale - 1)})*(${e})*(${e})*(3-2*(${e}))`;
  };
  const Z = `1+${zooms.map(term).join('+')}`;
  const cx = `0.5${zooms.map(z => `+between(it,${f3(z.start)},${f3(z.end)})*(${f3(z.x - 0.5)})`).join('')}`;
  const cy = `0.5${zooms.map(z => `+between(it,${f3(z.start)},${f3(z.end)})*(${f3(z.y - 0.5)})`).join('')}`;
  return `,zoompan=z='${Z}':x='clip((${cx})*iw-iw/zoom/2,0,iw-iw/zoom)':y='clip((${cy})*ih-ih/zoom/2,0,ih-ih/zoom)':d=1:s=${W}x${H}:fps=${FPS}`;
}

async function buildEdit({ file, info, plan, probe, fontFile, tmpDir, output: outputPath, modelPath }) {
  if (!info.hasVideo) throw new Error('This file has no video track.');
  const D = info.duration;
  const W = even(info.width), H = even(info.height);
  const work = fs.mkdtempSync(path.join(tmpDir || os.tmpdir(), 'facecast-edit-'));
  const inputs = ['-i', file];
  let nextIdx = 1;
  const addInput = (args) => { inputs.push(...args); return nextIdx++; };
  const g = []; // graph statements
  const BG = '0x000000';

  // ---- main recording: cuts, mute, speed, volume ----
  const segs = keepSegments(plan, D);
  const kept = segs.reduce((s, [a, b]) => s + (b - a), 0);
  const speed = plan.speed || 1;
  const mainDur = kept / speed;
  const single = segs.length === 1;
  const sel = segs.map(([a, b]) => `between(t,${f3(a)},${f3(b)})`).join('+');

  let v = `[0:v]fps=${FPS},scale=${W}:${H}:flags=bicubic,setsar=1,format=yuv420p${zoomFilter(plan.zooms, W, H)},settb=AVTB`;
  v += single ? `,trim=start=${f3(segs[0][0])}:end=${f3(segs[0][1])},setpts=PTS-STARTPTS` : `,select='${sel}',setpts=N/${FPS}/TB`;
  if (speed !== 1) v += `,setpts=PTS/${f3(speed)},fps=${FPS}`;
  g.push(v + '[mv0]');

  if (info.hasAudio) {
    let a = `[0:a]aresample=48000,aformat=channel_layouts=stereo${denoiseChain(plan.denoise, modelPath)}`;
    for (const m of plan.mute) a += `,volume=0:enable='between(t,${f3(m.start)},${f3(m.end)})'`;
    a += single ? `,atrim=start=${f3(segs[0][0])}:end=${f3(segs[0][1])},asetpts=PTS-STARTPTS` : `,aselect='${sel}',asetpts=N/SR/TB`;
    if (speed !== 1) a += `,atempo=${f3(speed)}`;
    if (plan.volume !== 1) a += `,volume=${f3(plan.volume)}`;
    if (plan.normalize) a += NORMALIZE;
    a += `,apad,atrim=duration=${f3(mainDur)}`;
    g.push(a + '[ma0]');
  } else {
    g.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${f3(mainDur)}[ma0]`);
  }

  // ---- image overlays (times in the edited main timeline) ----
  let vcur = 'mv0';
  const margin = Math.round(W * 0.03);
  plan.overlays.forEach((o, i) => {
    const k = addInput(['-i', o.file.path]);
    const w = even(W * o.width_pct / 100);
    g.push(`[${k}:v]scale=${w}:-2,format=rgba,colorchannelmixer=aa=${f3(o.opacity)}[ovl${i}]`);
    const pos = {
      'top-left': [`${margin}`, `${margin}`],
      'top-right': [`main_w-overlay_w-${margin}`, `${margin}`],
      'bottom-left': [`${margin}`, `main_h-overlay_h-${margin}`],
      'bottom-right': [`main_w-overlay_w-${margin}`, `main_h-overlay_h-${margin}`],
      center: ['(main_w-overlay_w)/2', '(main_h-overlay_h)/2']
    }[o.position];
    const end = o.end == null ? mainDur + 1 : o.end;
    g.push(`[${vcur}][ovl${i}]overlay=x=${pos[0]}:y=${pos[1]}:eof_action=repeat:enable='between(t,${f3(o.start)},${f3(end)})'[mvo${i}]`);
    vcur = `mvo${i}`;
  });

  // ---- text titles ----
  plan.texts.forEach((t, i) => {
    const tf = path.join(work, `text${i}.txt`);
    fs.writeFileSync(tf, t.text, 'utf8');
    const fs_ = Math.round(H * t.size_pct / 100);
    const y = { top: `h*0.06`, center: `(h-text_h)/2`, bottom: `h-text_h-h*0.08` }[t.position];
    const end = t.end == null ? mainDur + 1 : t.end;
    const boxColor = t.box_color && /^#[0-9a-fA-F]{6}$/.test(t.box_color) ? `0x${t.box_color.slice(1)}@0.92` : 'black@0.55';
    const box = t.box ? `:box=1:boxcolor=${boxColor}:boxborderw=${Math.round(fs_ * 0.4)}` : `:borderw=${Math.max(1, Math.round(fs_ * 0.06))}:bordercolor=black@0.7`;
    g.push(`[${vcur}]drawtext=fontfile='${escPath(fontFile)}':textfile='${escPath(tf)}':expansion=none:fontsize=${fs_}:fontcolor=${ffColor(t.color)}${box}:x=(w-text_w)/2:y=${y}:enable='between(t,${f3(t.start)},${f3(end)})'[mvt${i}]`);
    vcur = `mvt${i}`;
  });

  // ---- background music ----
  let acur = 'ma0';
  if (plan.music) {
    const m = plan.music;
    const len = Math.max(0.5, mainDur - m.start);
    const k = addInput(m.loop ? ['-stream_loop', '-1', '-i', m.file.path] : ['-i', m.file.path]);
    const playLen = m.loop || !m.file.duration ? len : Math.min(len, m.file.duration);
    const fo = Math.min(m.fade_out, playLen / 2), fi = Math.min(m.fade_in, playLen / 2);
    const ms = Math.round(m.start * 1000);
    let mus = `[${k}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${f3(playLen)},asetpts=PTS-STARTPTS,volume=${f3(m.volume)}`;
    if (fi > 0) mus += `,afade=t=in:st=0:d=${f3(fi)}`;
    if (fo > 0) mus += `,afade=t=out:st=${f3(playLen - fo)}:d=${f3(fo)}`;
    if (ms > 0) mus += `,adelay=${ms}|${ms}`;
    g.push(mus + '[mus]');
    if (m.duck && info.hasAudio) {
      g.push(`[ma0]asplit=2[mav][maside]`);
      g.push(`[mus][maside]sidechaincompress=threshold=0.03:ratio=10:attack=15:release=350[musd]`);
      g.push(`[mav][musd]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[ma1]`);
    } else {
      g.push(`[ma0][mus]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[ma1]`);
    }
    acur = 'ma1';
  }

  // ---- intro / outro ----
  async function clip(att, tag) {
    let dur, k;
    const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=${BG},setsar=1,fps=${FPS},format=yuv420p`;
    if (att.kind === 'image') {
      dur = 3;
      k = addInput(['-loop', '1', '-t', '3', '-i', att.path]);
      g.push(`[${k}:v]${fit},trim=duration=3,setpts=PTS-STARTPTS[${tag}v]`);
      g.push(`anullsrc=r=48000:cl=stereo,atrim=duration=3[${tag}a]`);
    } else {
      const ci = await probe(att.path);
      dur = ci.duration;
      k = addInput(['-i', att.path]);
      g.push(`[${k}:v]${fit},trim=duration=${f3(dur)},setpts=PTS-STARTPTS[${tag}v]`);
      if (ci.hasAudio) g.push(`[${k}:a]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS,apad,atrim=duration=${f3(dur)}[${tag}a]`);
      else g.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${f3(dur)}[${tag}a]`);
    }
    return dur;
  }
  let total = mainDur;
  const parts = [];
  if (plan.intro) { total += await clip(plan.intro, 'in'); parts.push('[inv][ina]'); }
  parts.push(`[${vcur}][${acur}]`);
  if (plan.outro) { total += await clip(plan.outro, 'out'); parts.push('[outv][outa]'); }
  let cv = vcur, ca = acur;
  if (parts.length > 1) {
    g.push(`${parts.join('')}concat=n=${parts.length}:v=1:a=1[cv][ca]`);
    cv = 'cv'; ca = 'ca';
  }

  // ---- fades on the final video ----
  const fi = Math.min(plan.fade_in, total / 2), fo = Math.min(plan.fade_out, total / 2);
  let vf = `[${cv}]`, af = `[${ca}]`;
  const vF = [], aF = [];
  if (fi > 0) { vF.push(`fade=t=in:st=0:d=${f3(fi)}`); aF.push(`afade=t=in:st=0:d=${f3(fi)}`); }
  if (fo > 0) { vF.push(`fade=t=out:st=${f3(total - fo)}:d=${f3(fo)}`); aF.push(`afade=t=out:st=${f3(total - fo)}:d=${f3(fo)}`); }
  g.push(vf + (vF.length ? vF.join(',') : 'null') + '[vout]');
  g.push(af + (aF.length ? aF.join(',') : 'anull') + '[aout]');

  const graphFile = path.join(work, 'graph.txt');
  fs.writeFileSync(graphFile, g.join(';\n'), 'utf8');
  const output = outputPath || nextOutputPath(file);
  const crf = H >= 2000 ? '22' : '20';
  const argsFor = (videoArgs) => [
    '-y', ...inputs,
    '-filter_complex_script', graphFile,
    '-map', '[vout]', '-map', '[aout]',
    ...(videoArgs || ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', crf, '-g', '60', '-pix_fmt', 'yuv420p']),
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
    '-t', f3(total + 0.05),
    '-movflags', '+faststart', output
  ];
  const args = argsFor(null);
  return {
    args, argsFor, output, totalSeconds: total, outHeight: H, graph: g.join(';\n'),
    cleanup: () => { try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* ignore */ } }
  };
}

module.exports = { buildEdit, keepSegments, nextOutputPath, escPath, denoiseChain, zoomFilter };
