// The browser verifies the committed top-level origin before exposing local tools.
{
  const { contextBridge, ipcRenderer } = require('electron')
  if (['win32', 'darwin'].includes(process.platform) && process.isMainFrame &&
    ['https:', 'http:'].includes(location.protocol) && ipcRenderer.sendSync('min:native-tools-bootstrap')) {
    contextBridge.exposeInMainWorld('mxchatMin', {
      popupControl: (id, action) => ipcRenderer.invoke('mxchat:popup-control', id, action),
      frame: {
        getWindowState: () => ipcRenderer.invoke('mxchat:window-state'),
        setWindowMode: mode => ipcRenderer.invoke('mxchat:window-mode', mode),
        controlWindow: action => ipcRenderer.invoke('mxchat:window-control', action),
        onWindowState (update) {
          const listener = (_event, state) => update(state)
          ipcRenderer.on('mxchat:window-state', listener)
          return () => ipcRenderer.removeListener('mxchat:window-state', listener)
        }
      },
      checkModels () {
        if (!navigator.userActivation.isActive) return Promise.reject(new Error('请点击检测离线模型'))
        return ipcRenderer.invoke('mxchat:models')
      },
      request (route, options) {
        if (/^\/v1\/capture(?:\?|$)/.test(route) && !navigator.userActivation.isActive) {
          return Promise.reject(new Error('请点击聊天窗口里的截图按钮'))
        }
        return ipcRenderer.invoke('mxchat:native', route, options)
      }
    })
  }
}
