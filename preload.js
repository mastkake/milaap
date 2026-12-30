'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
const on = (ch) => (fn) => ipcRenderer.on(ch, (_e, d) => fn(d));
contextBridge.exposeInMainWorld('milaap', {
  pick: call('pick'), locate: call('locate'), read: call('read'), mixBegin: call('mix:begin'), mixAppend: call('mix:append'), mixEnd: call('mix:end'), mixCancel: call('mix:cancel'),
  exportMix: call('export'), exportCancel: call('export:cancel'), reveal: call('reveal'), saveProject: call('project:save'), openProject: call('project:open'), saveSession: call('session:save'), start: call('start'),
  log: call('log'), logs: call('logs'), updateCheck: call('update:check'), updateState: call('update:state'), updateInstall: call('update:install'),
  onOpen: on('open'), onUpdate: on('update'), onExport: on('export:progress'),
  pathOf: (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } }
});
