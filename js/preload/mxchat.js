// Available only in the dedicated top-level document, with sender checks in main.
{
  const { contextBridge, ipcRenderer } = require('electron')
  const prefix = '--mxchat-trusted-origin='
  const origin = process.argv.find(arg => arg.startsWith(prefix))?.slice(prefix.length)

  if (['win32', 'darwin'].includes(process.platform) && process.isMainFrame && origin === location.origin) {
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
