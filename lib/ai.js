// AI prompt editing: the model never sees the video. It gets a text description
// of the recording and attachments, and returns a JSON edit plan that FFmpeg renders locally.
const path = require('path');
const settingsMod = require('./settings');

const SYSTEM_PROMPT = `You are the edit planner inside FaceCast Recorder, a desktop screen recorder.
You cannot see or hear the video. You get its length and size, the user's attached files, the CURRENT edit plan
(what is already applied), the user's earlier requests, and a new request.
Return the COMPLETE updated plan: keep everything from the current plan that the new request does not change,
and change or add only what is asked. "Undo the music" means remove music, and so on.
Reply with ONE JSON object and nothing else, using exactly this shape (omit nothing, use null or [] when unused):

{
  "reply": "one or two friendly sentences to the user saying what you changed (or why you could not)",
  "summary": "one short sentence describing the whole edit as it now stands",
  "steps": ["plain-language step the app will perform", "..."],
  "trim": { "start": number|null, "end": number|null },
  "cuts": [ { "start": number, "end": number } ],
  "mute": [ { "start": number, "end": number } ],
  "speed": number,
  "volume": number,
  "fade_in": number,
  "fade_out": number,
  "intro": "attachment file name" | null,
  "outro": "attachment file name" | null,
  "music": { "file": "attachment file name", "volume": number, "start": number, "fade_in": number, "fade_out": number, "loop": boolean, "duck": boolean } | null,
  "overlays": [ { "file": "attachment file name", "start": number, "end": number|null, "position": "top-left|top-right|bottom-left|bottom-right|center", "width_pct": number, "opacity": number } ],
  "texts": [ { "text": "string", "start": number, "end": number|null, "position": "top|center|bottom", "size_pct": number, "color": "white|black|yellow|#RRGGBB", "box": boolean, "box_color": "#RRGGBB"|null } ],
  "denoise": null | "light" | "medium" | "strong",
  "normalize": boolean,
  "zooms": [ { "start": number, "end": number, "x": number, "y": number, "scale": number } ],
  "unsupported": ["anything requested that this plan cannot do"]
}

Rules:
- All times are in seconds.
- trim, cuts, mute and zooms use the ORIGINAL recording timeline.
- zooms: smooth zoom in on a point of the screen and back out. x and y are the point to zoom on, as fractions of the frame
  (0,0 = top-left, 1,1 = bottom-right). scale is how far in (1.3 = gentle, 2 = strong, max 3). Zooms must not overlap and
  should last at least 1.5 s. If snapshots of the video are attached, use them to find where things are on screen
  (buttons, menus, text) at those times; otherwise zoom on the centre and say so in "reply".
- overlays, texts and music use the EDITED main recording timeline (after trim, cuts and speed, not counting any intro). end null means until the end.
- speed between 0.5 and 2 (1 = unchanged). volume is a multiplier for the recording's own audio (1 = unchanged, 0 = silent, max 4).
- music volume between 0 and 1 (background music is usually 0.08-0.2). duck=true lowers the music while the speaker talks.
- overlay width_pct is the image width as a percentage of the video width (5-100). opacity 0-1.
- text size_pct is the text height as a percentage of video height (2-15).
- intro and outro must be attached video or image files. Images become 3-second slides.
- Only use attachment names exactly as listed. Never invent files.
- If the request needs to see or hear the content (e.g. "remove where I cough", "zoom on the button"), you cannot do it: add it to "unsupported" and explain briefly.
- Keep every time inside the video length.
- "denoise" removes background noise from the voice (medium is a good default). "normalize" evens out the loudness.
- Brand files may be listed as attachments: brand-logo.png (watermark logo), brand-intro.png and brand-outro.png (3-second cards).
  "Add my logo/watermark" means an overlay of brand-logo.png; "brand colours" means texts with the brand text colour and box_color = brand primary.`;

const IMAGE_TOKENS = { anthropic: 200, openai: 85, gemini: 258, custom: 85 };

function fmtTime(s) {
  s = Math.max(0, s || 0);
  const m = Math.floor(s / 60), r = (s - m * 60);
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
}

