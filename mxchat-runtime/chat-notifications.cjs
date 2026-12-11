function createChatNotifications (Notification, windowFor) {
  const states = new WeakMap()

  function closeRoom (state, roomId) {
    const item = state.active.get(roomId)
    if (!item) return
    state.active.delete(roomId)
    item.notification.close()
  }

  function clear (record, state) {
    for (const roomId of state.active.keys()) closeRoom(state, roomId)
    clearTimeout(state.flashTimer)
    const win = windowFor(record)
    if (win && !win.isDestroyed()) win.flashFrame?.(false)
  }

  function status (record) {
    return { supported: Notification.isSupported(), error: states.get(record)?.error || '' }
  }

  function configure (record, { account, preferences } = {}) {
    if (typeof account !== 'string' || !account || account.length > 2048) return false
    const current = states.get(record)
    if (current) clear(record, current)
    const rooms = current?.account === account ? current.rooms : new Map()
    states.set(record, { account, rooms, active: new Map(), preferences: {
      desktop: preferences?.desktop !== false,
      sound: preferences?.sound !== false,
      preview: preferences?.preview !== false,
      flash: preferences?.flash !== false
    } })
    return status(record)
  }

  function update (record, { account, rooms } = {}) {
    const state = states.get(record)
    if (!state || account !== state.account || !Array.isArray(rooms) || rooms.length > 10000) return false
    const next = new Map()
    for (const room of rooms) {
      if (typeof room?.id !== 'string' || !room.id.startsWith('!') || room.id.length > 1024 ||
          typeof room.name !== 'string' || room.name.length > 1024 || typeof room.muted !== 'boolean' ||
          !Number.isFinite(room.unread) || room.unread < 0) return false
      next.set(room.id, room)
    }
    for (const roomId of state.active.keys()) {
      const room = next.get(roomId)
      if (!room?.unread || room.muted) closeRoom(state, roomId)
    }
    state.rooms = next
    return true
  }

  function show (record, { account, roomId, eventId, sender, body } = {}) {
    const state = states.get(record)
    const room = state?.rooms.get(roomId)
    const win = windowFor(record)
    if (!state || account !== state.account || !room || room.muted || !win || win.isDestroyed() ||
        typeof eventId !== 'string' || !eventId.startsWith('$') || eventId.length > 1024 ||
        typeof sender !== 'string' || sender.length > 255 || typeof body !== 'string' || body.length > 500) return false
    if (state.active.get(roomId)?.eventId === eventId) return false
    const { desktop, sound, preview, flash } = state.preferences
    if (flash && !win.isFocused() && win.flashFrame) {
      clearTimeout(state.flashTimer)
      win.flashFrame(true)
      state.flashTimer = setTimeout(() => { if (!win.isDestroyed()) win.flashFrame(false) }, 5000)
      state.flashTimer.unref()
    }
    if (!desktop || !Notification.isSupported()) return false
    closeRoom(state, roomId)
    if (state.active.size >= 32) closeRoom(state, state.active.keys().next().value)
    const notification = new Notification({
      title: preview ? room.name : 'mxchat',
      body: preview ? sender + '：' + body : '收到一条新消息',
      silent: !sound
    })
    const item = { notification, eventId }
    state.active.set(roomId, item)
    notification.on('click', () => {
      const contents = record.view.webContents
      if (record.closed || contents.isDestroyed() || !record.isOriginAllowed() ||
          URL.parse(contents.getURL())?.origin !== record.origin || states.get(record) !== state ||
          state.active.get(roomId) !== item || state.rooms.get(roomId)?.muted !== false) return
      if (record.focusChat?.()) contents.send('mxchat:notifications-open', { roomId })
      closeRoom(state, roomId)
    })
    const failed = () => {
      if (state.active.get(roomId) === item) state.active.delete(roomId)
      state.error = '系统通知未能显示，请检查通知权限'
    }
    notification.on('failed', failed)
    try { notification.show(); return true } catch { failed(); return false }
  }

  function reset (record, account) {
    const state = states.get(record)
    if (!state || (account && account !== state.account)) return false
    clear(record, state)
    states.delete(record)
    return true
  }

  return { configure, update, show, reset, status }
}

module.exports = { createChatNotifications }
