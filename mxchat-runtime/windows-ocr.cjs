const { spawn } = require('node:child_process');
const path = require('node:path');

function createWindowsOcr(script) {
  let worker, current, closed = false;
  const queue = [];
  const home = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'));
  env.PSModulePath = path.join(home, 'Modules');

  function finish(job, error, result) {
    clearTimeout(job.timer);
    job.signal?.removeEventListener('abort', job.abort);
    if (error) job.reject(error);
    else job.resolve(result);
  }

  function stop(error) {
    if (current) current.error ||= error;
    worker?.kill();
  }

  function warm() {
    if (closed || worker) return;
    const child = spawn(path.join(home, 'powershell.exe'), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Server'
    ], { windowsHide: true, env });
    worker = child;
    let output = '';
    const failure = () => Error('Windows OCR 识别失败');

    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (worker !== child || current?.error) return;
      output += chunk;
      if (output.length > 1024 * 1024) return stop(Error('Windows OCR 结果过长'));
      const end = output.indexOf('\n');
      if (end === -1) return;
      try {
        const response = JSON.parse(output.slice(0, end).replace(/^\uFEFF/, ''));
        output = output.slice(end + 1);
        if (!current || (typeof response.text !== 'string' && typeof response.error !== 'string')) throw failure();
        const job = current;
        current = null;
        const error = response.error === 'NO_OCR_LANGUAGE' ? Error('Windows 未安装 OCR 语言包') : response.error ? failure() : null;
        finish(job, error, response.text);
        dispatch();
      } catch (error) { stop(error); }
    });
    child.stderr.resume();
    child.stdin.on('error', () => stop(failure()));
    child.on('error', () => stop(failure()));
    child.once('close', () => {
      worker = null;
      if (current) {
        const job = current;
        current = null;
        finish(job, job.error || failure());
      }
      dispatch();
    });
  }

  function dispatch() {
    if (closed || current || !queue.length) return;
    warm();
    const job = queue.shift();
    current = job;
    job.timer = setTimeout(() => stop(Error('识别超时，请重试')), 60000);
    worker.stdin.write(JSON.stringify({ imagePath: job.file }) + '\n');
  }

  function recognize(file, signal) {
    signal?.throwIfAborted();
    if (closed) throw Error('Windows OCR 已关闭');
    return new Promise((resolve, reject) => {
      const job = { file, signal, resolve, reject };
      job.abort = () => {
        if (current === job) return stop(signal.reason);
        queue.splice(queue.indexOf(job), 1);
        finish(job, signal.reason);
      };
      signal?.addEventListener('abort', job.abort, { once: true });
      queue.push(job);
      dispatch();
    });
  }

  function close() {
    closed = true;
    const error = Error('Windows OCR 已关闭');
    for (const job of queue.splice(0)) finish(job, error);
    stop(error);
  }

  return { warm, recognize, close };
}

module.exports = { createWindowsOcr };
