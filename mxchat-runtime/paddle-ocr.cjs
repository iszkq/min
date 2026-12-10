const { existsSync } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { randomUUID } = require('node:crypto')
const { validatePng } = require('./windows.cjs')

const execute = promisify(execFile)

function bundledOcr (resourcesPath) {
  const root = path.join(resourcesPath, 'mxchat-ocr')
  const binary = path.join(root, process.platform === 'win32' ? 'mxchat-ocr.exe' : 'mxchat-ocr')
  const models = path.join(root, 'models')
  if (!existsSync(binary) || !existsSync(path.join(models, 'models.json'))) return null

  async function recognizeFile (file, { signal } = {}) {
    const { stdout } = await execute(binary, [models, file], {
      signal, timeout: 60000, maxBuffer: 1024 * 1024, windowsHide: true, encoding: 'utf8'
    })
    const result = JSON.parse(stdout)
    if (typeof result.text !== 'string') throw Error('图文识别返回无效结果')
    return { text: result.text.trim(), engine: 'pp-ocrv5', engineLabel: 'PaddleOCR PP-OCRv5 · 本机识别' }
  }

  async function recognize (bytes, { directory, signal }) {
    validatePng(bytes)
    const file = path.join(directory, randomUUID() + '.png')
    try {
      await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
      return await recognizeFile(file, { signal })
    } finally { await fs.rm(file, { force: true }).catch(() => {}) }
  }
  return { recognize, recognizeFile }
}

module.exports = { bundledOcr }
