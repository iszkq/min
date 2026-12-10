const { ipcRenderer } = require('electron')

ipcRenderer.on('min:tab-preview-content', (_event, preview) => {
  document.body.classList.toggle('dark', preview.dark)
  document.getElementById('title').textContent = preview.title
  document.getElementById('domain').textContent = preview.domain
  const thumbnail = document.getElementById('thumbnail')
  if (preview.image) thumbnail.src = preview.image
  else thumbnail.removeAttribute('src')
  thumbnail.hidden = !preview.image
})
