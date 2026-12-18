// electron-builder configuration for the Windows installer.
// Code signing is picked automatically from environment variables (see README "Code signing").
const env = process.env;

const win = {
  target: [{ target: 'dir', arch: ['x64'] }],
  icon: 'assets/icon.ico',
  executableName: 'FaceCast Recorder',
  legalTrademarks: 'FaceCast Recorder',
  // Linux builds without Wine set FACECAST_SKIP_EXE_EDIT=1; scripts/patch-exe.mjs then stamps icon and version.
  signAndEditExecutable: env.FACECAST_SKIP_EXE_EDIT !== '1',
  // every certificate route (OV/EV, .pfx, Azure Artifact Signing) goes through scripts/sign.js
  signtoolOptions: { sign: './scripts/sign.js', signingHashAlgorithms: ['sha256'] }
};

module.exports = {
  appId: 'com.facecast.recorder',
  productName: 'FaceCast Recorder',
  copyright: 'Cogntix · cogntix.com',
  directories: { output: 'dist', buildResources: 'assets' },
  files: [
    'main.js', 'preload.js', 'lib/**', 'src/**', 'assets/**', 'package.json',
    '!node_modules/ffprobe-static/bin/darwin/**',
    '!node_modules/ffprobe-static/bin/linux/**',
    '!node_modules/ffprobe-static/bin/win32/ia32/**'
  ],
  asar: true,
  asarUnpack: ['node_modules/ffmpeg-static/**', 'node_modules/ffprobe-static/**', 'assets/models/**'],
  win,
  // Microsoft Store package: `build-windows.bat store` (needs Windows). Values come from Partner Center.
  appx: {
    identityName: env.FACECAST_STORE_IDENTITY || 'FaceCast.Recorder',
    publisher: env.FACECAST_STORE_PUBLISHER || 'CN=FaceCast',
    publisherDisplayName: env.FACECAST_STORE_PUBLISHER_NAME || 'FaceCast',
    applicationId: 'FaceCastRecorder',
    displayName: 'FaceCast Recorder',
    backgroundColor: '#FFFFFF',
    artifactName: 'FaceCast-Recorder-${version}.${ext}'
  }
};
