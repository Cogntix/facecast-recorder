// Builds dist/FaceCast-Recorder-Setup-<version>.exe on Windows (or Linux, for CI).
//  1. electron-builder packs the app into dist/win-unpacked (and signs the .exe on Windows if configured)
//  2. NSIS compiles the branded launcher (scripts/bootstrap.nsi) around it
//  3. the launcher is signed with the same certificate
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const isWin = process.platform === 'win32';
const run = (cmd, args, env) => execFileSync(cmd, args, { stdio: 'inherit', cwd: ROOT, env: { ...process.env, ...(env || {}) }, shell: isWin && /\.cmd$/.test(cmd) });

console.log('\n[FaceCast] 1/3 Packing the app…');
run(isWin ? 'npx.cmd' : 'npx', ['electron-builder', '--config', 'electron-builder.config.js', '--win', 'dir', '--x64'], isWin ? {} : { FACECAST_SKIP_EXE_EDIT: '1' });
const unpacked = path.join(ROOT, 'dist', 'win-unpacked');
if (!isWin) run('node', [path.join('scripts', 'patch-exe.mjs'), path.join(unpacked, 'FaceCast Recorder.exe'), path.join('assets', 'icon.ico'), pkg.version]);

console.log('\n[FaceCast] 2/3 Building the branded setup launcher…');
function findNsis() {
  const roots = [process.env.ELECTRON_BUILDER_CACHE, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache'),
    path.join(os.homedir(), '.cache', 'electron-builder'), path.join(os.homedir(), 'Library', 'Caches', 'electron-builder')].filter(Boolean);
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    const stack = [r];
    while (stack.length) {
      const d = stack.pop();
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      if (entries.some(e => e.name === 'Stubs') && entries.some(e => e.name === 'Plugins')) {
        const bin = isWin ? path.join(d, 'makensis.exe') : path.join(d, process.platform === 'darwin' ? 'mac' : 'linux', 'makensis');
        if (fs.existsSync(bin)) return { bin, dir: d };
      }
      for (const e of entries) if (e.isDirectory()) stack.push(path.join(d, e.name));
    }
  }
  throw new Error('NSIS not found in the electron-builder cache. Run "npx electron-builder --win nsis" once, or set ELECTRON_BUILDER_CACHE.');
}
let nsis;
try { nsis = findNsis(); } catch (e) {
  // First build on this PC: let electron-builder download NSIS once (uses the app we just packed).
  console.log('[FaceCast] Downloading NSIS (first build only)…');
  const tmp = path.join(ROOT, 'dist', '.nsis-download');
  try { run(isWin ? 'npx.cmd' : 'npx', ['electron-builder', '--config', 'electron-builder.config.js', '--win', 'nsis', '--x64', '--prepackaged', unpacked, `-c.directories.output=${tmp}`]); } catch { /* only the download matters */ }
  fs.rmSync(tmp, { recursive: true, force: true });
  nsis = findNsis();
}
const out = path.join(ROOT, 'dist', `FaceCast-Recorder-Setup-${pkg.version}.exe`);
run(nsis.bin, [
  '-V2', `-DSRC=${unpacked}`, `-DVERSION=${pkg.version}`, `-DOUT=${out}`,
  `-DICON=${path.join(ROOT, 'assets', 'icon.ico')}`, `-DSPLASH=${path.join(ROOT, 'assets', 'splash.bmp')}`,
  path.join(ROOT, 'scripts', 'bootstrap.nsi')
], { NSISDIR: nsis.dir });

console.log('\n[FaceCast] 3/3 Signing…');
require('./sign.js').default({ path: out, hash: 'sha256' }).then(() => {
  console.log(`\n[FaceCast] Done: ${out}\n`);
}).catch(e => { console.error(e.message); process.exit(1); });
