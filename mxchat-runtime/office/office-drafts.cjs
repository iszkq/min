const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes, randomUUID, createHash, createCipheriv, createDecipheriv } = require('node:crypto');
const LIMIT = 50 * 1024 * 1024;

// Working copies are durable documents, separate from the evictable media cache.
// File names and record contents reveal neither account nor attachment metadata.
class OfficeDraftStore {
  constructor({root,safeStorage}) { this.root=root; this.storage=safeStorage; this.pending=Promise.resolve(); }
  async forgetKey(){await this.pending;const previous=this.keyPromise;this.keyPromise=null;if(previous)(await previous).fill(0);}
  async key() {
    if (!this.keyPromise) this.keyPromise=(async()=>{
      await fs.mkdir(this.root,{recursive:true});
      const file=path.join(this.root,'key.enc');
      try {
        const record=await this.storage.decryptStringAsync(await fs.readFile(file));
        const key=Buffer.from(record.result,'base64');
        if (key.length!==32) throw Error('文档保存密钥无效');
        return key;
      } catch(error) {
        if (error.code!=='ENOENT') throw error;
        if (!await this.storage.isAsyncEncryptionAvailable()) throw Error('本机安全存储尚未就绪');
        const key=randomBytes(32),protectedKey=await this.storage.encryptStringAsync(key.toString('base64'));
        const temporary=path.join(this.root,`.key-${randomUUID()}.tmp`);
        try { await fs.writeFile(temporary,protectedKey,{flag:'wx'}); await fs.rename(temporary,file); }
        catch(error) { key.fill(0); throw error; }
        finally { await fs.rm(temporary,{force:true}).catch(()=>{}); }
        return key;
      }
    })().catch(error=>{this.keyPromise=null;throw error;});
    return this.keyPromise;
  }
  digest(identity) { if(typeof identity!=='string'||!identity||identity.length>10000)throw Error('文档标识无效');return createHash('sha256').update(identity).digest('hex'); }
  async read(identity) {
    const digest=this.digest(identity),file=path.join(this.root,digest+'.enc');
    let record;
    try { const info=await fs.stat(file);if(info.size>LIMIT+65536)throw Error('本机文档副本大小无效');record=await fs.readFile(file); }
    catch(error) { if(error.code==='ENOENT')return null;throw error; }
    if(record.length<32)throw Error('本机文档副本损坏，原文件已保留');
    const cipher=createDecipheriv('aes-256-gcm',await this.key(),record.subarray(0,12));
    cipher.setAAD(Buffer.from(digest));cipher.setAuthTag(record.subarray(12,28));
    let plain;
    try {
      plain=Buffer.concat([cipher.update(record.subarray(28)),cipher.final()]);
      const length=plain.readUInt32BE(0);
      if(length>4096||length>plain.length-4)throw Error('本机文档副本损坏');
      const metadata=JSON.parse(plain.subarray(4,length+4).toString('utf8')),bytes=Buffer.from(plain.subarray(length+4));
      if(typeof metadata.name!=='string'||!bytes.length||bytes.length>LIMIT)throw Error('本机文档副本无效');
      return {name:metadata.name,bytes,savedAt:metadata.savedAt};
    } finally { plain?.fill(0); }
  }
  remove(identity) {
    return fs.rm(path.join(this.root,this.digest(identity)+'.enc'),{force:true});
  }
  write(identity,value,shouldWrite=()=>true) {
    const task=this.pending.then(async()=>{
      const digest=this.digest(identity),bytes=value.bytes;
      if(!(bytes instanceof Uint8Array)||!bytes.length||bytes.length>LIMIT||typeof value.name!=='string'||value.name.length>180)throw Error('保存的文档无效');
      const key=await this.key(),savedAt=Date.now(),metadata=Buffer.from(JSON.stringify({name:value.name,savedAt}));
      const header=Buffer.alloc(4);header.writeUInt32BE(metadata.length);
      const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);cipher.setAAD(Buffer.from(digest));
      const plain=Buffer.concat([header,metadata,bytes]);
      let record;
      try { record=Buffer.concat([nonce,cipher.update(plain),cipher.final(),cipher.getAuthTag()]); }
      finally { plain.fill(0); }
      // Put the tag before ciphertext so read can validate without parsing plaintext.
      record=Buffer.concat([record.subarray(0,12),record.subarray(record.length-16),record.subarray(12,record.length-16)]);
      const temporary=path.join(this.root,`.document-${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temporary,record,{flag:'wx'});
        if(!await shouldWrite())throw Error('文档窗口或登录会话已变化，未保存');
        await fs.rename(temporary,path.join(this.root,digest+'.enc'));
        return {savedAt};
      } finally { await fs.rm(temporary,{force:true}).catch(()=>{}); }
    });
    this.pending=task.catch(()=>{});return task;
  }
}
module.exports={OfficeDraftStore};