function buildUserMessage({ info, file, prompt, attachments, currentPlan, history, brand }) {
  const lines = [];
  lines.push(`Recording: "${path.basename(file)}"`);
  lines.push(`Length: ${info.duration.toFixed(1)} s (${fmtTime(info.duration)}), size ${info.width}x${info.height}, ${info.hasAudio ? 'has voice audio' : 'no audio'}.`);
  if (attachments && attachments.length) {
    lines.push('Attached files:');
    for (const a of attachments) {
      const bits = [a.kind];
      if (a.duration) bits.push(`${a.duration} s`);
      if (a.width) bits.push(`${a.width}x${a.height}`);
      if (a.kind === 'video') bits.push(a.hasAudio ? 'with audio' : 'no audio');
      lines.push(`- ${a.name} (${bits.join(', ')})`);
    }
  } else {
    lines.push('Attached files: none.');
  }
  if (brand && (brand.name || brand.hasLogo)) {
    lines.push(`Brand: ${brand.name || 'unnamed'}; primary ${brand.colors.primary}, accent ${brand.colors.accent}, text ${brand.colors.text}; watermark ${brand.watermark.position}, ${brand.watermark.width_pct}% wide.`);
  }
  lines.push('');
  lines.push('Current edit plan (already applied):');
  lines.push(currentPlan ? JSON.stringify(compactPlan(currentPlan)) : 'none (the original recording, unedited)');
  if (history && history.length) {
    lines.push('');
    lines.push('Earlier requests, oldest first:');
    history.slice(-6).forEach(h => lines.push('- ' + String(h).slice(0, 300)));
  }
  lines.push('');
  lines.push('New request:');
  lines.push(String(prompt || '').trim());
  return lines.join('\n');
}

// Smaller JSON for the prompt: drop empty fields.
function compactPlan(p) {
  const o = {};
  for (const [k, v] of Object.entries(p)) {
    if (k === 'steps' || k === 'unsupported' || k === 'reply') continue;
    if (v == null || (Array.isArray(v) && !v.length)) continue;
    if (k === 'trim' && v.start == null && v.end == null) continue;
    if ((k === 'speed' || k === 'volume') && v === 1) continue;
    if ((k === 'fade_in' || k === 'fade_out') && !v) continue;
    o[k] = v;
  }
  return o;
}

function providerConfig(s) {
  const p = s.provider;
  const cfg = s.providers[p] || {};
  return { provider: p, model: cfg.model || settingsMod.PROVIDERS[p].model, priceIn: Number(cfg.priceIn) || 0, priceOut: Number(cfg.priceOut) || 0 };
}

// Rough count: ~4 characters per token for English text and JSON.
const approxTokens = (text) => Math.ceil(text.length / 4);

function estimate({ info, file, prompt, attachments, settings, currentPlan, history, brand, frameCount, transcriptChars }) {
  const user = buildUserMessage({ info, file, prompt, attachments, currentPlan, history, brand });
  const pcfg = providerConfig(settings);
  const tokensIn = approxTokens(SYSTEM_PROMPT) + approxTokens(user) + 12 + (frameCount || 0) * ((IMAGE_TOKENS[pcfg.provider] || 200) + 12) + Math.ceil((transcriptChars || 0) / 4);
  const n = (attachments || []).length;
  const tokensOut = Math.min(2000, 400 + 80 * n);
  const pc = providerConfig(settings);
  const cost = (tokensIn * pc.priceIn + tokensOut * pc.priceOut) / 1e6;

  // Time: AI latency + render estimate (learned per output height).
  const aiSeconds = 3 + tokensOut / 80;
  const outH = Math.min(info.height || 1080, 2160);
  const factors = settingsMod.renderFactors();
  const key = String(settingsMod.nearestHeight(outH));
  const f = factors[key];
  let outSeconds = info.duration;
  for (const a of attachments || []) if (a.kind === 'video' && a.duration) outSeconds += Math.min(a.duration, 30) * 0.5; // maybe used as intro/outro
  const complexity = 1 + 0.12 * (attachments || []).filter(a => a.kind === 'image').length + ((attachments || []).some(a => a.kind === 'audio') ? 0.15 : 0);
  const renderSeconds = Math.max(2, outSeconds * f.factor * complexity);
  return {
    provider: pc.provider, model: pc.model, tokensIn, tokensOut, cost,
    aiSeconds, renderSeconds, totalSeconds: aiSeconds + renderSeconds,
    learnedFrom: f.learned, hasKey: !!settings.apiKey,
    priceIn: pc.priceIn, priceOut: pc.priceOut
  };
}

