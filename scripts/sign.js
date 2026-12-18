// Custom signing hook for electron-builder. Signs the app .exe and the installer with Windows signtool.
//
// Choose ONE of these (set as environment variables before building):
//   FACECAST_CERT_THUMBPRINT  SHA-1 thumbprint of a certificate in your Windows certificate store
//                             (USB token / cloud HSM certificates appear here after installing the vendor's tool)
//   FACECAST_CERT_SUBJECT     Subject name of that certificate instead of the thumbprint
//   CSC_LINK + CSC_KEY_PASSWORD  path to a .pfx file and its password
//   FACECAST_AZURE_DLIB + FACECAST_AZURE_METADATA  Azure Artifact Signing (Azure.CodeSigning.Dlib.dll + metadata.json),
//                             with AZURE_TENANT_ID / AZURE_CLIENT_ID / AZURE_CLIENT_SECRET set
// Optional:
//   SIGNTOOL_PATH             full path to signtool.exe (otherwise the newest Windows SDK copy is used)
//   FACECAST_TIMESTAMP_URL    RFC 3161 timestamp server (default: DigiCert)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function findSigntool() {
  if (process.env.SIGNTOOL_PATH && fs.existsSync(process.env.SIGNTOOL_PATH)) return process.env.SIGNTOOL_PATH;
  const roots = ['C:\\Program Files (x86)\\Windows Kits\\10\\bin', 'C:\\Program Files\\Windows Kits\\10\\bin'];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const versions = fs.readdirSync(root).filter(v => /^10\./.test(v)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const v of versions) {
      const p = path.join(root, v, 'x64', 'signtool.exe');
      if (fs.existsSync(p)) return p;
    }
    const flat = path.join(root, 'x64', 'signtool.exe');
    if (fs.existsSync(flat)) return flat;
  }
  return null;
}

let warned = false;

exports.default = async function sign(configuration) {
  const file = configuration.path;
  if (configuration.hash && configuration.hash !== 'sha256') return;
  const env = process.env;
  const azure = env.FACECAST_AZURE_DLIB && env.FACECAST_AZURE_METADATA;
  const certArgs = azure ? ['/dlib', env.FACECAST_AZURE_DLIB, '/dmdf', env.FACECAST_AZURE_METADATA]
    : env.FACECAST_CERT_THUMBPRINT ? ['/sha1', env.FACECAST_CERT_THUMBPRINT.replace(/\s/g, '')]
    : env.FACECAST_CERT_SUBJECT ? ['/n', env.FACECAST_CERT_SUBJECT]
    : env.CSC_LINK ? ['/f', env.CSC_LINK, ...(env.CSC_KEY_PASSWORD ? ['/p', env.CSC_KEY_PASSWORD] : [])]
    : null;

  if (!certArgs) {
    if (!warned) {
      console.warn('\n  [FaceCast] No code-signing certificate configured: building an UNSIGNED installer.');
      console.warn('  [FaceCast] Windows will show "Unknown publisher". See README > Code signing.\n');
      warned = true;
    }
    return;
  }
  if (process.platform !== 'win32') throw new Error('[FaceCast] Signing with signtool needs Windows. Build on Windows or use Azure Artifact Signing.');
  const signtool = findSigntool();
  if (!signtool) throw new Error('[FaceCast] signtool.exe not found. Install the Windows SDK or set SIGNTOOL_PATH.');

  const ts = env.FACECAST_TIMESTAMP_URL || (azure ? 'http://timestamp.acs.microsoft.com' : 'http://timestamp.digicert.com');
  const args = ['sign', ...certArgs, '/fd', 'sha256', '/tr', ts, '/td', 'sha256', '/d', 'FaceCast Recorder', file];
  console.log(`  [FaceCast] signing ${path.basename(file)}`);
  execFileSync(signtool, args, { stdio: 'inherit' });
  execFileSync(signtool, ['verify', '/pa', file], { stdio: 'inherit' });
};
