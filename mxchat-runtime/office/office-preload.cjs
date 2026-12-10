const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame) contextBridge.exposeInMainWorld('mxchatOffice', Object.freeze({
  source: () => ipcRenderer.invoke('office:source'),
  previewStartup: outcome => ipcRenderer.invoke('office:preview-startup', outcome),
  unlock: password => ipcRenderer.invoke('office:unlock', password),
  dirty: value => ipcRenderer.invoke('office:dirty',value),
  download: () => ipcRenderer.invoke('office:download'),
  onCommitState: callback => {const listener=()=>callback();ipcRenderer.on('office:commit-state',listener);return()=>ipcRenderer.removeListener('office:commit-state',listener);},
  onCommitError: callback => {const listener=(_event,message)=>callback(message);ipcRenderer.on('office:commit-error',listener);return()=>ipcRenderer.removeListener('office:commit-error',listener);},
  export: value => ipcRenderer.invoke('office:export',value),
  save: value => ipcRenderer.invoke('office:save',value),
  close: () => ipcRenderer.invoke('office:close'),
  onError: callback => {const listener=(_event,message)=>callback(message);ipcRenderer.on('office:load-error',listener);return()=>ipcRenderer.removeListener('office:load-error',listener);},
  onSave: callback => {const listener=()=>callback();ipcRenderer.on('office:save-command',listener);return()=>ipcRenderer.removeListener('office:save-command',listener);},
}));
