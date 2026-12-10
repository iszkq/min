const EventEmitter = require('events')

const webviews = require('webviews.js')
const readerView = require('readerView.js')
const tabAudio = require('tabAudio.js')
const dragula = require('dragula')
const settings = require('util/settings/settings.js')
const urlParser = require('util/urlParser.js')

const tabEditor = require('navbar/tabEditor.js')
const progressBar = require('navbar/progressBar.js')
const permissionRequests = require('navbar/permissionRequests.js')
const siteIcons = new Map()
let tabPreviewTimer = 0
let previewedTab = null

function hideTabPreview () {
  clearTimeout(tabPreviewTimer)
  if (!previewedTab) return
  previewedTab = null
  ipc.send('min:hide-tab-preview')
}

function showTabPreview (element, id) {
  if (tabBar.dragulaInstance?.dragging || sidebarDrag) return
  hideTabPreview()
  previewedTab = element
  tabPreviewTimer = setTimeout(() => {
    if (tabBar.dragulaInstance?.dragging || sidebarDrag || previewedTab !== element || !element.isConnected || !element.classList.contains('has-url')) return
    const sidebar = tabBar.container.getBoundingClientRect()
    ipc.send('min:show-tab-preview', { id, x: sidebar.right, y: element.getBoundingClientRect().top - 4 })
  }, 280)
}

