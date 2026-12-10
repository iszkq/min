const {app,BrowserWindow,nativeImage,shell}=require('electron')
const fs=require('node:fs/promises')
const path=require('node:path')
const {writeClipboardImage}=require('./native/clipboard-images.cjs')
const {validatePng}=require('./windows.cjs')
const markup='<!doctype html><meta charset="utf-8"><title>打印图片</title><style>@page{margin:12mm}body{margin:0}img{display:block;max-width:100%;max-height:95vh;object-fit:contain}</style><img src="image.png" alt="">'
let active=false

async function previewImageAction(action,bytes,owner,signal){
  if(active)throw Error('已有图片操作正在进行')
  signal.throwIfAborted()
  validatePng(bytes)
  const image=nativeImage.createFromBuffer(bytes)
  if(image.isEmpty())throw Error('图片无法解码')
  if(action==='copy'){await writeClipboardImage(image);return}
  const png=image.toPNG()
  active=true
  let directory,printed,delayedCleanup=false
  async function dispose(){
    if(!directory)return
    await Promise.all(['image.png','print.html'].map(name=>fs.rm(path.join(directory,name),{force:true}).catch(()=>{})))
    await fs.rmdir(directory).catch(()=>{})
  }
  const abort=()=>{if(printed&&!printed.isDestroyed())printed.destroy()}
  signal.addEventListener('abort',abort,{once:true})
  try{
    directory=await fs.mkdtemp(path.join(app.getPath('temp'),'mxchat-preview-'))
    const file=path.join(directory,'image.png')
    await fs.writeFile(file,png,{flag:'wx',mode:0o600})
    signal.throwIfAborted()
    if(action==='open-default'){
      const failure=await shell.openPath(file)
      if(failure)throw Error('无法用系统默认程序打开图片')
      delayedCleanup=true;setTimeout(()=>void dispose(),10*60*1000).unref()
      return
    }
    await fs.writeFile(path.join(directory,'print.html'),markup,{flag:'wx',mode:0o600})
    signal.throwIfAborted()
    printed=new BrowserWindow({show:false,parent:owner&&!owner.isDestroyed()?owner:undefined,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}})
    printed.webContents.setWindowOpenHandler(()=>({action:'deny'}))
    printed.webContents.on('will-navigate',event=>event.preventDefault())
    await printed.loadFile(path.join(directory,'print.html'))
    await printed.webContents.executeJavaScript('document.images[0].decode().then(() => true)')
    await new Promise((resolve,reject)=>{
      const closed=()=>reject(Error('打印已取消'))
      printed.once('closed',closed)
      printed.webContents.print({silent:false,printBackground:true},(success,reason)=>{
        printed.removeListener('closed',closed)
        if(success||/cancel/i.test(reason))resolve()
        else reject(Error(reason||'打印未完成'))
      })
    })
  }finally{
    signal.removeEventListener('abort',abort);abort()
    if(!delayedCleanup)await dispose()
    active=false
  }
}
module.exports={previewImageAction}
