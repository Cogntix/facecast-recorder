/* FaceCast Studio: live preview + versions (left), AI chat (right). */
const Studio = (() => {
  const st = { file: null, project: null, prev: null, selected: 'original', sending: false, saving: false, estTimer: null, settings: null, before: false };
  const BRAND_LOGO = 'brand-logo.png';
  const hasBrand = () => { const p = st.project && st.project.plan; return !!p && (p.overlays.some(o => o.file && o.file.name === BRAND_LOGO) || (p.intro && p.intro.name === 'brand-intro.png') || (p.outro && p.outro.name === 'brand-outro.png')); };
  const fmtT = (s) => { s = Math.max(0, s || 0); const m = Math.floor(s / 60); return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`; };
  const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hasEdit = () => st.project && st.project.plan && !isIdentity(st.project.plan);
  // Stable JSON (sorted keys) so a saved version's plan can be compared with the current one.
  const canon = (v) => Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().filter(k => !['steps', 'unsupported', 'summary', 'reply'].includes(k)).map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : JSON.stringify(v === undefined ? null : v);
  const savedAs = () => { if (!hasEdit()) return null; const k = canon(serialize(st.project.plan)); const v = [...st.project.versions].reverse().find(x => x.plan && canon(x.plan) === k); return v ? v.n : null; };
  const isUnsaved = () => hasEdit() && savedAs() == null;

  function isIdentity(p) {
    return !p || (p.trim.start == null && p.trim.end == null && !p.cuts.length && !p.mute.length && p.speed === 1 && p.volume === 1 &&
      !p.fade_in && !p.fade_out && !p.intro && !p.outro && !p.music && !p.overlays.length && !p.texts.length && !p.denoise && !p.normalize && !(p.zooms || []).length);
  }
  function serialize(p) {
    if (!p) return null;
    const n = (a) => (a && a.name) || null;
    return { ...p, intro: n(p.intro), outro: n(p.outro), music: p.music ? { ...p.music, file: n(p.music.file) } : null, overlays: p.overlays.map(o => ({ ...o, file: n(o.file) })) };
  }

  // ---------- activity strip: says what is happening in the background ----------
  const Activity = (() => {
    let timer = null, hideTimer = null, t0 = 0, base = '';
    const el = () => $('#activity');
    function start(title, detail) {
      clearTimeout(hideTimer); clearInterval(timer);
      el().classList.remove('hidden', 'ok', 'err');
      $('#actIcon').innerHTML = '<div class="spinner sm"></div>';
      $('#actTitle').textContent = title; base = detail || ''; $('#actDetail').textContent = base;
      $('#actFill').style.width = '0%'; $('#activity').classList.add('indeterminate');
      t0 = Date.now();
      timer = setInterval(() => { if ($('#activity').classList.contains('indeterminate')) $('#actDetail').textContent = `${base}${base ? ' · ' : ''}${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    }
    function progress(pct, detail) {
      $('#activity').classList.remove('indeterminate');
      $('#actFill').style.width = Math.max(2, Math.min(100, pct)) + '%';
      if (detail != null) $('#actDetail').textContent = detail;
    }
    function done(text, ok = true) {
      clearInterval(timer);
      el().classList.remove('indeterminate'); el().classList.add(ok ? 'ok' : 'err');
      $('#actIcon').innerHTML = ok ? '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' : '!';
      $('#actTitle').textContent = text; $('#actDetail').textContent = ok ? `${((Date.now() - t0) / 1000).toFixed(1)} s` : '';
      $('#actFill').style.width = '100%';
      hideTimer = setTimeout(() => el().classList.add('hidden'), ok ? 2500 : 8000);
    }
    return { start, progress, done };
  })();
  fc.onTaskProgress(({ pct, text }) => Activity.progress(pct, `${text} ${Math.round(pct)}%`));

  // ---------- open / leave ----------
  async function open(file) {
    show('studio');
    if (tr.on) trimClose();
    st.file = file;
    $('#stLoading').classList.remove('hidden');
    try {
      st.project = await fc.openProject(file);
    } catch (e) { toast('Could not open this recording: ' + cleanIpcError(e), 'err'); show('library'); return; }
    st.settings = await fc.getSettings();
    if (!st.prev) {
      st.prev = new Previewer($('#stCanvas'));
      st.prev.onTime = onTime;
      st.prev.onPlayState = (p) => { $('#tPlayIcon').innerHTML = p ? '<path d="M8 5v14M16 5v14" stroke-width="3"/>' : '<path d="M8 5l11 7-11 7z" fill="currentColor"/>'; };
    }
    $('#stTitle').textContent = st.project.name; $('#stTitle').title = file;
    st.before = false;
    renderModel(); renderChat(); renderChips(); renderVersions(); refreshSave(); renderTools(); renderPlus(); Jobs.autoBtn();
    const last = st.project.versions[st.project.versions.length - 1];
    await select(isUnsaved() ? 'draft' : (last && last.exists ? last.n : 'original'));
    $('#stLoading').classList.add('hidden');
    $('#chatInput').focus();
  }
  function leave() { if (st.prev) st.prev.pause(); if (tr.on) trimClose(); }

  async function select(which, autoplay) {
    st.selected = which;
    const P = st.project;
    $('#stLoading').classList.remove('hidden');
    try {
      if (which === 'original') { await st.prev.load({ url: P.url, info: P.info, plan: null }); setPill('Original'); }
      else if (which === 'draft') {
        let plan = P.plan;
        if (plan.denoise && !st.before) {
          $('#stLoadingText').textContent = 'Cleaning the voice…';
          Activity.start('Preparing the cleaned voice for the preview', `Noise removal: ${plan.denoise}`);
          try { plan = { ...plan, _voiceUrl: await fc.voicePreview(st.file, plan.denoise) }; Activity.done('Cleaned voice ready'); }
          catch (e) { Activity.done('Could not clean the voice', false); toast('Could not prepare the cleaned audio: ' + cleanIpcError(e), 'err'); }
          $('#stLoadingText').textContent = '';
        }
        await st.prev.load({ url: P.url, info: P.info, plan });
        setPill('Live preview · unsaved edit' + (P.plan.denoise ? (st.before ? ' · original audio' : ' · noise removed') : ''), true);
      }
      else {
        const v = P.versions.find(x => x.n === which);
        if (!v || !v.exists) { toast('That version file is missing.', 'err'); return; }
        await st.prev.load({ url: v.url, info: null, plan: null }); setPill(`Version ${v.n}`);
      }
    } catch (e) { toast('Could not load the video for preview.', 'err'); }
    finally { $('#stLoading').classList.add('hidden'); }
    renderVersions(); renderTimeline(); loadAudioTrack();
    if (autoplay) st.prev.play();
  }

  // ---------- audio track: before/after loudness and where noise was removed ----------
  let waveReq = 0;
  async function loadAudioTrack() {
    const my = ++waveReq;
    st.wave = null; drawAudio(); renderNoiseInfo();
    let src = st.file, level = null;
    if (st.selected === 'draft') level = st.project.plan.denoise || null;
    else if (st.selected !== 'original') { const v = st.project.versions.find(x => x.n === st.selected); if (!v) return; src = v.path; }
    try {
      if (level) Activity.start('Measuring what noise removal changes', 'Comparing the voice before and after');
      const w = await fc.waveform(src, level);
      if (my !== waveReq) return;
      st.wave = w;
      if (level) Activity.done(w.removed.length ? `Noise removed in ${w.removed.length} place${w.removed.length > 1 ? 's' : ''}` : 'No noticeable noise found to remove');
    } catch (e) { if (level) Activity.done('Could not measure the audio', false); }
    drawAudio(); renderNoiseInfo();
  }
  function outToOrig(T) {
    const t = st.prev.tl; if (!t) return null;
    if (T < t.introDur || T >= t.introDur + t.mainDur) return null;
    const m = T - t.introDur;
    for (const s of t.segs) if (m < s.m1) return s.o0 + Math.max(0, m - s.m0) * t.speed;
    return null;
  }
  function drawAudio() {
    const cv = $('#tlAudio'); if (!cv) return;
    const W = cv.width = Math.max(200, Math.round(cv.clientWidth * devicePixelRatio)), H = cv.height = Math.round(68 * devicePixelRatio);
    const c = cv.getContext('2d'); c.clearRect(0, 0, W, H);
    const t = st.prev && st.prev.tl, w = st.wave;
    if (!t || !t.total) return;
    const mid = H / 2, amp = (db) => Math.max(0, Math.min(1, (db + 60) / 55)) * (H / 2 - 4);
    const removed = (w && w.removed) || [];
    for (let x = 0; x < W; x++) {
      const T = (x / W) * t.total;
      const o = st.selected === 'draft' ? outToOrig(T) : T;
      if (o == null) { c.fillStyle = '#E4E4E4'; c.fillRect(x, mid - 1, 1, 2); continue; }
      if (!w || !w.orig.length) { c.fillStyle = '#E4E4E4'; c.fillRect(x, mid - 1, 1, 2); continue; }
      const i = Math.min(w.orig.length - 1, Math.floor(o / w.step));
      const a0 = amp(w.orig[i]);
      const hit = removed.some(r => o >= r.start && o <= r.end);
      if (hit) { c.fillStyle = 'rgba(232,50,60,0.10)'; c.fillRect(x, 0, 1, H); }
      c.fillStyle = w.clean ? (hit ? 'rgba(232,50,60,0.55)' : '#CFCFCF') : '#3A3A3A';
      c.fillRect(x, mid - a0, 1, a0 * 2);
      if (w.clean) { const a1 = amp(w.clean[i]); c.fillStyle = '#222'; c.fillRect(x, mid - a1, 1, a1 * 2); }
    }
  }
  function renderNoiseInfo() {
    const box = $('#noiseInfo'); let w = st.wave;
    if (!w || !w.clean || st.selected !== 'draft') { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    // only parts that are still in the edit (not trimmed or cut away)
    const segs = (st.prev.tl && st.prev.tl.segs) || [];
    w = { ...w, removed: w.removed.filter(r => segs.some(g => r.end > g.o0 && r.start < g.o1)) };
    const total = w.removed.reduce((s, r) => s + r.end - r.start, 0);
    box.innerHTML = `<div class="ni-head"><span class="ni-key"><i class="k-orig"></i>Before</span><span class="ni-key"><i class="k-clean"></i>After</span><span class="ni-key"><i class="k-rem"></i>Noise removed</span>
      <span class="ni-sum">${w.removed.length ? `${w.removed.length} part${w.removed.length > 1 ? 's' : ''} cleaned (${total.toFixed(1)} s). Click one to hear it, then switch Before / After.` : 'Your voice was left as it is: no clear background noise was found.'}</span></div><div class="ni-chips"></div>`;
    const chips = box.querySelector('.ni-chips');
    w.removed.slice(0, 24).forEach(r => {
      const b = document.createElement('button'); b.className = 'ni-chip';
      b.innerHTML = `<b>${fmtDur(r.start)}</b> −${r.drop} dB`;
      b.title = `Noise reduced by up to ${r.drop} dB between ${r.start.toFixed(1)} s and ${r.end.toFixed(1)} s (original recording)`;
      b.onclick = () => playOrig(r.start);
      chips.appendChild(b);
    });
  }
  // jump to a moment given in ORIGINAL recording time and play it
  async function playOrig(o) {
    const t = st.prev.tl;
    let T = o;
    if (st.selected === 'draft' && t) {
      const seg = t.segs.find(s => o >= s.o0 && o < s.o1);
      if (!seg) { toast('That moment is cut out of this edit.', ''); return; }
      T = t.introDur + seg.m0 + (o - seg.o0) / t.speed;
    }
    await st.prev.seek(Math.max(0, T - 0.3)); st.prev.play();
  }
  window.addEventListener('resize', () => drawAudio());
  function setPill(text, live) { const p = $('#stPill'); p.textContent = text; p.classList.toggle('live', !!live); }

  // ---------- transport ----------
  function onTime(T, total) {
    $('#tNow').textContent = fmtT(T);
    $('#tTotal').textContent = fmtT(total);
    $('#tFrame').textContent = `frame ${Math.round(T * 30)}`;
    $('#tlHead').style.left = `calc(8px + (100% - 16px) * ${total ? T / total : 0} - 1px)`;
    if (tr && tr.on) $('#trimPH').style.left = (tr.D ? (T / tr.D) * 100 : 0) + '%';
  }
  $('#tPlay').onclick = () => st.prev && st.prev.toggle();
  $('#tPrevFrame').onclick = () => st.prev && st.prev.step(-1);
  $('#tNextFrame').onclick = () => st.prev && st.prev.step(1);
  document.addEventListener('keydown', (e) => {
    if (!$('#view-studio').classList.contains('active') || !st.prev) return;
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    if (e.code === 'Space') { e.preventDefault(); st.prev.toggle(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); st.prev.step(e.shiftKey ? -30 : -1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); st.prev.step(e.shiftKey ? 30 : 1); }
  });
  let dragging = false;
  const tl = $('#timeline');
  const seekAt = (x) => { const r = tl.getBoundingClientRect(); st.prev.seek(Math.max(0, Math.min(1, (x - r.left - 8) / (r.width - 16))) * st.prev.total); };
  tl.addEventListener('mousedown', (e) => { if (!st.prev) return; dragging = true; st.prev.pause(); seekAt(e.clientX); });
  $('#tlAudio').addEventListener('click', (e) => {
    // a click on a red (cleaned) part plays it
    const r = e.currentTarget.getBoundingClientRect();
    const T = ((e.clientX - r.left) / r.width) * st.prev.total;
    const o = st.selected === 'draft' ? outToOrig(T) : T;
    const hit = o != null && st.wave && (st.wave.removed || []).find(x => o >= x.start - 0.1 && o <= x.end + 0.1);
    if (hit) { e.stopPropagation(); playOrig(hit.start); }
  });
  window.addEventListener('mousemove', (e) => { if (dragging) seekAt(e.clientX); });
  window.addEventListener('mouseup', () => { dragging = false; });

  function renderTimeline() {
    const main = $('#tlMain'), layers = $('#tlLayers'), legend = $('#tLegend');
    main.innerHTML = ''; layers.innerHTML = ''; legend.innerHTML = '';
    const t = st.prev && st.prev.tl; if (!t || !t.total) return;
    const pct = (x) => (x / t.total * 100) + '%';
    const block = (parent, cls, from, to, label) => {
      const d = document.createElement('div'); d.className = 'tl-block ' + cls;
      d.style.left = pct(from); d.style.width = `calc(${pct(to - from)} - 2px)`;
      if (label) d.title = label;
      d.innerHTML = label ? `<span>${esc(label)}</span>` : '';
      parent.appendChild(d);
    };
    const p = st.selected === 'draft' ? st.project.plan : null;
    if (t.introDur) block(main, 'clip', 0, t.introDur, 'Intro');
    t.segs.forEach((s, i) => block(main, 'rec', t.introDur + s.m0, t.introDur + s.m1, i === 0 ? (p ? 'Recording' : (st.selected === 'original' ? 'Original' : `Version ${st.selected}`)) : ''));
    if (t.outroDur) block(main, 'clip', t.introDur + t.mainDur, t.total, 'Outro');
    if (p) {
      const off = t.introDur, endM = t.mainDur;
      const row = () => { const r = document.createElement('div'); r.className = 'tl-row'; layers.appendChild(r); return r; };
      p.overlays.forEach(o => block(row(), 'ov', off + o.start, off + Math.min(endM, o.end == null ? endM : o.end), '🖼 ' + o.file.name));
      p.texts.forEach(x => block(row(), 'tx', off + x.start, off + Math.min(endM, x.end == null ? endM : x.end), 'T  ' + x.text));
      if (p.music) block(row(), 'mu', off + p.music.start, off + endM, '♪ ' + p.music.file.name);
      // zooms are set on the original recording: show them where they land in the edit
      if ((p.zooms || []).length) {
        const zr = row();
        for (const z of p.zooms) for (const g of t.segs) {
          const a = Math.max(z.start, g.o0), b = Math.min(z.end, g.o1);
          if (b - a > 0.05) block(zr, 'zm', off + g.m0 + (a - g.o0) / t.speed, off + g.m0 + (b - g.o0) / t.speed, `🔍 ${z.scale}×`);
        }
      }
      const items = [];
      if (p.trim.start != null || p.trim.end != null) items.push('trimmed');
      if (p.cuts.length) items.push(`${p.cuts.length} cut${p.cuts.length > 1 ? 's' : ''}`);
      if (p.speed !== 1) items.push(`${p.speed}× speed`);
      if (p.mute.length) items.push('muted parts');
      if (p.fade_in || p.fade_out) items.push('fades');
      if (p.denoise) items.push(`noise removed (${p.denoise})`);
      if (p.normalize) items.push('volume levelled');
      if ((p.zooms || []).length) items.push(`${p.zooms.length} zoom${p.zooms.length > 1 ? 's' : ''}`);
      legend.textContent = items.join(' · ');
    }
    layers.classList.toggle('hidden', !layers.children.length);
  }

  // ---------- versions ----------
  function renderVersions() {
    const box = $('#versions'); box.innerHTML = '';
    const P = st.project; if (!P) return;
    const card = (key, title, sub, thumb, extra) => {
      const c = document.createElement('div');
      c.className = 'v-card' + (st.selected === key ? ' on' : '') + (key === 'draft' ? ' draft' : '');
      c.innerHTML = `<div class="v-thumb">${thumb ? `<img src="${thumb}">` : '<div class="v-live"><span></span>Live</div>'}</div><div class="v-body"><div class="v-title">${esc(title)}</div><div class="v-sub">${esc(sub)}</div></div>`;
      c.onclick = () => select(key);
      if (extra) c.appendChild(extra);
      box.appendChild(c);
    };
    card('original', 'Original', `${fmtDur(P.info.duration)} · as recorded`, P.thumb);
    for (const v of P.versions) {
      const tools = document.createElement('div'); tools.className = 'v-tools';
      tools.innerHTML = `<button title="Save a copy anywhere" class="dl"><svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg></button><button title="Show in folder"><svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></button><button title="Delete version" class="del"><svg viewBox="0 0 24 24"><path d="M4 7h16M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>`;
      tools.children[0].onclick = (e) => { e.stopPropagation(); saveCopy(v.path); };
      tools.children[1].onclick = (e) => { e.stopPropagation(); fc.reveal(v.path); };
      tools.children[2].onclick = async (e) => {
        e.stopPropagation();
        if (await fc.deleteVersion(st.file, v.n)) { P.versions = P.versions.filter(x => x.n !== v.n); if (st.selected === v.n) await select('original'); else renderVersions(); refreshSave(); }
      };
      card(v.n, `Version ${v.n}`, `${fmtDur(v.duration)} · ${v.prompt || v.summary || ''}`, v.exists ? v.thumb : null, tools);
    }
    if (isUnsaved()) card('draft', 'Unsaved edit', 'Live preview of the chat edits', null);
  }

  async function nextN() { return Math.max(1, ...st.project.versions.map(v => v.n)) + 1; }
  async function refreshSave() {
    const b = $('#stSave');
    const n = await nextN();
    if (!isUnsaved()) {
      b.disabled = true;
      const sv = savedAs();
      $('#stSaveLabel').textContent = sv ? `Saved as version ${sv}` : `Save as version ${n}`;
      b.title = sv ? 'Ask the AI for another change to make a new version' : 'Ask the AI for an edit first';
      return;
    }
    b.disabled = st.saving;
    let eta = '';
    try { const r = await fc.renderEstimate(st.file); eta = ` · ~${fmtSecs(r.seconds)}`; } catch { /* */ }
    $('#stSaveLabel').textContent = `Save as version ${n}${eta}`;
    b.title = 'Render this edit to a new MP4 file';
  }
  $('#stSave').onclick = async () => {
    if (st.saving || !isUnsaved()) return;
    st.saving = true; st.prev.pause();
    $('#stSave').disabled = true; $('#saveProgress').classList.remove('hidden'); $('#saveFill').style.width = '0%'; $('#saveText').textContent = 'Saving… 0%';
    const n = await nextN();
    Activity.start(`Saving version ${n}`, 'Preparing the edit');
    try {
      const r = await fc.saveVersion(st.file);
      Activity.done(`Saved version ${r.version.n} (${fmtDur(r.version.duration)})`);
      st.project.versions.push(r.version); st.project.messages = r.messages;
      renderChat();
      toast(`Saved as version ${r.version.n}. The original is unchanged.`, 'ok');
      await select(r.version.n, true);
    } catch (e) {
      Activity.done('Saving failed', false);
      toast(cleanIpcError(e), 'err', 10000);
    } finally {
      st.saving = false; $('#saveProgress').classList.add('hidden'); refreshSave();
    }
  };
  fc.onRenderProgress(({ pct, stage, eta }) => {
    $('#saveFill').style.width = pct + '%'; $('#saveText').textContent = `Saving… ${Math.round(pct)}%`;
    Activity.progress(pct, `${stage || 'Rendering…'} ${Math.round(pct)}%${eta != null ? ` · about ${fmtSecs(eta)} left` : ''}`);
  });

  // ---------- chat ----------
  function renderModel() {
    const s = st.settings; if (!s) return;
    const p = s.providers[s.provider] || {};
    const ok = s.hasKey[s.provider] || s.provider === 'custom';
    $('#chatModel').textContent = `${s.catalog[s.provider].label.replace(/ \(.*\)/, '')} · ${p.model || 'no model'}`;
    $('#noKey').classList.toggle('hidden', ok);
    st.hasKey = ok;
    updateSend();
  }
  $('#goSettings').onclick = () => show('settings');

  const SUGGEST = ['Cut the first 3 seconds', 'Add a fade in and fade out', 'Speed it up to 1.25×', "Show the title 'Product demo' for the first 3 seconds", 'Remove 0:10 to 0:15'];
  function renderChat() {
    const body = $('#chatBody'); body.innerHTML = '';
    const msgs = st.project.messages || [];
    if (!msgs.length) {
      body.innerHTML = `<div class="chat-empty"><div class="spark big"><svg viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" fill="currentColor" stroke="none"/></svg></div><h3>What should we change?</h3><p>Describe the edit in plain words. You'll see it live on the left, then save it as a new version.</p><div class="suggest"></div></div>`;
      const sg = body.querySelector('.suggest');
      SUGGEST.forEach(t => { const b = document.createElement('button'); b.textContent = t; b.onclick = () => { $('#chatInput').value = t; autoGrow(); updateSend(); scheduleEstimate(); $('#chatInput').focus(); }; sg.appendChild(b); });
      return;
    }
    const lastPlanIdx = msgs.map(m => !!m.plan).lastIndexOf(true);
    msgs.forEach((m, i) => {
      const d = document.createElement('div');
      if (m.role === 'suggestions') { body.appendChild(suggestionCard(m, i)); return; }
      if (m.role === 'user') { d.className = 'msg user'; d.innerHTML = `<div class="bubble"></div>`; d.firstChild.textContent = m.text; }
      else if (m.role === 'note') { d.className = 'msg note'; d.innerHTML = `<span>${m.version ? '✓ ' : ''}${esc(m.text)}</span>`; }
      else if (m.error) {
        d.className = 'msg ai error';
        d.innerHTML = `<div class="avatar">!</div><div class="content"><b>That edit didn't work</b><p></p><div class="row gap"><button class="btn ghost sm retry">Try again</button><button class="btn ghost sm logbtn">Open log</button></div></div>`;
        d.querySelector('p').textContent = m.error;
        d.querySelector('.retry').onclick = () => { const u = [...msgs.slice(0, i)].reverse().find(x => x.role === 'user'); if (u) send(u.text); };
        d.querySelector('.logbtn').onclick = () => fc.openLog();
      } else {
        d.className = 'msg ai';
        const steps = (m.steps || []).map(s => `<li>${esc(s)}</li>`).join('');
        const uns = (m.unsupported || []).map(s => `<div class="unsup">Not done: ${esc(s)}</div>`).join('');
        const meta = m.usage ? `${(m.usage.input + m.usage.output).toLocaleString()} tokens · ${fmtMoney(m.cost || 0)} · ${(m.seconds || 0).toFixed(1)} s` : '';
        d.innerHTML = `<div class="avatar"><svg viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" fill="currentColor" stroke="none"/></svg></div><div class="content"><p class="reply"></p>${steps ? `<details ${i === lastPlanIdx ? 'open' : ''}><summary>What changed</summary><ul>${steps}</ul></details>` : ''}${uns}<div class="meta">${meta}${i !== lastPlanIdx && m.plan ? ' · <button class="link restore">Go back to this edit</button>' : ''}</div></div>`;
        d.querySelector('.reply').textContent = m.text;
        const r = d.querySelector('.restore');
        if (r) r.onclick = async () => {
          const res = await fc.setPlan(st.file, m.plan, 'Went back to an earlier edit');
          st.project.plan = res.plan; st.project.messages = res.messages;
          renderChat(); renderVersions(); refreshSave(); renderTools();
          const sv = savedAs(); await select(sv || (isUnsaved() ? 'draft' : 'original'), true);
        };
      }
      body.appendChild(d);
    });
    if (st.sending) { const t = document.createElement('div'); t.className = 'msg ai thinking'; t.innerHTML = '<div class="avatar"><svg viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" fill="currentColor" stroke="none"/></svg></div><div class="dots"><i></i><i></i><i></i><span>Planning your edit…</span></div>'; body.appendChild(t); }
    body.scrollTop = body.scrollHeight;
  }

  function updateSend() { $('#chatSend').disabled = st.sending || !st.hasKey || !$('#chatInput').value.trim(); }
  function autoGrow() { const t = $('#chatInput'); t.style.height = 'auto'; t.style.height = Math.min(160, t.scrollHeight) + 'px'; }
  $('#chatInput').addEventListener('input', () => { autoGrow(); updateSend(); scheduleEstimate(); });
  $('#chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!$('#chatSend').disabled) send(); } });
  $('#chatSend').onclick = () => send();

  function scheduleEstimate() { clearTimeout(st.estTimer); st.estTimer = setTimeout(estimate, 400); }
  async function estimate() {
    const text = $('#chatInput').value.trim(), el = $('#chatEstimate');
    if (!text || !st.file) { el.textContent = ''; return; }
    try {
      const e = await fc.estimate(st.file, text);
      const k = (n) => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : n;
      el.textContent = `≈ ${k(e.tokensIn + e.tokensOut)} tokens · ${fmtMoney(e.cost)} · ~${fmtSecs(e.aiSeconds)}`;
      el.title = `~${e.tokensIn} in + ~${e.tokensOut} out with ${e.model}. Saving a version then takes ~${fmtSecs(e.renderSeconds)} on this PC.`;
    } catch { el.textContent = ''; }
  }

  async function send(textArg) {
    const text = (textArg || $('#chatInput').value).trim();
    if (!text || st.sending) return;
    st.sending = true; updateSend();
    if (!textArg) { $('#chatInput').value = ''; autoGrow(); $('#chatEstimate').textContent = ''; }
    st.project.messages.push({ role: 'user', text, at: Date.now() });
    renderChat();
    const sset = st.settings, prov = sset ? sset.catalog[sset.provider].label.replace(/ \(.*\)/, '') : 'the AI';
    Activity.start(`Asking ${prov} for an edit plan`, ((sset && sset.providers[sset.provider].model) || '') + (st.project.vision ? ` · with ${st.project.visionFrames} snapshots of the video` : ''));
    try {
      const r = await fc.chat(st.file, text);
      const last = r.messages[r.messages.length - 1];
      if (last && last.error) Activity.done('The AI could not make that edit', false);
      else Activity.done('Edit ready: playing the live preview');
      st.project.messages = r.messages;
      const before = JSON.stringify(serialize(st.project.plan));
      st.project.plan = r.plan;
      st.sending = false;
      renderChat(); renderVersions(); refreshSave(); renderTools(); renderPlus();
      if (JSON.stringify(serialize(r.plan)) !== before && isUnsaved()) await select('draft', true);
    } catch (e) {
      st.sending = false;
      Activity.done('The request failed', false);
      st.project.messages.push({ role: 'assistant', error: cleanIpcError(e), at: Date.now() });
      renderChat();
    }
    updateSend();
  }

  $('#chatNew').onclick = async () => {
    if (!st.file) return;
    if (st.project.messages.length && !confirm('Start over? This clears the chat and the unsaved edit. Saved versions stay.')) return;
    await fc.clearChat(st.file);
    st.project.messages = []; st.project.plan = null;
    renderChat(); renderVersions(); refreshSave(); renderTools();
    if (st.selected === 'draft') await select('original');
  };

  // ---------- attachments ----------
  function renderChips() {
    const box = $('#attChips'); box.innerHTML = '';
    for (const a of st.project.attachments) {
      const c = document.createElement('span'); c.className = 'chip';
      const icon = { image: '🖼', audio: '♪', video: '▶' }[a.kind] || '';
      c.innerHTML = `<span class="k">${icon}</span><span class="n"></span><button title="Remove">×</button>`;
      c.querySelector('.n').textContent = a.name;
      c.title = a.kind + (a.duration ? ` · ${fmtDur(a.duration)}` : a.width ? ` · ${a.width}×${a.height}` : '') + ' — mention it by name in your request';
      c.querySelector('button').onclick = async () => { st.project.attachments = await fc.removeAttachment(st.file, a.name); renderChips(); scheduleEstimate(); };
      box.appendChild(c);
    }
  }
  async function doAttach() {
    const r = await fc.addAttachments(st.file);
    if (r.attachments) st.project.attachments = r.attachments;
    r.skipped.forEach(s => toast(s, 'err'));
    renderChips(); scheduleEstimate();
    if (r.added.length) {
      const t = $('#chatInput');
      if (!t.value.trim()) { t.value = `Use ${r.added.join(' and ')} `; autoGrow(); updateSend(); }
      t.focus();
    }
  }

  // ---------- "+" menu: files, brand parts, AI sees the video ----------
  const partsOf = (p) => ({
    logo: !!p && p.overlays.some(o => o.file && o.file.name === 'brand-logo.png'),
    intro: !!p && !!p.intro && p.intro.name === 'brand-intro.png',
    outro: !!p && !!p.outro && p.outro.name === 'brand-outro.png',
    titles: !!p && p.texts.length > 0 && p.texts.every(t => !!t.box_color)
  });
  function renderPlus() {
    const P = st.project; if (!P) return;
    const parts = partsOf(P.plan), b = P.brand || {};
    const avail = { logo: !!P.hasBrandLogo, intro: !!b.introUrl, outro: !!b.outroUrl, titles: !!(P.plan && P.plan.texts.length) };
    document.querySelectorAll('#plusMenu .pm-item[data-part]').forEach(el => {
      const k = el.dataset.part;
      el.classList.toggle('on', !!parts[k]);
      el.disabled = !avail[k] && !parts[k];
      el.title = el.disabled ? (k === 'titles' ? 'Add a title first' : 'Set up your logo and cards in Settings > Brand') : '';
    });
    $('#pmBrandDot').style.background = (b.colors && b.colors.primary) || '#ccc';
    $('#pmLogoSub').textContent = P.hasBrandLogo ? `Your logo, ${b.watermark.position.replace('-', ' ')}, ${b.watermark.width_pct}% wide` : 'Add your logo in Settings > Brand';
    $('#pmVision').classList.toggle('on', !!P.vision);
    $('#pmVisionSub').textContent = `Sends ${P.visionFrames} snapshots${P.hasTranscript ? ' and the transcript' : ''} with each request, so it can find what is on screen`;
    $('#visionChip').classList.toggle('on', !!P.vision);
    const prov = st.settings ? st.settings.catalog[st.settings.provider].label.replace(/ \(.*\)/, '') : 'your AI provider';
    $('#composerFoot').textContent = P.vision
      ? `Sees video is on: ${P.visionFrames} snapshots of the video go to ${prov} with each request. Edits preview live; nothing is saved until you press Save.`
      : 'The AI gets your words and file names only (it cannot see the video). Edits preview live; nothing is saved until you press Save.';
  }
  const plusMenu = $('#plusMenu');
  $('#chatPlus').onclick = (e) => { e.stopPropagation(); renderPlus(); plusMenu.classList.toggle('hidden'); };
  document.addEventListener('click', (e) => { if (!plusMenu.contains(e.target)) plusMenu.classList.add('hidden'); });
  $('#pmAttach').onclick = () => { plusMenu.classList.add('hidden'); doAttach(); };
  $('#pmBrandSetup').onclick = () => { plusMenu.classList.add('hidden'); show('settings'); };
  document.querySelectorAll('#plusMenu .pm-item[data-part]').forEach(el => el.onclick = async () => {
    const part = el.dataset.part, on = !partsOf(st.project.plan)[part];
    plusMenu.classList.add('hidden');
    try { await afterPlanChange(await fc.brandPart(st.file, part, on)); Activity.done(`${on ? 'Added' : 'Removed'} ${el.querySelector('b').textContent.toLowerCase()}`); }
    catch (e) { toast(cleanIpcError(e), 'err'); }
  });
  $('#pmBrandTitle').onclick = () => {
    plusMenu.classList.add('hidden');
    const t = $('#chatInput'); t.value = "Add the title '' in my brand colours for the first 3 seconds"; autoGrow(); updateSend();
    t.focus(); t.setSelectionRange(15, 15);
  };
  async function toggleVision() {
    st.project.vision = await fc.setVision(st.file, !st.project.vision);
    renderPlus(); scheduleEstimate();
    toast(st.project.vision ? 'The AI will see snapshots of the video with each request.' : 'The AI will only get your words from now on.', '');
  }
  $('#pmVision').onclick = () => { plusMenu.classList.add('hidden'); toggleVision(); };
  $('#visionChip').onclick = toggleVision;

  // ---------- tools: noise removal, before/after, brand ----------
  function renderTools() {
    const p = st.project && st.project.plan;
    const lvl = (p && p.denoise) || '';
    document.querySelectorAll('#toolNoise button').forEach(b => b.classList.toggle('on', b.dataset.v === lvl));
    $('#toolAB').classList.toggle('hidden', !lvl);
    $('#toolAB').textContent = st.before ? 'Hearing: before' : 'Hearing: after';
    $('#toolAB').classList.toggle('before', st.before);
    const can = st.project && st.project.hasBrandLogo;
    $('#toolBrand').checked = hasBrand();
    $('#toolBrand').disabled = !can;
    $('#toolBrandWrap').title = can ? 'Your logo watermark, brand cards and title colours' : 'Add your logo in Settings > Brand to use this';
    $('#toolBrandWrap').classList.toggle('disabled', !can);
    const b = st.project && st.project.brand;
    $('#brandDot').style.background = b ? b.colors.primary : '#ccc';
  }
  async function afterPlanChange(r, autoplay = true) {
    st.project.plan = r.plan; st.project.messages = r.messages;
    renderChat(); renderVersions(); refreshSave(); renderTools(); renderPlus();
    const sv = savedAs();
    await select(isUnsaved() ? 'draft' : (sv || 'original'), autoplay);
  }
  document.querySelectorAll('#toolNoise button').forEach(b => b.onclick = async () => {
    if (!st.file) return;
    const level = b.dataset.v || null;
    if (((st.project.plan && st.project.plan.denoise) || null) === level) return;
    st.before = false;
    try { await afterPlanChange(await fc.setDenoise(st.file, level)); } catch (e) { toast(cleanIpcError(e), 'err'); }
    if (!level) Activity.done('Noise removal turned off: original voice');
  });
  $('#toolAB').onclick = async () => {
    st.before = !st.before; renderTools();
    const T = st.prev.T, playing = st.prev.playing;
    await select('draft');
    await st.prev.seek(T); if (playing) st.prev.play();
  };
  $('#toolBrand').onchange = async (e) => {
    try { await afterPlanChange(await fc.setBrand(st.file, e.target.checked)); }
    catch (err) { e.target.checked = !e.target.checked; toast(cleanIpcError(err), 'err'); }
  };

  // ---------- trim ----------
  const tr = { on: false, start: 0, end: 0, D: 0, drag: null };
  function trimRender() {
    const D = tr.D || 1, pct = (x) => (x / D * 100) + '%';
    $('#trimOutL').style.width = pct(tr.start);
    $('#trimOutR').style.left = pct(tr.end); $('#trimOutR').style.width = pct(D - tr.end);
    $('#trimKeep').style.left = pct(tr.start); $('#trimKeep').style.width = pct(tr.end - tr.start);
    $('#trimHL').style.left = pct(tr.start); $('#trimHR').style.left = pct(tr.end);
    $('#trimStartT').textContent = fmtT(tr.start); $('#trimEndT').textContent = fmtT(tr.end);
    $('#trimLenT').textContent = fmtT(tr.end - tr.start);
  }
  async function trimOpen() {
    if (!st.file) return;
    st.prev.pause();
    const p = st.project.plan, D = st.project.info.duration;
    tr.D = D; tr.start = p && p.trim.start != null ? p.trim.start : 0; tr.end = p && p.trim.end != null ? p.trim.end : D;
    tr.on = true;
    $('#trimPanel').classList.remove('hidden'); $('#toolTrim').classList.add('active');
    await select('original'); setPill('Trimming · original recording');
    await st.prev.seek(tr.start);
    trimRender();
  }
  async function trimClose() {
    tr.on = false;
    $('#trimPanel').classList.add('hidden'); $('#toolTrim').classList.remove('active');
  }
  $('#toolTrim').onclick = () => (tr.on ? trimCancel() : trimOpen());
  async function trimCancel() { await trimClose(); await select(isUnsaved() ? 'draft' : (savedAs() || 'original')); }
  $('#trimCancel').onclick = trimCancel;
  $('#trimReset').onclick = () => { tr.start = 0; tr.end = tr.D; trimRender(); };
  $('#trimSetStart').onclick = () => { const T = st.prev.T; if (T >= tr.end - 0.5) return toast('The start must be at least half a second before the end.', 'err'); tr.start = T; trimRender(); };
  $('#trimSetEnd').onclick = () => { const T = st.prev.T; if (T <= tr.start + 0.5) return toast('The end must be at least half a second after the start.', 'err'); tr.end = T; trimRender(); };
  const trimBar = $('#trimBar');
  const tAt = (x) => { const r = trimBar.getBoundingClientRect(); return Math.max(0, Math.min(1, (x - r.left) / r.width)) * tr.D; };
  $('#trimHL').addEventListener('mousedown', (e) => { e.stopPropagation(); tr.drag = 'l'; st.prev.pause(); });
  $('#trimHR').addEventListener('mousedown', (e) => { e.stopPropagation(); tr.drag = 'r'; st.prev.pause(); });
  trimBar.addEventListener('mousedown', (e) => { st.prev.pause(); st.prev.seek(tAt(e.clientX)); });
  window.addEventListener('mousemove', (e) => {
    if (!tr.drag) return;
    const t = tAt(e.clientX);
    if (tr.drag === 'l') tr.start = Math.min(t, tr.end - 0.5); else tr.end = Math.max(t, tr.start + 0.5);
    trimRender();
    st.prev.seek(tr.drag === 'l' ? tr.start : Math.max(0, tr.end - 1 / 30)); // show the exact frame
  });
  window.addEventListener('mouseup', () => { tr.drag = null; });
  $('#trimApply').onclick = async () => {
    const D = tr.D;
    const plan = serialize(st.project.plan) || { trim: { start: null, end: null }, cuts: [], mute: [], speed: 1, volume: 1, fade_in: 0, fade_out: 0, intro: null, outro: null, music: null, overlays: [], texts: [], steps: [], unsupported: [], denoise: null, normalize: false, summary: '' };
    plan.trim = { start: tr.start > 0.02 ? +tr.start.toFixed(3) : null, end: tr.end < D - 0.02 ? +tr.end.toFixed(3) : null };
    plan.steps = [`Trim to ${fmtT(tr.start)} – ${fmtT(tr.end)}`];
    plan.summary = plan.summary || 'Trimmed';
    await trimClose();
    try {
      await afterPlanChange(await fc.setPlan(st.file, plan, plan.trim.start == null && plan.trim.end == null ? 'Trim removed' : `Trimmed to ${fmtT(tr.start)} – ${fmtT(tr.end)} (${fmtT(tr.end - tr.start)})`));
      Activity.done(isUnsaved() ? 'Trim applied: press Save to keep it as a new version' : 'Trim applied');
    } catch (e) { toast(cleanIpcError(e), 'err'); }
  };

  // ---------- Auto edit ----------
  const ae = { info: null };
  async function aeRefresh() {
    let i = await fc.autoEditInfo(st.file, { useFrames: $('#aeFrames').checked, useAudio: $('#aeAudio').checked });
    // no key (or audio not possible): untick what can't be used, then estimate what will really run
    if (!i.hasKey) { $('#aeFrames').checked = false; $('#aeAudio').checked = false; }
    if (!(i.hasKey && i.audioSupported && i.hasAudio)) $('#aeAudio').checked = false;
    i = ae.info = await fc.autoEditInfo(st.file, { useFrames: $('#aeFrames').checked, useAudio: $('#aeAudio').checked });
    const prov = i.providerLabel.replace(/ \(.*\)/, '');
    $('#aeFrames').disabled = !i.hasKey; $('#aeFramesWrap').classList.toggle('off', !i.hasKey);
    $('#aeFramesText').textContent = i.hasKey ? `Sends ${i.frames} snapshots to ${prov} with your key` : 'Add an AI key in Settings to use this';
    const audioOk = i.hasKey && i.audioSupported && i.hasAudio;
    $('#aeAudio').disabled = !audioOk; if (!audioOk) $('#aeAudio').checked = false;
    $('#aeAudioWrap').classList.toggle('off', !audioOk);
    $('#aeAudioText').textContent = !i.hasAudio ? 'This recording has no audio' : !i.hasKey ? 'Add an AI key in Settings to use this'
      : i.audioSupported ? `Sends the voice audio to ${prov} with your key` : `${prov} can't take audio here; use Google Gemini or OpenAI for this`;
    const k = (n) => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : n;
    $('#aeEst').innerHTML = i.cloud
      ? `<b>Estimate</b> ≈ ${k(i.cloud.tokensIn + i.cloud.tokensOut)} tokens · ${fmtMoney(i.cloud.cost)} · ~${fmtSecs(i.localSeconds + i.cloud.seconds)}<br><span>Snapshots${i.cloud.audio ? ' and audio' : ''} go to ${esc(prov)} (${esc(i.cloud.model)}). The video file itself is never uploaded.</span>`
      : `<b>On this PC only</b> · free · ~${fmtSecs(i.localSeconds)}<br><span>Nothing leaves your computer.</span>`;
  }
  $('#toolAuto').onclick = async () => {
    if (!st.file) return;
    if (Jobs.running(st.file)) return toast('Auto edit is already analysing this video. It keeps going in the background; the result appears in the chat.', '', 7000);
    st.prev.pause();
    $('#autoSetup').classList.remove('hidden'); $('#autoRun').classList.add('hidden');
    $('#aeFrames').checked = true; $('#aeAudio').checked = true;
    $('#autoModal').classList.remove('hidden');
    await aeRefresh();
  };
  $('#aeFrames').onchange = aeRefresh; $('#aeAudio').onchange = aeRefresh;
  $('#aeCancel').onclick = () => $('#autoModal').classList.add('hidden');

  // Auto edit runs in the background, one job per video: the rest of the app stays usable.
  const Jobs = (() => {
    const jobs = new Map(); // file -> { name, pct, text, state: 'run' | 'done' | 'err' }
    const studioOn = (file) => st.file === file && $('#view-studio').classList.contains('active');
    function render() {
      const box = $('#bgJobs'); box.innerHTML = '';
      for (const [file, j] of jobs) {
        const b = document.createElement('button');
        b.className = 'bg-job ' + (j.state === 'run' ? '' : j.state);
        b.innerHTML = `<div class="bj-top">${j.state === 'run' ? '<div class="spinner sm"></div>' : j.state === 'done' ? '<span style="color:var(--ok)">✓</span>' : '<span>!</span>'}<span class="bj-t"></span></div><div class="bj-name"></div><div class="bj-bar"><i style="width:${Math.max(3, j.pct)}%"></i></div>`;
        b.querySelector('.bj-t').textContent = j.state === 'run' ? `Auto edit · ${Math.round(j.pct)}%` : j.state === 'done' ? 'Suggestions ready' : 'Auto edit failed';
        b.querySelector('.bj-name').textContent = j.name;
        b.title = j.state === 'run' ? `${j.text}\nClick to open this video` : j.state === 'done' ? 'Click to review the suggestions' : (j.text || '');
        b.onclick = () => openJob(file);
        box.appendChild(b);
      }
      autoBtn();
    }
    function autoBtn() {
      const b = $('#toolAuto'); if (!b) return;
      const j = st.file && jobs.get(st.file);
      const running = j && j.state === 'run';
      b.classList.toggle('busy', !!running);
      b.lastChild.textContent = running ? `Analysing… ${Math.round(j.pct)}%` : 'Auto edit';
    }
    async function openJob(file) {
      const j = jobs.get(file);
      if (j && j.state !== 'run') { jobs.delete(file); render(); }
      if (!studioOn(file)) await open(file);
      const body = $('#chatBody'); body.scrollTop = body.scrollHeight;
    }
    fc.onAutoEditProgress(({ file, pct, text }) => {
      const j = jobs.get(file); if (!j || j.state !== 'run') return;
      j.pct = pct; j.text = text; render();
      if (studioOn(file)) Activity.progress(pct, `${text} ${Math.round(pct)}%`);
    });
    async function run(file, name, opts) {
      jobs.set(file, { name, pct: 0, text: 'Starting…', state: 'run' }); render();
      if (studioOn(file)) Activity.start('Auto edit is analysing this video', 'Runs in the background: you can keep working or leave this screen');
      try {
        const r = await fc.autoEdit(file, opts);
        const j = jobs.get(file); if (j) { j.state = 'done'; j.pct = 100; }
        const last = r.messages[r.messages.length - 1];
        const n = last && last.items ? last.items.length : 0;
        if (st.file === file) { st.project.messages = r.messages; renderChat(); }
        if (studioOn(file)) {
          Activity.done(n ? `Auto edit found ${n} suggestion${n > 1 ? 's' : ''}: tick what you want, then Apply` : 'Auto edit found nothing to fix');
          jobs.delete(file); const body = $('#chatBody'); body.scrollTop = body.scrollHeight;
        } else {
          toast(`Auto edit for "${name}" is ready: ${n ? `${n} suggestion${n > 1 ? 's' : ''}` : 'nothing to fix'}.`, 'ok', 15000, [{ label: 'Review', fn: () => openJob(file) }]);
        }
        if (last && last.aiError) toast('AI review: ' + last.aiError, 'err', 9000);
      } catch (e) {
        const msg = cleanIpcError(e);
        const j = jobs.get(file); if (j) { j.state = 'err'; j.text = msg; }
        if (studioOn(file)) Activity.done('Auto edit failed', false);
        toast(`Auto edit for "${name}" failed: ${msg}`, 'err', 12000);
      }
      render();
    }
    return { run, render, autoBtn, running: (file) => { const j = jobs.get(file); return !!j && j.state === 'run'; } };
  })();
  window.FaceCastJobs = Jobs;

  $('#aeRun').onclick = () => {
    const file = st.file, name = st.project.name;
    const opts = { useFrames: $('#aeFrames').checked && !$('#aeFrames').disabled, useAudio: $('#aeAudio').checked && !$('#aeAudio').disabled };
    $('#autoModal').classList.add('hidden');
    Jobs.run(file, name, opts);
  };

  function suggestionCard(m, index) {
    const d = document.createElement('div'); d.className = 'msg ai sugg';
    const applied = Array.isArray(m.applied);
    const doable = m.items.filter(i => i.action.type !== 'none');
    d.innerHTML = `<div class="avatar"><svg viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" fill="currentColor" stroke="none"/></svg></div>
      <div class="content"><div class="sug-card"><div class="sug-head"><b>${m.items.length ? `Auto edit found ${m.items.length} suggestion${m.items.length > 1 ? 's' : ''}` : 'Auto edit found nothing to fix'}</b>${m.saves > 0.5 ? `<span class="sug-save">saves ~${fmtSecs(m.saves)}</span>` : ''}</div>
      ${m.summary ? `<p class="sug-sum"></p>` : ''}${m.aiError ? `<div class="unsup">AI review skipped: ${esc(m.aiError)}</div>` : ''}
      <div class="sug-list"></div>
      <div class="sug-foot"></div></div>
      <div class="meta">${m.usedAI ? `${((m.usage.input || 0) + (m.usage.output || 0)).toLocaleString()} tokens · ${fmtMoney(m.cost || 0)} · ` : 'On this PC · '}${(m.seconds || 0).toFixed(1)} s</div></div>`;
    if (m.summary) d.querySelector('.sug-sum').textContent = m.summary;
    const list = d.querySelector('.sug-list');
    m.items.forEach(it => {
      const row = document.createElement('label');
      const tip = it.action.type === 'none';
      const done = applied && m.applied.includes(it.id);
      row.className = 'sug' + (tip ? ' tip' : '') + (done ? ' done' : '');
      row.innerHTML = `${tip ? '<span class="sug-tipicon">i</span>' : `<input type="checkbox" ${it.checked ? 'checked' : ''} ${applied ? 'disabled' : ''} data-id="${it.id}">`}
        <div class="sug-body"><div class="sug-title"><span class="t"></span><span class="src ${it.source}">${tip ? 'Tip' : it.source === 'ai' ? 'AI' : 'PC'}</span>${done ? '<span class="src ok">Applied</span>' : ''}</div><div class="sug-reason"></div></div>
        ${it.at != null ? `<button class="time-chip" title="Show this moment">${fmtDur(it.at)}</button>` : ''}`;
      row.querySelector('.t').textContent = it.title;
      row.querySelector('.sug-reason').textContent = it.reason;
      const chip = row.querySelector('.time-chip');
      if (chip) chip.onclick = async (e) => { e.preventDefault(); await select('original'); await st.prev.seek(it.at); };
      list.appendChild(row);
    });
    const foot = d.querySelector('.sug-foot');
    if (applied) foot.innerHTML = `<span class="applied">✓ Applied ${m.applied.length} change${m.applied.length === 1 ? '' : 's'}. Preview on the left, then save a version.</span>`;
    else if (doable.length) {
      const btn = document.createElement('button'); btn.className = 'btn red sm';
      const upd = () => { const n = list.querySelectorAll('input:checked').length; btn.textContent = n ? `Apply ${n} change${n > 1 ? 's' : ''}` : 'Select changes to apply'; btn.disabled = !n; };
      list.addEventListener('change', upd); upd();
      btn.onclick = async () => {
        const ids = [...list.querySelectorAll('input:checked')].map(i => i.dataset.id);
        btn.disabled = true; btn.textContent = 'Applying…';
        try { await afterPlanChange(await fc.applySuggestions(st.file, index, ids)); toast('Suggestions applied. Check the preview, then save a version.', 'ok'); }
        catch (e) { toast(cleanIpcError(e), 'err'); upd(); }
      };
      foot.appendChild(btn);
    }
    return d;
  }

  // ---------- header actions ----------
  $('#stBack').onclick = () => show('library');
  $('#stSaveCopy').onclick = () => {
    if (!st.file) return;
    if (st.selected === 'original') return saveCopy(st.file);
    if (st.selected === 'draft') {
      return toast('This edit is not saved yet. Save it as a version first, then save a copy of that version.', '', 9000, isUnsaved() ? [{ label: 'Save version', fn: () => $('#stSave').click() }] : []);
    }
    const v = st.project.versions.find(x => x.n === st.selected);
    if (v) saveCopy(v.path);
  };
  $('#stReveal').onclick = () => st.file && fc.reveal(st.file);
  $('#stRename').onclick = async () => {
    const name = await ask('Rename recording', st.project.name);
    if (!name || name === st.project.name) return;
    st.prev.pause();
    try { const p = await fc.rename(st.file, name); await open(p); } catch (e) { toast(cleanIpcError(e), 'err'); }
  };
  $('#stDelete').onclick = async () => {
    st.prev.pause();
    if (await fc.remove(st.file)) { toast('Moved to the Recycle Bin', 'ok'); show('library'); }
  };

  return { open, leave, refreshSettings: async () => { st.settings = await fc.getSettings(); renderModel(); } };
})();
window.Studio = Studio;
