const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const h = (_e, data) => cb(data);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};
const inv = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('fc', {
  appInfo: inv('app:info'),
  // capture
  listSources: inv('sources:list'),
  prepareCapture: inv('capture:prepare'),
  pickRegion: inv('region:pick'),
  regionDone: (rect) => ipcRenderer.send('region:done', rect),
  // recording
  recBegin: inv('rec:begin'),
  recChunk: (buf) => ipcRenderer.send('rec:chunk', buf),
  recEnd: inv('rec:end'),
  minimize: inv('win:minimize'),
  onConvertProgress: on('rec:convert-progress'),
  ctrlAction: (a) => ipcRenderer.send('ctrl:action', a),
  resetSpend: () => ipcRenderer.invoke('ai:resetSpend'),
  faceLayout: (l) => ipcRenderer.invoke('face:layout', l),
  onCtrlAction: on('ctrl:action'),
  sendState: (s) => ipcRenderer.send('rec:state', s),
  onState: on('rec:state'),
  // library
  listRecordings: inv('lib:list'),
  rename: (file, name) => ipcRenderer.invoke('lib:rename', { file, name }),
  remove: inv('lib:delete'),
  reveal: inv('lib:reveal'),
  saveAs: inv('lib:saveAs'),
  openPath: inv('shell:openPath'),
  openFolder: inv('lib:openFolder'),
  // settings
  getSettings: inv('settings:get'),
  setSettings: inv('settings:set'),
  pickFolder: inv('settings:pickFolder'),
  testKey: inv('ai:test'),
  openExternal: inv('shell:openExternal'),
  openLog: inv('log:open'),
  // studio
  openProject: inv('project:open'),
  addAttachments: inv('project:addAttachments'),
  removeAttachment: (file, name) => ipcRenderer.invoke('project:removeAttachment', { file, name }),
  estimate: (file, prompt) => ipcRenderer.invoke('project:estimate', { file, prompt }),
  chat: (file, prompt) => ipcRenderer.invoke('project:chat', { file, prompt }),
  setPlan: (file, plan, note) => ipcRenderer.invoke('project:setPlan', { file, plan, note }),
  clearChat: inv('project:clearChat'),
  renderEstimate: inv('project:renderEstimate'),
  saveVersion: inv('project:saveVersion'),
  deleteVersion: (file, n) => ipcRenderer.invoke('project:deleteVersion', { file, n }),
  onRenderProgress: on('render:progress'),
  setDenoise: (file, level) => ipcRenderer.invoke('project:setDenoise', { file, level }),
  setBrand: (file, on) => ipcRenderer.invoke('project:setBrand', { file, on }),
  brandPart: (file, part, on) => ipcRenderer.invoke('project:brandPart', { file, part, on }),
  setVision: (file, on) => ipcRenderer.invoke('project:setVision', { file, on }),
  voicePreview: (file, level) => ipcRenderer.invoke('project:voicePreview', { file, level }),
  waveform: (file, level) => ipcRenderer.invoke('project:waveform', { file, level }),
  onTaskProgress: on('task:progress'),
  autoEditInfo: (file, opts) => ipcRenderer.invoke('project:autoEditInfo', { file, ...opts }),
  autoEdit: (file, opts) => ipcRenderer.invoke('project:autoEdit', { file, ...opts }),
  applySuggestions: (file, index, ids) => ipcRenderer.invoke('project:applySuggestions', { file, index, ids }),
  onAutoEditProgress: on('autoedit:progress'),
  // brand kit
  brandGet: inv('brand:get'),
  brandPickLogo: inv('brand:pickLogo'),
  brandRemoveLogo: inv('brand:removeLogo'),
  brandSaveCards: inv('brand:saveCards'),
  // installer / uninstaller
  setupInfo: inv('setup:info'),
  setupPickDir: inv('setup:pickDir'),
  setupInstall: inv('setup:install'),
  setupLaunch: inv('setup:launch'),
  uninstallRun: inv('uninstall:run'),
  installerClose: inv('installer:close'),
  installerMinimize: inv('installer:minimize'),
  onSetupProgress: on('setup:progress'),
  setupSpace: inv('setup:space')
});
