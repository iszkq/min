const fs = require('node:fs')
const path = require('node:path')

function ocrBundle (platform = process.platform, arch = process.arch) {
  const input = process.env.MXCHAT_OCR_BUNDLE
  if (!input) return null
  const directory = path.resolve(input)
  const entry = JSON.parse(fs.readFileSync(path.join(directory, 'models', 'models.json'), 'utf8'))
  const executable = path.join(directory, platform === 'win32' ? 'mxchat-ocr.exe' : 'mxchat-ocr')
  if (entry.platform !== platform || entry.arch !== arch || !fs.statSync(executable).isFile()) {
    throw Error('OCR 运行包与目标平台不匹配：' + platform + ' ' + arch)
  }
  return directory
}

module.exports = { ocrBundle }