const tabBar = {
  navBar: document.getElementById('navbar'),
  container: document.getElementById('tab-sidebar'),
  containerInner: document.getElementById('tabs-inner'),
  tabElementMap: {}, // tabId: tab element
  events: new EventEmitter(),
  dragulaInstance: null,
  getTab: function (tabId) {
    return tabBar.tabElementMap[tabId]
  },
  getTabInput: function (tabId) {
    return tabBar.getTab(tabId).querySelector('.tab-input')
  },
  setActiveTab: function (tabId) {
    hideTabPreview()
    var activeTab = document.querySelector('.tab-item.active')

    if (activeTab) {
      activeTab.classList.remove('active')
      activeTab.removeAttribute('aria-selected')
    }

    var el = tabBar.getTab(tabId)
    el.classList.add('active')
    el.setAttribute('aria-selected', 'true')
    tabEditor.updateAddress(tabId)

    requestAnimationFrame(function () {
      el.scrollIntoView({ block: 'nearest' })
    })
  },
  createTab: function (data) {
    var tabEl = document.createElement('div')
    tabEl.className = 'tab-item'
    tabEl.setAttribute('data-tab', data.id)
    tabEl.setAttribute('role', 'tab')
    tabEl.tabIndex = 0

    const siteIcon = document.createElement('span')
    siteIcon.className = 'tab-site-icon i carbon:globe'
    siteIcon.setAttribute('aria-hidden', 'true')
    const favicon = document.createElement('img')
    favicon.alt = ''
    favicon.hidden = true
    favicon.addEventListener('load', () => { favicon.hidden = false })
    favicon.addEventListener('error', () => { favicon.hidden = true })
    if (siteIcons.has(data.id)) favicon.src = siteIcons.get(data.id)
    siteIcon.appendChild(favicon)
    tabEl.appendChild(siteIcon)

    tabEl.appendChild(readerView.getButton(data.id))
    tabEl.appendChild(tabAudio.getButton(data.id))
    tabEl.appendChild(progressBar.create())

    // icons

    var iconArea = document.createElement('span')
    iconArea.className = 'tab-icon-area'

    if (data.private) {
      var pbIcon = document.createElement('i')
      pbIcon.className = 'icon-tab-is-private tab-icon tab-info-icon i carbon:view-off'
      iconArea.appendChild(pbIcon)
    }

    var closeTabButton = document.createElement('button')
    closeTabButton.type = 'button'
    closeTabButton.className = 'tab-icon tab-close-button'
    closeTabButton.setAttribute('aria-label', l('appMenuClose'))
    closeTabButton.title = l('appMenuClose')
    closeTabButton.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/></svg>'

    closeTabButton.addEventListener('click', function (e) {
      tabBar.events.emit('tab-closed', data.id)
      // prevent the searchbar from being opened
      e.stopPropagation()
    })

    iconArea.appendChild(closeTabButton)

    tabEl.appendChild(iconArea)

    // title

    var titleContainer = document.createElement('div')
    titleContainer.className = 'title-container'

    var title = document.createElement('span')
    title.className = 'title'

    // URL

    var urlElement = document.createElement('span')
    urlElement.className = 'url-element'

    titleContainer.appendChild(title)
    titleContainer.appendChild(urlElement)

    tabEl.appendChild(titleContainer)

    tabEl.addEventListener('pointerenter', event => {
      if (event.pointerType === 'mouse' && event.buttons === 0) showTabPreview(tabEl, data.id)
    })
    tabEl.addEventListener('pointerleave', hideTabPreview)
    tabEl.addEventListener('pointerdown', hideTabPreview)
    tabEl.addEventListener('click', () => tabBar.events.emit('tab-selected', data.id))
    tabEl.addEventListener('keydown', event => {
      if (event.target === tabEl && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault()
        tabBar.events.emit('tab-selected', data.id)
      }
    })

    tabEl.addEventListener('auxclick', function (e) {
      if (e.which === 2) { // if mouse middle click -> close tab
        tabBar.events.emit('tab-closed', data.id)
      }
    })

    tabBar.updateTab(data.id, tabEl)

    return tabEl
  },
  updateTab: function (tabId, tabEl = tabBar.getTab(tabId)) {
    var tabData = tabs.get(tabId)

    // update tab title
    var tabTitle

    const isNewTab = tabData.url === '' || tabData.url === urlParser.parse('min://newtab')
    if (isNewTab) {
      tabTitle = l('newTabLabel')
    } else if (tabData.title) {
      tabTitle = tabData.title
    } else if (tabData.loaded) {
      tabTitle = tabData.url
    }

    tabTitle = (tabTitle || l('newTabLabel')).substring(0, 500)

    var titleEl = tabEl.querySelector('.title')
    titleEl.textContent = tabTitle

    tabEl.setAttribute('aria-label', tabData.private ? tabTitle + ' (' + l('privateTab') + ')' : tabTitle)

    var tabUrl = urlParser.getDomain(tabData.url)
    if (tabUrl.startsWith('www.') && tabUrl.split('.').length > 2) {
      tabUrl = tabUrl.replace('www.', '')
    }

    tabEl.querySelector('.url-element').textContent = tabUrl
    if (tabs.getSelected() === tabId) tabEditor.updateAddress(tabId)

    if (tabUrl && !urlParser.isInternalURL(tabData.url)) {
      tabEl.classList.add('has-url')
    } else {
      tabEl.classList.remove('has-url')
    }

    // update tab audio icon
    var audioButton = tabEl.querySelector('.tab-audio-button')
    tabAudio.updateButton(tabId, audioButton)

    tabEl.querySelectorAll('.permission-request-icon').forEach(el => el.remove())

    permissionRequests.getButtons(tabId).reverse().forEach(function (button) {
      tabEl.insertBefore(button, tabEl.children[0])
    })

    var iconArea = tabEl.getElementsByClassName('tab-icon-area')[0]

    var insecureIcon = tabEl.getElementsByClassName('icon-tab-not-secure')[0]
    if (tabData.secure === true && insecureIcon) {
      insecureIcon.remove()
    } else if (tabData.secure === false && !insecureIcon) {
      var insecureIcon = document.createElement('i')
      insecureIcon.className = 'icon-tab-not-secure tab-icon tab-info-icon i carbon:unlocked'
      insecureIcon.title = l('connectionNotSecure')
      iconArea.appendChild(insecureIcon)
    }
  },
  updateAll: function () {
    hideTabPreview()
    empty(tabBar.containerInner)
    tabBar.tabElementMap = {}

    tabs.get().forEach(function (tab) {
      var el = tabBar.createTab(tab)
      tabBar.containerInner.appendChild(el)
      tabBar.tabElementMap[tab.id] = el
    })

    if (tabs.getSelected()) {
      tabBar.setActiveTab(tabs.getSelected())
    }
    tabBar.handleSizeChange()
  },
  addTab: function (tabId) {
    var tab = tabs.get(tabId)
    var index = tabs.getIndex(tabId)

    var tabEl = tabBar.createTab(tab)
    tabBar.containerInner.insertBefore(tabEl, tabBar.containerInner.childNodes[index])
    tabBar.tabElementMap[tabId] = tabEl
    tabBar.handleSizeChange()
  },
  removeTab: function (tabId) {
    var tabEl = tabBar.getTab(tabId)
    if (tabEl) {
      if (previewedTab === tabEl) hideTabPreview()
      // The tab does not have a corresponding .tab-item element.
      // This happens when destroying tabs from other task where this .tab-item is not present
      tabBar.containerInner.removeChild(tabEl)
      delete tabBar.tabElementMap[tabId]
      tabBar.handleSizeChange()
    }
  },
  handleDividerPreference: function (dividerPreference) {
    if (dividerPreference === true) {
      tabBar.navBar.classList.add('show-dividers')
    } else {
      tabBar.navBar.classList.remove('show-dividers')
    }
  },
  initializeTabDragging: function () {
    let releasePoint = null
    let startingPositions = []
    let scrollTop = 0
    const stack = tabBar.container.querySelector('.tab-sidebar-stack')
    tabBar.dragulaInstance = dragula([document.getElementById('tabs-inner')], {
      direction: 'vertical',
      slideFactorY: 8,
      revertOnSpill: true
    })

    // Keep the browser chrome under the pointer while dragging across a page view.
    tabBar.dragulaInstance.on('drag', function (el) {
      releasePoint = null
      scrollTop = stack.scrollTop
      startingPositions = Array.from(tabBar.containerInner.children).filter(tab => tab !== el).map(tab => {
        const rect = tab.getBoundingClientRect()
        return { id: tab.dataset.tab, center: rect.top + rect.height / 2 }
      })
      hideTabPreview()
      webviews.requestPlaceholder('sidebar-tab-drag')
    })

    function endPosition (event) {
      if (tabBar.dragulaInstance.dragging) releasePoint = { x: event.clientX, y: event.clientY }
    }
    document.addEventListener('pointerup', endPosition, true)
    document.addEventListener('mouseup', endPosition, true)

    tabBar.dragulaInstance.on('dragend', function (el) {
      const point = releasePoint
      releasePoint = null
      hideTabPreview()
      webviews.hidePlaceholder('sidebar-tab-drag')
      const id = el.dataset.tab
      if (!point || !tabs.get(id)) { tabBar.updateAll(); return }
      const sidebar = tabBar.container.getBoundingClientRect()
      const margin = 24
      if (point.x < sidebar.left - margin || point.x > sidebar.right + margin ||
          point.y < sidebar.top - margin || point.y > sidebar.bottom + margin) {
        tabBar.events.emit('tab-move-to-window', id)
        return
      }

      // Sort by pointer position in the sidebar, not by the floating mirror's
      // corner. The library's shadow can move while we drag across a row.
      const y = point.y + stack.scrollTop - scrollTop
      const next = startingPositions.find(tab => tab.center > y && tabs.get(tab.id))
      const from = tabs.getIndex(id)
      const target = next ? tabs.getIndex(next.id) : tabs.count()
      const to = target > from ? target - 1 : target
      if (from !== to) tabs.splice(to, 0, tabs.splice(from, 1)[0])
      tabBar.updateAll()
    })
  },
  handleSizeChange: function () {
    if (tabBar.container.offsetWidth < 176) {
      tabBar.container.classList.add('compact-tabs')
    } else {
      tabBar.container.classList.remove('compact-tabs')
    }
  }
}

