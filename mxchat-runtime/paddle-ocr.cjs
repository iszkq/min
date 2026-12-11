const { existsSync } = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { validatePng } = require('./windows.cjs')

const limits = { startup: 60000, request: 60000, output: 1024 * 1024, jobs: 4 }

function bundledOcr (resourcesPath) {
  const root = path.join(resourcesPath, 'mxchat-ocr')
  const binary = path.join(root, process.platform === 'win32' ? 'mxchat-ocr.exe' : 'mxchat-ocr')
  const models = path.join(root, 'models')
  if (!existsSync(binary) || !existsSync(path.join(models, 'models.json'))) return null

  let active
  let closing = false
  let requestId = 0

  function finish (job, error, value) {
    clearTimeout(job.timer)
    job.signal?.removeEventListener('abort', job.abort)
    if (error) job.reject(error)
    else job.resolve(value)
  }

  function stop (state, error) {
    if (active !== state) return
    active = undefined
    clearTimeout(state.startTimer)
    state.rejectReady(error)
    if (state.job) finish(state.job, state.job.cancelled || error)
    for (const job of state.queue) finish(job, error)
    state.job = undefined
    state.queue.length = 0
    state.process.kill()
  }

  function dispatch (state) {
    if (active !== state || !state.isReady || state.job) return
    const job = state.queue.shift()
    if (!job) return
    state.job = job
    job.timer = setTimeout(() => stop(state, Error('本机文字识别超时')), limits.request)
    state.process.stdin.write(JSON.stringify({ id: job.id, file: job.file, highQuality: job.highQuality }) + '\n', error => {
      if (error) stop(state, Error('本机文字识别进程已断开'))
    })
  }

  function handleLine (state, line) {
    let message
    try { message = JSON.parse(line) } catch { return stop(state, Error('图文识别返回无效结果')) }
    if (message?.ready === true && !state.isReady) {
      state.isReady = true
      clearTimeout(state.startTimer)
      state.resolveReady()
      dispatch(state)
      return
    }
    const job = state.job
    if (!job || message?.id !== job.id) return stop(state, Error('图文识别返回无效结果'))
    state.job = undefined
    if (job.cancelled) finish(job, job.cancelled)
    else if (typeof message.text === 'string') {
      const profile = ['fast', 'standard'].includes(message.profile) ? message.profile : undefined
      const mode = profile === 'fast' ? '轻量识别' : job.highQuality ? '高精度识别' : '本机识别'
      finish(job, null, { text: message.text.trim(), engine: 'pp-ocrv5', engineLabel: 'PaddleOCR PP-OCRv5 · ' + mode, profile })
    } else finish(job, Error('本机图文识别未完成'))
    dispatch(state)
  }

  function worker () {
    if (closing) throw Error('OCR worker is closed')
    if (active) return active
    const proc = spawn(binary, [models, '--worker'], {
      cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
    })
    const state = { process: proc, queue: [], output: '', isReady: false }
    state.ready = new Promise((resolve, reject) => {
      state.resolveReady = resolve
      state.rejectReady = reject
    })
    state.ready.catch(() => {})
    active = state
    state.startTimer = setTimeout(() => stop(state, Error('本机 OCR 模型加载超时')), limits.startup)
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', chunk => {
      if (active !== state) return
      state.output += chunk
      if (state.output.length > limits.output) return stop(state, Error('OCR 结果过长'))
      let index
      while (active === state && (index = state.output.indexOf('\n')) !== -1) {
        const line = state.output.slice(0, index).trim()
        state.output = state.output.slice(index + 1)
        if (line) handleLine(state, line)
      }
    })
    proc.stderr.resume()
    proc.stdin.on('error', () => stop(state, Error('本机文字识别进程已断开')))
    proc.once('error', () => stop(state, Error('无法启动本机文字识别')))
    proc.once('exit', () => stop(state, Error('本机文字识别进程已退出')))
    return state
  }

  async function warm () {
    const state = worker()
    await state.ready
  }

  async function recognizeFile (file, { signal, highQuality } = {}) {
    signal?.throwIfAborted()
    const state = worker()
    if (state.queue.length + Number(Boolean(state.job)) >= limits.jobs) {
      const error = Error('正在处理其他图片，请稍后再试')
      error.code = 'OCR_BUSY'
      throw error
    }
    return new Promise((resolve, reject) => {
      const job = { id: ++requestId, file: path.resolve(file), signal, highQuality, resolve, reject }
      job.abort = () => {
        const cancelled = signal.reason instanceof Error ? signal.reason : new DOMException('OCR 已取消', 'AbortError')
        if (state.job === job) {
          // Keep the temporary file until this bounded call returns. This
          // avoids interrupting the worker and discarding other queued jobs.
          job.cancelled = cancelled
        } else {
          const index = state.queue.indexOf(job)
          if (index < 0) return
          state.queue.splice(index, 1)
          finish(job, cancelled)
        }
      }
      state.queue.push(job)
      signal?.addEventListener('abort', job.abort, { once: true })
      dispatch(state)
    })
  }

  async function recognize (bytes, { directory, signal, highQuality }) {
    validatePng(bytes)
    signal?.throwIfAborted()
    const file = path.join(directory, randomUUID() + '.png')
    try {
      await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
      return await recognizeFile(file, { signal, highQuality })
    } finally { await fs.rm(file, { force: true }).catch(() => {}) }
  }

  function close () {
    closing = true
    if (active) stop(active, Error('OCR worker is closed'))
  }

  return { warm, recognize, recognizeFile, close }
}

module.exports = { bundledOcr }
