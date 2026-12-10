const fs = require('node:fs/promises')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { installedModels, modelStore } = require('../mxchat-runtime/windows.cjs')
const { createOfflineSpeech } = require('../mxchat-runtime/offline-speech.cjs')

const models = [
  { id: 'offline-dictation', kind: 'streaming', files: ['encoder', 'decoder', 'joiner', 'tokens'] },
  { id: 'offline-transcription', kind: 'sensevoice', files: ['model', 'tokens'] }
]

async function bundleModels (destination) {
  const customRoot = process.env.MXCHAT_MODEL_PACKS
  const source = customRoot ? installedModels(path.resolve(customRoot)) : modelStore()
  const ffmpeg = require('ffmpeg-static')
  if (!ffmpeg) throw Error('当前平台缺少 FFmpeg 运行库')
  execFileSync(ffmpeg, ['-version'], { timeout: 10000, windowsHide: true })

  for (const model of models) {
    const pack = await source.active(model.kind)
    if (!pack) throw Error('打包缺少 ' + model.id + '，请指定本次构建的模型目录')
    const base = path.join(destination, model.id)
    const folder = path.join(base, pack.checksum)
    await fs.mkdir(folder, { recursive: true })
    const assets = model.files.map(key => pack.manifest[key])
    const notices = (await fs.readdir(pack.directory, { withFileTypes: true }))
      .filter(file => file.isFile() && /^(license|notice|readme)(\.|$)/i.test(file.name))
      .map(file => file.name)
    for (const name of new Set(['mxchat-tool.json', ...assets, ...notices])) {
      const target = path.join(folder, name)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.copyFile(path.join(pack.directory, name), target)
    }
    await fs.writeFile(path.join(base, 'active.json'), JSON.stringify({ id: model.id, kind: model.kind, checksum: pack.checksum }))
  }

  const bundled = installedModels(destination)
  const speech = createOfflineSpeech(bundled, () => {})
  try {
    for (const model of models) {
      const pack = await bundled.active(model.kind)
      if (!pack) throw Error('打包后的模型校验失败：' + model.id)
      const release = await speech.prepareChange(pack)
      await release({ committed: false })
    }
  } finally { await speech.close() }
}

module.exports = { bundleModels }