async function postJson(url, headers, body, timeoutMs = 90000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch { j = null; }
    if (!r.ok) {
      const msg = (j && (j.error && (j.error.message || j.error.type) || j.message)) || text.slice(0, 300);
      const hint = r.status === 401 || r.status === 403 ? 'The API key was rejected. Check it in Settings > AI editing.'
        : r.status === 404 ? 'The model name was not found. Check the model in Settings > AI editing.'
        : r.status === 429 ? 'The provider says you hit a rate or credit limit. Wait a moment or check your billing.'
        : r.status >= 500 ? 'The provider had a server problem. Try again in a minute.' : '';
      const e = new Error(`${hint ? hint + ' ' : ''}(HTTP ${r.status}: ${msg})`);
      e.status = r.status;
      throw e;
    }
    return j;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('The AI provider did not answer within 90 seconds.');
    if (/fetch failed|ENOTFOUND|ECONNREFUSED/i.test(String(e.message))) throw new Error('Could not reach the AI provider. Check your internet connection.');
    throw e;
  } finally { clearTimeout(t); }
}

async function callModel(settings, system, user, maxTokens = 2000) {
  const pc = providerConfig(settings);
  const key = settings.apiKey;
  if (!key && pc.provider !== 'custom') throw new Error('No API key set. Add one in Settings > AI editing.');
  if (pc.provider === 'anthropic') {
    const j = await postJson('https://api.anthropic.com/v1/messages',
      { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model: pc.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] });
    const text = (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    return { text, usage: { input: j.usage?.input_tokens || 0, output: j.usage?.output_tokens || 0 } };
  }
  if (pc.provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(pc.model)}:generateContent`;
    const j = await postJson(url, { 'x-goog-api-key': key }, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { responseMimeType: 'application/json', maxOutputTokens: maxTokens * 4 }
    });
    const text = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
    const um = j.usageMetadata || {};
    return { text, usage: { input: um.promptTokenCount || 0, output: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0) } };
  }
  // OpenAI and OpenAI-compatible endpoints
  const base = pc.provider === 'custom' ? String(settings.customBaseUrl || '').replace(/\/+$/, '') : 'https://api.openai.com/v1';
  if (!base) throw new Error('Set the base URL for your OpenAI-compatible endpoint in Settings.');
  const body = { model: pc.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] };
  if (pc.provider === 'openai') body.response_format = { type: 'json_object' };
  const j = await postJson(base + '/chat/completions', key ? { authorization: 'Bearer ' + key } : {}, body);
  const text = j.choices?.[0]?.message?.content || '';
  return { text, usage: { input: j.usage?.prompt_tokens || 0, output: j.usage?.completion_tokens || 0 } };
}

function extractJson(text) {
  let t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('The AI did not return an edit plan. Try rephrasing your request.');
  return JSON.parse(t.slice(a, b + 1));
}

const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : d);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Validate and clamp everything the model returned, so a bad plan can't break FFmpeg.
// valid, non-overlapping zooms inside the video
function cleanZooms(list, D) {
  const out = [];
  for (const z of (Array.isArray(list) ? list : []).map(z => ({ start: num(z && z.start, NaN), end: num(z && z.end, NaN), x: clamp(num(z && z.x, 0.5), 0, 1), y: clamp(num(z && z.y, 0.5), 0, 1), scale: clamp(num(z && z.scale, 1.6), 1.1, 3) }))
    .filter(z => isFinite(z.start) && isFinite(z.end)).sort((a, b) => a.start - b.start)) {
    z.start = clamp(z.start, 0, D); z.end = clamp(z.end, 0, D);
    if (z.end - z.start < 0.6) continue;
    if (out.length && z.start < out[out.length - 1].end + 0.1) continue;
    out.push({ start: +z.start.toFixed(3), end: +z.end.toFixed(3), x: +z.x.toFixed(3), y: +z.y.toFixed(3), scale: +z.scale.toFixed(2) });
  }
  return out;
}

function normalizePlan(raw, info, attachments) {
  const D = info.duration || 0;
  const names = new Map((attachments || []).map(a => [a.name.toLowerCase(), a]));
  const att = (n) => (n && names.get(String(n).toLowerCase())) || null;
  const range = (r) => {
    const s = clamp(num(r && r.start, 0), 0, D), e = clamp(num(r && r.end, D), 0, D);
    return e - s > 0.05 ? { start: s, end: e } : null;
  };
  const p = {
    summary: String(raw.summary || 'Edit'),
    steps: Array.isArray(raw.steps) ? raw.steps.map(String).slice(0, 20) : [],
    trim: { start: raw.trim && raw.trim.start != null ? clamp(num(raw.trim.start, 0), 0, D) : null, end: raw.trim && raw.trim.end != null ? clamp(num(raw.trim.end, D), 0, D) : null },
    cuts: (Array.isArray(raw.cuts) ? raw.cuts : []).map(range).filter(Boolean),
    mute: (Array.isArray(raw.mute) ? raw.mute : []).map(range).filter(Boolean),
    speed: clamp(num(raw.speed, 1), 0.5, 2),
    volume: clamp(num(raw.volume, 1), 0, 4),
    fade_in: clamp(num(raw.fade_in, 0), 0, 10),
    fade_out: clamp(num(raw.fade_out, 0), 0, 10),
    intro: null, outro: null, music: null, overlays: [], texts: [],
    unsupported: Array.isArray(raw.unsupported) ? raw.unsupported.map(String) : [],
    denoise: ['light', 'medium', 'strong'].includes(raw.denoise) ? raw.denoise : null,
    normalize: raw.normalize === true,
    zooms: cleanZooms(raw.zooms, D)
  };
  if (p.trim.start != null && p.trim.end != null && p.trim.end - p.trim.start < 0.5) p.trim = { start: null, end: null };
  for (const k of ['intro', 'outro']) {
    const a = att(raw[k]);
    if (a && (a.kind === 'video' || a.kind === 'image')) p[k] = a;
    else if (raw[k]) p.unsupported.push(`${k}: "${raw[k]}" is not an attached video or image`);
  }
  if (raw.music && raw.music.file) {
    const a = att(raw.music.file);
    if (a && (a.kind === 'audio' || (a.kind === 'video' && a.hasAudio))) {
      p.music = { file: a, volume: clamp(num(raw.music.volume, 0.15), 0, 1), start: Math.max(0, num(raw.music.start, 0)), fade_in: clamp(num(raw.music.fade_in, 1), 0, 10), fade_out: clamp(num(raw.music.fade_out, 2), 0, 10), loop: raw.music.loop !== false, duck: !!raw.music.duck };
    } else p.unsupported.push(`music: "${raw.music.file}" is not an attached audio file`);
  }
  for (const o of Array.isArray(raw.overlays) ? raw.overlays : []) {
    const a = att(o && o.file);
    if (!a || a.kind !== 'image') { if (o && o.file) p.unsupported.push(`overlay: "${o.file}" is not an attached image`); continue; }
    p.overlays.push({ file: a, start: Math.max(0, num(o.start, 0)), end: o.end == null ? null : Math.max(0, num(o.end, 0)), position: ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'].includes(o.position) ? o.position : 'top-right', width_pct: clamp(num(o.width_pct, 15), 2, 100), opacity: clamp(num(o.opacity, 1), 0, 1) });
  }
  for (const t of Array.isArray(raw.texts) ? raw.texts : []) {
    if (!t || !String(t.text || '').trim()) continue;
    p.texts.push({ text: String(t.text).slice(0, 200), start: Math.max(0, num(t.start, 0)), end: t.end == null ? null : Math.max(0, num(t.end, 0)), position: ['top', 'center', 'bottom'].includes(t.position) ? t.position : 'bottom', size_pct: clamp(num(t.size_pct, 6), 2, 15), color: /^(white|black|yellow|red|blue|green|#[0-9a-fA-F]{6})$/.test(t.color || '') ? t.color : 'white', box: t.box !== false, box_color: /^#[0-9a-fA-F]{6}$/.test(t.box_color || '') ? t.box_color : null });
  }
  return p;
}

async function requestPlan({ info, file, prompt, attachments, settings, currentPlan, history, brand, frames, transcript }) {
  let user = buildUserMessage({ info, file, prompt, attachments, currentPlan, history, brand });
  if (transcript && transcript.length) user += '\n\nTranscript of the voice (ORIGINAL timeline, seconds):\n' + transcript.map(t => `${t.start.toFixed(1)}-${t.end.toFixed(1)}: ${t.text}`).join('\n');
  let result;
  if (frames && frames.length) {
    // the AI sees snapshots of the video, so it can place zooms, titles and cuts on what is really on screen
    const fmtT = (x) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
    const parts = [{ type: 'text', text: user + `\n\nSnapshots of the ORIGINAL recording follow (${frames.length}, each labelled with its time).` }];
    for (const f of frames) { parts.push({ type: 'text', text: `Snapshot at ${fmtT(f.t)} (${f.t.toFixed(1)} s):` }); parts.push({ type: 'image', b64: f.b64 }); }
    result = await callMultimodal(settings, SYSTEM_PROMPT, parts, 2500);
  } else {
    result = await callModel(settings, SYSTEM_PROMPT, user);
  }
  const { text, usage } = result;
  let raw;
  try { raw = extractJson(text); } catch (e) { throw new Error('The AI reply was not a valid edit plan. Try again or rephrase.'); }
  const plan = normalizePlan(raw, info, attachments);
  const pc = providerConfig(settings);
  const cost = (usage.input * pc.priceIn + usage.output * pc.priceOut) / 1e6;
  const reply = String(raw.reply || plan.summary || 'Done.');
  return { plan, reply, usage, cost, model: pc.model };
}

async function testKey(settings) {
  const { usage } = await callModel(settings, 'Reply with the JSON {"ok":true}.', 'ping', 200);
  const pc = providerConfig(settings);
  return { ok: true, usage, cost: (usage.input * pc.priceIn + usage.output * pc.priceOut) / 1e6 };
}


// ---------------- Auto edit: multimodal analysis ----------------
const AUTO_SYSTEM = `You are the auto-editor inside FaceCast Recorder. A user recorded a screen demo with their face and voice
and wants to polish it before posting. You get measurements made on their PC, still frames with timestamps,
and sometimes the audio or a transcript. Suggest up to 8 concrete, high-value changes.
Reply with ONE JSON object only:
{
  "summary": "one sentence about the video and the main improvements",
  "suggestions": [
    { "title": "short imperative title", "reason": "one sentence why, mentioning what you saw or heard",
      "at": seconds | null,
      "action": { "type": "cut" | "trim_start" | "trim_end" | "title" | "denoise" | "normalize" | "fade" | "brand" | "zoom" | "none",
                  "start": s, "end": s, "to": s, "from": s, "text": "title text", "level": "light|medium|strong",
                  "x": 0-1, "y": 0-1, "scale": 1.3-2.5 } }
  ],
  "transcript": [ { "start": s, "end": s, "text": "..." } ]   (only when audio was attached; otherwise [])
}
Rules:
- All times are seconds on the ORIGINAL recording.
- "cut" removes start..end: use it for filler words (um, uh), false starts, repeated sentences, mistakes, long idle stretches with no speech.
  Never cut in the middle of a word; leave 0.15 s around speech.
- "title" adds an on-screen title (text) for 3 seconds at "start" (use 0 for an opening title).
- "zoom" zooms in on the point (x, y as fractions of the frame, 0,0 = top-left) from start to end, then back out.
  Use it when something small on screen matters (a button being clicked, a number, a menu). Look at the frames to find the point.
- "none" is advice the app cannot do automatically (e.g. "Text on screen is small; zoom the browser when recording").
- Do not repeat suggestions the PC analysis already made (listed below).
- Be specific: say which words, which part of the screen, which moment.`;


function autoEstimate({ settings, duration, frames, useAudio }) {
  const pc = providerConfig(settings);
  const audioOk = useAudio && (pc.provider === 'gemini' || pc.provider === 'openai');
  const tokensIn = 1400 + frames * (IMAGE_TOKENS[pc.provider] || 200) + (audioOk && pc.provider === 'gemini' ? Math.round(duration * 32) : 0) + (audioOk && pc.provider === 'openai' ? Math.round(duration * 2.5) : 0);
  const tokensOut = 1100;
  let cost = (tokensIn * pc.priceIn + tokensOut * pc.priceOut) / 1e6;
  if (audioOk && pc.provider === 'openai') cost += (duration / 60) * 0.006; // transcription, approximate list price
  return { provider: pc.provider, model: pc.model, tokensIn, tokensOut, cost, seconds: 6 + frames * 0.4 + (audioOk ? duration / 30 : 0), audio: audioOk, audioSupported: pc.provider === 'gemini' || pc.provider === 'openai', hasKey: !!settings.apiKey };
}

// parts: [{type:'text', text} | {type:'image', b64} | {type:'audio', b64, mime}]
async function callMultimodal(settings, system, parts, maxTokens = 2500) {
  const pc = providerConfig(settings);
  const key = settings.apiKey;
  if (!key && pc.provider !== 'custom') throw new Error('No API key set. Add one in Settings > AI editing.');
  if (pc.provider === 'anthropic') {
    const content = parts.filter(p => p.type !== 'audio').map(p => p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: p.b64 } });
    const j = await postJson('https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, { model: pc.model, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }, 150000);
    return { text: (j.content || []).filter(b => b.type === 'text').map(b => b.text).join(''), usage: { input: j.usage?.input_tokens || 0, output: j.usage?.output_tokens || 0 } };
  }
  if (pc.provider === 'gemini') {
    const gparts = parts.map(p => p.type === 'text' ? { text: p.text } : { inline_data: { mime_type: p.type === 'image' ? 'image/jpeg' : p.mime, data: p.b64 } });
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(pc.model)}:generateContent`;
    const j = await postJson(url, { 'x-goog-api-key': key }, { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: gparts }], generationConfig: { responseMimeType: 'application/json', maxOutputTokens: maxTokens * 4 } }, 180000);
    const um = j.usageMetadata || {};
    return { text: (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join(''), usage: { input: um.promptTokenCount || 0, output: (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0) } };
  }
  const base = pc.provider === 'custom' ? String(settings.customBaseUrl || '').replace(/\/+$/, '') : 'https://api.openai.com/v1';
  const content = parts.filter(p => p.type !== 'audio').map(p => p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + p.b64, detail: 'low' } });
  const body = { model: pc.model, messages: [{ role: 'system', content: system }, { role: 'user', content }] };
  if (pc.provider === 'openai') body.response_format = { type: 'json_object' };
  const j = await postJson(base + '/chat/completions', key ? { authorization: 'Bearer ' + key } : {}, body, 150000);
  return { text: j.choices?.[0]?.message?.content || '', usage: { input: j.usage?.prompt_tokens || 0, output: j.usage?.completion_tokens || 0 } };
}

