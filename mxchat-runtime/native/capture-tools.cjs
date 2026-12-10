const { ipcMain, BrowserWindow, desktopCapturer, screen, nativeImage, clipboard, dialog, shell, systemPreferences } = require('electron');
const fs = require('node:fs/promises'), path = require('node:path');
const {createRecognizer,recognizeTemporaryImage}=require('./ocr-engine.cjs');
const MAX_PIXELS = 48 * 1024 * 1024;
const {writeClipboardImage}=require('./clipboard-images.cjs');
async function coverDisplay(window,display,pixels){
  // The frozen image includes the taskbar; use monitor bounds, not work area.
  window.setAlwaysOnTop(true,'screen-saver');
  window.setBounds(display.bounds);
  if(pixels?.cover)await pixels.cover(window.getNativeWindowHandle(),display);
}
function decodePng(value) {
  if (typeof value !== 'string' || !value.startsWith('data:image/png;base64,') || value.length > 90 * 1024 * 1024) throw Error('截图数据无效或过大');
  const bytes = Buffer.from(value.slice(22), 'base64');
  if (bytes.length < 24 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a') throw Error('截图必须为 PNG');
  const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20);
  if (!w || !h || w*h > MAX_PIXELS || w>30000 || h>30000) throw Error('截图尺寸超过限制');
  const image=nativeImage.createFromBuffer(bytes); if(image.isEmpty())throw Error('截图无法解码'); return image;
}
async function captureDisplay(display) {
  const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:Math.ceil(display.size.width*display.scaleFactor),height:Math.ceil(display.size.height*display.scaleFactor)}});
  if(process.platform==='darwin'&&systemPreferences.getMediaAccessStatus('screen')!=='granted')throw Error('请在 macOS 系统设置的「屏幕与系统音频录制」中允许 mxchat Min 截屏');
  const source=sources.find(s=>s.display_id===String(display.id)) || (sources.length===1?sources[0]:null);
  if(!source || source.thumbnail.isEmpty())throw Error('无法捕获当前屏幕'); return source.thumbnail;
}
function cropImage(image,rect,display) {
  if(!rect || !['x','y','width','height'].every(k=>Number.isFinite(rect[k])) || rect.width<2 || rect.height<2)throw Error('截图范围无效');
  const size=image.getSize(),native=display.scaleFactor&&Math.abs(size.width-display.size.width*display.scaleFactor)<2&&Math.abs(size.height-display.size.height*display.scaleFactor)<2;
  const sx=native?display.scaleFactor:size.width/display.size.width,sy=native?display.scaleFactor:size.height/display.size.height;
  const x=Math.max(0,Math.round(rect.x*sx)),y=Math.max(0,Math.round(rect.y*sy));
  const width=Math.min(size.width-x,Math.round(rect.width*sx)),height=Math.min(size.height-y,Math.round(rect.height*sy));
  if(width<2||height<2)throw Error('截图范围超出屏幕'); return image.crop({x,y,width,height});
}
function registerCaptureTools(getOwner, trusted, hooks = {}) {
  const windowSession=hooks.webSession?{session:hooks.webSession}:{};
  const loadPage=hooks.loadPage||((window,name)=>window.loadFile(path.join(__dirname,name)));
  let active, starting=false, ocrChild; const pins=new Set();
  const ocr=createRecognizer(path.join(require('electron').app.getPath('userData'),'ocr-components'));
  const overlaySender=e=>active && !active.overlay.isDestroyed() && e.sender===active.overlay.webContents && e.senderFrame===e.sender.mainFrame;
  async function startCapture(options={},sourceImage) {
    options.signal?.throwIfAborted();
    if(active||starting)throw Error('截图正在进行');
    starting=true; const owner=getOwner(),wasVisible=owner?.isVisible(),hidden=Boolean(owner&&options?.hide===true);
    let overlay,pixels;
    const capture=async(display,rect)=>{
      if(hooks.captureDisplay){const image=await hooks.captureDisplay(display);return rect?cropImage(image,rect,display):image;}
      if(process.platform==='win32'){
        pixels??=require('./screen-capture.cjs').createScreenCapture({nativeImage,screen});
        return pixels.capture(display,rect);
      }
      const image=await captureDisplay(display);return rect?cropImage(image,rect,display):image;
    };
    if(hidden)owner.hide();
    try {
      await new Promise(resolve=>setTimeout(resolve,hidden?300:80));
      const display=screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), image=sourceImage || await capture(display);
      options.signal?.throwIfAborted();
      overlay=new BrowserWindow({...display.bounds,frame:false,thickFrame:false,resizable:true,movable:false,skipTaskbar:true,alwaysOnTop:true,show:false,enableLargerThanScreen:true,hasShadow:false,transparent:true,backgroundColor:'#00000000',
        webPreferences:{...windowSession,preload:path.join(__dirname,'capture-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
      if(sourceImage){overlay.setAlwaysOnTop(false);overlay.setSkipTaskbar(false);overlay.setMovable(true);overlay.setMinimumSize(560,400);const area=display.workArea,w=Math.min(1100,area.width),h=Math.min(800,area.height);overlay.setBounds({x:area.x+Math.round((area.width-w)/2),y:area.y+Math.round((area.height-h)/2),width:w,height:h});}else await coverDisplay(overlay,display,pixels);
      overlay.webContents.setWindowOpenHandler(()=>({action:'deny'})); overlay.webContents.on('will-navigate',event=>event.preventDefault());
      return await new Promise((resolve,reject)=>{
        let settled=false;
        const finish=(result,error)=>{
          if(settled)return;settled=true;clearTimeout(timer);clearTimeout(loadTimer);ocrChild?.kill();pixels?.close();active=null;
          if(error)reject(error);else resolve(result);
          if(!overlay.isDestroyed())overlay.close();
        };
        const timer=setTimeout(()=>finish(null),15*60*1000);
        const loadTimer=setTimeout(()=>finish(null,Error(sourceImage?'图片编辑器加载超时，请重试':'截图界面加载超时，请重试')),15000);
        const show=()=>{if(settled||overlay.isDestroyed())return;clearTimeout(loadTimer);overlay.show();overlay.focus();};
        active={overlay,display,image,finish,show,capture,pixels,editing:Boolean(sourceImage)};starting=false;
        overlay.on('closed',()=>finish(null));
        overlay.webContents.once('did-finish-load',async()=>{try{if(!sourceImage)await coverDisplay(overlay,display,pixels);if(settled||overlay.isDestroyed())return;overlay.webContents.send('capture:image',sourceImage?{image:image.toDataURL(),editing:true}:{image:image.toDataURL(),scaleFactor:display.scaleFactor,displays:screen.getAllDisplays().length,long:options.long===true,manualScroll:process.platform==='darwin'});}catch(error){finish(null,error);}});
        loadPage(overlay,'capture.html').catch(error=>finish(null,error));
      });
    } finally {
      starting=false;active=null;
      pixels?.close();
      if(overlay&&!overlay.isDestroyed())overlay.close();
      if(hidden&&wasVisible&&!owner.isDestroyed()){owner.show();owner.focus();}
    }
  }
  ipcMain.on('capture:loaded',(event,ok)=>{
    if(!overlaySender(event)||active.loaded)return;
    active.loaded=true;
    if(ok===true)active.show();
    else active.finish(null,Error(active.editing?'无法打开图片编辑器，请重试':'无法加载屏幕截图，请重试'));
  });
  ipcMain.handle('capture:start',(e,options)=>{if(!trusted(e))throw Error('截图来源无效');return startCapture(options);});
  ipcMain.handle('capture:window',(e,action)=>{if(!overlaySender(e)||!active.editing)throw Error('无效图片窗口请求');const win=active.overlay;if(action==='minimize')win.minimize();else if(action==='maximize')win.isMaximized()?win.unmaximize():win.maximize();else if(action==='close')active.finish(null);});
  ipcMain.on('capture:finish',async(e,result)=>{
    if(!overlaySender(e))return;
    const session=active;
    if(session.finishing)return;session.finishing=true;
    try { if(!result)return session.finish(null);const image=decodePng(result.image);if(result.copy===true)await writeClipboardImage(image);if(active===session)session.finish(new Uint8Array(image.toPNG())); }
    catch(error){session.finishing=false;if(active===session&&!session.overlay.isDestroyed())session.overlay.webContents.send('capture:error',error.message||'无法复制截图，请重试');}
  });
  ipcMain.handle('capture:action',async(e,action,value)=>{
    if(!overlaySender(e))throw Error('截图来源无效');
    const session=active,overlay=session.overlay;
    if(action==='prepare-scroll'){
      if(session.editing)throw Error('图片编辑中无法滚动截屏');
      if(!value||!['x','y','width','height'].every(k=>Number.isFinite(value[k]))||value.width<2||value.height<2)throw Error('滚动截图范围无效');
      const size=session.display.size;
      const r={x:Math.max(0,Math.round(value.x)),y:Math.max(0,Math.round(value.y)),width:Math.round(value.width),height:Math.round(value.height)};
      if(r.x+r.width>size.width||r.y+r.height>size.height)throw Error('滚动范围超出显示器');
      // Cut a real hole in the overlay. The original application receives the
      // user's wheel directly; neither synthetic scrolling nor hide/show cycles.
      const regions=[{x:0,y:0,width:size.width,height:r.y},{x:0,y:r.y+r.height,width:size.width,height:size.height-r.y-r.height},{x:0,y:r.y,width:r.x,height:r.height},{x:r.x+r.width,y:r.y,width:size.width-r.x-r.width,height:r.height}].filter(r=>r.width>0&&r.height>0);
      if(!regions.length)throw Error('请缩小选区，为长截图工具栏留出空间');
      session.scrollLast=cropImage(session.image,r,session.display).toPNG();session.scrollLastRaw=null;overlay.setShape(regions);session.scrollRect=r;return true;
    }
    if(action==='stop-scroll'){overlay.setShape([]);session.scrollRect=null;return true;}
    if(action==='sample-scroll'){
      if(!session.scrollRect)throw Error('请先开始滚动截图');
      if(session.scrolling)return null;session.scrolling=true;
      try {
        if(session.pixels?.frame){
          const frame=await session.pixels.frame(session.display,session.scrollRect);if(active!==session)return null;
          const buffer=Buffer.from(frame.pixels.buffer,frame.pixels.byteOffset,frame.pixels.byteLength);
          if(session.scrollLastRaw?.equals(buffer))return null;session.scrollLastRaw=buffer;return frame;
        }
        const image=await session.capture(session.display,session.scrollRect);if(active!==session)return null;const png=image.toPNG();if(session.scrollLast?.equals(png))return null;session.scrollLast=png;return image.toDataURL();
      }
      catch(error){if(active!==session)return null;throw error;}
      finally {session.scrolling=false;}
    }
    if(action==='switch-display') {
      if(session.editing)throw Error('编辑图片时不能切换显示器');
      const displays=screen.getAllDisplays(),position=displays.findIndex(display=>display.id===session.display.id),next=displays[(position+1)%displays.length];
      overlay.hide();
      try {const image=await session.capture(next);if(active!==session)throw Error('截图已关闭');session.display=next;await coverDisplay(overlay,next,session.pixels);return {image:image.toDataURL(),scaleFactor:next.scaleFactor,displays:displays.length};}
      finally {if(active===session&&!overlay.isDestroyed()){overlay.show();await coverDisplay(overlay,session.display,session.pixels);overlay.focus();}}
    }
    if(action==='next-screen') {
      if(session.scrolling)throw Error('正在截取滚动内容');
      session.scrolling=true;
      overlay.hide();
      try {
        await new Promise(resolve=>setTimeout(resolve,3000));
        if(active!==session)throw Error('截图已关闭');return (await session.capture(session.display,value)).toDataURL();
      }
      finally {session.scrolling=false;if(active===session&&!overlay.isDestroyed()){overlay.showInactive();await coverDisplay(overlay,session.display,session.pixels);}}
    }
    if(action==='copy-text'||action==='translate') {
      if(typeof value!=='string'||!value.trim()||value.length>16000)throw Error('请先识别文字，最多支持 16000 字符');
      if(action==='copy-text'){await clipboard.writeText(value);return true;}
      await shell.openExternal('https://translate.google.com/?sl=auto&tl=zh-CN&text='+encodeURIComponent(value)+'&op=translate');return true;
    }
    const image=decodePng(value);
    if(action==='copy') { await writeClipboardImage(image);return true; }
    if(action==='save') {
      const result=await dialog.showSaveDialog(overlay,{title:'保存截图',defaultPath:`截图-${Date.now()}.png`,filters:[{name:'PNG 图片',extensions:['png']}]});
      if(result.canceled||!result.filePath)return false;await fs.writeFile(result.filePath,image.toPNG());return true;
    }
    if(action==='pin') {
      if(pins.size>=5)throw Error('最多置顶五张截图，请先关闭部分贴图');
      const size=image.getSize(),area=session.display.workArea,ratio=Math.min(1,(area.width-80)/size.width,(area.height-80)/size.height);
      const pin=new BrowserWindow({width:Math.max(160,Math.round(size.width*ratio)),height:Math.max(120,Math.round(size.height*ratio)),frame:false,alwaysOnTop:true,skipTaskbar:true,show:false,backgroundColor:'#ffffff',webPreferences:{...windowSession,preload:path.join(__dirname,'pin-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
      pins.add(pin);hooks.pinCreated?.(pin);pin.on('closed',()=>pins.delete(pin));pin.webContents.setWindowOpenHandler(()=>({action:'deny'}));pin.webContents.on('will-navigate',event=>event.preventDefault());
      pin.webContents.once('did-finish-load',()=>{pin.webContents.send('pin:image',image.toDataURL());pin.show();});await loadPage(pin,'pin.html');return true;
    }
    if(action==='ocr') return recognize(image);
    throw Error('不支持的截图操作');
  });
  function imageKey(image){const size=image.getSize();return 'ocr:'+require('node:crypto').createHash('sha256').update(Buffer.from(`${size.width}x${size.height}:`)).update(image.toBitmap()).digest('hex');}
  async function recognize(image,{force=false,metadata}={}) {
    const loader=()=>recognizeFresh(image);
    return hooks.recognitionResults?hooks.recognitionResults.run(imageKey(image),loader,{force,metadata}):loader();
  }
  async function recognizeFresh(image) {
      if(ocrChild)throw Error('文字识别正在进行');
      const controller=new AbortController(),worker={kill:()=>controller.abort()};ocrChild=worker;
      try {
        const options={signal:controller.signal};
        return await recognizeTemporaryImage(image.toPNG(),filename=>hooks.recognizeFile
          ?hooks.recognizeFile(filename,options,()=>ocr.recognize(filename,options))
          :ocr.recognize(filename,options));
      } finally {if(ocrChild===worker)ocrChild=null;}
  }
  return {start:startCapture,releaseOcrCache(){if(ocrChild)throw Error('正在识别文字，请完成后再清理');ocr.close();},warm:()=>ocr.warm().catch(()=>{}),readText:(bytes,metadata)=>{const image=nativeImage.createFromBuffer(Buffer.from(bytes)),size=image.getSize();if(image.isEmpty()||size.width*size.height>MAX_PIXELS)return null;return hooks.recognitionResults?.get(imageKey(image),metadata);},recognize: (value,options)=>recognize(decodePng(value),options), edit: (value, options={})=>startCapture(options,decodePng(value)), cancel(){active?.finish(null);}, close(){active?.finish(null);ocrChild?.kill();ocr.close();for(const pin of pins)pin.close();}};
}
module.exports={registerCaptureTools,decodePng,cropImage};