window.addEventListener('resize', tabBar.handleSizeChange)
window.addEventListener('blur', hideTabPreview)
document.querySelector('.tab-sidebar-stack').addEventListener('scroll', hideTabPreview)

const sidebarToggle = document.getElementById('toggle-tab-sidebar')
const sidebarResize = document.getElementById('tab-sidebar-resize')
const collapsedWidth = 52
const minimumTabWidth = 144
const defaultTabWidth = 168
const collapseThreshold = 120
const maximumTabWidth = () => Math.max(minimumTabWidth, Math.min(320, Math.round(innerWidth * 0.42)))
let sidebarDrag = null

function showSidebarWidth (width, collapsed) {
  const maximum = maximumTabWidth()
  const expandedWidth = Math.min(maximum, Math.max(minimumTabWidth, width))
  document.body.style.setProperty('--mx-min-sidebar-expanded-width', expandedWidth + 'px')
  document.body.classList.toggle('tab-sidebar-collapsed', collapsed)
  sidebarToggle.setAttribute('aria-expanded', String(!collapsed))
  sidebarToggle.dataset.label = collapsed ? 'expandTabSidebar' : 'collapseTabSidebar'
  sidebarToggle.title = l(sidebarToggle.dataset.label)
  sidebarToggle.setAttribute('aria-label', sidebarToggle.title)
  sidebarResize.setAttribute('aria-valuemin', collapsedWidth)
  sidebarResize.setAttribute('aria-valuemax', maximum)
  sidebarResize.setAttribute('aria-valuenow', collapsed ? collapsedWidth : expandedWidth)
  tabBar.handleSizeChange()
}

function restoreSidebarPreference () {
  if (sidebarDrag) return
  const preference = settings.get('tabSidebarWidth')
  showSidebarWidth(Number.isInteger(preference) ? preference : defaultTabWidth, settings.get('collapseTabSidebar') === true)
}

