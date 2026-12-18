// Live preview of an edit plan, drawn on a canvas in real time from the ORIGINAL recording.
// Nothing is rendered to disk: cuts are skipped by seeking, speed uses playbackRate, overlays/titles/fades
// are drawn per frame and audio levels are set per frame. "Save as version" renders the same plan with FFmpeg.
(function () {
  const FPS = 30;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // Same rules as lib/editplan.js keepSegments().
  function buildTimeline(plan, duration, clipDur) {
    const D = duration || 0;
    const p = plan || {};
    const trim = p.trim || {};
    const s0 = trim.start != null ? trim.start : 0;
    const e0 = trim.end != null ? trim.end : D;
    let segs = [[s0, Math.max(s0, e0)]];
    for (const c of [...(p.cuts || [])].sort((a, b) => a.start - b.start)) {
      const next = [];
      for (const [a, b] of segs) {
        if (c.end <= a || c.start >= b) { next.push([a, b]); continue; }
        if (c.start > a) next.push([a, c.start]);
        if (c.end < b) next.push([c.end, b]);
      }
      segs = next;
    }
    segs = segs.filter(([a, b]) => b - a >= 0.05);
    if (!segs.length) segs = [[0, D]];
    const speed = p.speed || 1;
    let m = 0;
    const out = segs.map(([o0, o1]) => { const s = { o0, o1, m0: m, m1: m + (o1 - o0) / speed }; m = s.m1; return s; });
    const introDur = p.intro ? clipDur(p.intro) : 0;
    const outroDur = p.outro ? clipDur(p.outro) : 0;
    return { segs: out, speed, mainDur: m, introDur, outroDur, total: introDur + m + outroDur };
  }

  function seekEl(el, t) {
    return new Promise(res => {
      if (!el || !isFinite(t)) return res();
      if (Math.abs(el.currentTime - t) < 0.0005 && el.readyState >= 2) return res();
      let done = false;
      const fin = () => { if (done) return; done = true; el.removeEventListener('seeked', fin); res(); };
      el.addEventListener('seeked', fin);
      try { el.currentTime = t; } catch { fin(); }
      setTimeout(fin, 1500);
    });
  }
  function waitReady(el) {
    return new Promise((res, rej) => {
      if (el.readyState >= 2) return res();
      const ok = () => { cleanup(); res(); }, bad = () => { cleanup(); rej(new Error('Could not load media')); };
      const cleanup = () => { el.removeEventListener('loadeddata', ok); el.removeEventListener('error', bad); };
      el.addEventListener('loadeddata', ok); el.addEventListener('error', bad);
      setTimeout(ok, 8000);
    });
  }

  class Previewer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.cache = new Map(); // url -> element (each media element can be wired to audio only once)
      this.ac = null; this.gains = new Map();
      this.T = 0; this.playing = false; this.part = 'main';
      this.plan = null; this.tl = null;
      this.onTime = null; this.onPlayState = null;
      this._raf = () => { this._tick(); this.rafId = requestAnimationFrame(this._raf); };
      this.rafId = requestAnimationFrame(this._raf);
    }

    _media(url, kind) {
      const key = kind + '|' + url;
      if (this.cache.has(key)) return this.cache.get(key);
      let el;
      if (kind === 'image') { el = new Image(); el.crossOrigin = 'anonymous'; el.src = url; }
      else {
        el = document.createElement(kind === 'audio' ? 'audio' : 'video');
        el.crossOrigin = 'anonymous'; el.preload = 'auto'; el.playsInline = true; el.src = url;
      }
      this.cache.set(key, el);
      return el;
    }
    _gain(el) {
      if (!this.ac) return null;
      if (this.gains.has(el)) return this.gains.get(el);
      try {
        const src = this.ac.createMediaElementSource(el);
        const g = this.ac.createGain();
        src.connect(g).connect(this.ac.destination);
        this.gains.set(el, g);
        return g;
      } catch { return null; }
    }
    _audioOn() {
      if (!this.ac) this.ac = new AudioContext();
      if (this.ac.state === 'suspended') this.ac.resume();
    }

    // source: { url, info?, plan?, attachments? }
    async load({ url, info, plan }) {
      this.pause();
      this.main = this._media(url, 'video');
      await waitReady(this.main);
      this.info = {
        duration: (info && info.duration) || this.main.duration || 0,
        width: (info && info.width) || this.main.videoWidth || 1920,
        height: (info && info.height) || this.main.videoHeight || 1080
      };
      let W = this.info.width, H = this.info.height;
      if (W > 1920) { H = Math.round(H * 1920 / W); W = 1920; }
      this.canvas.width = W; this.canvas.height = H;
      await this.setPlan(plan || null, true);
    }

    async setPlan(plan, keepTime) {
      this.pause();
      this.plan = plan;
      const p = plan || {};
      const clipEl = (a) => a ? this._media(a.url, a.kind === 'image' ? 'image' : 'video') : null;
      this.introEl = clipEl(p.intro); this.outroEl = clipEl(p.outro);
      this.musicEl = p.music ? this._media(p.music.file.url, p.music.file.kind === 'video' ? 'video' : 'audio') : null;
      if (this.musicEl) this.musicEl.loop = !!p.music.loop;
      this.overlayImgs = (p.overlays || []).map(o => this._media(o.file.url, 'image'));
      // cleaned voice (noise removal) replaces the recording's own audio in the preview
      this.voiceEl = p._voiceUrl ? this._media(p._voiceUrl, 'audio') : null;
      const waits = [];
      for (const el of [this.introEl, this.outroEl, this.musicEl, this.voiceEl]) if (el && el.tagName !== 'IMG') waits.push(waitReady(el).catch(() => {}));
      for (const im of [...this.overlayImgs, this.introEl, this.outroEl]) if (im && im.tagName === 'IMG') waits.push(im.decode().catch(() => {}));
      await Promise.all(waits);
      const clipDur = (a) => a.kind === 'image' ? 3 : (a.duration || (clipEl(a) && clipEl(a).duration) || 0);
      this.tl = buildTimeline(p, this.info.duration, clipDur);
      await this.seek(keepTime ? clamp(this.T, 0, this.tl.total) : 0);
    }

    get total() { return this.tl ? this.tl.total : 0; }

    _partAt(T) {
      const tl = this.tl;
      if (T < tl.introDur) return 'intro';
      if (T < tl.introDur + tl.mainDur || !tl.outroDur) return 'main';
      return 'outro';
    }
    _mToO(m) {
      const segs = this.tl.segs;
      for (const s of segs) if (m < s.m1) return s.o0 + Math.max(0, m - s.m0) * this.tl.speed;
      const last = segs[segs.length - 1];
      return last.o1;
    }
    _oToM(o) {
      for (const s of this.tl.segs) if (o >= s.o0 - 0.001 && o < s.o1) return s.m0 + (o - s.o0) / this.tl.speed;
      return null;
    }

    async seek(T) {
      if (!this.tl) return;
      const wasPlaying = this.playing;
      this._pauseEls();
      this.playing = false;
      this.T = clamp(T, 0, Math.max(0, this.total - 0.001));
      this.part = this._partAt(this.T);
      const tl = this.tl;
      if (this.part === 'main') await seekEl(this.main, this._mToO(this.T - tl.introDur));
      else if (this.part === 'intro' && this.introEl.tagName !== 'IMG') await seekEl(this.introEl, this.T);
      else if (this.part === 'outro' && this.outroEl.tagName !== 'IMG') await seekEl(this.outroEl, this.T - tl.introDur - tl.mainDur);
      this._draw();
      this._emit();
      if (wasPlaying) this.play();
    }

    step(frames) { this.pause(); return this.seek(this.T + frames / FPS); }

    play() {
      if (!this.tl) return;
      this._audioOn();
      if (this.T >= this.total - 0.05) { this.T = 0; }
      this.playing = true;
      this._startPart();
      if (this.onPlayState) this.onPlayState(true);
    }
    pause() {
      this.playing = false;
      this._pauseEls();
      if (this.onPlayState) this.onPlayState(false);
    }
    toggle() { this.playing ? this.pause() : this.play(); }

    _pauseEls() { for (const el of [this.main, this.introEl, this.outroEl, this.musicEl, this.voiceEl]) if (el && el.pause) el.pause(); }

    async _startPart() {
      const tl = this.tl;
      this.part = this._partAt(this.T);
      this._pauseEls();
      if (this.part === 'main') {
        const o = this._mToO(this.T - tl.introDur);
        if (Math.abs(this.main.currentTime - o) > 0.04) await seekEl(this.main, o);
        this.main.playbackRate = tl.speed;
        this._gain(this.main);
        if (this.voiceEl) { const mg = this.gains.get(this.main); if (mg) mg.gain.value = 0; this.voiceEl.currentTime = o; this.voiceEl.playbackRate = tl.speed; this._gain(this.voiceEl); }
        if (this.playing) { this.main.play().catch(() => {}); if (this.voiceEl) this.voiceEl.play().catch(() => {}); }
      } else {
        const el = this.part === 'intro' ? this.introEl : this.outroEl;
        const local = this.part === 'intro' ? this.T : this.T - tl.introDur - tl.mainDur;
        if (el.tagName === 'IMG') this.wallStart = performance.now() - local * 1000;
        else { await seekEl(el, local); this._gain(el); if (this.playing) el.play().catch(() => {}); }
      }
    }

    _tick() {
      if (!this.tl) return;
      if (this.playing) {
        const tl = this.tl;
        if (this.part === 'main') {
          const o = this.main.currentTime;
          let m = this._oToM(o);
          const seg = tl.segs.find(s => o >= s.o0 - 0.05 && o < s.o1) || tl.segs[0];
          const next = tl.segs[tl.segs.indexOf(seg) + 1];
          if (o >= seg.o1 - 1 / 60 || this.main.ended) {
            if (next) { this.main.currentTime = next.o0; m = next.m0; if (this.voiceEl) this.voiceEl.currentTime = next.o0; }
            else { this.T = tl.introDur + tl.mainDur; return this._afterPart(); }
          }
          if (m != null) this.T = tl.introDur + m;
        } else {
          const el = this.part === 'intro' ? this.introEl : this.outroEl;
          const base = this.part === 'intro' ? 0 : tl.introDur + tl.mainDur;
          const dur = this.part === 'intro' ? tl.introDur : tl.outroDur;
          const local = el.tagName === 'IMG' ? (performance.now() - this.wallStart) / 1000 : el.currentTime;
          this.T = base + Math.min(local, dur);
          if (local >= dur - 0.02 || el.ended) { this.T = base + dur; return this._afterPart(); }
        }
        this._syncMusic();
        if (this.voiceEl && this.part === 'main' && Math.abs(this.voiceEl.currentTime - this.main.currentTime) > 0.12) this.voiceEl.currentTime = this.main.currentTime;
        this._draw();
        this._emit();
      }
    }

    _afterPart() {
      if (this.T >= this.total - 0.05) {
        this.pause(); this.T = this.total; this._draw(); this._emit();
        return;
      }
      this._startPart();
    }

    _syncMusic() {
      const p = this.plan, el = this.musicEl;
      if (!el) return;
      const m = this.T - this.tl.introDur;
      const local = m - p.music.start;
      const dur = el.duration || 0;
      const inRange = this.part === 'main' && local >= 0 && (p.music.loop || local < dur);
      if (!inRange || !this.playing) { if (!el.paused) el.pause(); return; }
      const want = p.music.loop && dur ? local % dur : local;
      this._gain(el);
      if (el.paused) { el.currentTime = want; el.play().catch(() => {}); }
      else if (Math.abs(el.currentTime - want) > 0.35) el.currentTime = want;
    }

    _fadeAlpha() {
      const p = this.plan || {}, T = this.T, tot = this.total;
      let a = 0;
      if (p.fade_in > 0 && T < p.fade_in) a = Math.max(a, 1 - T / p.fade_in);
      if (p.fade_out > 0 && T > tot - p.fade_out) a = Math.max(a, (T - (tot - p.fade_out)) / p.fade_out);
      return clamp(a, 0, 1);
    }

    _draw() {
      const c = this.ctx, W = this.canvas.width, H = this.canvas.height, p = this.plan || {};
      c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
      const fit = (el, w, h) => {
        if (!w || !h) return;
        const s = Math.min(W / w, H / h), dw = w * s, dh = h * s;
        try { c.drawImage(el, (W - dw) / 2, (H - dh) / 2, dw, dh); } catch { /* not ready */ }
      };
      if (this.part === 'main') {
        // zoom in/out (same smooth curve as the FFmpeg render)
        const o = this.main.currentTime, vw = this.main.videoWidth || W, vh = this.main.videoHeight || H;
        let Z = 1, cx = 0.5, cy = 0.5;
        for (const z of (p.zooms || [])) {
          const r = Math.min(0.6, (z.end - z.start) / 3);
          const e = clamp(Math.min((o - z.start) / r, (z.end - o) / r), 0, 1);
          Z += (z.scale - 1) * e * e * (3 - 2 * e);
          if (o >= z.start && o <= z.end) { cx = z.x; cy = z.y; }
        }
        const sw = vw / Z, sh = vh / Z;
        const sx = clamp(cx * vw - sw / 2, 0, vw - sw), sy = clamp(cy * vh - sh / 2, 0, vh - sh);
        try { c.drawImage(this.main, sx, sy, sw, sh, 0, 0, W, H); } catch { /* not ready */ }
        const m = this.T - this.tl.introDur;
        const margin = W * 0.03;
        (p.overlays || []).forEach((o, i) => {
          const img = this.overlayImgs[i];
          const end = o.end == null ? Infinity : o.end;
          if (!img || !img.naturalWidth || m < o.start || m > end) return;
          const w = W * o.width_pct / 100, h = w * img.naturalHeight / img.naturalWidth;
          const x = { 'top-left': margin, 'bottom-left': margin, 'top-right': W - w - margin, 'bottom-right': W - w - margin, center: (W - w) / 2 }[o.position];
          const y = { 'top-left': margin, 'top-right': margin, 'bottom-left': H - h - margin, 'bottom-right': H - h - margin, center: (H - h) / 2 }[o.position];
          c.globalAlpha = o.opacity; c.drawImage(img, x, y, w, h); c.globalAlpha = 1;
        });
        (p.texts || []).forEach(t => {
          const end = t.end == null ? Infinity : t.end;
          if (m < t.start || m > end) return;
          const fs = Math.round(H * t.size_pct / 100);
          c.font = `600 ${fs}px "Segoe UI", system-ui, sans-serif`;
          c.textBaseline = 'top';
          const tw = c.measureText(t.text).width, th = fs * 0.95;
          const x = (W - tw) / 2;
          const y = t.position === 'top' ? H * 0.06 : t.position === 'center' ? (H - th) / 2 : H - th - H * 0.08;
          if (t.box) {
            const pad = fs * 0.4;
            c.fillStyle = t.box_color ? t.box_color : 'rgba(0,0,0,0.55)';
            c.globalAlpha = t.box_color ? 0.92 : 1;
            c.fillRect(x - pad, y - pad, tw + pad * 2, th + pad * 2);
            c.globalAlpha = 1;
          }
          else { c.lineWidth = Math.max(2, fs * 0.12); c.strokeStyle = 'rgba(0,0,0,0.7)'; c.strokeText(t.text, x, y); }
          c.fillStyle = t.color || 'white'; c.fillText(t.text, x, y);
        });
      } else {
        const el = this.part === 'intro' ? this.introEl : this.outroEl;
        if (el) fit(el, el.videoWidth || el.naturalWidth, el.videoHeight || el.naturalHeight);
      }
      const a = this._fadeAlpha();
      if (a > 0) { c.fillStyle = `rgba(0,0,0,${a})`; c.fillRect(0, 0, W, H); }
      this._levels(1 - a);
    }

    _levels(fadeGain) {
      const p = this.plan || {};
      const g = this.gains.get(this.main), vg = this.voiceEl && this.gains.get(this.voiceEl);
      const o = this.main ? this.main.currentTime : 0;
      const muted = (p.mute || []).some(r => o >= r.start && o <= r.end);
      const level = (muted ? 0 : (p.volume != null ? p.volume : 1)) * fadeGain;
      if (g) g.gain.value = this.voiceEl ? 0 : level;
      if (vg) vg.gain.value = level;
      for (const el of [this.introEl, this.outroEl]) { const cg = el && this.gains.get(el); if (cg) cg.gain.value = fadeGain; }
      const mg = this.musicEl && this.gains.get(this.musicEl);
      if (mg && p.music) {
        const m = this.T - this.tl.introDur, local = m - p.music.start;
        const len = Math.max(0.5, this.tl.mainDur - p.music.start);
        let f = 1;
        if (p.music.fade_in > 0 && local < p.music.fade_in) f = Math.min(f, local / p.music.fade_in);
        if (p.music.fade_out > 0 && local > len - p.music.fade_out) f = Math.min(f, (len - local) / p.music.fade_out);
        mg.gain.value = clamp(p.music.volume * clamp(f, 0, 1) * (p.music.duck ? 0.6 : 1) * fadeGain, 0, 1);
      }
    }

    _emit() { if (this.onTime) this.onTime(this.T, this.total); }

    destroy() { cancelAnimationFrame(this.rafId); this.pause(); }
  }

  window.Previewer = Previewer;
  window.buildTimeline = buildTimeline;
})();
