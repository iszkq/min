const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('mxchatPin',Object.freeze({onImage:callback=>ipcRenderer.on('pin:image',(_e,image)=>callback(image))}));
