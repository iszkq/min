/* Handles messages that get sent from the menu bar in the main process */

var webviews = require('webviews.js')
var webviewGestures = require('webviewGestures.js')
var browserUI = require('browserUI.js')
var focusMode = require('focusMode.js')
var modalMode = require('modalMode.js')
var findinpage = require('findinpage.js')
var PDFViewer = require('pdfViewer.js')
var tabEditor = require('navbar/tabEditor.js')
var readerView = require('readerView.js')
var taskOverlay = require('taskOverlay/taskOverlay.js')
const chatLinkTabs = new Map()

module.exports = {
  initialize: function () {
    ipc.on('min:close-moved-task', function (event, id) {
      if (tasks.get(id) && tasks.getSelected()?.id !== id) browserUI.destroyTask(id)
    })
    ipc.on('zoomIn', function () {
      webviewGestures.zoomWebviewIn(tabs.getSelected())
    })

    ipc.on('zoomOut', function () {
      webviewGestures.zoomWebviewOut(tabs.getSelected())
    })

    ipc.on('zoomReset', function () {
      webviewGestures.resetWebviewZoom(tabs.getSelected())
    })

    ipc.on('print', function () {
      if (PDFViewer.isPDFViewer(tabs.getSelected())) {
        PDFViewer.printPDF(tabs.getSelected())
      } else if (readerView.isReader(tabs.getSelected())) {
        readerView.printArticle(tabs.getSelected())
      } else if (webviews.placeholderRequests.length === 0) {
        // work around #1281 - calling print() when the view is hidden crashes on Linux in Electron 12
        // TODO figure out why webContents.print() doesn't work in Electron 4
        webviews.callAsync(tabs.getSelected(), 'executeJavaScript', 'window.print()')
      }
    })

    ipc.on('findInPage', function () {
      /* Page search is not available in modal mode. */
      if (modalMode.enabled()) {
        return
      }

      findinpage.start()
    })

    ipc.on('inspectPage', function () {
      webviews.callAsync(tabs.getSelected(), 'toggleDevTools')
    })

    ipc.on('openEditor', function () {
      tabEditor.show(tabs.getSelected())
    })

    ipc.on('showBookmarks', function () {
      tabEditor.show(tabs.getSelected(), '!bookmarks ')
    })

    ipc.on('showHistory', function () {
      tabEditor.show(tabs.getSelected(), '!history ')
    })

    ipc.on('addTab', function (e, data) {
      /* new tabs can't be created in modal mode */
      if (modalMode.enabled()) {
        return
      }

      /* new tabs can't be created in focus mode */
      if (focusMode.enabled()) {
        focusMode.warn()
        return
      }

      if (data.webOnly && data.url) {
        const previous = chatLinkTabs.get(data.url)
        const task = previous && tasks.getTaskContainingTab(previous)
        if (task) {
          if (task.id !== tasks.getSelected().id) browserUI.switchToTask(task.id)
          browserUI.switchToTab(previous)
          return
        }
      }
      var newTab = tabs.add({
        url: data.url || ''
      })
      if (data.webOnly && data.url) {
        chatLinkTabs.set(data.url, newTab)
        if (chatLinkTabs.size > 256) chatLinkTabs.delete(chatLinkTabs.keys().next().value)
      }

      browserUI.addTab(newTab, {
        enterEditMode: !data.url, // only enter edit mode if the new tab is empty
        webOnly: data.webOnly === true
      })
    })

    ipc.on('mxchat-focus-tab', function (_event, id) {
      const task = tasks.getTaskContainingTab(id)
      if (!task) return
      if (task.id !== tasks.getSelected().id) browserUI.switchToTask(task.id)
      browserUI.switchToTab(id)
    })

    ipc.on('mxchat-close-tab', function (event, id) {
      const task = tasks.getTaskContainingTab(id)
      if (!task) return
      if (task.id === tasks.getSelected().id) browserUI.closeTab(id)
      else task.tabs.destroy(id)
    })

    ipc.on('mxchat-tab-detached', function (event, id) {
      if (tabs.getSelected() !== id) return
      const next = tabs.get().find(tab => tab.id !== id)
      if (next) browserUI.switchToTab(next.id, { focusWebview: false })
      else browserUI.addTab(undefined, { enterEditMode: false })
    })

    ipc.on('mxchat-tab-reattached', function (event, id) {
      const task = tasks.getTaskContainingTab(id)
      if (!task) return
      if (task.id !== tasks.getSelected().id) {
        task.tabs.setSelected(id)
        browserUI.switchToTask(task.id)
      } else {
        browserUI.switchToTab(id)
      }
    })

    ipc.on('saveCurrentPage', async function () {
      var currentTab = tabs.get(tabs.getSelected())

      // new tabs cannot be saved
      if (!currentTab.url) {
        return
      }

      // if the current tab is a PDF, let the PDF viewer handle saving the document
      if (PDFViewer.isPDFViewer(tabs.getSelected())) {
        PDFViewer.savePDF(tabs.getSelected())
        return
      }

      if (tabs.get(tabs.getSelected()).isFileView) {
        webviews.callAsync(tabs.getSelected(), 'downloadURL', [tabs.get(tabs.getSelected()).url])
      } else {
        var savePath = await ipc.invoke('showSaveDialog', {
          defaultPath: currentTab.title.replace(/[/\\]/g, '_')
        })

        // savePath will be undefined if the save dialog is canceled
        if (savePath) {
          if (!savePath.endsWith('.html')) {
            savePath = savePath + '.html'
          }
          webviews.callAsync(tabs.getSelected(), 'savePage', [savePath, 'HTMLComplete'])
        }
      }
    })

    ipc.on('toggleTaskOverlay', function () {
      taskOverlay.toggle()
    })

    ipc.on('goBack', function () {
      webviews.callAsync(tabs.getSelected(), 'goBack')
    })

    ipc.on('goForward', function () {
      webviews.callAsync(tabs.getSelected(), 'goForward')
    })
  }
}
