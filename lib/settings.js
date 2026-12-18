// Local settings in %APPDATA%\FaceCast Recorder\settings.json.
// API keys are encrypted with Windows DPAPI through Electron safeStorage.
const fs = require('fs');
const path = require('path');

const PROVIDERS = {
  anthropic: { label: 'Anthropic (Claude)', model: 'claude-sonnet-5-5', priceIn: 2.0, priceOut: 10.0, keyUrl: 'https://console.anthropic.com/settings/keys' },
  openai: { label: 'OpenAI', model: 'gpt-5.4-mini', priceIn: 0.75, priceOut: 4.5, keyUrl: 'https://platform.openai.com/api-keys' },
  gemini: { label: 'Google Gemini', model: 'gemini-3.8-flash', priceIn: 0.75, priceOut: 3.75, keyUrl: 'https://aistudio.google.com/apikey' },
  custom: { label: 'OpenAI-compatible (custom URL)', model: '', priceIn: 0, priceOut: 0, keyUrl: '' }
};

// Seconds of render time per second of output video, before the app has learned from real renders.
const DEFAULT_RENDER_FACTOR = { 480: 0.15, 720: 0.25, 1080: 0.45, 1440: 0.8, 2160: 1.6 };

let file = null;
let data = null;
let safeStorage = null;

function defaults(app) {
  return {
    saveDir: path.join(app.getPath('videos'), 'FaceCast'),
    provider: 'anthropic',
    providers: Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [k, { model: v.model, priceIn: v.priceIn, priceOut: v.priceOut }])),
    customBaseUrl: '',
    hideAppInRecording: false, // false: the FaceCast window shows in recordings (so you can demo FaceCast itself)
    keys: {},
    usage: {},      // per provider: what FaceCast has spent through your key
    keyStatus: {},  // per provider: did the key work the last time it was used
    renderStats: {},
    brand: {
      name: '', logo: null,
      colors: { primary: '#E8323C', accent: '#111111', text: '#FFFFFF' },
      watermark: { position: 'bottom-right', width_pct: 12, opacity: 0.9 },
      cards: { intro: true, outro: true }, autoApply: false
    },
    prefs: { quality: 1080, shape: 'circle', corner: 'bottom-right', size: 'M', blur: true, blurStrength: 12, camOn: true, systemAudio: false }
  };
}

function init(app) {
  safeStorage = require('electron').safeStorage;
  file = path.join(app.getPath('userData'), 'settings.json');
  const d = defaults(app);
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const sb = saved.brand || {};
    data = { ...d, ...saved, usage: saved.usage || {}, keyStatus: saved.keyStatus || {}, providers: { ...d.providers, ...(saved.providers || {}) }, prefs: { ...d.prefs, ...(saved.prefs || {}) },
      brand: { ...d.brand, ...sb, colors: { ...d.brand.colors, ...(sb.colors || {}) }, watermark: { ...d.brand.watermark, ...(sb.watermark || {}) }, cards: { ...d.brand.cards, ...(sb.cards || {}) } } };
  } catch { data = d; }
  save();
}

function save() {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function get() { return { ...data, apiKey: getKey(data.provider) }; }

function getKey(provider) {
  const enc = data.keys[provider];
  if (!enc) return '';
  try {
    if (enc.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(enc.slice(4), 'base64'));
    if (enc.startsWith('raw:')) return Buffer.from(enc.slice(4), 'base64').toString('utf8');
  } catch { return ''; }
  return '';
}

function setKey(provider, key) {
  if (!key) { delete data.keys[provider]; return; }
  if (safeStorage.isEncryptionAvailable()) data.keys[provider] = 'enc:' + safeStorage.encryptString(key).toString('base64');
  else data.keys[provider] = 'raw:' + Buffer.from(key, 'utf8').toString('base64');
}

function publicView() {
  const { keys, ...rest } = data;
  return {
    ...rest,
    catalog: PROVIDERS,
    hasKey: Object.fromEntries(Object.keys(PROVIDERS).map(k => [k, !!keys[k]])),
    renderFactors: renderFactors()
  };
}

function update(patch) {
  if (patch.apiKey !== undefined) {
    const pv = patch.provider || data.provider;
    setKey(pv, String(patch.apiKey).trim()); delete patch.apiKey;
    delete data.keyStatus[pv]; // a new key has not been checked yet
  }
  if (patch.providers) { for (const [k, v] of Object.entries(patch.providers)) data.providers[k] = { ...data.providers[k], ...v }; delete patch.providers; }
  if (patch.prefs) { data.prefs = { ...data.prefs, ...patch.prefs }; delete patch.prefs; }
  if (patch.brand) {
    const b = patch.brand;
    data.brand = { ...data.brand, ...b, colors: { ...data.brand.colors, ...(b.colors || {}) }, watermark: { ...data.brand.watermark, ...(b.watermark || {}) }, cards: { ...data.brand.cards, ...(b.cards || {}) } };
    delete patch.brand;
  }
  Object.assign(data, patch);
  save();
  return publicView();
}

function nearestHeight(h) {
  const hs = Object.keys(DEFAULT_RENDER_FACTOR).map(Number);
  return hs.reduce((a, b) => Math.abs(b - h) < Math.abs(a - h) ? b : a);
}

// Learns how fast this PC renders: rolling average of render seconds per output second.
function recordRender(height, renderSec, outSec) {
  if (!outSec || outSec < 1) return;
  const k = String(nearestHeight(height));
  const s = data.renderStats[k] || { n: 0, factor: DEFAULT_RENDER_FACTOR[k] };
  const f = renderSec / outSec;
  const w = Math.min(s.n, 4); // weight recent renders more
  s.factor = (s.factor * w + f) / (w + 1);
  s.n += 1;
  data.renderStats[k] = s;
  save();
}

function renderFactors() {
  const out = {};
  for (const [k, def] of Object.entries(DEFAULT_RENDER_FACTOR)) {
    const s = data && data.renderStats[k];
    out[k] = s ? { factor: s.factor, learned: s.n } : { factor: def, learned: 0 };
  }
  return out;
}

// Spend: every AI request adds what it cost, so Settings can show the running total per provider.
function addSpend(provider, cost, usage) {
  if (!provider) return;
  data.usage = data.usage || {};
  const u = data.usage[provider] || { cost: 0, requests: 0, tokensIn: 0, tokensOut: 0, since: Date.now() };
  u.cost += Number(cost) || 0; u.requests += 1;
  if (usage) { u.tokensIn += usage.input || 0; u.tokensOut += usage.output || 0; }
  u.last = Date.now();
  data.usage[provider] = u;
  save();
}
function resetSpend(provider) { if (data.usage) delete data.usage[provider]; save(); }
function setKeyStatus(provider, ok, message) {
  data.keyStatus = data.keyStatus || {};
  data.keyStatus[provider] = { ok: !!ok, message: message || '', at: Date.now() };
  save();
}

module.exports = { addSpend, resetSpend, setKeyStatus, init, get, update, publicView, recordRender, renderFactors, nearestHeight, PROVIDERS };
