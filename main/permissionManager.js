var pendingPermissions = []
var grantedPermissions = []
var nextPermissionId = 1
const microphoneGrants = new WeakMap()
const { microphoneAllowedBySystem } = require('./mxchat-runtime/microphone.cjs')
const microphonePrompts = new WeakMap()
const watchedMicrophoneTabs = new WeakSet()

function finishMicrophonePrompt (contents, entry, allowed) {
  if (microphonePrompts.get(contents) !== entry) return
  microphonePrompts.delete(contents)
  entry.host.removeListener('closed', entry.cancel)
  if (entry.chrome && !entry.chrome.isDestroyed()) entry.chrome.send('min:microphone-request', false)
  if (entry.prompt && !entry.prompt.isDestroyed()) entry.prompt.destroy()
  for (const answer of entry.callbacks) answer(allowed)
}

function watchMicrophoneNavigation (contents) {
  if (watchedMicrophoneTabs.has(contents)) return
  watchedMicrophoneTabs.add(contents)
  const cancel = () => {
    microphoneGrants.delete(contents)
    const entry = microphonePrompts.get(contents)
    if (entry) {
      finishMicrophonePrompt(contents, entry, false)
    }
  }
  contents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) cancel()
  })
  contents.once('destroyed', cancel)
}

function hasPageMicrophonePermission (contents, origin) {
  return Boolean(contents && !contents.isDestroyed() && mxchatRuntime.sameOrigin(contents.getURL(), origin) &&
    (hasPersistentMicrophonePermission(origin) || microphoneGrants.get(contents) === origin))
}

function hasPersistentMicrophonePermission (origin) {
  return isNativeToolSite(origin) && settings.get('nativeToolsMicrophoneOrigin') === origin
}

function requestPageMicrophone (contents, answer, requestURL, requireNativeTrust = false) {
  let origin
  try { origin = mxchatRuntime.localToolsOrigin(requestURL) } catch { return answer(false) }
  const id = getTabIDFromWebContents(contents)
  const eligible = () => !contents.isDestroyed() && mxchatRuntime.sameOrigin(contents.getURL(), origin) &&
    (!requireNativeTrust || isNativeToolSite(origin))
  if (!id || !eligible()) return answer(false)
  if (hasPageMicrophonePermission(contents, origin)) {
    void microphoneAllowedBySystem().then(
      allowed => answer(allowed && eligible() && hasPageMicrophonePermission(contents, origin)), () => answer(false))
    return
  }

  const existing = microphonePrompts.get(contents)
  if (existing && existing.origin === origin) {
    if (existing.callbacks.length < 8) existing.callbacks.push(answer)
    else answer(false)
    if (existing.prompt && !existing.prompt.isDestroyed()) existing.prompt.focus()
    return
  }
  const host = floatingViews.get(id)?.floating || getWindowFromViewContents(contents) || windows.getCurrent()
  if (!host || host.isDestroyed()) return answer(false)

  watchMicrophoneNavigation(contents)
  const entry = { host, origin, callbacks: [answer], chrome: windows.getAll().includes(host) ? getWindowWebContents(host) : null }
  entry.cancel = () => finishMicrophonePrompt(contents, entry, false)
  microphonePrompts.set(contents, entry)
  host.once('closed', entry.cancel)
  if (entry.chrome && !entry.chrome.isDestroyed()) entry.chrome.send('min:microphone-request', true)
  const resolve = async result => {
    if (microphonePrompts.get(contents) !== entry) return
    const allowed = Boolean(result) && await microphoneAllowedBySystem() &&
      microphonePrompts.get(contents) === entry && eligible()
    if (allowed) {
      if (requireNativeTrust) settings.set('nativeToolsMicrophoneOrigin', origin)
      else microphoneGrants.set(contents, origin)
    }
    finishMicrophonePrompt(contents, entry, allowed)
  }
  try {
    if (host.isMinimized()) host.restore()
    entry.prompt = createPrompt({
      parent: host,
      width: 456,
      height: 222,
      title: '允许使用麦克风？',
      origin,
      text: requireNativeTrust
        ? '允许这个站点录音或语音转文字。不会开启摄像头，可在 Min 设置里撤销。'
        : '仅此标签页可用麦克风，关闭或刷新后失效。不会开启摄像头。',
      ok: requireNativeTrust ? '允许此站点' : '允许本标签页',
      cancel: '不允许',
      focusCancel: true,
      microphoneRequest: true,
      foreground: true
    }, result => { void resolve(result).catch(() => finishMicrophonePrompt(contents, entry, false)) })
  } catch {
    finishMicrophonePrompt(contents, entry, false)
  }
}

