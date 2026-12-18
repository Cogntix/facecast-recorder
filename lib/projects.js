// Edit projects: one JSON file per recording, holding the chat, the current edit plan,
// attachments and the saved versions. Stored in <save folder>\.facecast\<recording file name>.json
const fs = require('fs');
const path = require('path');

const metaDir = (dir) => path.join(dir, '.facecast');
const projectPath = (file) => path.join(metaDir(path.dirname(file)), path.basename(file) + '.json');

const EMPTY_PLAN = {
  summary: '', steps: [], trim: { start: null, end: null }, cuts: [], mute: [], speed: 1, volume: 1,
  fade_in: 0, fade_out: 0, intro: null, outro: null, music: null, overlays: [], texts: [], unsupported: [],
  denoise: null, normalize: false, zooms: []
};

function load(file) {
  try {
    const p = JSON.parse(fs.readFileSync(projectPath(file), 'utf8'));
    return { messages: [], attachments: [], versions: [], plan: null, ...p };
  } catch {
    return { source: path.basename(file), messages: [], attachments: [], versions: [], plan: null };
  }
}

function save(file, project) {
  fs.mkdirSync(metaDir(path.dirname(file)), { recursive: true });
  fs.writeFileSync(projectPath(file), JSON.stringify(project, null, 2));
}

// Plans are stored with attachment NAMES; these turn them into/from objects.
function serializePlan(plan) {
  if (!plan) return null;
  const n = (a) => (a && typeof a === 'object' ? a.name : a) || null;
  return {
    ...plan,
    intro: n(plan.intro), outro: n(plan.outro),
    music: plan.music ? { ...plan.music, file: n(plan.music.file) } : null,
    overlays: (plan.overlays || []).map(o => ({ ...o, file: n(o.file) }))
  };
}
function hydratePlan(plan, attachments) {
  if (!plan) return null;
  const by = new Map((attachments || []).map(a => [a.name.toLowerCase(), a]));
  const f = (name) => (name ? by.get(String(name).toLowerCase()) || null : null);
  return {
    ...EMPTY_PLAN, ...plan,
    intro: f(plan.intro), outro: f(plan.outro),
    music: plan.music && f(plan.music.file) ? { ...plan.music, file: f(plan.music.file) } : null,
    overlays: (plan.overlays || []).filter(o => f(o.file)).map(o => ({ ...o, file: f(o.file) })),
    texts: plan.texts || [], cuts: plan.cuts || [], mute: plan.mute || [], zooms: plan.zooms || []
  };
}

function isIdentity(plan) {
  if (!plan) return true;
  return plan.trim.start == null && plan.trim.end == null && !plan.cuts.length && !plan.mute.length &&
    plan.speed === 1 && plan.volume === 1 && !plan.fade_in && !plan.fade_out && !plan.intro && !plan.outro &&
    !plan.music && !plan.overlays.length && !plan.texts.length && !plan.denoise && !plan.normalize && !(plan.zooms || []).length;
}

function versionPath(file, n) {
  const base = path.basename(file, path.extname(file));
  return path.join(path.dirname(file), `${base} v${n}.mp4`);
}

function nextVersionNumber(project) {
  return Math.max(1, ...project.versions.map(v => v.n)) + 1;
}

// All version files in a folder, so the library can list them under their original.
function versionFilesIn(dir) {
  const set = new Map();
  let files = [];
  try { files = fs.readdirSync(metaDir(dir)).filter(f => f.endsWith('.json')); } catch { return set; }
  for (const f of files) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(metaDir(dir), f), 'utf8'));
      const original = f.slice(0, -5);
      for (const v of p.versions || []) set.set(v.file.toLowerCase(), original);
    } catch { /* skip */ }
  }
  return set;
}

function renameProject(oldFile, newFile) {
  const old = projectPath(oldFile);
  if (!fs.existsSync(old)) return;
  const p = load(oldFile);
  p.source = path.basename(newFile);
  for (const v of p.versions) {
    const oldV = path.join(path.dirname(oldFile), v.file);
    const newV = versionPath(newFile, v.n);
    if (fs.existsSync(oldV) && !fs.existsSync(newV)) { fs.renameSync(oldV, newV); v.file = path.basename(newV); }
  }
  save(newFile, p);
  fs.unlinkSync(old);
}

function removeProject(file) {
  try { fs.unlinkSync(projectPath(file)); } catch { /* none */ }
}

module.exports = { load, save, serializePlan, hydratePlan, isIdentity, versionPath, nextVersionNumber, versionFilesIn, renameProject, removeProject, EMPTY_PLAN, projectPath };
