const {spawn}=require('node:child_process');
const {nativeScript}=require('./native-path.cjs');

// A single worker reads physical desktop pixels for the lifetime of a capture.
// It neither moves the pointer nor changes the foreground/scrolling window.
// Overlay sizing uses exact physical monitor bounds to avoid Electron DIP rounding.
function createScreenCapture({nativeImage,screen}){
 const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',nativeScript('screen-capture.ps1')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 let pending,buffer='',closed=false,resolveReady,rejectReady;const monitors=new Map();
 const ready=new Promise((resolve,reject)=>{resolveReady=resolve;rejectReady=reject;});
 const startup=setTimeout(()=>fail(Error('初始化屏幕采集超时')),10000);
 function fail(error){clearTimeout(startup);rejectReady(error);if(pending){clearTimeout(pending.timer);pending.reject(error);pending=null;}if(!closed){closed=true;child.kill();}}
 child.on('error',()=>fail(Error('无法启动 Windows 屏幕采集')));
 child.on('close',()=>{if(!closed)fail(Error('Windows 屏幕采集已停止'));});
 child.stdin.on('error',()=>fail(Error('Windows 屏幕采集已停止')));
 child.stderr.on('data',()=>{});
 child.stdout.on('data',chunk=>{
  buffer+=chunk.toString('ascii');if(buffer.length>90*1024*1024)return fail(Error('截图超过尺寸限制'));
  let newline;
  while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline).trim();buffer=buffer.slice(newline+1);
   if(line==='READY'){clearTimeout(startup);resolveReady();}
   else if(pending){const task=pending;pending=null;clearTimeout(task.timer);
    if(line==='ERROR'){task.reject(Error('无法读取当前屏幕，请重试截图'));continue;}
    if(task.kind==='json'){try{task.resolve(JSON.parse(line));}catch{task.reject(Error('显示器范围无效'));}continue;}
    if(task.kind==='ok'){line==='OK'?task.resolve(true):task.reject(Error('无法对齐截图窗口'));continue;}
    if(task.kind==='raw'){task.resolve(Buffer.from(line,'base64'));continue;}
    const image=nativeImage.createFromBuffer(Buffer.from(line,'base64'));
    image.isEmpty()?task.reject(Error('屏幕采集返回空图像')):task.resolve(image);
   }
  }
 });
 async function request(line,kind){
  await ready;if(closed||pending)throw Error('屏幕采集尚未就绪');
  return new Promise((resolve,reject)=>{pending={resolve,reject,kind,timer:setTimeout(()=>fail(Error('读取屏幕超时')),5000)};child.stdin.write(line+'\n');});
 }
 async function monitor(display){
  if(!monitors.has(display.id)){
    const origin=screen.dipToScreenPoint({x:display.bounds.x,y:display.bounds.y});
    const bounds=await request(`MONITOR,${origin.x},${origin.y}`,'json');
    if(!['x','y','width','height'].every(key=>Number.isFinite(bounds[key]))||bounds.width<2||bounds.height<2)throw Error('显示器范围无效');
    monitors.set(display.id,bounds);
  }return monitors.get(display.id);
 }
 async function captureBounds(display,rect){
  const bounds=await monitor(display),factor=display.scaleFactor;
  const pixels=rect?{x:bounds.x+Math.round(rect.x*factor),y:bounds.y+Math.round(rect.y*factor),width:Math.round(rect.width*factor),height:Math.round(rect.height*factor)}:{...bounds};
  pixels.width=Math.min(pixels.width,bounds.x+bounds.width-pixels.x);pixels.height=Math.min(pixels.height,bounds.y+bounds.height-pixels.y);
  if(!Object.values(pixels).every(Number.isFinite)||pixels.width<2||pixels.height<2||pixels.width*pixels.height>48*1024*1024)throw Error('截图范围无效或过大');
  return pixels;
 }
 return {ready,async cover(handle,display){
  const origin=screen.dipToScreenPoint({x:display.bounds.x,y:display.bounds.y});
  const hwnd=handle.length===8?handle.readBigUInt64LE():BigInt(handle.readUInt32LE());
  return request(`COVER,${hwnd},${origin.x},${origin.y}`,'ok');
 },async frame(display,rect){
  const p=await captureBounds(display,rect);
  const bytes=await request(`FRAME,${p.x},${p.y},${p.width},${p.height}`,'raw');
  if(bytes.length!==p.width*p.height*4)throw Error('滚动截图像素不完整');
  // Win32 BGRA -> transferable RGBA; no PNG encode/decode in the live pipeline.
  for(let i=0;i<bytes.length;i+=4){const blue=bytes[i];bytes[i]=bytes[i+2];bytes[i+2]=blue;bytes[i+3]=255;}
  return {width:p.width,height:p.height,pixels:new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength)};
 },async capture(display,rect){
  const pixels=await captureBounds(display,rect);
  return request(`${pixels.x},${pixels.y},${pixels.width},${pixels.height}`,'image');
 },close(){if(closed)return;closed=true;clearTimeout(startup);rejectReady(Error('截图已关闭'));if(pending){clearTimeout(pending.timer);pending.reject(Error('截图已关闭'));pending=null;}child.kill();}};
}
module.exports={createScreenCapture};
