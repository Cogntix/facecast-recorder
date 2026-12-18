// Plan operations shared by Auto edit, the brand toggle and the noise buttons.
// Plans here are the stored (serialized) form: attachment references are file NAMES.
const { EMPTY_PLAN } = require('./projects');

const BRAND_LOGO = 'brand-logo.png', BRAND_INTRO = 'brand-intro.png', BRAND_OUTRO = 'brand-outro.png';
const BRAND_NAMES = [BRAND_LOGO, BRAND_INTRO, BRAND_OUTRO];

const clone = (o) => JSON.parse(JSON.stringify(o));
function base(plan) {
  const p = clone({ ...EMPTY_PLAN, ...(plan || {}) });
  p.trim = p.trim || { start: null, end: null };
  for (const k of ['cuts', 'mute', 'overlays', 'texts', 'steps', 'unsupported', 'zooms']) p[k] = p[k] || [];
  return p;
}

function mergeRanges(list) {
  const s = [...list].filter(r => r.end - r.start > 0.05).sort((a, b) => a.start - b.start);
  const out = [];
  for (const r of s) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + 0.05) last.end = Math.max(last.end, r.end);
    else out.push({ start: r.start, end: r.end });
  }
  return out;
}

function hasBrand(plan) {
  return !!plan && ((plan.overlays || []).some(o => o.file === BRAND_LOGO) || plan.intro === BRAND_INTRO || plan.outro === BRAND_OUTRO);
}

// Adds or removes the brand: logo watermark, intro/outro cards, title colours.
function setBrand(plan, brand, on, available) {
  const p = base(plan);
  p.overlays = p.overlays.filter(o => o.file !== BRAND_LOGO);
  if (p.intro === BRAND_INTRO) p.intro = null;
  if (p.outro === BRAND_OUTRO) p.outro = null;
  if (on) {
    const has = (n) => available.includes(n);
    if (has(BRAND_LOGO)) p.overlays.push({ file: BRAND_LOGO, start: 0, end: null, position: brand.watermark.position, width_pct: brand.watermark.width_pct, opacity: brand.watermark.opacity });
    if (brand.cards.intro && !p.intro && has(BRAND_INTRO)) p.intro = BRAND_INTRO;
    if (brand.cards.outro && !p.outro && has(BRAND_OUTRO)) p.outro = BRAND_OUTRO;
    p.texts = p.texts.map(t => ({ ...t, color: brand.colors.text, box: true, box_color: brand.colors.primary }));
  }
  return p;
}

// One brand part on or off: 'logo' | 'intro' | 'outro' | 'titles'
function setBrandPart(plan, brand, part, on, available) {
  const p = base(plan);
  if (part === 'logo') {
    p.overlays = p.overlays.filter(o => o.file !== BRAND_LOGO);
    if (on) {
      if (!available.includes(BRAND_LOGO)) throw new Error('Add your logo in Settings > Brand first.');
      p.overlays.push({ file: BRAND_LOGO, start: 0, end: null, position: brand.watermark.position, width_pct: brand.watermark.width_pct, opacity: brand.watermark.opacity });
    }
  } else if (part === 'intro' || part === 'outro') {
    const name = part === 'intro' ? BRAND_INTRO : BRAND_OUTRO;
    if (on) {
      if (!available.includes(name)) throw new Error(`Turn on the ${part} card in Settings > Brand (and add a logo) first.`);
      p[part] = name;
    } else if (p[part] === name) p[part] = null;
  } else if (part === 'titles') {
    p.texts = p.texts.map(t => on ? { ...t, color: brand.colors.text, box: true, box_color: brand.colors.primary } : { ...t, color: 'white', box_color: null });
  }
  return p;
}
function brandParts(plan) {
  const p = plan || {};
  return {
    logo: (p.overlays || []).some(o => o.file === BRAND_LOGO),
    intro: p.intro === BRAND_INTRO, outro: p.outro === BRAND_OUTRO,
    titles: (p.texts || []).length > 0 && (p.texts || []).every(t => !!t.box_color)
  };
}

// Applies Auto edit actions (original-timeline seconds) to a plan.
function applyActions(plan, actions, { duration, brand, available }) {
  let p = base(plan);
  const D = duration;
  for (const a of actions) {
    switch (a.type) {
      case 'trim_start': p.trim.start = Math.max(p.trim.start || 0, Math.min(a.to, D - 1)); break;
      case 'trim_end': p.trim.end = Math.min(p.trim.end == null ? D : p.trim.end, Math.max(a.from, 1)); break;
      case 'cut': p.cuts = mergeRanges([...p.cuts, ...(a.ranges || [{ start: a.start, end: a.end }])]); break;
      case 'denoise': p.denoise = a.level || 'medium'; break;
      case 'normalize': p.normalize = true; break;
      case 'fade': p.fade_in = p.fade_in || 0.5; p.fade_out = p.fade_out || 1; break;
      case 'title': {
        const onBrand = brand && hasBrand(p);
        p.texts.push({ text: String(a.text || '').slice(0, 120), start: a.start || 0, end: (a.start || 0) + (a.duration || 3), position: 'bottom', size_pct: 6,
          color: onBrand ? brand.colors.text : 'white', box: true, box_color: onBrand ? brand.colors.primary : null });
        break;
      }
      case 'brand': p = setBrand(p, brand, true, available); break;
      case 'zoom': {
        const z = { start: a.start, end: a.end, x: a.x, y: a.y, scale: a.scale };
        p.zooms = (p.zooms || []).filter(o => o.end <= z.start || o.start >= z.end).concat([z]).sort((x, y) => x.start - y.start);
        break;
      }
      default: break;
    }
  }
  p.summary = p.summary || 'Auto edit';
  return p;
}

module.exports = { applyActions, setBrandPart, brandParts, setBrand, hasBrand, mergeRanges, BRAND_LOGO, BRAND_INTRO, BRAND_OUTRO, BRAND_NAMES };