ipc.on('min:show-microphone-request', event => {
  const host = windows.windowFromContents(event.sender)?.win
  if (!host) return
  const entry = [...activePrompts].find(([contents, value]) =>
    !contents.isDestroyed() && value.options.parent === host && value.options.microphoneRequest)
  const prompt = entry && BrowserWindow.fromWebContents(entry[0])
  if (prompt && !prompt.isDestroyed()) {
    prompt.show()
    prompt.focus()
  } else {
    void showMicrophoneStatus(host).catch(() => {})
  }
})

/*
All permission requests are given to the renderer on each change,
it will figure out what updates to make
*/
function sendPermissionsToRenderers () {
  //send all requests to all windows - the tab bar in each will figure out what to display
  windows.getAll().forEach(function(win) {
    sendIPCToWindow(win, 'updatePermissions', pendingPermissions.concat(grantedPermissions).map(p => {
      // remove properties that can't be serialized over IPC
      return {
        permissionId: p.permissionId,
        tabId: p.tabId,
        origin: p.origin,
        permission: p.permission,
        details: p.details,
        granted: p.granted
      }
    }))
  })
}

function removePermissionsForContents (contents) {
  pendingPermissions = pendingPermissions.filter(perm => perm.contents !== contents)
  grantedPermissions = grantedPermissions.filter(perm => perm.contents !== contents)

  sendPermissionsToRenderers()
}

/*
Was permission already granted for this origin?
*/
function isPermissionGrantedForOrigin (requestOrigin, requestPermission, requestDetails) {
  for (var i = 0; i < grantedPermissions.length; i++) {
    if (requestOrigin === grantedPermissions[i].origin) {
      if (requestPermission === 'notifications' && grantedPermissions[i].permission === 'notifications') {
        return true
      }

      if (requestPermission === 'pointerLock' && grantedPermissions[i].permission === 'pointerLock') {
        return true
      }

      if (requestPermission === 'media' && grantedPermissions[i].permission === 'media') {
        // type 1: from permissionCheckHandler
        // request has a single media type
        if (requestDetails.mediaType && grantedPermissions[i].details.mediaTypes.includes(requestDetails.mediaType)) {
          return true
        }
        // type 2: from a permissionRequestHandler
        // request has multiple media types
        // TODO existing granted permissions should be merged together (i.e. if there is an existing permission for audio, and another for video, a new request for audio+video should be approved, but it currently won't be)
        if (requestDetails.mediaTypes && requestDetails.mediaTypes.every(type => grantedPermissions[i].details.mediaTypes.includes(type))) {
          return true
        }

        //type 3: a general media permission with no specific type
        //occurs immediately after granting a more specific permission type
        if (!requestDetails.mediaType && !requestDetails.mediaTypes && grantedPermissions[i].permission === 'media') {
          return true
        }
      }
    }
  }
  return false
}

/*
Is there already a pending request of the given type for this origin?
 */
function hasPendingRequestForOrigin (requestOrigin, permission, details) {
  for (var i = 0; i < pendingPermissions.length; i++) {
    if (requestOrigin === pendingPermissions[i].origin && permission === pendingPermissions[i].permission) {
      return true
    }
  }
  return false
}