// OpenAI speech-to-text with timestamps (segments).
async function transcribeOpenAI(settings, mp3Path) {
  const fs = require('fs');
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(mp3Path)], { type: 'audio/mpeg' }), 'voice.mp3');
  form.append('model', 'whisper-1');
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'segment');
  const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + settings.apiKey }, body: form });
  const t = await r.text();
  if (!r.ok) throw new Error(`Transcription failed (HTTP ${r.status}): ${t.slice(0, 200)}`);
  const j = JSON.parse(t);
  return (j.segments || []).map(s => ({ start: s.start, end: s.end, text: String(s.text || '').trim() }));
}

function validateSuggestions(raw, D) {
  const TYPES = ['cut', 'trim_start', 'trim_end', 'title', 'denoise', 'normalize', 'fade', 'brand', 'zoom', 'none'];
  const n = (v) => (typeof v === 'number' && isFinite(v) ? v : (isFinite(+v) && v !== null && v !== '' ? +v : null));
  const out = [];
  for (const s of (Array.isArray(raw && raw.suggestions) ? raw.suggestions : []).slice(0, 10)) {
    const a = (s && s.action) || {};
    if (!TYPES.includes(a.type) || !s.title) continue;
    const act = { type: a.type };
    if (a.type === 'cut') { const st = n(a.start), en = n(a.end); if (st == null || en == null || en - st < 0.1 || st < 0 || en > D + 0.5) continue; act.ranges = [{ start: Math.max(0, st), end: Math.min(D, en) }]; }
    if (a.type === 'trim_start') { const to = n(a.to); if (to == null || to <= 0 || to >= D - 1) continue; act.to = to; }
    if (a.type === 'trim_end') { const fr = n(a.from); if (fr == null || fr <= 1 || fr >= D) continue; act.from = fr; }
    if (a.type === 'title') { if (!String(a.text || '').trim()) continue; act.text = String(a.text).slice(0, 120); act.start = Math.max(0, n(a.start) || 0); }
    if (a.type === 'denoise') act.level = ['light', 'medium', 'strong'].includes(a.level) ? a.level : 'medium';
    if (a.type === 'zoom') { const z = cleanZooms([a], D)[0]; if (!z) continue; Object.assign(act, z); }
    const at = n(s.at);
    out.push({ title: String(s.title).slice(0, 120), reason: String(s.reason || '').slice(0, 300), at: at != null && at >= 0 && at <= D ? at : null, action: act, source: 'ai', checked: a.type !== 'none' && a.type !== 'fade' });
  }
  const transcript = (Array.isArray(raw && raw.transcript) ? raw.transcript : []).map(t => ({ start: n(t.start), end: n(t.end), text: String(t.text || '').trim() })).filter(t => t.start != null && t.end != null && t.text).slice(0, 2000);
  return { summary: String((raw && raw.summary) || ''), suggestions: out, transcript };
}

