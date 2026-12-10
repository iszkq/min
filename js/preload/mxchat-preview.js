// UI-only compatibility for the mxchat web client. The site's own pop-out
// action keeps authenticated URLs, attachment state and toolbar handlers intact.
(function installMxchatPreviewAdapter () {
  if (process.isMainFrame && ['win32', 'darwin'].includes(process.platform) && ['http:', 'https:'].includes(window.location.protocol)) {
    const titles = new Set(['文档预览', '文件预览', '图片预览', '视频预览', '媒体预览'])
    const attempted = new WeakSet()
    const openLabel = /独立窗口|新窗口打开|弹出预览/
    const closeLabel = /关闭/
    const styles = `
      [data-min-preview-dialog] > .dialog-header {
        position: absolute !important; z-index: 4 !important; top: 0; right: 0; left: auto;
        min-height: 0 !important; height: 48px; gap: 4px; padding: 0 8px !important;
        background: transparent !important; border: 0 !important; pointer-events: none;
      }
      [data-min-preview-dialog] > .dialog-header h2 {
        position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%);
      }
      [data-min-preview-dialog] > .dialog-header button { pointer-events: auto; }
      [data-min-preview-dialog] .viewer-header { padding-inline-end: var(--min-dialog-controls, 54px) !important; }
      [data-min-preview-dialog][data-min-dialog-close] .viewer-window-controls { display: none !important; }
      [data-min-preview-dialog] :is(.dialog-header, .viewer-header),
      [data-min-preview-dialog] :is(.dialog-header, .viewer-header) :is(button, input, select, a) {
        app-region: no-drag !important; -webkit-app-region: no-drag !important;
      }
    `
    let lastIntent = 0
    let patched = false
    let scheduled = false
    const trackIntent = event => {
      if (event.isTrusted) lastIntent = Date.now()
    }
    window.addEventListener('click', trackIntent, true)
    window.addEventListener('keydown', trackIntent, true)

    const label = button => {
      return button.getAttribute('aria-label') || button.title || button.textContent.trim()
    }
    const configurePreviews = () => {
      if (!document.querySelector('main.app-shell > :is(.rail, .skip-link[href="#conversation"])')) return
      for (const dialog of document.querySelectorAll('dialog[open], .dialog[role="dialog"]')) {
        const header = dialog.querySelector(':scope > .dialog-header')
        if (!titles.has(header?.querySelector('h2')?.textContent.trim()) || !dialog.querySelector('.media-viewer .viewer-header')) continue
        const buttons = [...header.querySelectorAll('button')]
        const close = buttons.find(button => closeLabel.test(label(button)))
        const popout = buttons.find(button => openLabel.test(label(button)) ||
          button.querySelector('svg.lucide-external-link, svg.lucide-square-arrow-out-up-right')) ||
          (close && buttons.length === 2 ? buttons.find(button => button !== close) : null)

        if (!patched) {
          const sheet = new window.CSSStyleSheet()
          sheet.replaceSync(styles)
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
          patched = true
        }
        dialog.setAttribute('data-min-preview-dialog', '')
        dialog.toggleAttribute('data-min-dialog-close', Boolean(close))
        dialog.style.setProperty('--min-dialog-controls', (buttons.length * 36 + 20) + 'px')

        // Only follow a real action that opened a preview. If a page cannot
        // pop out, leave a single working toolbar instead of blanking the view.
        if (popout && !popout.disabled && popout.getAttribute('aria-disabled') !== 'true' &&
          !attempted.has(dialog) && lastIntent && Date.now() - lastIntent < 45000) {
          attempted.add(dialog)
          popout.click()
        }
      }
    }

    const schedule = () => {
      if (scheduled) return
      scheduled = true
      requestAnimationFrame(() => {
        scheduled = false
        configurePreviews()
      })
    }
    new window.MutationObserver(schedule).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open', 'role', 'disabled', 'aria-disabled']
    })
    schedule()
  }
})()
