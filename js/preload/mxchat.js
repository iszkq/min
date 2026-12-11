// The browser verifies the committed top-level origin before exposing local tools.
{
  const { contextBridge, ipcRenderer } = require('electron')
  const eligiblePage = ['win32', 'darwin'].includes(process.platform) && process.isMainFrame &&
    ['https:', 'http:'].includes(location.protocol)
  // UI detection only: this flag grants no permissions and exposes no IPC.
  if (eligiblePage) contextBridge.exposeInMainWorld('mxchatMinAvailable', true)
  let exposed = false
  function exposeLocalTools () {
    if (exposed) return
    exposed = true
    contextBridge.exposeInMainWorld('mxchatMin', {
      captureHide: true,
      ocrQualityRetry: process.platform === 'win32' || (process.platform === 'darwin' && process.arch === 'arm64'),
      previewChrome: true,
      notifications: {
        configureNotifications: value => ipcRenderer.invoke('mxchat:notifications-configure', value),
        updateUnread: value => ipcRenderer.invoke('mxchat:notifications-update', value),
        notifyMessage: value => ipcRenderer.invoke('mxchat:notifications-show', value),
        resetNotifications: account => ipcRenderer.invoke('mxchat:notifications-reset', account),
        notificationStatus: () => ipcRenderer.invoke('mxchat:notifications-status'),
        onNotificationOpen (callback) {
          const listener = (_event, value) => callback(value)
          ipcRenderer.on('mxchat:notifications-open', listener)
          return () => ipcRenderer.removeListener('mxchat:notifications-open', listener)
        }
      },
      office: {
        editorOriginFromWeb: true,
        openOffice: value => ipcRenderer.invoke('office:open', value),
        onOfficeCommit: callback => {
          const listener = (_event, value) => callback(value)
          ipcRenderer.on('office:commit', listener)
          return () => ipcRenderer.removeListener('office:commit', listener)
        },
        respondOfficeCommit: value => ipcRenderer.invoke('office:commit-result', value),
        closeOffice: () => ipcRenderer.invoke('office:reset')
      },
      ...(process.platform === 'win32' && {
        async importDesktopBookmarks (account) {
          if (!navigator.userActivation.isActive) throw Error('请点击「从桌面版导入」')
          return ipcRenderer.invoke('mxchat:import-desktop-bookmarks', account)
        }
      }),
      imageActions: true,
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
  if (eligiblePage) {
    contextBridge.exposeInMainWorld('mxchatMinWindows', {
      popupControl: (id, action) => ipcRenderer.invoke('min:chat-records-window', id, action)
    })
    contextBridge.exposeInMainWorld('mxchatMinSetup', {
      async request (feature = 'tools', previewId) {
        if (previewId == null && !navigator.userActivation.isActive) throw Error('请点击要使用的功能，再请求 Min 授权')
        if (!['tools', 'ocr', 'speech'].includes(feature)) return false
        const enabled = await ipcRenderer.invoke('min:request-native-tools', feature, previewId)
        if (enabled) exposeLocalTools()
        return enabled
      }
    })
    if (ipcRenderer.sendSync('min:native-tools-bootstrap')) exposeLocalTools()
  }
}
