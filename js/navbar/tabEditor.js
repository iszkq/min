var searchbar = require('searchbar/searchbar.js')
var webviews = require('webviews.js')
var modalMode = require('modalMode.js')
var urlParser = require('util/urlParser.js')
var searchEngine = require('util/searchEngine.js')
var settings = require('util/settings/settings.js')
var keyboardNavigationHelper = require('util/keyboardNavigationHelper.js')
var bookmarkStar = require('navbar/bookmarkStar.js')
var contentBlockingToggle = require('navbar/contentBlockingToggle.js')

const tabEditor = {
  container: document.getElementById('tab-editor'),
  input: document.getElementById('tab-editor-input'),
  address: document.getElementById('current-address'),
  addressText: document.getElementById('address-text'),
  addressIcon: document.getElementById('address-icon'),
  enginePicker: document.getElementById('search-engine-picker'),
  star: null,
  isShown: false,
  show: function (tabId, editingValue, showSearchbar) {
    /* Edit mode is not available in modal mode. */
    if (modalMode.enabled()) {
      return
    }

    tabEditor.container.hidden = false
    tabEditor.isShown = true

    bookmarkStar.update(tabId, tabEditor.star)
    contentBlockingToggle.update(tabId, tabEditor.contentBlockingToggle)

    webviews.requestPlaceholder('editMode')

    document.body.classList.add('is-edit-mode')

    var currentURL = urlParser.getSourceURL(tabs.get(tabId).url)
    if (currentURL === 'min://newtab') {
      currentURL = ''
    }

    tabEditor.input.value = editingValue || currentURL
    tabEditor.input.focus()
    if (!editingValue) {
      tabEditor.input.select()
    }
    // https://github.com/minbrowser/min/discussions/1506
    tabEditor.input.scrollLeft = 0

    searchbar.show(tabEditor.input)

    if (showSearchbar !== false) {
      if (editingValue) {
        searchbar.showResults(editingValue, null)
      } else {
        searchbar.showResults('', null)
      }
    }

  },
  updateAddress: function (tabId) {
    const tab = tabs.get(tabId)
    const url = urlParser.getSourceURL(tab?.url || '')
    const showURL = Boolean(url && url !== 'min://newtab')
    tabEditor.address.parentElement.classList.toggle('address-has-url', showURL)
    const display = showURL ? url : tabEditor.input.placeholder
    tabEditor.addressText.textContent = display
    tabEditor.address.title = display
    const icon = url.startsWith('https:') && tab?.secure ? 'locked' : url.startsWith('http:') ? 'unlocked' : 'search'
    tabEditor.addressIcon.className = 'i carbon:' + icon
  },
  hide: function () {
    tabEditor.enginePicker.hidePopover()
    tabEditor.container.hidden = true
    tabEditor.container.removeAttribute('style')
    tabEditor.isShown = false

    tabEditor.input.blur()
    searchbar.hide()

    document.body.classList.remove('is-edit-mode')

    webviews.hidePlaceholder('editMode')
  },
  initialize: function () {
    const engineButton = document.getElementById('search-engine-button')
    const options = document.getElementById('search-engine-options')
    const engineLabels = new Map([['Baidu', l('searchEngineBaidu')], ['Wikipedia', l('searchEngineWikipedia')]])
    const engineName = name => engineLabels.get(name) || name

    for (const engine of searchEngine.getAvailable()) {
      const option = document.createElement('button')
      option.type = 'button'
      option.dataset.engine = engine.name
      option.textContent = engineName(engine.name)
      const check = document.createElement('span')
      check.setAttribute('aria-hidden', 'true')
      check.textContent = '✓'
      option.append(check)
      option.addEventListener('click', () => {
        settings.set('searchEngine', { name: engine.name })
        tabEditor.enginePicker.hidePopover()
        tabEditor.input.focus()
        searchbar.showResults(tabEditor.input.value)
      })
      options.append(option)
    }

    settings.listen('searchEngine', () => {
      const { name } = searchEngine.getCurrent()
      const placeholder = name && name !== 'none'
        ? l('searchWithOrEnterAddress').replace('%s', engineName(name))
        : l('searchbarPlaceholder')
      tabEditor.input.placeholder = placeholder
      if (!tabEditor.address.parentElement.classList.contains('address-has-url')) tabEditor.addressText.textContent = placeholder
      for (const option of options.children) {
        option.setAttribute('aria-pressed', String(option.dataset.engine === name))
      }
    })

    engineButton.addEventListener('click', () => {
      if (tabEditor.enginePicker.matches(':popover-open')) {
        tabEditor.enginePicker.hidePopover()
        return
      }
      const id = tabs.getSelected()
      if (!tabEditor.isShown && id) tabEditor.show(id)
      if (!tabEditor.isShown) return
      tabEditor.enginePicker.showPopover()
      const selected = options.querySelector('[aria-pressed="true"]') || options.firstElementChild
      selected.focus({ preventScroll: true })
    })
    tabEditor.enginePicker.addEventListener('toggle', event => {
      engineButton.setAttribute('aria-expanded', String(event.newState === 'open'))
    })
    tabEditor.enginePicker.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      tabEditor.enginePicker.hidePopover()
      engineButton.focus()
    })
    document.addEventListener('pointerdown', event => {
      if (!tabEditor.enginePicker.contains(event.target) && !engineButton.contains(event.target)) {
        tabEditor.enginePicker.hidePopover()
      }
    })
    tabEditor.address.addEventListener('click', () => {
      const id = tabs.getSelected()
      if (id) tabEditor.show(id)
    })

    tabEditor.star = bookmarkStar.create()
    tabEditor.container.appendChild(tabEditor.star)

    tabEditor.contentBlockingToggle = contentBlockingToggle.create()
    tabEditor.container.appendChild(tabEditor.contentBlockingToggle)

    keyboardNavigationHelper.addToGroup('searchbar', tabEditor.container)

    tabEditor.input.addEventListener('input', function (e) {
      if (e.isComposing) {
        // This input will instead be handled during the compositionend event
        return
      }

      // handles all inputs except for the case where the selection is moved (since we call preventDefault() there)
      searchbar.showResults(this.value, {
        isDeletion: e.inputType.includes('delete')
      })
    })

    tabEditor.input.addEventListener('compositionend', function (e) {
      searchbar.showResults(this.value)
    })

    tabEditor.input.addEventListener('keypress', function (e) {
      if (e.keyCode === 13) { // return key pressed; update the url
        if (this.getAttribute('data-autocomplete-text') && this.getAttribute('data-autocomplete-text').toLowerCase() === this.value.toLowerCase()) {
          // The original autocompletion can contain additional information, such as a protocol or different capitalization than what was typed
          searchbar.openURL(this.getAttribute('data-autocomplete-ref') || this.getAttribute('data-autocomplete-text'), e)
        } else {
          searchbar.openURL(this.value, e)
        }
        e.preventDefault()
      }

      // on keydown, if the autocomplete result doesn't change, we move the selection instead of regenerating it to avoid race conditions with typing. Adapted from https://github.com/patrickburke/jquery.inlineComplete

      if (e.key && this.selectionEnd === this.value.length && this.value[this.selectionStart] === e.key) {
        this.selectionStart += 1
        e.preventDefault()
        searchbar.showResults(this.value.substring(0, this.selectionStart), {})
      }
    })

    document.getElementById('webviews').addEventListener('click', function () {
      tabEditor.hide()
    })
  }
}

tabEditor.initialize()

module.exports = tabEditor
