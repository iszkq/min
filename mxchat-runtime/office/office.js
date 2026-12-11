/* Trusted wrapper. Remote frames get document bytes only, through the service's public embed protocol. */
(() => {
  const bridge = window.mxchatOffice, frame = document.getElementById('editor');
  const status = document.getElementById('status'), error = document.getElementById('error');
  const localPreview = document.getElementById('local-preview');
  localPreview.onclick = () => {
    localPreview.disabled = true;
    bridge.previewStartup('local').catch(() => { localPreview.disabled = false; });
  };
  const mode = document.getElementById('mode'), save = document.getElementById('save'), exportButton = document.getElementById('download'), retry = document.getElementById('retry');
  const passwordPanel=document.getElementById('password-panel'), passwordForm=document.getElementById('password-form'), passwordField=document.getElementById('office-password'), passwordError=document.getElementById('password-error'), unlockButton=document.getElementById('unlock');
  let loadFailed=false,loadAttempt=0;
  let source, requestId, editing, dirty = false, ready = false, sent = false, saveId, timer, saving = false, revision = 0, saveRevision = 0, editorSave = false, saveKind = 'save';
  const setDirty = value => { dirty = value; bridge.dirty(value).catch(() => {}); };
  function fail(message) {
    clearTimeout(timer); loadFailed=true; ready = false; save.disabled = true; exportButton.disabled = !source; mode.disabled = true;
    status.textContent = '文档未就绪'; error.textContent = message; error.hidden = false; retry.hidden = false;
  }
  function requestPassword() {
    status.textContent='此文档需要打开密码';
    passwordPanel.hidden=false; passwordError.hidden=true; passwordField.focus();
  }
  function post(type, fields = {}, transfer = []) { frame.contentWindow.postMessage({type, requestId, ...fields}, source.origin, transfer); }
  function beginSave(id, fromEditor = false, kind = 'save') {
    saveKind = kind;
    saving = true; editorSave = fromEditor; saveRevision = revision; saveId = id;
    save.disabled = true; exportButton.disabled = true; mode.disabled = true; status.textContent = kind === 'save' ? '正在保存…' : '正在准备下载…';
    timer = setTimeout(() => { post('xinghuo-office-cancel-save',{saveId}); saveId = null; saving = false; editorSave = false; save.disabled = !ready; exportButton.disabled = !ready; mode.disabled = !ready; status.textContent = saveKind === 'save' ? '保存超时，请重试' : '下载超时，请重试'; },60000);
  }
  function loadTimeout(message) {
    if(!dirty && loadAttempt<1){loadAttempt++;load();status.textContent='连接较慢，正在重新加载编辑器…';}
    else fail(message);
  }
  function load() {
    clearTimeout(timer); loadFailed=false; requestId = crypto.randomUUID(); ready = false; sent = false; saveId = null; saving = false;
    save.disabled = true; exportButton.disabled = false; mode.disabled = true; retry.hidden = true; error.hidden = true;
    status.textContent = '正在加载在线编辑器…';
    const url = new URL('/editor',source.origin);
    url.search = new URLSearchParams({embed:'1',requestId,parentOrigin:location.origin,editing:editing?'1':'0',lang:'zh-CN',theme:'theme-white',mobile:'0',compactToolbar:'1'});
    frame.src = url.href;
    timer = setTimeout(() => loadTimeout('在线编辑器加载超时。请检查网络后重新加载。'),30000);
  }
  window.addEventListener('message', async event => {
    if (!requestId || !source || event.source !== frame.contentWindow || event.origin !== source.origin || event.data?.requestId !== requestId) return;
    const data = event.data;
    switch (data.type) {
      case 'xinghuo-office-ready':
        if (sent || loadFailed) return; sent = true; status.textContent = '正在解析文档…';
        clearTimeout(timer);timer=setTimeout(()=>loadTimeout('文档解析超时，请重新加载；也可以下载文件后使用本机 Office 打开。'),60000);
        { const buffer=source.bytes.buffer.slice(source.bytes.byteOffset,source.bytes.byteOffset+source.bytes.byteLength);
        post('xinghuo-office-open',{buffer,fileName:source.name,fileType:source.name.split('.').pop().toLowerCase()},[buffer]); } break;
      case 'xinghuo-office-diagnostic':
        if(loadFailed || ready)break;
        if(data.stage==='onlyoffice_api_load_error' || ['office_window_error','office_unhandled_rejection'].includes(data.stage) && /NetworkError|importScripts|Failed to.*(?:fetch|load)/i.test(String(data.message||''))){loadTimeout('编辑器资源下载失败，请重新加载或下载后打开。');break;}
        if(['document_open_error','chunked_document_open_error','onlyoffice_error'].includes(data.stage)){fail('在线编辑器无法打开此文档。请重新加载，或下载文件使用本机 Office 打开。');break;}
        if(data.stage==='document_conversion_start')status.textContent='正在解析文档…';
        if(data.stage==='document_conversion_complete'){status.textContent='正在初始化文档页面…';clearTimeout(timer);timer=setTimeout(()=>loadTimeout('编辑器页面加载超时，请重试或下载后打开。'),45000);}
        if(['onlyoffice_api_loaded','onlyoffice_editor_created','onlyoffice_app_ready'].includes(data.stage)){status.textContent=data.stage==='onlyoffice_app_ready'?'正在排版文档…':'正在准备文档界面…';clearTimeout(timer);timer=setTimeout(()=>loadTimeout('文档页面初始化超时，请重试或下载后打开。'),45000);}
        if(data.stage==='onlyoffice_api_preload_start')status.textContent='正在加载编辑器资源…';
        break;
      case 'xinghuo-office-opened':
        if(loadFailed)break;
        clearTimeout(timer); ready = true;
        if (source.canFallback) {
          source.canFallback = false; localPreview.hidden = true; void bridge.previewStartup('ready').catch(() => {});
        }
        status.textContent = source.recovered ? '已恢复旧版保存的文档' : editing ? '在线编辑 · Ctrl+S 暂存，关闭时提交到聊天' : '在线预览'; save.disabled = mode.disabled = exportButton.disabled = false; break;
      case 'xinghuo-office-dirty':
        if (data.dirty) { revision++; setDirty(true); status.textContent = '有未保存的修改'; } break;
      case 'xinghuo-office-saving':
        // The editor's own Save control may initiate a save without a host saveId.
        if (ready && !saving && !data.saveId) beginSave(undefined,true); break;
      case 'xinghuo-office-error':
        if (saving && (editorSave ? !data.saveId : data.saveId === saveId)) { clearTimeout(timer); saving = false; editorSave = false; saveId = null; save.disabled = !ready; exportButton.disabled = !ready; mode.disabled = !ready; status.textContent = String(data.message || '保存或导出失败，请重试'); }
        else fail(`在线文档加载失败：${String(data.message || '编辑器无法打开此文档')}`); break;
      case 'xinghuo-office-saved': {
        if (!saving || (editorSave ? Boolean(data.saveId) : data.saveId !== saveId)) return;
        if (saveId === null) return;
        clearTimeout(timer); saveId = null;
        const version = saveRevision;
        try {
          if (!(data.buffer instanceof ArrayBuffer) || data.buffer.byteLength > 50 * 1024 * 1024 || !data.buffer.byteLength) throw Error('导出的文档大小无效');
          const name = data.fileName || source.name, bytes = new Uint8Array(data.buffer);
          if (saveKind === 'save') {
            const result = await bridge.save({name,bytes,modified:dirty});
            if (!Number.isFinite(result?.savedAt)) throw Error('未收到保存成功的确认');
            source.bytes = bytes; source.name = name; source.recovered = false;
            document.getElementById('name').textContent = name;
            setDirty(revision !== version); status.textContent = dirty ? '已暂存，仍有新的修改' : '已暂存到当前窗口';
          } else {
            const exported = await bridge.export({name,bytes});
            status.textContent = exported ? (dirty ? '已下载，修改尚未保存' : '已下载') : '已取消下载，修改仍保留在窗口中';
          }
        } catch (cause) { status.textContent = `${saveKind === 'save' ? '保存' : '导出'}失败：${cause.message}`; }
        finally { saving = false; editorSave = false; save.disabled = !ready; exportButton.disabled = !ready; mode.disabled = !ready; }
        break;
      }
      case 'xinghuo-office-password-required':
        status.textContent = '此文档有密码，请在编辑器中输入'; break;
    }
  });
  function requestSave(kind = 'save') {
    if (!ready || saving) return;
    beginSave(crypto.randomUUID(),false,kind);
    post('xinghuo-office-save',{saveId});
  };
  save.onclick = () => requestSave();
  exportButton.onclick = async () => {
    if(saving || !source)return;
    if(dirty){requestSave('export');return;}
    exportButton.disabled=true;
    try{const downloaded=await bridge.download();status.textContent=downloaded?'已下载':'已取消下载';}
    catch(cause){status.textContent=`下载失败：${cause.message}`;}
    finally{exportButton.disabled=false;}
  };
  mode.onclick = () => { if (!ready || saving || (dirty && !confirm('切换模式会放弃尚未保存的修改，继续？'))) return; setDirty(false); loadAttempt=0; editing = !editing; mode.textContent = editing ? '切换预览' : '在线编辑'; load(); };
  document.getElementById('close').onclick = () => bridge.close();
  bridge.onCommitState?.(()=>{status.textContent='正在将已保存的修改更新到聊天…';frame.inert=true;save.disabled=true;exportButton.disabled=true;mode.disabled=true;});
  bridge.onCommitError?.(message=>{frame.inert=false;save.disabled=!ready;mode.disabled=!ready;exportButton.disabled=false;status.textContent=message;});
  bridge.onError?.(message => fail(message));
  bridge.onSave?.(() => save.onclick());
  passwordForm.onsubmit=async event=>{
    event.preventDefault();
    if (!source?.protectedDocument || source.bytes || !passwordField.value || unlockButton.disabled) return;
    const password=passwordField.value;
    passwordField.value=''; passwordField.disabled=unlockButton.disabled=true; passwordError.hidden=true;
    status.textContent='正在验证文档密码…';
    try {
      source.bytes=new Uint8Array(await bridge.unlock(password));
      passwordPanel.hidden=true; load();
    } catch (cause) {
      status.textContent='此文档需要打开密码';
      passwordError.textContent=String(cause.message).replace(/^Error invoking remote method '[^']+': Error: /,'');
      passwordError.hidden=false;
    } finally {
      passwordField.disabled=unlockButton.disabled=false;
      if (!passwordPanel.hidden) passwordField.focus();
    }
  };
  function initialize() {
    retry.hidden=true; localPreview.hidden=true; error.hidden=true;
    bridge.source().then(value => { source = {...value,recovered:Boolean(value.savedAt),bytes:value.protectedDocument?null:new Uint8Array(value.bytes)}; localPreview.hidden=!value.canFallback; editing = value.editing; document.getElementById('name').textContent = value.name; document.title = `${value.name} · mxchat`; mode.textContent = editing ? '切换预览' : '在线编辑'; if(value.protectedDocument) requestPassword(); else load(); }).catch(cause => fail(cause.message));
  }
  retry.onclick = () => { if(!source){initialize();return;} if(!source.bytes){requestPassword();return;} if (dirty && !confirm('重新加载会放弃尚未保存的修改，继续？')) return; setDirty(false); loadAttempt=0; load(); };
  initialize();
})();
