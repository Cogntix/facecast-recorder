// Compositor: draws the screen (or a cropped area) plus the face-cam bubble onto one canvas,
// and exposes that canvas as a video track for MediaRecorder. Runs while the window is minimised:
// frames come from MediaStreamTrackProcessor and ticks from a Web Worker (neither is throttled).

const FACE_SIZE = { S: 0.2, M: 0.28, L: 0.36 };
const BG = '#111111';

class Compositor {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    this.opts = { quality: 1080, shape: 'circle', corner: 'bottom-right', size: 'M', camOn: true, blur: true, blurStrength: 12, mirror: true };
    this.crop = null;            // {x,y,w,h} fractions of the screen
    this.screenFrame = null;     // latest VideoFrame (or a <video>)
    this.screenVideo = null;
    this.camVideo = null;
    this.faceRaw = new OffscreenCanvas(480, 480);   // square camera crop
    this.faceOut = document.createElement('canvas'); // blurred / final face
    this.faceOut.width = this.faceOut.height = 480;
    this.maskCanvas = document.createElement('canvas'); // latest person mask from the blur model
    this.maskCanvas.width = this.maskCanvas.height = 480;
    this.maskReady = false;
    this.segInput = document.createElement('canvas');
    this.segInput.width = this.segInput.height = 256;
    this.hasFace = false;
    this.segmenter = null; this.segBusy = false; this.segFailed = false;
    this.bubble = null;          // animated {x,y,d}
    this.locked = null;          // output size locked during recording
    this.readers = [];
    this.frameCount = 0; this.fpsSamples = []; this.fps = 0;
    this.worker = null;
    this.generator = null; this.writer = null; this.capTrack = null;
  }

  setOptions(o) { Object.assign(this.opts, o); }
  setCrop(c) { this.crop = c; }

  // ---------- inputs ----------
  async _pump(track, onFrame) {
    if (typeof MediaStreamTrackProcessor === 'undefined') return false;
    const proc = new MediaStreamTrackProcessor({ track });
    const reader = proc.readable.getReader();
    this.readers.push(reader);
    (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          onFrame(value);
        }
      } catch { /* track ended */ }
    })();
    return true;
  }

  async setScreenStream(stream) {
    this._closeScreen();
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    const ok = await this._pump(track, f => { if (this.screenFrame && this.screenFrame.close) this.screenFrame.close(); this.screenFrame = f; });
    if (!ok) { // fallback: <video>
      const v = document.createElement('video');
      v.muted = true; v.srcObject = stream; await v.play().catch(() => {});
      this.screenVideo = v;
    }
  }

  async setCameraStream(stream) {
    if (this.camVideo) { this.camVideo.srcObject = null; this.camVideo = null; }
    this.hasFace = false;
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    const ok = await this._pump(track, f => { this._onCamFrame(f, f.displayWidth, f.displayHeight); f.close(); });
    if (!ok) {
      const v = document.createElement('video');
      v.muted = true; v.srcObject = stream; await v.play().catch(() => {});
      this.camVideo = v;
    }
  }

  _onCamFrame(src, w, h) {
    if (!w || !h) return;
    const s = Math.min(w, h);
    const sx = (w - s) / 2, sy = (h - s) / 2;
    const c = this.faceRaw.getContext('2d');
    c.save();
    if (this.opts.mirror) { c.translate(480, 0); c.scale(-1, 1); }
    c.drawImage(src, sx, sy, s, s, 0, 0, 480, 480);
    c.restore();
    this.hasFace = true;
    // Every camera frame is drawn straight away (smooth, real time). With blur on, the newest available
    // mask is reused until the model delivers the next one, so the face never waits for the model.
    if (this.opts.blur && !this.segFailed) {
      if (this.maskReady) this._composeBlur(); else this.faceOut.getContext('2d').drawImage(this.faceRaw, 0, 0);
      if (performance.now() - (this.segLast || 0) > 66) this._segment(); // model at most ~15 times a second
    } else {
      this.faceOut.getContext('2d').drawImage(this.faceRaw, 0, 0);
    }
  }

  _composeBlur() {
    const S = 480, b = this.opts.blurStrength || 12;
    const o = this.faceOut.getContext('2d');
    o.save();
    o.clearRect(0, 0, S, S);
    o.drawImage(this.maskCanvas, 0, 0);
    o.globalCompositeOperation = 'source-in';      // keep the person sharp (current frame)
    o.drawImage(this.faceRaw, 0, 0, S, S);
    o.globalCompositeOperation = 'destination-over';
    o.filter = `blur(${b}px)`;                      // blurred background behind
    o.drawImage(this.faceRaw, -b * 2, -b * 2, S + b * 4, S + b * 4);
    o.restore();
  }

  // Draws the face bubble exactly as it is recorded (shape, blur, border) into another canvas,
  // e.g. the live face preview window shown while recording.
  drawBubbleTo(ctx, size) {
    ctx.clearRect(0, 0, size, size);
    if (!this.hasFace || !this.opts.camOn) return false;
    const pad = Math.round(size * 0.04), d = size - pad * 2;
    ctx.save(); this._shapePath(ctx, pad, pad, d); ctx.clip(); ctx.drawImage(this.faceOut, pad, pad, d, d); ctx.restore();
    ctx.save(); this._shapePath(ctx, pad, pad, d); ctx.lineWidth = Math.max(2, d * 0.025); ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.stroke(); ctx.restore();
    return true;
  }

  // The live face preview window: the face exactly as recorded (blur, mirror), drawn square to fill the
  // window. Nothing is cleared first, so a frame that isn't ready yet never shows as a blank flash.
  drawPreviewTo(ctx, size) {
    if (!this.hasFace || !this.opts.camOn) return false;
    // full redraw in one go (background, then the face in its current shape): no blank frames
    const pad = Math.round(size * 0.05), d = size - pad * 2;
    ctx.fillStyle = '#111111'; ctx.fillRect(0, 0, size, size);
    ctx.save(); this._shapePath(ctx, pad, pad, d); ctx.clip(); ctx.drawImage(this.faceOut, pad, pad, d, d); ctx.restore();
    ctx.save(); this._shapePath(ctx, pad, pad, d); ctx.lineWidth = Math.max(2, d * 0.02); ctx.strokeStyle = 'rgba(255,255,255,0.95)'; ctx.stroke(); ctx.restore();
    return true;
  }

  async _ensureSegmenter() {
    if (this.segmenter || this.segFailed) return;
    if (typeof SelfieSegmentation === 'undefined') { this.segFailed = true; return; }
    // The blur model needs WebGL2; without it the library would hang, so fail fast instead.
    const probe = document.createElement('canvas').getContext('webgl2');
    if (!probe) { this.segFailed = true; if (this.onBlurFailed) this.onBlurFailed(new Error('WebGL2 not available')); return; }
    const lose = probe.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
    try {
      const seg = new SelfieSegmentation({ locateFile: f => `app://facecast/node_modules/@mediapipe/selfie_segmentation/${f}` });
      seg.setOptions({ modelSelection: 1, selfieMode: false }); // lighter model
      seg.onResults(r => this._onSegResults(r));
      await Promise.race([seg.initialize(), new Promise((_, rej) => setTimeout(() => rej(new Error('Blur model took too long to load')), 20000))]);
      this.segmenter = seg;
    } catch (e) {
      console.error('Blur model failed to load', e);
      this.segFailed = true;
      if (this.onBlurFailed) this.onBlurFailed(e);
    }
  }

  async _segment() {
    if (this.segBusy) return;
    this.segBusy = true;
    try {
      await this._ensureSegmenter();
      if (!this.segmenter) { this.segBusy = false; return; }
      // hand the model its own copy so the frame and its mask stay in sync
      this.segInput.width = this.segInput.height = 480;
      this.segInput.getContext('2d').drawImage(this.faceRaw, 0, 0);
      const t0 = performance.now();
      this.segLast = t0;
      await this.segmenter.send({ image: this.segInput });
      // Too slow for this PC? Turn blur off rather than freeze the recording.
      const ms = performance.now() - t0;
      this.segTimes = (this.segTimes || []).concat(ms).slice(-8);
      const avg = this.segTimes.reduce((a, b) => a + b, 0) / this.segTimes.length;
      if (this.segTimes.length >= 5 && avg > 120) {
        this.segFailed = true;
        const o = this.faceOut.getContext('2d'); o.drawImage(this.faceRaw, 0, 0);
        if (this.onBlurFailed) this.onBlurFailed(new Error('too slow'));
      }
    } catch (e) { console.warn(e); }
    this.segBusy = false;
  }

  _onSegResults(r) {
    const m = this.maskCanvas.getContext('2d');
    m.clearRect(0, 0, 480, 480);
    m.filter = 'blur(2px)'; // soften the mask edge
    m.drawImage(r.segmentationMask, 0, 0, 480, 480);
    m.filter = 'none';
    this.maskReady = true;
  }

  // ---------- geometry ----------
  sourceSize() {
    const f = this.screenFrame;
    if (f && f.displayWidth) return [f.displayWidth, f.displayHeight];
    if (this.screenVideo && this.screenVideo.videoWidth) return [this.screenVideo.videoWidth, this.screenVideo.videoHeight];
    return [1920, 1080];
  }

  outputSize() {
    if (this.locked) return this.locked;
    let [sw, sh] = this.sourceSize();
    if (this.crop) { sw *= this.crop.w; sh *= this.crop.h; }
    const q = Math.min(this.opts.quality || 1080, 1080); // 4K removed: too heavy for live compositing
    const maxW = Math.round(q * 16 / 9), maxH = q;
    const scale = Math.min(maxW / sw, maxH / sh);
    const even = n => Math.max(2, Math.round(n / 2) * 2);
    return [even(sw * scale), even(sh * scale)];
  }

  lockSize(on) { this.locked = on ? this.outputSize() : null; }

  _bubbleTarget(W, H) {
    const base = Math.min(W, H);
    const d = Math.round(base * (FACE_SIZE[this.opts.size] || 0.28));
    const m = Math.round(base * 0.035);
    const c = this.opts.corner;
    const x = c.endsWith('left') ? m : W - d - m;
    const y = c.startsWith('top') ? m : H - d - m;
    return { x, y, d };
  }

  _shapePath(ctx, x, y, d) {
    ctx.beginPath();
    if (this.opts.shape === 'circle') ctx.arc(x + d / 2, y + d / 2, d / 2, 0, Math.PI * 2);
    else ctx.roundRect(x, y, d, d, this.opts.shape === 'rounded' ? d * 0.2 : d * 0.04);
  }

  // ---------- drawing ----------
  draw() {
    const [W, H] = this.outputSize();
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    const ctx = this.ctx;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);
    const src = this.screenFrame || (this.screenVideo && this.screenVideo.videoWidth ? this.screenVideo : null);
    if (src) {
      const [sw, sh] = this.sourceSize();
      const c = this.crop || { x: 0, y: 0, w: 1, h: 1 };
      try { ctx.drawImage(src, c.x * sw, c.y * sh, c.w * sw, c.h * sh, 0, 0, W, H); } catch { /* frame closed mid-draw */ }
    } else {
      ctx.fillStyle = '#9A9A9A';
      ctx.font = `${Math.round(H * 0.035)}px Segoe UI, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('Pick a screen, window or area to record', W / 2, H / 2);
    }
    if (this.camVideo && this.camVideo.videoWidth) this._onCamFrame(this.camVideo, this.camVideo.videoWidth, this.camVideo.videoHeight);
    if (this.opts.camOn && this.hasFace) {
      const t = this._bubbleTarget(W, H);
      if (!this.bubble || Math.abs(this.bubble.d - t.d) > W) this.bubble = { ...t };
      const k = 0.25; // glide to a new corner/size
      this.bubble.x += (t.x - this.bubble.x) * k;
      this.bubble.y += (t.y - this.bubble.y) * k;
      this.bubble.d += (t.d - this.bubble.d) * k;
      const { x, y, d } = this.bubble;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = d * 0.06; ctx.shadowOffsetY = d * 0.015;
      this._shapePath(ctx, x, y, d); ctx.fillStyle = '#222222'; ctx.fill();
      ctx.restore();
      ctx.save();
      this._shapePath(ctx, x, y, d); ctx.clip();
      ctx.drawImage(this.faceOut, x, y, d, d);
      ctx.restore();
      ctx.save();
      this._shapePath(ctx, x, y, d);
      ctx.lineWidth = Math.max(2, d * 0.018); ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.stroke();
      ctx.restore();
    }
    this._pushFrame();
    if (this.onFrame) { try { this.onFrame(); } catch { /* preview window closed */ } }
    // fps meter
    const now = performance.now();
    this.fpsSamples.push(now);
    while (this.fpsSamples.length && now - this.fpsSamples[0] > 2000) this.fpsSamples.shift();
    this.fps = this.fpsSamples.length / 2;
  }

  _pushFrame() {
    if (this.writer) {
      try {
        const vf = new VideoFrame(this.canvas, { timestamp: Math.round(performance.now() * 1000) });
        this.writer.write(vf).catch(() => {});
      } catch { /* skip */ }
    } else if (this.capTrack && this.capTrack.requestFrame) {
      this.capTrack.requestFrame();
    }
  }

  // Video track for recording.
  outputTrack() {
    if (typeof MediaStreamTrackGenerator !== 'undefined') {
      this.generator = new MediaStreamTrackGenerator({ kind: 'video' });
      this.writer = this.generator.writable.getWriter();
      return this.generator;
    }
    const s = this.canvas.captureStream(0);
    this.capTrack = s.getVideoTracks()[0];
    return this.capTrack;
  }

  releaseOutput() {
    if (this.writer) { try { this.writer.close(); } catch { /* */ } }
    this.writer = null; this.generator = null;
    if (this.capTrack) this.capTrack.stop();
    this.capTrack = null;
  }

  start() {
    if (this.worker) return;
    this.worker = new Worker('tick-worker.js');
    this.worker.onmessage = () => this.draw();
    this.worker.postMessage({ fps: 30 });
  }

  _closeScreen() {
    if (this.screenFrame && this.screenFrame.close) this.screenFrame.close();
    this.screenFrame = null;
    if (this.screenVideo) { this.screenVideo.srcObject = null; this.screenVideo = null; }
  }
}

window.Compositor = Compositor;
