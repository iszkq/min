const fs = require('node:fs/promises')
const path = require('node:path')
const {createHash, createDecipheriv} = require('node:crypto')
const {createProtectedStorage, HEADER} = require('./protected-storage.cjs')

const hash = value => createHash('sha256').update(value).digest('hex')
function navigationAccount (value) {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const fields = JSON.parse(value)
    if (!Array.isArray(fields) || fields.length !== 2 || typeof fields[0] !== 'string' ||
      typeof fields[1] !== 'string' || !/^@[^:\s]+:[^\s]+$/.test(fields[1])) return null
    const url = URL.parse(fields[0])
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
    return { account: JSON.stringify(fields), accountName: fields[1], homeserver: url.origin }
  } catch { return null }
}

async function readSized (filename, maximum) {
  const file = await fs.open(filename, 'r')
  try {
    const stats = await file.stat()
    if (!stats.isFile() || stats.size > maximum) throw Error('本机导航收藏记录格式无效')
    const buffer=Buffer.alloc(stats.size)
    const {bytesRead}=await file.read(buffer,0,buffer.length,0)
    if (bytesRead!==buffer.length) throw Error('本机导航收藏正在更新，请重试')
    return buffer
  } finally { await file.close() }
}

// Read only the encrypted desktop navigation view for this exact account.
// Never read desktop credentials, use the Matrix keys, or write to its cache.
async function readDesktopBookmarks (root, identity, { decrypt } = {}) {
  const file = path.join(root, hash(identity.account), 'view-' + hash('view') + '.enc')
  let bytes
  try { bytes = await readSized(file, 8 * 1024 * 1024 + 2048) }
  catch (error) { if (error.code === 'ENOENT') return []; throw error }
  const protectedKey = await readSized(path.join(root, 'key.enc'), 16384)
  if (!protectedKey.subarray(0, HEADER.length).equals(HEADER)) throw Error('此桌面版使用旧缓存格式，请从原设备同步或导出网址')
  const decoded = await (decrypt || createProtectedStorage(null).decryptStringAsync)(protectedKey)
  if (!/^[a-f0-9]{64}$/i.test(decoded.result)) throw Error('无法读取桌面导航收藏')
  const key = Buffer.from(decoded.result, 'hex')
  let plain
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0,12))
    decipher.setAAD(Buffer.from(identity.account + '\0view'))
    decipher.setAuthTag(bytes.subarray(12,28))
    plain = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])
    const length = plain.readUInt32BE(0)
    if (length > 2048 || length >= plain.length - 4 ||
      JSON.parse(plain.subarray(4, 4 + length).toString()).mime !== 'application/json') throw Error('本机导航收藏记录格式无效')
    const record = JSON.parse(plain.subarray(4 + length).toString())
    if (record.version !== 1 || !Array.isArray(record.records) || record.records.length > 1600) throw Error('本机导航收藏记录格式无效')
    const items = new Map()
    for (const row of record.records.slice().sort((a,b)=>b.version-a.version)) {
      if (row?.kind !== 'save' || typeof row.title !== 'string' || !row.title.trim() || row.title.length > 80 ||
        /[\x00-\x1f\x7f]/.test(row.title) || typeof row.url !== 'string' || row.url.length > 2048 ||
        /[\x00-\x20\x7f\\]/.test(row.url)) continue
      const url = URL.parse(row.url)
      if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !items.has(url.href)) {
        items.set(url.href, { title: row.title.trim(), url: url.href })
        if (items.size >= 200) break
      }
    }
    return [...items.values()]
  } finally { key.fill(0); plain?.fill(0) }
}

module.exports = {navigationAccount, readDesktopBookmarks}
