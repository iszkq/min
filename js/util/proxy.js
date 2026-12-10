const systemProxy = { mode: 'system' }
let proxyConfig = systemProxy

function applyBrowserProxy (browsingSession, reconnect) {
  return browsingSession.setProxy(proxyConfig)
    .then(() => {
      if (reconnect) return browsingSession.closeAllConnections()
    })
    .catch(error => console.error('Could not apply browser proxy settings:', error.message))
}

settings.listen('proxy', (proxy = {}) => {
  switch (proxy.type) {
    case 0:
      proxyConfig = { mode: 'direct' }
      break
    case 1:
      proxyConfig = {
        mode: 'fixed_servers',
        proxyRules: proxy.proxyRules || '',
        proxyBypassRules: proxy.proxyBypassRules || ''
      }
      break
    case 2:
      proxyConfig = proxy.pacScript ? { mode: 'pac_script', pacScript: proxy.pacScript } : systemProxy
      break
    default:
      proxyConfig = systemProxy
  }

  if (app.isReady()) {
    const sessions = new Set(webContents.getAllWebContents().map(contents => contents.session))
    sessions.add(session.defaultSession)
    for (const browsingSession of sessions) applyBrowserProxy(browsingSession, true)
  }
})

app.on('session-created', browsingSession => applyBrowserProxy(browsingSession, false))
