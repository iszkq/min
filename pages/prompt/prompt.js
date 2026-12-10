const { ipcRenderer } = require('electron')

function cancel () {
  ipcRenderer.send('close-prompt', '')
  window.close()
}

function response () {
  var values = {}

  const inputs = document.getElementsByTagName('input')
  for (var i = 0; i < inputs.length; i++) {
    const input = inputs[i]
    values[input.id] = input.value
  }

  ipcRenderer.send('close-prompt', values)
  window.close()
}

// flip the button order on mac

document.addEventListener('DOMContentLoaded', function() {
  if (navigator.platform === 'MacIntel') {
    document.getElementById('cancel').parentNode.insertBefore(document.getElementById('cancel'), document.getElementById('ok'))
  }
})


window.addEventListener('load', function () {
  var options = ipcRenderer.sendSync('open-prompt', '')
  var params = JSON.parse(options)
  const { title, rows = [], okLabel = 'OK', cancelLabel = 'Cancel', darkMode = false, values = [] } = params
  const ok = document.getElementById('ok')
  const cancelButton = document.getElementById('cancel')

  if (title) {
    const heading = document.getElementById('prompt-title')
    document.body.classList.add('min-prompt')
    heading.textContent = title
    heading.hidden = false
  }
  if (params.originLabel) {
    const origin = document.getElementById('prompt-origin')
    origin.textContent = params.originLabel
    origin.hidden = false
  }

  if (rows.length) {
    const list = document.getElementById('prompt-status')
    for (const status of rows) {
      const row = document.createElement('li')
      const name = document.createElement('span')
      const detail = document.createElement('span')
      name.textContent = status.name
      detail.textContent = status.ready ? '已安装' : '未安装'
      detail.className = status.ready ? 'model-ready' : 'model-missing'
      row.append(name, detail)
      list.append(row)
    }
    list.hidden = false
  }

  if (values && values.length > 0) {
    const inputContainer = document.getElementById('input-container')

    values.forEach((value, index) => {
      var input = document.createElement('input')
      input.type = value.type
      input.placeholder = value.placeholder
      input.id = value.id
      input.value = value.value || ''
      inputContainer.appendChild(input)

      if (index === 0) {
        input.focus()
      }

      if (index < values.length - 1) {
        input.style.marginBottom = '0.4em'
        const br = document.createElement('br')
        inputContainer.appendChild(br)
      }

      input.addEventListener('keydown', function (e) {
        if (e.keyCode === 13) {
          if (index < values.length - 1) {
            // focus next input
            document.getElementsByTagName('input')[index + 1].focus()
          } else {
            response()
          }
        }
      })
    })
  }

  if (darkMode === 1 || darkMode === true) { document.body.classList.add('dark-mode') }
  if (params.label) {
    document.getElementById('label').textContent = params.label
  } else {
    document.getElementById('label').hidden = true
  }
  ok.value = okLabel
  cancelButton.hidden = cancelLabel === false
  if (cancelLabel !== false) cancelButton.value = cancelLabel
  if (!values.length) (params.focusCancel && !cancelButton.hidden ? cancelButton : ok).focus()
  ok.addEventListener('click', response)
  cancelButton.addEventListener('click', cancel)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') cancel()
  })
})
