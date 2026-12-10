const { ipcRenderer } = require('electron')
const webviews = require('webviews.js')

const permissionRequests = {
  requests: [],
  listeners: [],
  grantPermission: function (permissionId) {
    permissionRequests.requests.forEach(function (request) {
      if (request.permissionId && request.permissionId === permissionId) {
        ipcRenderer.send('permissionGranted', permissionId)
      }
    })
  },
  getIcons: function (request) {
    if (request.permission === 'notifications') {
      return ['carbon:chat']
    } else if (request.permission === 'pointerLock') {
      return ['carbon:cursor-1']
    } else if (request.permission === 'media' && request.details.mediaTypes) {
      var mediaIcons = {
        video: 'carbon:video'
      }
      // Microphone requests use the foreground permission prompt, not tab badges.
      return request.details.mediaTypes.map(t => mediaIcons[t]).filter(Boolean)
    }
    return []
  },
  getButtons: function (tabId) {
    var buttons = []
    const shown = new Set()
    permissionRequests.requests.forEach(function (request) {
      const icons = permissionRequests.getIcons(request)
      //don't display buttons for unsupported permission types
      if (icons.length === 0) {
        return
      }
  
      if (request.tabId === tabId) {
        if (shown.has(request.permission)) return
        shown.add(request.permission)
        var button = document.createElement('button')
        button.className = 'tab-icon permission-request-icon'
        if (request.granted) {
          button.classList.add('active')
        }
        icons.forEach(function (icon) {
          var el = document.createElement('i')
          el.className = 'i ' + icon
          button.appendChild(el)
        })
        button.addEventListener('click', function (e) {
          e.stopPropagation()
          if (request.granted) {
            webviews.callAsync(tabId, 'reload')
          } else {
            permissionRequests.grantPermission(request.permissionId)
            button.classList.add('active')
          }
        })
        buttons.push(button)
      }
    })
    return buttons
  },
  onChange: function (listener) {
    permissionRequests.listeners.push(listener)
  },
  initialize: function () {
    const microphone = document.getElementById('microphone-request-button')
    microphone.addEventListener('click', () => ipcRenderer.send('min:show-microphone-request'))
    ipcRenderer.on('min:microphone-request', (_event, pending) => { microphone.hidden = !pending })
    ipcRenderer.on('updatePermissions', function (e, data) {
      var oldData = permissionRequests.requests
      permissionRequests.requests = data
      oldData.forEach(function (req) {
        permissionRequests.listeners.forEach(listener => listener(req.tabId))
      })
      permissionRequests.requests.forEach(function (req) {
        permissionRequests.listeners.forEach(listener => listener(req.tabId))
      })
    })
  }
}

permissionRequests.initialize()

module.exports = permissionRequests
