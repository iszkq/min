const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('mxchatCapture', Object.freeze({
  onImage: callback => ipcRenderer.on('capture:image', (_e, image) => callback(image)),
  onError: callback => ipcRenderer.on('capture:error', (_e, message) => callback(message)),
  loaded: ok => ipcRenderer.send('capture:loaded', ok===true),
  controlWindow: action => ipcRenderer.invoke('capture:window',action),
  finish: result => ipcRenderer.send('capture:finish', result),
  action: (action, image) => ipcRenderer.invoke('capture:action', action, image),
}));