function saveSidebarWidth (width) {
  const collapsed = width < collapseThreshold
  if (!collapsed) settings.set('tabSidebarWidth', Math.min(maximumTabWidth(), Math.max(minimumTabWidth, width)))
  settings.set('collapseTabSidebar', collapsed)
}

sidebarToggle.addEventListener('click', () => {
  settings.set('collapseTabSidebar', !document.body.classList.contains('tab-sidebar-collapsed'))
})
settings.listen('collapseTabSidebar', restoreSidebarPreference)
settings.listen('tabSidebarWidth', restoreSidebarPreference)
window.addEventListener('resize', restoreSidebarPreference)

sidebarResize.addEventListener('pointerdown', event => {
  if (event.button !== 0 || sidebarDrag) return
  const width = tabBar.container.offsetWidth
  sidebarDrag = { id: event.pointerId, x: event.clientX, width, current: width }
  sidebarResize.focus({ preventScroll: true })
  sidebarResize.setPointerCapture(event.pointerId)
  document.body.classList.add('tab-sidebar-resizing')
  event.preventDefault()
})
sidebarResize.addEventListener('pointermove', event => {
  if (sidebarDrag?.id !== event.pointerId) return
  sidebarDrag.current = Math.round(sidebarDrag.width + event.clientX - sidebarDrag.x)
  showSidebarWidth(sidebarDrag.current, sidebarDrag.current < collapseThreshold)
})
function finishSidebarResize (event) {
  if (sidebarDrag?.id !== event.pointerId) return
  const { current, width } = sidebarDrag
  sidebarDrag = null
  document.body.classList.remove('tab-sidebar-resizing')
  if (event.type === 'pointerup' && current !== width) saveSidebarWidth(current)
  else restoreSidebarPreference()
}
for (const event of ['pointerup', 'lostpointercapture']) sidebarResize.addEventListener(event, finishSidebarResize)
sidebarResize.addEventListener('dblclick', () => saveSidebarWidth(defaultTabWidth))
sidebarResize.addEventListener('keydown', event => {
  const width = tabBar.container.offsetWidth
  const target = {
    Home: collapsedWidth,
    End: maximumTabWidth(),
    ArrowLeft: width <= minimumTabWidth ? collapsedWidth : Math.max(minimumTabWidth, width - 16),
    ArrowRight: width === collapsedWidth ? minimumTabWidth : width + 16
  }[event.key]
  if (target === undefined) return
  event.preventDefault()
  saveSidebarWidth(target)
})

webviews.bindEvent('tab-site-icon', (tabId, data) => {
  if (data) siteIcons.set(tabId, data)
  else siteIcons.delete(tabId)
  const icon = tabBar.getTab(tabId)?.querySelector('.tab-site-icon img')
  if (!icon) return
  icon.hidden = true
  if (data) icon.src = data
  else icon.removeAttribute('src')
})
tasks.on('tab-destroyed', tabId => { siteIcons.delete(tabId) })

settings.listen('showDividerBetweenTabs', function (dividerPreference) {
  tabBar.handleDividerPreference(dividerPreference)
})

/* tab loading and progress bar status */
webviews.bindEvent('did-start-loading', function (tabId) {
  progressBar.update(tabBar.getTab(tabId).querySelector('.progress-bar'), 'start')
  tabs.update(tabId, { loaded: false })
})

webviews.bindEvent('did-stop-loading', function (tabId) {
  progressBar.update(tabBar.getTab(tabId).querySelector('.progress-bar'), 'finish')
  tabs.update(tabId, { loaded: true })
  tabBar.updateTab(tabId)
})

tasks.on('tab-updated', function (id, key) {
  var updateKeys = ['title', 'secure', 'url', 'muted', 'hasAudio']
  if (updateKeys.includes(key)) {
    tabBar.updateTab(id)
  }
})

permissionRequests.onChange(function (tabId) {
  if (tabs.get(tabId)) {
    tabBar.updateTab(tabId)
  }
})

tabBar.initializeTabDragging()

tabBar.container.addEventListener('dragover', e => e.preventDefault())

tabBar.container.addEventListener('drop', e => {
  e.preventDefault()
  var data = e.dataTransfer
  var path = data.files[0] ? 'file://' + electron.webUtils.getPathForFile(data.files[0]) : data.getData('text')
  if (!path) {
    return
  }
  if (tabEditor.isShown || tabs.isEmpty()) {
    webviews.update(tabs.getSelected(), path)
    tabEditor.hide()
  } else {
    require('browserUI.js').addTab(tabs.add({
      url: path,
      private: tabs.get(tabs.getSelected()).private
    }), { enterEditMode: false, openInBackground: !settings.get('openTabsInForeground') })
  }
})

module.exports = tabBar