async function analyzeWithAI({ settings, info, local, localSuggestions, frames, audioPath, brand }) {
  const pc = providerConfig(settings);
  const D = info.duration;
  const fmtT = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const lines = [
    `Video: ${D.toFixed(1)} s, ${info.width}x${info.height}, ${info.hasAudio ? 'with voice' : 'no audio'}.`,
    `PC measurements: quiet parts (below -35 dB): ${local.quiet.map(r => `${r.start.toFixed(1)}-${r.end.toFixed(1)}`).join(', ') || 'none'}.`,
    `Loudness: ${local.loudness ? local.loudness.i.toFixed(1) + ' LUFS' : 'unknown'}. Screen unchanged: ${local.freezes.map(r => `${r.start.toFixed(1)}-${r.end.toFixed(1)}`).join(', ') || 'never'}.`,
    `Already suggested by the PC analysis: ${localSuggestions.map(s => s.title).join('; ') || 'nothing'}.`,
    brand && brand.hasLogo ? `The user has a brand kit (${brand.name || 'logo'}); a "brand" action adds their watermark and cards.` : 'No brand kit is set up.'
  ];
  let usageExtra = { input: 0, output: 0 }, extraCost = 0, segsOut = null;
  const parts = [];
  if (audioPath && pc.provider === 'openai') {
    const segs = await transcribeOpenAI(settings, audioPath);
    segsOut = segs;
    extraCost += (D / 60) * 0.006;
    lines.push('Transcript (start-end seconds):', ...segs.map(s => `${s.start.toFixed(2)}-${s.end.toFixed(2)}: ${s.text}`));
  } else if (audioPath && pc.provider === 'gemini') {
    lines.push('The voice audio is attached: listen for filler words, false starts, repeats and mistakes, with their times.');
  }
  parts.push({ type: 'text', text: lines.join('\n') });
  for (const f of frames) { parts.push({ type: 'text', text: `Frame at ${fmtT(f.t)} (${f.t.toFixed(1)} s):` }); parts.push({ type: 'image', b64: f.b64 }); }
  if (audioPath && pc.provider === 'gemini') parts.push({ type: 'audio', mime: 'audio/mp3', b64: require('fs').readFileSync(audioPath).toString('base64') });
  const { text, usage } = await callMultimodal(settings, AUTO_SYSTEM, parts);
  let raw; try { raw = extractJson(text); } catch { throw new Error('The AI reply could not be read. Try again.'); }
  const v = validateSuggestions(raw, D);
  const cost = (usage.input * pc.priceIn + usage.output * pc.priceOut) / 1e6 + extraCost;
  return { ...v, transcript: segsOut || v.transcript, usage: { input: usage.input + usageExtra.input, output: usage.output + usageExtra.output }, cost, model: pc.model };
}

module.exports = { autoEstimate, analyzeWithAI, validateSuggestions, estimate, requestPlan, testKey, normalizePlan, buildUserMessage, compactPlan, providerConfig, SYSTEM_PROMPT };
