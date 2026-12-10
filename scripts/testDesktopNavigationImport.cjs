const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { createHash, createCipheriv, randomBytes } = require('node:crypto')
const { readDesktopBookmarks, navigationAccount } = require('../mxchat-runtime/desktop-navigation-import.cjs')
const { HEADER } = require('../mxchat-runtime/protected-storage.cjs')

const hash = value => createHash('sha256').update(value).digest('hex')
test('read only the same account view and preserve its files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mxchat-nav-test-'))
  try {
    const identity = navigationAccount(JSON.stringify(['https://fixture.test','@same:fixture.test']))
    assert.equal(navigationAccount('["file:///bad","@same:fixture.test"]'),null)
    const other = navigationAccount(JSON.stringify(['https://fixture.test','@other:fixture.test']))
    const dir = path.join(root, hash(identity.account))
    const filename = path.join(dir, 'view-' + hash('view') + '.enc')
    const key = randomBytes(32), iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm',key,iv)
    cipher.setAAD(Buffer.from(identity.account+'\0view'))
    const meta = Buffer.from('{"mime":"application/json"}')
    const header = Buffer.alloc(4)
    header.writeUInt32BE(meta.length)
    const records = [
      {kind:'save',version:5,title:'有效网址',url:'https://example.test/'},
      {kind:'save',version:4,title:'重复',url:'https://example.test/'},
      {kind:'remove',version:6},
      {kind:'save',version:1,title:'拒绝账号密码',url:'https://user:secret@example.test/'}
    ]
    const body = Buffer.concat([cipher.update(Buffer.concat([header,meta,Buffer.from(JSON.stringify({version:1,records}))])),cipher.final()])
    const encrypted = Buffer.concat([iv,cipher.getAuthTag(),body])
    await fs.mkdir(dir)
    await fs.writeFile(filename, encrypted)
    await fs.writeFile(path.join(root,'key.enc'),Buffer.concat([HEADER,Buffer.from('fixture')]))
    const decrypt = async () => ({result:key.toString('hex')})
    assert.deepEqual(await readDesktopBookmarks(root, identity, {decrypt}), [{title:'有效网址',url:'https://example.test/'}])
    assert.deepEqual(await readDesktopBookmarks(root, other, {decrypt:async()=>{throw Error('unexpected key access')}}), [])
    assert.deepEqual(await fs.readFile(filename),encrypted)
  } finally { await fs.rm(root,{recursive:true,force:true}) }
})
