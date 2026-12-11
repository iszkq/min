const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { createCache } = require('./cache.cjs');

const port = 37649;
const MiB = 1024 * 1024;
const token = () => randomBytes(32).toString('hex');
const cacheId = /^[a-f0-9]{64}$/;
const sessionDirectory = /^mxchat-[a-f0-9]{64}$/;

function validOrigin(input) {
  const url = new URL(input);
  if (url.origin !== input || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)))) throw Error('请输入完整的网站来源，例如 https://chat.example.com');
  return url.origin;
}

function send(response, code, body) {
  response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readBody(request, limit, type) {
  if (request.headers['content-type'] !== type || Number(request.headers['content-length']) > limit) throw Error('文件类型无效或文件过大');
  const parts = [];
  let length = 0;
  for await (const part of request) {
    length += part.length;
    if (length > limit) throw Error('文件过大');
    parts.push(part);
  }
  return Buffer.concat(parts, length);
}

async function startHelper({ origin, root, createSpeech, createFileSpeech, ocr, capture, listenPort = port, leaseMs = 180000 }) {
  origin = validOrigin(origin);
  const pairingCode = token(), sessions = new Map(), pending = new Set();
  let closing = false, opening = 0, workCount = 0;
  async function end(key) {
    const session = sessions.get(key);
    if (!session) return;
    sessions.delete(key);
    session.controller.abort();
    await Promise.allSettled([session.cache.close(), session.speech.close(), session.fileSpeech?.close(), ...session.work]);
    await session.speech.close();
    await fs.rm(session.directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
  function release(key) {
    const finished = end(key).finally(() => pending.delete(finished));
    pending.add(finished);
    return finished;
  }
  async function route(request, response) {
    if (request.headers.host !== `127.0.0.1:${server.address()?.port}` || request.headers.origin !== origin) return send(response, 403, { error: '该网站无权连接本地助手' });
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.method === 'OPTIONS') {
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Mxchat-Mime, X-Mxchat-Audio-Job');
      response.setHeader('Access-Control-Allow-Private-Network', 'true');
      response.setHeader('Access-Control-Max-Age', '600');
      return response.writeHead(204).end();
    }
    if (closing) return send(response, 503, { error: '本地助手正在退出' });
    await ready;
    const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
    const { method } = request;
    const key = request.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    if (pathname === '/v1/session' && method === 'POST') {
      if (!key || !timingSafeEqual(Buffer.from(key), Buffer.from(pairingCode))) return send(response, 401, { error: '配对码无效，请使用本地助手显示的配对码' });
      if (sessions.size + opening >= 8) return send(response, 429, { error: '本地助手会话已满，请关闭闲置的 mxchat 页面' });
      opening++;
      try {
        const sessionKey = token();
        const directory = path.join(root, `mxchat-${token()}`);
        await fs.mkdir(directory, { mode: 0o700 });
        const session = { directory, controller: new AbortController(), cache: createCache(directory), lastUse: Date.now(), partial: '', streamId: null, work: new Set() };
        session.speech = createSpeech(text => { session.partial = text; });
        sessions.set(sessionKey, session);
        return send(response, 201, { token: sessionKey, ...(await session.speech.status()), ocr: Boolean(ocr), capture: Boolean(capture), fileSpeech: Boolean(createFileSpeech) });
      } finally { opening--; }
    }
    const session = sessions.get(key);
    if (!session) return send(response, 401, { error: '本机会话已结束，请重新连接' });
    session.lastUse = Date.now();
    if (pathname === '/v1/session' && method === 'DELETE') {
      await release(key);
      return send(response, 200, { closed: true });
    }
    if (pathname === '/v1/status' && method === 'GET') return send(response, 200, { ...(await session.speech.status()), ocr: Boolean(ocr), capture: Boolean(capture), fileSpeech: Boolean(createFileSpeech) });
    async function work(task) {
      if (session.controller.signal.aborted) throw Error('本机会话已结束');
      if (workCount >= 4 || session.work.size >= 2) throw Error('本地助手正忙，请稍后重试');
      workCount++;
      const result = Promise.resolve().then(task);
      session.work.add(result);
      try { return await result; } finally { workCount--; session.work.delete(result); }
    }
    if ((pathname === '/v1/capture' || pathname === '/v1/capture/edit') && method === 'POST' && capture) {
      const mode = pathname.endsWith('/edit') ? 'edit' : searchParams.get('long') === '1' ? 'long' : searchParams.get('hide') === '1' ? 'hide' : 'capture';
      const result = await work(async () => {
        const bytes = mode === 'edit' ? await readBody(request, 24 * MiB, 'image/png') : undefined;
        return capture({ mode, bytes, directory: session.directory, signal: session.controller.signal });
      });
      if (!result) return response.writeHead(204).end();
      return response.writeHead(200, { 'Content-Type': 'image/png' }).end(result);
    }
    if (pathname === '/v1/ocr' && method === 'POST' && ocr) {
      const value = await work(async () => {
        const bytes = await readBody(request, 24 * MiB, 'image/png');
        session.controller.signal.throwIfAborted();
        return ocr(bytes, { directory: session.directory, signal: session.controller.signal, highQuality: searchParams.get('quality') === 'high' });
      });
      return send(response, 200, value);
    }
    const fileAction = pathname.match(/^\/v1\/speech\/file\/(status|start|chunk|finish|progress|cancel)$/)?.[1];
    if (fileAction && createFileSpeech && method === (['status','progress'].includes(fileAction) ? 'GET' : 'POST')) {
      const tool = session.fileSpeech ??= createFileSpeech(session.directory);
      const owner = { toolId: 'browser-file-speech', checksum: '' };
      const id = request.headers['x-mxchat-audio-job'];
      if (fileAction === 'status') return send(response, 200, await tool.status());
      if (fileAction === 'progress') return send(response, 200, tool.progress(owner, id));
      if (fileAction === 'cancel') return send(response, 200, { cancelled: await tool.cancel(owner, id) });
      const result = await work(async () => {
        if (fileAction === 'finish') return tool.finish(owner, id);
        const bytes = await readBody(request, fileAction === 'start' ? 4096 : 8 * MiB, fileAction === 'start' ? 'application/json' : 'application/octet-stream');
        session.controller.signal.throwIfAborted();
        return fileAction === 'start' ? tool.start(owner, JSON.parse(bytes)) : tool.append(owner, id, bytes);
      });
      return send(response, 200, result ?? { ok: true });
    }
    if (pathname === '/v1/speech/transcribe' && method === 'POST') {
      const text = await work(async () => {
        const bytes = await readBody(request, 20 * MiB, 'audio/wav');
        session.controller.signal.throwIfAborted();
        return session.speech.transcribe(bytes);
      });
      if (text === null) return send(response, 409, { error: '请在桌面端安装「语音消息转文字」模型' });
      return send(response, 200, { text });
    }
    if (pathname === '/v1/speech/stream' && method === 'POST') {
      session.partial = '';
      const id = await work(() => session.speech.start());
      session.streamId = id;
      return send(response, 201, { id });
    }
    const stream = pathname.match(/^\/v1\/speech\/stream\/([a-f0-9-]{36})$/)?.[1];
    if (stream && stream === session.streamId) {
      if (method === 'PUT') {
        const rate = Number(searchParams.get('rate'));
        if (![16000,22050,24000,32000,44100,48000,96000].includes(rate)) throw Error('不支持的麦克风采样率');
        await work(async () => {
          const bytes = await readBody(request, 8192 * 4, 'application/octet-stream');
          if (!bytes.length || bytes.length % 4) throw Error('无效的麦克风采样');
          const samples = new Float32Array(bytes.length / 4);
          for (let i = 0; i < samples.length; i++) {
            const sample = bytes.readFloatLE(i * 4);
            if (!Number.isFinite(sample) || Math.abs(sample) > 1) throw Error('无效的麦克风采样');
            samples[i] = sample;
          }
          await session.speech.push({ sessionId: stream, samples, sampleRate: rate });
        });
        return send(response, 200, { partial: session.partial });
      }
      if (method === 'POST' || method === 'DELETE') {
        const result = method === 'POST' ? await work(() => session.speech.finish(stream)) : await session.speech.cancel(stream);
        session.streamId = null;
        return send(response, 200, { text: result || '' });
      }
    }
    const id = pathname.slice('/v1/cache/'.length);
    if (pathname.startsWith('/v1/cache/') && cacheId.test(id)) {
      if (method === 'GET') {
        const entry = await session.cache.get(id);
        if (!entry) return response.writeHead(404).end();
        response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'X-Mxchat-Mime': entry.mime, 'Access-Control-Expose-Headers': 'X-Mxchat-Mime' });
        return response.end(entry.bytes);
      }
      const mime = request.headers['x-mxchat-mime'] || 'application/octet-stream';
      if (method === 'PUT' && /^[\w.+-]{1,55}\/[\w.+-]{1,70}$/.test(mime)) {
        await work(async () => session.cache.put(id, await readBody(request, 16 * MiB, 'application/octet-stream'), mime));
        return send(response, 200, { saved: true });
      }
    }
    return send(response, 404, { error: '本地助手接口不存在' });
  }
  const server = http.createServer({ requestTimeout: 45000, headersTimeout: 10000 }, (request, response) => {
    route(request, response).catch(error => {
      if (!response.headersSent && !response.destroyed) send(response, 400, { error: error.code ? '本地助手暂时无法访问资源' : error.message });
    });
  });
  server.maxConnections = 24;
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  let ready = Promise.resolve();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(listenPort, '127.0.0.1', resolve); });
  ready = (async () => {
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (entry.isDirectory() && sessionDirectory.test(entry.name)) await fs.rm(path.join(root, entry.name), { recursive: true, force: true }).catch(() => {});
    }
  })();
  const sweep = setInterval(() => {
    for (const [key, value] of sessions) if (!value.work.size && Date.now() - value.lastUse >= leaseMs) release(key).catch(() => {});
  }, Math.min(30000, leaseMs));
  sweep.unref();
  return { pairingCode, port: server.address().port, async close() {
    closing = true;
    clearInterval(sweep);
    const stopped = new Promise(resolve => server.close(resolve));
    server.closeAllConnections();
    await stopped;
    await Promise.allSettled([...sessions.keys()].map(release).concat([...pending]));
  } };
}

module.exports = { startHelper, validOrigin };
