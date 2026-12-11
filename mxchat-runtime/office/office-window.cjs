const { BrowserWindow, ipcMain, session, dialog } = require('electron');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { checkOfficePassword, unlockOfficePassword, encryptOfficeDocument } = require('./office-password.cjs');
const LIMIT = 50 * 1024 * 1024;
// Only the isolated Office partition gets the desktop editor's request policy.
const editorSessions = new WeakMap();
function isOfficeEditorScript(ses,details) {
  const origin=editorSessions.get(ses);
  if(!origin || details.method!=='GET' || !['script','xhr'].includes(details.resourceType))return false;
  const url=URL.parse(details.url);
  // ONLYOFFICE 9.x waits for this static startup script. Its PDF worker
  // fetches it via XHR; the Word editor can load it as a script. Neither
  // unrelated URLs nor uploads are exempted from the normal filter.
  return Boolean(url?.origin===origin && /^\/v\d+(?:\.\d+){2,4}(?:-\d+)?\/web-apps\/apps\/common\/Analytics\.js$/.test(url.pathname));
}
function normalizeEditorOrigin(value) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https:\/\//i.test(value) ||
      /[\s\\?#]/.test(value)) return null;
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
      !/^https:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?$/.test(url.origin)) return null;
  return url.origin;
}
const EXTENSIONS = new Set(['doc','docx','xls','xlsx','ppt','pptx','pdf']);
function officeFileName(value) {
  const name = String(value || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0,180);
  if (!name || !EXTENSIONS.has(name.split('.').pop().toLowerCase())) throw Error('文档格式不受支持');
  return name;
}
function officeBytes(value) {
  if (!(value instanceof Uint8Array) || !value.byteLength || value.byteLength > LIMIT) throw Error('文档大小须在 50 MB 以内');
  return Buffer.from(value);
}
function registerOfficeWindows(getOwner, {drafts, resolveEditorOrigin=normalizeEditorOrigin} = {}) {
  const entries=new Map(),commits=new Map(),officeSessions=new WeakMap();let server,starting,origin,generation=0;
  const owner=event=>{try{return getOwner(event);}catch{return null;}};
  function sessionForEditor(record, editorOrigin) {
    let byOrigin=officeSessions.get(record);
    if(!byOrigin) { byOrigin=new Map(); officeSessions.set(record,byOrigin); }
    const existing=byOrigin.get(editorOrigin);
    if(existing) return existing;
    if(byOrigin.size>=4) throw Error('当前会话使用了过多在线编辑器，请重新打开聊天页');
    const isolated=session.fromPartition(`office-${randomUUID()}`);
    byOrigin.set(editorOrigin,isolated);
    editorSessions.set(isolated,editorOrigin);
    const owns=wc=>[...entries.values()].some(entry=>entry.record===record && entry.editorOrigin===editorOrigin && entry.window.webContents===wc);
    isolated.setPermissionRequestHandler((wc,permission,callback,details)=>callback(permission==='fullscreen' && owns(wc) && URL.parse(details.requestingUrl||'')?.origin===editorOrigin));
    isolated.setPermissionCheckHandler((wc,permission,requestingOrigin)=>permission==='fullscreen' && requestingOrigin===editorOrigin && owns(wc));
    return isolated;
  }
  const child = event => [...entries.values()].find(entry => !entry.window.isDestroyed() && event.sender === entry.window.webContents && event.senderFrame === event.sender.mainFrame && event.senderFrame.url === entry.url);
  function finishPreviewStartup(entry, useLocal = false) {
    if (!entry.resolvePreview) return;
    const fallback = useLocal && entry.canFallback && !entry.dirty && !entry.pendingPublish && !entry.window.isDestroyed();
    const resolve = entry.resolvePreview;
    entry.resolvePreview = null;
    clearTimeout(entry.previewTimer);
    entry.fallbackStarted = Boolean(fallback);
    resolve(!fallback);
    if (fallback) entry.window.destroy();
  }
  ipcMain.handle('office:preview-startup', (event, outcome) => {
    const entry = child(event);
    if (entry && ['ready','local'].includes(outcome)) finishPreviewStartup(entry, outcome === 'local');
  });
  ipcMain.handle('office:commit-result',(event,value={})=>{
    const record=owner(event);if(!record)throw Error("文档发送确认无效");
    const pending=commits.get(value.id);
    if(pending?.record===record){commits.delete(value.id);clearTimeout(pending.timer);value.ok===true?pending.resolve():pending.reject(Error(String(value.error||'文档发送失败，请重试').slice(0,500)));}
  });
  async function publish(entry) {
    if(!entry.pendingPublish)return;
    if(!await entry.current())throw Error('登录会话已变化，文档未发送');
    const main=entry.record.view.webContents;if(main.isDestroyed())throw Error('聊天窗口不可用，请重试');
    entry.commitId ||= randomUUID();
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{commits.delete(entry.commitId);reject(Error('发送仍未完成，请检查连接后重试关闭'));},120000);
      commits.set(entry.commitId,{resolve,reject,timer,record:entry.record});
      main.send('office:commit',{id:entry.commitId,account:entry.account,roomId:entry.roomId,eventId:entry.eventId,name:entry.name,bytes:new Uint8Array(entry.bytes),editedAt:entry.savedAt});
    });
    entry.pendingPublish=false;entry.commitId=null;
    entry.cleanupDraft=entry.legacyDraft;
  }
  async function finishClose(entry) {
    const win=entry.window;entry.closing=true;
    try {
      if(entry.dirty) {
        const result=await dialog.showMessageBox(win,{type:'question',title:'文档尚未保存',message:'放弃未保存的修改并关闭？',detail:'已保存的修改会更新到聊天，尚未保存的修改将被放弃。',buttons:['继续编辑','放弃修改并关闭'],defaultId:0,cancelId:0,noLink:true});
        if(result.response!==1)return;
      }
      if(win.isDestroyed())return;
      if(entry.pendingPublish)win.webContents.send('office:commit-state');
      await publish(entry);
      if(entry.cleanupDraft) {
        await drafts.remove(entry.identity);
        entry.cleanupDraft=false;
      }
      if(!win.isDestroyed())win.destroy();
    } catch(error) {
      if(!win.isDestroyed())win.webContents.send('office:commit-error',entry.cleanupDraft
        ? '聊天已更新，旧版文档副本清理失败，请重试关闭。'
        : '发送失败：'+error.message+'；修改仍保留在窗口中，请重试关闭。');
    } finally {entry.closing=false;}
  }
  async function ensureServer() {
    if (server?.listening) return;
    if (starting) return starting;
    starting = (async () => {
      const epoch = generation;
      const assets = new Map(await Promise.all([
        ['office.html','text/html; charset=utf-8',path.join(__dirname,'office.html')],
        ['office.js','text/javascript; charset=utf-8',path.join(__dirname,'office.js')],
        ['office.css','text/css; charset=utf-8',path.join(__dirname,'office.css')],
        ['tokens.css','text/css; charset=utf-8',path.join(__dirname,'tokens.css')],
      ].map(async ([name,type,file]) => [name,{type,bytes:await fs.readFile(file)}])));
      const current = http.createServer((request, response) => {
        const url = new URL(request.url, 'http://127.0.0.1');
        const [,token,name] = url.pathname.split('/');
        const entry = entries.get(token);
        const asset = entry && assets.get(name);
        if (!asset || request.method !== 'GET' || url.pathname !== `/${token}/${name}` || request.headers.host !== new URL(origin).host) { response.writeHead(404).end(); return; }
        response.writeHead(200, { 'Content-Type':asset.type, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer', 'X-Content-Type-Options':'nosniff',
          'Content-Security-Policy':`default-src 'none'; script-src 'self'; style-src 'self'; frame-src ${entry.editorOrigin}; connect-src 'none'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` });
        response.end(asset.bytes);
      });
      await new Promise((resolve,reject) => { current.once('error',reject); current.listen(0,'127.0.0.1',resolve); });
      if (epoch !== generation) { current.close(); throw Error('登录会话已变化'); }
      origin = `http://127.0.0.1:${current.address().port}`; server = current;
    })();
    try { await starting; } finally { starting = null; }
  }
  ipcMain.handle('office:open', async (event, value = {}) => {
    const record=owner(event);
    if(!record)throw Error('当前标签页没有本机功能权限');
    const editorOrigin=resolveEditorOrigin(value?.editorOrigin);
    if(!editorOrigin)return false;
    if((record.officeOpening||0)>=2 || entries.size>=8)throw Error("无法打开更多文档窗口");
    const account=value.account;
    if(typeof account!=="string" || account.length>2048 || typeof value.roomId!=="string" || !value.roomId.startsWith("!") || value.roomId.length>1024 || typeof value.eventId!=="string" || !value.eventId.startsWith("$") || value.eventId.length>1024)throw Error("文档所属的登录会话无效");
    let context;
    try { context=JSON.parse(account); } catch {}
    if(!Array.isArray(context) || context.length!==3 || typeof context[0]!=='string' || !/^https?:\/\//.test(context[0]) ||
       typeof context[1]!=='string' || !context[1].startsWith('@') || typeof context[2]!=='string') throw Error('文档所属的登录会话无效');
    let name=officeFileName(value.name),bytes;
    if(!(value.bytes instanceof Uint8Array) || !value.bytes.byteLength || value.bytes.byteLength>LIMIT) throw Error("文档大小须在 50 MB 以内");
    const epoch=record.officeEpoch||0;
    const current=async()=>!record.closed && record.isOriginAllowed() && owner(event)===record && (record.officeEpoch||0)===epoch;
    record.officeOpening=(record.officeOpening||0)+1;
    try {
    if(!await current())throw Error("登录会话已变化");
    bytes=officeBytes(value.bytes);
    const identity=JSON.stringify([record.origin,account,value.roomId,value.eventId,createHash("sha256").update(bytes).digest("hex")]);
    const saved = await drafts.read(identity);
    if (saved) { bytes.fill(0); bytes=officeBytes(saved.bytes); saved.bytes.fill(0); name=officeFileName(saved.name); }
    await ensureServer();
    if (!owner(event) || !await current()) { bytes.fill(0); throw Error('登录会话已变化'); }
    const existing=[...entries.values()].find(entry=>entry.record===record && entry.identity===identity);
    if(existing) { bytes.fill(0); if(existing.window.isMinimized())existing.window.restore();existing.window.show();existing.window.focus();return true; }
    if ([...entries.values()].filter(entry=>entry.record===record).length>=4 || entries.size>=8) throw Error('最多同时打开 4 个文档窗口');
    const token = randomUUID();
    const isolated = sessionForEditor(record,editorOrigin);
    const win = new BrowserWindow({ width:1100,height:800,minWidth:640,minHeight:480,title:name+" · mxchat",icon:path.join(__dirname,"icon.png"),show:false,autoHideMenuBar:true,
      webPreferences:{ preload:path.join(__dirname,'office-preload.cjs'),session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true } });
    const entry = { window:win,record,editorOrigin,url:`${origin}/${token}/office.html`,name,bytes,identity,current,account,roomId:value.roomId,eventId:value.eventId,pendingPublish:false,legacyDraft:Boolean(saved),cleanupDraft:false,savedAt:saved?.savedAt,editing:Boolean(value.editing),dirty:false,closing:false,passwordTask:null,passwordLifetime:new AbortController() };
    // Only a new mxchat-web read-only request advertises an independent
    // local renderer. Never discard edits, passwords or restored drafts.
    const waitForPreview = value.localPreviewFallback === true && !entry.editing && !saved;
    const previewStartup = waitForPreview ? new Promise(resolve => {
      entry.resolvePreview = resolve;
      entry.previewTimer = setTimeout(() => finishPreviewStartup(entry, true), 25000);
    }) : null;
    entries.set(token,entry);
    win.webContents.setWindowOpenHandler(() => ({action:'deny'}));
    win.webContents.on('will-navigate', event => event.preventDefault());
    // The trusted wrapper and native close handler own discard confirmation.
    win.webContents.on('will-prevent-unload', event => event.preventDefault());
    win.webContents.on('before-input-event', (event,input) => {
      if (input.type === 'keyDown' && (input.control || input.meta) && !input.alt && String(input.key).toLowerCase() === 's') {
        event.preventDefault(); win.webContents.send('office:save-command');
      }
    });
    win.webContents.on('did-fail-load', (_event,code,description,url) => {
      if (code !== -3 && String(url).startsWith(editorOrigin + '/') && !win.isDestroyed()) win.webContents.send('office:load-error','无法连接在线文档服务，请检查网络后重试。');
    });
    win.webContents.on('will-attach-webview', event => event.preventDefault());
    win.on('close', event => {
      if (entry.exporting || entry.saving || entry.closing) { event.preventDefault(); return; }
      if (!entry.dirty && !entry.pendingPublish && !entry.cleanupDraft) return;
      event.preventDefault();finishClose(entry);
    });
    win.on('closed', () => { finishPreviewStartup(entry); entries.delete(token); entry.passwordLifetime.abort(); entry.documentPassword=undefined; entry.bytes.fill(0); const pending=commits.get(entry.commitId);if(pending){commits.delete(entry.commitId);clearTimeout(pending.timer);pending.reject(Error('文档窗口已关闭'));} });
    win.webContents.on('render-process-gone', () => { if (!win.isDestroyed()) win.destroy(); });
    const reveal = () => { if (!win.isDestroyed() && !win.isVisible()) win.show(); };
    win.webContents.once('dom-ready', reveal);
    win.once('ready-to-show', reveal);
    try { await win.loadURL(entry.url); } catch (error) {
      if (entry.fallbackStarted) return false;
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
    // The invoking chat holds the authorized original Blob for the local
    // fallback, so there is no second download or extra IPC of document data.
    return previewStartup ? await previewStartup : true;
    }finally{record.officeOpening--;if(bytes && ![...entries.values()].some(entry=>entry.bytes===bytes))bytes.fill(0);}
  });
  ipcMain.handle('office:source', async event => {
    const entry = child(event); if (!entry) throw Error('文档窗口已失效');
    entry.passwordCheck ??= checkOfficePassword(entry.name,entry.bytes,entry.passwordLifetime.signal);
    const protectedDocument = await entry.passwordCheck;
    if (child(event)!==entry || !await entry.current()) throw Error('文档窗口已失效');
    if (protectedDocument) finishPreviewStartup(entry);
    entry.canFallback = Boolean(entry.resolvePreview && !protectedDocument);
    return { name:entry.name,bytes:protectedDocument?undefined:new Uint8Array(entry.bytes),protectedDocument,editing:entry.editing,savedAt:entry.savedAt,origin:entry.editorOrigin,canFallback:entry.canFallback };
  });
  ipcMain.handle('office:unlock', async (event,password) => {
    const entry=child(event);
    if (!entry || !entry.passwordCheck || entry.passwordTask || entry.saving || entry.exporting || entry.closing || typeof password!=='string' || !password.length || password.length>255) throw Error('无法验证文档密码');
    entry.passwordTask=(async()=>{
      if (!await entry.passwordCheck || !await entry.current()) throw Error('文档窗口已失效');
      const bytes=await unlockOfficePassword(entry.bytes,password,entry.passwordLifetime.signal);
      if (child(event)!==entry || !await entry.current()) {bytes.fill(0);throw Error('文档窗口已失效');}
      entry.documentPassword=password;
      return bytes;
    })();
    try {return await entry.passwordTask;} finally {entry.passwordTask=null;}
  });
  async function canWrite(entry) { return entry?.passwordCheck && (!await entry.passwordCheck || Boolean(entry.documentPassword)); }
  async function applyDocumentProtection(entry,name,bytes) {
    if (!await entry.passwordCheck) return bytes;
    if (!entry.documentPassword) throw Error('请先解锁文档');
    if (path.extname(name).toLowerCase()!==path.extname(entry.name).toLowerCase()) throw Error('带密码文档须保存为原格式');
    return encryptOfficeDocument(bytes,entry.documentPassword,entry.passwordLifetime.signal);
  }
  ipcMain.handle('office:dirty', async (event, dirty) => { const entry = child(event); if (await canWrite(entry)) entry.dirty = Boolean(dirty); });
  ipcMain.handle('office:save', async (event,value={}) => {
    const entry=child(event);if(!await canWrite(entry)||entry.saving||entry.exporting||entry.closing)throw Error('无法保存文档');
    const name=officeFileName(value.name),bytes=officeBytes(value.bytes);entry.saving=true;
    let output;
    try {
      if(!await entry.current())throw Error('文档窗口或登录会话已变化');
      output=await applyDocumentProtection(entry,name,bytes);
      if(child(event)!==entry||!await entry.current())throw Error('文档窗口或登录会话已变化');
      const changed=!entry.bytes.equals(output);
      entry.bytes.fill(0);entry.bytes=Buffer.from(output);entry.name=name;entry.savedAt=Date.now();
      if(changed && value.modified===true){entry.pendingPublish=true;entry.commitId=null;}
      return {savedAt:entry.savedAt};
    } finally {bytes.fill(0);if(output!==bytes)output?.fill(0);entry.saving=false;}
  });
  ipcMain.handle('office:download', async event=>{const entry=child(event);if(!entry||entry.exporting||entry.saving||entry.closing)throw Error('文档窗口忙，请稍后重试');entry.exporting=true;const bytes=Buffer.from(entry.bytes);try{return await download(entry,entry.name,bytes);}finally{bytes.fill(0);entry.exporting=false;}});
  async function download(entry,name,bytes) {
    const result=await dialog.showSaveDialog(entry.window,{title:'下载文档',defaultPath:name,filters:[{name:'文档',extensions:[name.split('.').pop().toLowerCase()]}]});
    if(result.canceled||!result.filePath||entry.window.isDestroyed())return false;
    const temporary=path.join(path.dirname(result.filePath),`.mxchat-office-${randomUUID()}.tmp`);
    try{await fs.writeFile(temporary,bytes,{flag:'wx'});await fs.rename(temporary,result.filePath);}finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
    return true;
  }
  ipcMain.handle('office:export', async (event, value = {}) => {
    const entry = child(event); if (!await canWrite(entry) || entry.exporting || entry.saving || entry.closing) throw Error('无法导出文档');
    const name = officeFileName(value.name), bytes = officeBytes(value.bytes); entry.exporting = true;
    let output;
    try {
      if (!await entry.current()) throw Error('文档窗口或登录会话已变化');
      output=await applyDocumentProtection(entry,name,bytes);
      if (child(event)!==entry || !await entry.current()) throw Error('文档窗口或登录会话已变化');
      return await download(entry,name,output);
    } finally { bytes.fill(0); if(output!==bytes)output?.fill(0); entry.exporting = false; }
  });
  ipcMain.handle('office:close', event => { const entry = child(event); entry?.window.close(); });
  function closeOwner(record) {
    record.officeEpoch=(record.officeEpoch||0)+1;
    for(const entry of entries.values())if(entry.record===record && !entry.window.isDestroyed())entry.window.destroy();
    const previous=officeSessions.get(record);
    officeSessions.delete(record);
    for(const isolated of previous?.values()||[]) {
      editorSessions.delete(isolated);
      void Promise.allSettled([isolated.closeAllConnections(),isolated.clearStorageData(),isolated.clearCache()]);
    }
  }
  function close() {
    generation++;
    for(const entry of entries.values())if(!entry.window.isDestroyed())entry.window.destroy();
    server?.close(); server?.closeAllConnections(); server=null;
  }
  ipcMain.handle("office:reset", event => { const record=owner(event);if(record)closeOwner(record); });
  return {close,closeOwner};
}
module.exports = {isOfficeEditorScript,registerOfficeWindows,normalizeEditorOrigin,officeFileName,officeBytes,LIMIT};
