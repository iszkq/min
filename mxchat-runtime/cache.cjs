const fs = require('node:fs/promises');
const path = require('node:path');
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');

const budget = 128 * 1024 * 1024;

function createCache(directory) {
  const key = randomBytes(32), entries = new Map();
  let total = 0, pending = Promise.resolve(), closed = false;
  function serialize(task) {
    if (closed) return Promise.reject(Error('本机会话已结束'));
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  }
  return {
    get(id) { return serialize(async () => {
      const entry = entries.get(id);
      if (!entry) return null;
      const data = await fs.readFile(path.join(directory, id));
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(12, 28));
      const bytes = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
      entries.delete(id);
      entries.set(id, entry);
      return { bytes, mime: entry.mime };
    }); },
    put(id, bytes, mime) { return serialize(async () => {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
      const destination = path.join(directory, id), temporary = `${destination}.tmp`;
      try {
        await fs.writeFile(temporary, Buffer.concat([iv, cipher.getAuthTag(), encrypted]), { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, destination);
      } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
      total -= entries.get(id)?.size || 0;
      entries.delete(id);
      entries.set(id, { size: bytes.length, mime });
      total += bytes.length;
      while (total > budget || entries.size > 512) {
        const [oldest, entry] = entries.entries().next().value;
        await fs.rm(path.join(directory, oldest), { force: true });
        entries.delete(oldest);
        total -= entry.size;
      }
      return true;
    }); },
    async close() { closed = true; await pending; key.fill(0); },
  };
}

module.exports = { createCache };