function pagePermissionRequestHandler (webContents, permission, callback, details) {
  if (permission === 'fullscreen') {
    callback(true)
    return
  }

  if (!details.isMainFrame) {
    // not supported for now to simplify the UI
    callback(false)
    return
  }

  if (!details.requestingUrl) {
    callback(false)
    return
  }

  if (permission === 'clipboard-sanitized-write') {
    callback(true)
    return
  }
  if (permission === 'media' && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio') {
    requestPageMicrophone(webContents, callback, details.requestingUrl)
    return
  }

  let requestOrigin
  try {
    requestOrigin = new URL(details.requestingUrl).hostname
  } catch (e) {
    // invalid URL
    console.warn(e, details.requestingUrl)
    callback(false)
    return
  }

  /*
  Geolocation requires a Google API key (https://www.electronjs.org/docs/api/environment-variables#google_api_key), so it is disabled.
  Other permissions aren't supported for now to simplify the UI
  */
  if (['media', 'notifications', 'pointerLock'].includes(permission)) {
    /*
    If permission was previously granted for this origin in a different tab, new requests should be allowed
    */
    if (isPermissionGrantedForOrigin(requestOrigin, permission, details)) {
      callback(true)

      if (!grantedPermissions.some(grant => grant.contents === webContents && grant.permission === permission)) {
        grantedPermissions.push({
          permissionId: nextPermissionId,
          tabId: getTabIDFromWebContents(webContents),
          contents: webContents,
          origin: requestOrigin,
          permission: permission,
          details: details,
          granted: true
        })

        sendPermissionsToRenderers()
        nextPermissionId++
      }
    } else if (permission === 'notifications' && hasPendingRequestForOrigin(requestOrigin, permission, details)) {
      /*
      Sites sometimes make a new request for each notification, which can generate multiple requests if the first one wasn't approved.
      TODO this isn't entirely correct (some requests will be rejected when they should be pending) - correct solution is to show a single button to approve all requests in the UI.
      */
      callback(false)
    } else {
      pendingPermissions.push({
        permissionId: nextPermissionId,
        tabId: getTabIDFromWebContents(webContents),
        contents: webContents,
        origin: requestOrigin,
        permission: permission,
        details: details,
        callback: callback
      })

      sendPermissionsToRenderers()
      nextPermissionId++
    }

    /*
    Once this view is closed or navigated to a new page, these permissions should be revoked
    */
    webContents.on('did-start-navigation', function (e, url, isInPlace, isMainFrame, frameProcessId, frameRoutingId) {
      if (isMainFrame && !isInPlace) {
        removePermissionsForContents(webContents)
      }
    })
    webContents.once('destroyed', function () {
      // check whether the app is shutting down to avoid an electron crash (TODO remove this)
      if (windows.getAll().length > 0) {
        removePermissionsForContents(webContents)
      }
    })
  } else {
    callback(false)
  }
}

function pagePermissionCheckHandler (webContents, permission, requestingOrigin, details) {
  if (!details.isMainFrame && requestingOrigin !== details.embeddingOrigin) {
    return false
  }

  // TODO sometimes the origin field is blank, figure out why
  if (!requestingOrigin) {
    return false
  }

  if (permission === 'clipboard-sanitized-write') {
    return true
  }
  if (permission === 'fullscreen') return Boolean(details.isMainFrame)
  if (permission === 'media' && details.isMainFrame && details.mediaType !== 'video' &&
    hasPageMicrophonePermission(webContents, requestingOrigin)) return true

  let requestHostname
  try {
    requestHostname = new URL(requestingOrigin).hostname
  } catch (e) {
    // invalid URL
    console.warn(e, requestingOrigin)
    return false
  }

  return isPermissionGrantedForOrigin(requestHostname, permission, details)
}

app.once('ready', function () {
  session.defaultSession.setPermissionRequestHandler(pagePermissionRequestHandler)
  session.defaultSession.setPermissionCheckHandler(pagePermissionCheckHandler)
})

app.on('session-created', function (session) {
  session.setPermissionRequestHandler(pagePermissionRequestHandler)
  session.setPermissionCheckHandler(pagePermissionCheckHandler)
})

ipc.on('permissionGranted', function (e, permissionId) {
  for (var i = 0; i < pendingPermissions.length; i++) {
    if (permissionId && pendingPermissions[i].permissionId === permissionId) {
      pendingPermissions[i].granted = true
      pendingPermissions[i].callback(true)
      grantedPermissions.push(pendingPermissions[i])
      pendingPermissions.splice(i, 1)

      sendPermissionsToRenderers()
      break
    }
  }
})
