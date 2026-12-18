// Plain-text log in %APPDATA%\FaceCast Recorder\logs\facecast.log (last ~2 MB kept).
const fs = require('fs');
const path = require('path');
let file = null;
function init(dir) {
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, 'facecast.log');
  try { if (fs.statSync(file).size > 2e6) fs.renameSync(file, file + '.old'); } catch { /* new */ }
}
function write(level, ...parts) {
  const line = `${new Date().toISOString()} ${level} ${parts.map(p => (p instanceof Error ? (p.stack || p.message) : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
  if (file) { try { fs.appendFileSync(file, line); } catch { /* ignore */ } }
  if (level === 'ERROR') console.error(line.trim());
}
module.exports = { init, info: (...a) => write('INFO', ...a), error: (...a) => write('ERROR', ...a), path: () => file };
