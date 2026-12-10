/* A frozen desktop image is the source. All annotations use monitor-native pixels. */
const $ = id => document.getElementById(id);
const box = $('selection'), canvas = $('markup'), screenImage = $('screen'), controls = $('controls');
const hintHome = $('hint').parentNode, hintNext = $('hint').nextSibling;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
let rect, drag, tool = '', color, width = 4, operations = [], undone = [], pending, textPoint, busy = false;
let strips = [], overlap = 0;
let displayScale=1;
let annotationUndo=[],annotationRedo=[],selectedAnnotation=-1,fontSize=24;
let cropRect=null, editUndo=[],editRedo=[];
let longMode=false, longCanvas=null, previousFrame=null, imageMode=false, sampleTimer, scrollReady=Promise.resolve(), pendingAction;
let motionClient=null,coverage=null,longGeneration=0;
let sampling=false,matching=false,latestFrame=null,longPaused=false,finalizing=false,previewPaint=0,previewInspect=false,longIssue='',confirmedIssue='';
const longMetrics={matches:0,lastWorkerMs:0,cacheHits:0};
const icons = {
  crop:'<path d="M6 2v16h16M2 6h16v16"/>',
  rectangle:'<rect x="4" y="4" width="16" height="16" rx="1"/>', ellipse:'<circle cx="12" cy="12" r="9"/>',
  emoji:'<circle cx="12" cy="12" r="9"/><path d="M8 14q4 5 8 0M8 9h.01M16 9h.01"/>',
  arrow:'<path d="M4 20 20 4M8 4h12v12"/>', pen:'<path d="m4 16 12-12 4 4L8 20l-5 1zM14 6l4 4"/>',
  mosaic:'<rect x="3" y="3" width="18" height="18"/><path d="M7 3v18M12 3v18M17 3v18M3 7h18M3 12h18M3 17h18"/>',
  text:'<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M7 8h10M12 8v10"/>',
  translate:'<path d="M3 4h11M9 2v2M5 7q1 5 8 7M12 4q0 6-9 10M14 21l4-11 4 11M16 17h4"/>',
  ocr:'<path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5M8 8h8M12 8v9M9 17h6"/>',
  long:'<path d="M8 3H4v4M16 3h4v4M4 17v4h4M20 17v4h-4"/><path stroke-dasharray="1 3" d="M4 10v4M20 10v4"/><path d="M12 5v14M9 8l3-3 3 3M9 16l3 3 3-3"/>',
  undo:'<path d="m8 3-5 5 5 5M4 8h10a7 7 0 0 1 0 14H8"/>', redo:'<path d="m16 3 5 5-5 5M20 8H10a7 7 0 0 0 0 14h6"/>',
  save:'<path d="M12 2v13M7 10l5 5 5-5M4 15v6h16v-6"/>', pin:'<path d="m9 2-2 8-3 4h16l-3-4-2-8zM12 14v8"/>',
  attach:'<path d="M15 3 22 9l-7 6v-4Q7 10 2 20 2 6 15 7z"/>', cancel:'<path d="m5 5 14 14M19 5 5 19"/>', complete:'<path d="m4 12 5 6L21 5"/>',
  edit:'<path d="M9 3H3v18h18v-6M8 16 21 3M14 3h7v7"/>',
};
const referenceIcons = window.captureReferenceIcons;
const iconMarkup = key => referenceIcons[key] || `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[key]}</svg>`;
const labels = { rectangle:'矩形', ellipse:'椭圆', emoji:'表情', arrow:'箭头', pen:'画笔', mosaic:'马赛克', text:'文字', crop:'裁剪', translate:'在浏览器翻译', ocr:'识别文字', long:'长截图', undo:'撤销 (Ctrl+Z)', redo:'重做 (Ctrl+Y)', save:'保存 (Ctrl+S)', pin:'置顶', attach:'添加到聊天', cancel:'取消 (Esc)', complete:'完成并复制 (Enter)' };
for (const [key, label] of Object.entries(labels)) {

  if (['translate','undo','save'].includes(key)) { const divider=document.createElement('span'); divider.className='tool-divider'; $('toolbar').append(divider); }
  const button = document.createElement('button'); button.dataset.action=key; button.title=label; button.setAttribute('aria-label',label);
  button.innerHTML=iconMarkup(key);
  if(key==='crop'||key==='redo')button.hidden=true;
  button.onclick=()=>choose(key); $('toolbar').append(button);
}
const styles=getComputedStyle(document.documentElement);
color=styles.getPropertyValue('--mx-capture-stroke').trim();
for(const [token,label] of [['--mx-capture-blue','蓝色'],['--mx-capture-lime','黄绿色'],['--mx-capture-yellow','黄色'],['--mx-capture-charcoal','深灰色'],['--mx-panel','白色'],['--mx-capture-stroke','红色']]) {
  const value=styles.getPropertyValue(token).trim(), button=document.createElement('button');
  if(!color) color=value;
  button.style.setProperty('--swatch',value); button.setAttribute('aria-label',label); button.setAttribute('aria-pressed',String(color===value));
  button.onclick=()=>{color=value; for(const item of $('palette').children)item.setAttribute('aria-pressed',String(item===button));}; $('palette').append(button);
}
for(const [value,label] of [[2,'细'],[4,'中'],[8,'粗']]) {const b=document.createElement('button');b.type='button';b.setAttribute('aria-label',`${label}笔画`);b.setAttribute('aria-pressed',String(width===value));const dot=document.createElement('i');dot.style.setProperty('--dot-size',`${value===2?4:value===4?8:12}px`);b.append(dot);b.onclick=()=>{width=value;for(const item of $('stroke-widths').children)item.setAttribute('aria-pressed',String(item===b));};$('stroke-widths').append(b);}
for(const [value,label] of [[18,'小'],[24,'中'],[32,'大']]){const b=document.createElement('button');b.type='button';b.textContent=label;b.setAttribute('aria-label',`${label}号文字`);b.setAttribute('aria-pressed',String(fontSize===value));b.onclick=()=>{fontSize=value;for(const item of $('font-sizes').children)item.setAttribute('aria-pressed',String(item===b));};$('font-sizes').append(b);}
const handles={ nw:[0,0], n:[.5,0], ne:[1,0], e:[1,.5], se:[1,1], s:[.5,1], sw:[0,1], w:[0,.5] };
for(const [name,[x,y]] of Object.entries(handles)) { const handle=document.createElement('span'); handle.className='handle'; handle.dataset.handle=name; handle.style.cssText=`left:${x*100}%;top:${y*100}%;cursor:${name}-resize`; box.append(handle); }
function status(text) { $('hint').textContent=text; }
function scale() { return imageMode&&rect ? {x:screenImage.naturalWidth/rect.width,y:screenImage.naturalHeight/rect.height} : {x:displayScale,y:displayScale}; }
function point(event) { const s=scale(); return {x:clamp(event.clientX-rect.x,0,rect.width)*s.x,y:clamp(event.clientY-rect.y,0,rect.height)*s.y}; }
function normalize(a,b) { return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)}; }
function positionControls() {
  if(imageMode){positionImageControls();return;}
  const margin=8, b=controls.getBoundingClientRect();
  controls.style.left=clamp(rect.x+rect.width-b.width,margin,Math.max(margin,innerWidth-b.width-margin))+'px';
  const below=rect.y+rect.height+12;
  controls.style.top=clamp(below+b.height<=innerHeight-margin?below:rect.y-b.height-12,margin,Math.max(margin,innerHeight-b.height-margin))+'px';
  const anchor=document.querySelector(`[data-action="${tool}"]`)?.getBoundingClientRect();
  const options=$('options');
  if(anchor&&!options.hidden){const p=options.getBoundingClientRect(),c=controls.getBoundingClientRect();options.style.left=(clamp(anchor.left-p.width/2+anchor.width/2,margin,Math.max(margin,innerWidth-p.width-margin))-c.left)+'px';options.style.top=(anchor.bottom+8+p.height<innerHeight?b.height+4:-p.height-4)+'px';}
  const panel=$('emoji-panel');if(!panel.hidden){const a=document.querySelector('[data-action="emoji"]').getBoundingClientRect(),p=panel.getBoundingClientRect();panel.style.left=clamp(a.left,margin,Math.max(margin,innerWidth-p.width-margin))+'px';panel.style.top=clamp(a.top-p.height-8,margin,Math.max(margin,innerHeight-p.height-margin))+'px';}
}
function update() {
  if(!rect) return;
  box.hidden=false; $('shade').hidden=true;
  Object.assign(box.style,{left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px',cursor:tool?'crosshair':'move'});
  const s=scale(); canvas.width=Math.max(1,Math.round(rect.width*s.x)); canvas.height=Math.max(1,Math.round(rect.height*s.y));
  $('dimensions').textContent=`${canvas.width} × ${canvas.height}`;
  $('dimensions').style.bottom=rect.y<28?'auto':''; $('dimensions').style.top=rect.y<28?'8px':'';
  render(); positionControls();
  if(longMode)positionLong();
}
function render() {
  const ctx=canvas.getContext('2d'); ctx.clearRect(0,0,canvas.width,canvas.height);
  for(const operation of [...operations,...(pending?[pending]:[])]) paint(ctx,operation);
  for(const b of document.querySelectorAll('#toolbar [data-action]'))b.setAttribute('aria-pressed',String(b.dataset.action===tool));
  document.querySelector('[data-action="undo"]').disabled=imageMode?!editUndo.length:!annotationUndo.length;
  document.querySelector('[data-action="redo"]').disabled=imageMode?!editRedo.length:!annotationRedo.length;
  showAnnotationSelection();
}
function paint(ctx,o) {
  ctx.save(); ctx.strokeStyle=o.color; ctx.fillStyle=o.color; ctx.lineWidth=o.width; ctx.lineCap='round'; ctx.lineJoin='round';
  const b=normalize(o.a,o.b||o.a), end=o.b||o.a;
  ctx.beginPath();
  if(o.tool==='rectangle') { o.fill?ctx.fillRect(b.x,b.y,b.width,b.height):ctx.strokeRect(b.x,b.y,b.width,b.height); }
  if(o.tool==='ellipse') { ctx.ellipse(b.x+b.width/2,b.y+b.height/2,b.width/2,b.height/2,0,0,Math.PI*2); o.fill?ctx.fill():ctx.stroke(); }
  if(o.tool==='arrow') { const angle=Math.atan2(end.y-o.a.y,end.x-o.a.x),length=12+o.width*2; ctx.moveTo(o.a.x,o.a.y); ctx.lineTo(end.x,end.y); ctx.stroke(); ctx.beginPath(); ctx.moveTo(end.x,end.y); ctx.lineTo(end.x-length*Math.cos(angle-.45),end.y-length*Math.sin(angle-.45)); ctx.lineTo(end.x-length*Math.cos(angle+.45),end.y-length*Math.sin(angle+.45)); ctx.closePath(); ctx.fill(); }
  if(o.tool==='pen') { ctx.moveTo(o.a.x,o.a.y); for(const p of o.points)ctx.lineTo(p.x,p.y); ctx.stroke(); if(o.points.length===1) {ctx.beginPath();ctx.arc(o.a.x,o.a.y,o.width/2,0,Math.PI*2);ctx.fill();} }
  if(o.tool==='mosaic') {
    // Sample the frozen source in blocks; never use a translucent overlay as redaction.
    const size=Math.round(o.width*3+6), radius=size*1.5, s=scale();
    for(const p of o.points) for(let y=Math.max(0,Math.floor((p.y-radius)/size)*size);y<Math.min(canvas.height,p.y+radius);y+=size) for(let x=Math.max(0,Math.floor((p.x-radius)/size)*size);x<Math.min(canvas.width,p.x+radius);x+=size) {
      const sample=document.createElement('canvas'); sample.width=sample.height=1; const sc=sample.getContext('2d');
      sc.drawImage(screenImage,(imageMode?0:Math.round(rect.x*s.x))+x,(imageMode?0:Math.round(rect.y*s.y))+y,Math.min(size,canvas.width-x),Math.min(size,canvas.height-y),0,0,1,1);
      ctx.imageSmoothingEnabled=false; ctx.drawImage(sample,x,y,Math.min(size,canvas.width-x),Math.min(size,canvas.height-y));
    }
  }
  if(o.tool==='emoji'&&o.image){ctx.drawImage(o.image,o.a.x,o.a.y,32+o.width*4,32+o.width*4);}
  else if(o.tool==='text'||o.tool==='emoji') { const fontSize=o.tool==='emoji'?32+o.width*4:(o.fontSize||16+o.width*2); ctx.font=`${fontSize}px "Segoe UI Emoji", "Microsoft YaHei UI", sans-serif`; ctx.textBaseline='top'; (o.text||'').split('\n').forEach((line,i)=>ctx.fillText(line,o.a.x,o.a.y+i*fontSize*1.3)); }
  ctx.restore();
}
function rememberAnnotation(){
  if(imageMode)rememberEdit();else{annotationUndo.push(operations.slice());if(annotationUndo.length>300)annotationUndo.shift();annotationRedo=[];}
}
function commit(operation){
  if(operations.length>=300){status('标注已达 300 项，请完成或撤销部分标注');return;}
  rememberAnnotation();operations.push(operation);undone=[];selectedAnnotation=-1;render();
}
function commitText(){
  if(!textPoint)return;const value=$('text-editor').value.trim(),operation=textPoint;
  textPoint=null;$('text-editor').hidden=true;
  if(operation.editIndex!==undefined){if(value){rememberAnnotation();const {editIndex,...rest}=operation;operations[editIndex]={...rest,text:value};render();}}
  else if(value)commit({...operation,text:value});
}
function operationBounds(o){
  let b;
  if(o.tool==='text'){
    const ctx=canvas.getContext('2d'),size=o.fontSize||16+o.width*2;ctx.font=`${size}px "Segoe UI Emoji", "Microsoft YaHei UI", sans-serif`;
    const lines=(o.text||'').split('\n');b={x:o.a.x,y:o.a.y,width:Math.max(...lines.map(line=>ctx.measureText(line).width),8),height:lines.length*size*1.3};
  }else if(o.tool==='emoji'){const size=32+o.width*4;b={x:o.a.x,y:o.a.y,width:size,height:size*1.3};}
  else {const points=[o.a,o.b||o.a,...(o.points||[])],xs=points.map(p=>p.x),ys=points.map(p=>p.y),margin=o.tool==='mosaic'?(o.width*3+6)*1.5:o.width;
    b={x:Math.min(...xs)-margin,y:Math.min(...ys)-margin,width:Math.max(...xs)-Math.min(...xs)+margin*2,height:Math.max(...ys)-Math.min(...ys)+margin*2};}
  return b;
}
function showAnnotationSelection(){
  const el=$('annotation-selection'),o=operations[selectedAnnotation];el.hidden=!o||!!tool||longMode;
  if(el.hidden||!rect)return;const b=operationBounds(o),s=scale();Object.assign(el.style,{left:rect.x+b.x/s.x+'px',top:rect.y+b.y/s.y+'px',width:b.width/s.x+'px',height:b.height/s.y+'px'});
}
function hitAnnotation(p){
  for(let i=operations.length-1;i>=0;i--){const b=operationBounds(operations[i]);if(p.x>=b.x&&p.x<=b.x+b.width&&p.y>=b.y&&p.y<=b.y+b.height)return i;}
  return -1;
}
function translatedOperation(o,dx,dy){
  const b=operationBounds(o);dx=clamp(dx,-b.x,canvas.width-b.x-b.width);dy=clamp(dy,-b.y,canvas.height-b.y-b.height);
  const move=p=>({x:p.x+dx,y:p.y+dy});return {...o,a:move(o.a),...(o.b?{b:move(o.b)}:{}),...(o.points?{points:o.points.map(move)}:{})};
}
function setTool(next) {
  commitText();cancelCrop();selectedAnnotation=-1;tool=tool===next?'':next;
  for(const button of document.querySelectorAll('#toolbar [data-action]')) if(button.dataset?.action)button.setAttribute('aria-pressed',String(button.dataset.action===tool));
  $('options').hidden=!tool||tool==='emoji'||tool==='crop'; $('fill-option').hidden=!['rectangle','ellipse'].includes(tool);
  $('option-hint').textContent='';$('font-sizes').hidden=tool!=='text';$('stroke-widths').hidden=tool==='text';$('palette').hidden=tool==='mosaic';showAnnotationSelection();
  if(tool==='emoji')window.captureEmoji.open();else window.captureEmoji.close();
  box.style.cursor=tool?'crosshair':'move'; positionControls();
}
async function choose(action, settled=false) {
  if(action==='cancel'){disposeLong();return window.mxchatCapture.finish(null);}
  if(longMode&&!settled&&['complete','attach','save','edit','copy'].includes(action)){
    if(pendingAction||(busy&&!matching&&!sampling&&!longCanvas))return;
    pendingAction=action;clearInterval(sampleTimer);status('正在确认最后一屏…');void flushLongAction();return;
  }
  if(busy)return;
  if(action==='edit'&&longCanvas){busy=true;try{await editImage(longCanvas.toDataURL());}catch(error){status(error.message||'无法打开长图编辑');}finally{busy=false;}return;}
  if(['rectangle','ellipse','emoji','arrow','pen','mosaic','text','crop'].includes(action))return setTool(action);
  commitText();
  if(action==='cancel')return window.mxchatCapture.finish(null);
  if(imageMode&&(action==='undo'||action==='redo'))return restoreEdit(action);
  if(action==='undo') {if(annotationUndo.length){annotationRedo.push(operations.slice());operations=annotationUndo.pop();}selectedAnnotation=-1;return render();}
  if(action==='redo') {if(annotationRedo.length){annotationUndo.push(operations.slice());operations=annotationRedo.pop();}selectedAnnotation=-1;return render();}
  if(action==='long') { return beginLong(); }
  if(!rect)return;
  busy=true; controls.setAttribute('aria-busy','true');
  try {
    const result=exportImage();
    if(action==='complete'||action==='attach') {disposeLong();window.mxchatCapture.finish({image:result,copy:action==='complete'&&!imageMode});return;}
    status(action==='ocr'||action==='translate'?'正在本机识别文字…':'正在处理…');
    if(action==='ocr'||action==='translate') {
      const recognized=await window.mxchatCapture.action('ocr',result),text=typeof recognized==='string'?recognized:recognized.text; $('ocr-text').value=text;
      if(action==='translate'&&text) await window.mxchatCapture.action('translate',text);
      $('ocr-dialog').showModal(); $('ocr-text').focus(); status([recognized.engineLabel,recognized.notice,text?'文字识别完成':'未识别到文字，可以重新选择区域'].filter(Boolean).join(' · '));
    } else {const done=await window.mxchatCapture.action(action,result);status(done ? action==='pin'?'已置顶，可拖动贴图，Esc 关闭':action==='copy'?'已复制截图，可继续编辑':'已保存截图':'已取消保存');}
  } catch(error) {status(error.message||'截图操作失败，请重试');}
  finally {busy=false;controls.setAttribute('aria-busy','false');if(pendingAction)void flushLongAction();else if(longMode&&motionClient)startSampleTimer();}
}
function exportImage() {
  if(longMode&&longCanvas)return longCanvas.toDataURL('image/png');
  commitText(); const s=scale(), w=canvas.width, h=canvas.height;
  const heights=strips.map(item=>Math.max(1,item.image.naturalHeight-item.overlap));
  const total=h+heights.reduce((a,b)=>a+b,0);
  if(w*total>48*1024*1024||total>30000)throw Error('长截图超过 4800 万像素或 30000 像素高度，请移除部分屏幕');
  const result=document.createElement('canvas');result.width=w;result.height=total;const ctx=result.getContext('2d');
  ctx.drawImage(screenImage,imageMode?0:Math.round(rect.x*s.x),imageMode?0:Math.round(rect.y*s.y),w,h,0,0,w,h);
  ctx.drawImage(canvas,0,0);let y=h;
  strips.forEach((item,i)=>{ctx.drawImage(item.image,0,item.overlap,item.image.naturalWidth,heights[i],0,y,w,heights[i]);y+=heights[i];});
  return result.toDataURL('image/png');
}
function updateLong() { $('long-count').textContent=`已截 ${strips.length+1} 屏`; $('remove-strip').disabled=!strips.length; $('overlap').max=String(canvas.height-1); }
function currentCrop(){const c=document.createElement('canvas'),s=scale();c.width=canvas.width;c.height=canvas.height;c.getContext('2d').drawImage(screenImage,imageMode?0:Math.round(rect.x*s.x),imageMode?0:Math.round(rect.y*s.y),c.width,c.height,0,0,c.width,c.height);return c;}
function positionLong(){
  const preview=$('long-preview'),footer=$('long-toolbar');
  const m=parseFloat(styles.getPropertyValue('--mx-space-2'))||8,maxWidth=parseFloat(styles.getPropertyValue('--mx-capture-preview-width'))||240;
  const bounds=footer.getBoundingClientRect(),fw=Math.ceil(bounds.width),fh=Math.ceil(bounds.height);
  const right=innerWidth-rect.x-rect.width-2*m,left=rect.x-2*m;
  const bottom=rect.y+rect.height, below=innerHeight-bottom-2*m,above=rect.y-2*m;
  const dock=(el,x,y,w,h)=>Object.assign(el.style,{left:x+'px',top:y+'px',...(w?{width:w+'px',height:h+'px'}:{})});
  const side=(rightFirst,w,h)=>dock(preview,rightFirst?rect.x+rect.width+m:rect.x-w-m,clamp(rect.y, m, innerHeight-h-m),w,h);
  if(rect.height>=112&&(right>=112||left>=112)&&(below>=fh||above>=fh)){
    const rightFirst=right>=112;
    side(rightFirst, Math.min(maxWidth,rightFirst?right:left),Math.min(innerHeight-2*m,rect.height));
    dock(footer,clamp(rect.x+rect.width-fw,m,innerWidth-fw-m),below>=fh?bottom+m:rect.y-fh-m);
  }else if(Math.max(below,above)>=112&&innerWidth>=fw+112+3*m){
    const atBottom=below>=112,height=Math.min(maxWidth,atBottom?below:above);
    const y=atBottom?bottom+m:rect.y-height-m;
    const w=Math.min(maxWidth,innerWidth-fw-3*m),actionX=clamp(rect.x+rect.width-fw,w+2*m,innerWidth-fw-m);
    dock(preview,actionX-w-m,y,w,height);
    dock(footer,actionX,atBottom?y:y+height-fh);
  }else if(Math.max(right,left)>=fw&&rect.height>=fh+112+m){
    const rightFirst=right>=fw,w=Math.min(maxWidth,rightFirst?right:left);
    side(rightFirst,w,rect.height-fh-m);
    dock(footer,rightFirst?rect.x+rect.width+m:rect.x-fw-m,bottom-fh);
  }else return false;
  return true;
}
function refreshLong({redraw=true,prepend=0}={}){
  const preview=$('long-image'),panel=$('long-scroll'),width=Math.max(1,panel.clientWidth);
  const ratio=width/longCanvas.width;
  if(redraw){
    // Cap both axes and keep the aspect ratio; also coalesce multiple commits
    // into one scaled paint instead of redrawing for each newly matched frame.
    preview.style.height=(longCanvas.height*ratio)+'px';
    preview.dataset.nativeWidth=longCanvas.width;preview.dataset.nativeHeight=longCanvas.height;
    $('long-size').textContent=`${longCanvas.width} × ${longCanvas.height} px`;
    if(!previewPaint)previewPaint=requestAnimationFrame(()=>{
      previewPaint=0;if(!longMode||!longCanvas)return;
      const aspect=longCanvas.height/longCanvas.width;
      const w=Math.max(1,Math.floor(Math.min(panel.clientWidth*devicePixelRatio,16384/aspect,Math.sqrt(4*1024*1024/aspect))));
      preview.width=w;preview.height=Math.max(1,Math.round(w*aspect));
      preview.getContext('2d').drawImage(longCanvas,0,0,preview.width,preview.height);
    });
  }
  if(previewInspect){if(prepend)panel.scrollTop+=prepend*ratio;return;}
  const top=(coverage.position-coverage.min)*ratio, bottom=top+coverage.height*ratio;
  if(top<panel.scrollTop)panel.scrollTop=top;
  else if(bottom>panel.scrollTop+panel.clientHeight)panel.scrollTop=Math.min(top,bottom-panel.clientHeight);
}
function disposeLong(){
  longGeneration++;clearInterval(sampleTimer);cancelAnimationFrame(previewPaint);previewPaint=0;sampleTimer=null;pendingAction=null;latestFrame=null;sampling=false;matching=false;longPaused=false;finalizing=false;previewInspect=false;longIssue='';confirmedIssue='';
  motionClient?.close();motionClient=null;
}
function startSampleTimer(){clearInterval(sampleTimer);if(longMode&&!longPaused&&!pendingAction)sampleTimer=setInterval(sampleScroll,80);}
function hideLongUI(){
  hintHome.insertBefore($('hint'),hintNext);
  document.body.classList.remove('is-long-capture');screenImage.style.clipPath='';
  $('long-preview').hidden=true;$('long-manual-settings').hidden=true;$('long-toolbar').hidden=true;
}
let manualScroll=false;
async function beginLong(){
  if(imageMode)return status('图片编辑中无法滚动截屏');
  if(manualScroll){$('long-options').hidden=false;updateLong();return status('点击「追加一屏」，在倒计时内滚动原页面');}
  if(operations.length||strips.length)return status('请先撤销标注并移除追加屏幕，再开始滚动截图');
  disposeLong();const generation=longGeneration;busy=true;controls.setAttribute('aria-busy','true');
  try{
    $('long-preview').hidden=false;$('long-toolbar').hidden=false;
    if(!positionLong())throw Error('请缩小选区，在旁边或上下留出一条边用于预览和完成');
    $('long-size').after($('hint'));
    motionClient=window.captureMotion.create();status('正在启动本地长截图匹配器…');
    try { await motionClient.ready; }
    catch (error) {
      if(generation!==longGeneration)return;
      motionClient=window.captureMotion.create(true);await motionClient.ready;
    }
    if(generation!==longGeneration)return;
    longMode=true;document.body.classList.add('is-long-capture');tool='';window.captureEmoji.close();
    selectedAnnotation=-1;showAnnotationSelection();controls.hidden=true;$('options').hidden=true;
    // Chromium composition and native window region must BOTH have a transparent hole.
    screenImage.style.clipPath=`polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,${rect.x}px ${rect.y}px,${rect.x+rect.width}px ${rect.y}px,${rect.x+rect.width}px ${rect.y+rect.height}px,${rect.x}px ${rect.y+rect.height}px,${rect.x}px ${rect.y}px)`;
    scrollReady=window.mxchatCapture.action('prepare-scroll',rect);await scrollReady;
    // Let Chromium commit the live hole before anchoring the first frame.
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    if(generation!==longGeneration)return;
    previousFrame=await captureLongFrame(generation);
    if(generation!==longGeneration)return;
    longCanvas=previousFrame||currentCrop();previousFrame=longCanvas;coverage=new window.captureMotionCore.Coverage(previousFrame.height);
    status('在选区内缓慢滚动 · 可往返 · Ctrl+M 手动追加');refreshLong();startSampleTimer();
  }catch(error){
    if(generation!==longGeneration)return;
    disposeLong();longMode=false;longCanvas=null;previousFrame=null;coverage=null;
    await window.mxchatCapture.action('stop-scroll').catch(()=>{});
    hideLongUI();controls.hidden=false;update();status(error.message||'长截图准备失败，可重试');
  }finally{busy=false;controls.setAttribute('aria-busy','false');}
}
async function flushLongAction(){
  if(!pendingAction||!longMode||!longCanvas||finalizing||busy||sampling||matching||latestFrame)return;
  const generation=longGeneration;finalizing=true;
  $('long-toolbar').setAttribute('aria-busy','true');
  try{
    if(!longPaused&&motionClient){
      // Capture once more even if the timer has not started a request yet.
      // A short settle window catches a wheel event painted just before Done.
      await new Promise(resolve=>setTimeout(resolve,100));
      if(generation!==longGeneration)return;
      if(await sampleScroll(true)&&!longPaused&&generation===longGeneration){
        // If that sample moved, allow one more settling frame for trackpad
        // momentum. Never wait indefinitely for animation on the page.
        await new Promise(resolve=>setTimeout(resolve,80));
        if(generation===longGeneration)await sampleScroll(true);
      }
    }
  }finally{
    if(generation===longGeneration){
      finalizing=false;$('long-toolbar').setAttribute('aria-busy','false');
      const action=pendingAction;pendingAction=null;
      if(longIssue&&confirmedIssue!==longIssue){
        confirmedIssue=longIssue;
        status('最后一屏未能接上。请滚回上一段；再次点击可保留已拼接部分。');
        startSampleTimer();
      }else void choose(action,true);
    }
  }
}
async function captureLongFrame(generation){
  const data=await window.mxchatCapture.action('sample-scroll');
  if(!data||!longMode||generation!==longGeneration)return null;
  const frame=document.createElement('canvas');
  if(typeof data==='string'){
    const image=new Image();image.src=data;await image.decode();if(generation!==longGeneration)return null;
    frame.width=image.naturalWidth;frame.height=image.naturalHeight;frame.getContext('2d').drawImage(image,0,0);
  }else{
    frame.width=data.width;frame.height=data.height;
    frame.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(data.pixels),data.width,data.height),0,0);
  }
  return frame;
}
function reportLongIssue(message){
  if(message!==longIssue){longIssue=message;confirmedIssue='';status(message);}
}
async function sampleScroll(finalSample=false){
  if(!longMode||sampling||longPaused||!finalSample&&pendingAction||busy&&!matching)return;
  const generation=longGeneration;sampling=true;
  try{
    const frame=await captureLongFrame(generation);if(!frame)return;
    latestFrame=frame; // Exactly one replaceable mailbox, never an unbounded backlog.
    if(finalSample)await drainScrollFrames();else void drainScrollFrames();
    return true;
  }catch(error){if(longMode&&generation===longGeneration)reportLongIssue(error.message||'读取滚动内容失败');}
  finally{if(generation===longGeneration){sampling=false;flushLongAction();}}
}
async function drainScrollFrames(){
  if(matching||!longMode||!latestFrame)return;
  const generation=longGeneration;matching=true;busy=true;$('long-toolbar').setAttribute('aria-busy','true');
  try{
    while(latestFrame&&longMode&&generation===longGeneration&&!longPaused){
      const frame=latestFrame;latestFrame=null;await spliceScrollFrame(frame,generation);
    }
  }catch(error){if(longMode&&generation===longGeneration)reportLongIssue(error.message||'滚动截图失败');}
  finally{if(generation===longGeneration){matching=false;busy=false;$('long-toolbar').setAttribute('aria-busy','false');if(latestFrame&&!longPaused)drainScrollFrames();else flushLongAction();}}
}
async function spliceScrollFrame(frame,generation){
    const matched=await motionClient.match(previousFrame,frame);
    longMetrics.matches++;longMetrics.lastWorkerMs=matched.workerMs;longMetrics.cacheHits=matched.cacheHits;
    if(!longMode||generation!==longGeneration)return;
    if(matched.unchanged||matched.reason==='no-motion'){
      if(longIssue){longIssue='';confirmedIssue='';status('已回到拼接位置，可以继续滚动。');}
      return;
    }
    if(!Number.isFinite(matched.offset)||!matched.offset||Math.abs(matched.offset)>frame.height*.6)return reportLongIssue(
      matched.reason==='fast-scroll'?'滚得太快了，请回到上一段后慢慢滚动。':'两屏未能对齐。请回到上一段，或 Ctrl+M 手动追加。');
    const plan=coverage.plan(matched.offset),extra=plan.append+plan.prepend;
    if(plan.height>30000||plan.height*longCanvas.width>48*1024*1024){clearInterval(sampleTimer);longPaused=true;latestFrame=null;longIssue='';confirmedIssue='';return status('已达尺寸上限，可保存或编辑当前截图。');}
    if(extra){
      const top=Math.min(matched.top||0,frame.height-extra),bottom=Math.min(matched.bottom||0,frame.height-extra);
      if(extra>frame.height-top-bottom)return reportLongIssue('固定区域过大，无法连续拼接，请缩小选区。');
      const next=document.createElement('canvas');next.width=longCanvas.width;next.height=longCanvas.height+extra;const ctx=next.getContext('2d');
      // Sticky headers/footers occur once, not inside every seam.
      if(plan.prepend){ctx.drawImage(frame,0,0,frame.width,top+extra,0,0,next.width,top+extra);ctx.drawImage(longCanvas,0,top,longCanvas.width,longCanvas.height-top,0,top+extra,next.width,longCanvas.height-top);}
      else{ctx.drawImage(longCanvas,0,0,longCanvas.width,longCanvas.height-bottom,0,0,next.width,longCanvas.height-bottom);ctx.drawImage(frame,0,frame.height-bottom-extra,frame.width,extra+bottom,0,longCanvas.height-bottom,next.width,extra+bottom);}
      longCanvas=next;
    }
    coverage.commit(plan);previousFrame=frame;longIssue='';confirmedIssue='';refreshLong({redraw:Boolean(extra),prepend:plan.prepend});
    status(extra?'已拼接，可继续滚动。':'这一段已截过，不会重复拼接。');
 }
$('edit-long').onclick=()=>choose('edit');
$('save-long').onclick=()=>choose('save');$('cancel-long').onclick=()=>choose('cancel');$('finish-long').onclick=()=>choose('complete');
for(const [id,icon,label] of [['edit-long','edit','编辑长截图'],['save-long','save','保存长截图'],['cancel-long','cancel','取消长截图'],['finish-long','complete','完成并复制长截图']]){const b=$(id);b.title=label;b.setAttribute('aria-label',label);b.innerHTML=iconMarkup(icon);}
const longScroll=$('long-scroll');
for(const type of ['wheel','pointerdown','keydown'])longScroll.addEventListener(type,()=>{previewInspect=true;},{passive:true});
longScroll.addEventListener('pointerleave',()=>{if(document.activeElement!==longScroll)previewInspect=false;});
longScroll.addEventListener('blur',()=>{previewInspect=false;});
$('manual-long').onclick=()=>{
  if(busy||finalizing||longPaused)return;
  const manual=$('long-manual-settings');manual.hidden=!manual.hidden;
  if(!manual.hidden){$('long-manual-overlap').max=String(previousFrame.height-1);$('long-manual-overlap').focus();status('设置重叠像素。点击追加后，在 3 秒内滚到下一屏。');}
};
$('long-manual-append').onclick=async()=>{
  if(busy||sampling||matching||finalizing||longPaused||!longMode)return;
  const generation=longGeneration;
  busy=true;$('long-toolbar').setAttribute('aria-busy','true');
  try{
    const data=await window.mxchatCapture.action('next-screen',rect),image=new Image();
    image.src=data;await image.decode();if(generation!==longGeneration||!longMode)return;
    if(image.naturalWidth!==previousFrame.width||image.naturalHeight!==previousFrame.height)throw Error('截图尺寸发生变化，请重新选择区域');
    const cut=clamp(Math.round(Number($('long-manual-overlap').value)||0),0,image.naturalHeight-1),extra=image.naturalHeight-cut,total=longCanvas.height+extra;
    if(total>30000||total*longCanvas.width>48*1024*1024)throw Error('长截图已达尺寸上限');
    const next=document.createElement('canvas');next.width=longCanvas.width;next.height=total;
    const ctx=next.getContext('2d');ctx.drawImage(longCanvas,0,0);ctx.drawImage(image,0,cut,image.naturalWidth,extra,0,longCanvas.height,next.width,extra);
    longCanvas=next;coverage.position=coverage.max-coverage.height+extra;coverage.max+=extra;
    previousFrame=document.createElement('canvas');previousFrame.width=image.naturalWidth;previousFrame.height=image.naturalHeight;previousFrame.getContext('2d').drawImage(image,0,0);
    longIssue='';confirmedIssue='';$('long-manual-settings').hidden=true;refreshLong();status('已手动追加一屏');
  }catch(error){if(generation===longGeneration)status(error.message);}
  finally{if(generation===longGeneration){busy=false;$('long-toolbar').setAttribute('aria-busy','false');void flushLongAction();}}
};
$('text-editor').addEventListener('blur',commitText);
$('overlap').onchange=()=>{overlap=clamp(Number($('overlap').value)||0,0,canvas.height-1);$('overlap').value=String(overlap);if(strips.length)strips[strips.length-1].overlap=overlap;};
$('remove-strip').onclick=()=>{strips.pop();updateLong();};
$('append').onclick=async()=>{
  if(busy)return; if(strips.length>=15)return status('最多拼接 16 屏');
  busy=true; $('append').disabled=true; commitText();
  try { const data=await window.mxchatCapture.action('next-screen',rect);const image=new Image();image.src=data;await image.decode();strips.push({image,overlap});try{exportImage();}catch(error){strips.pop();throw error;}updateLong();status('已追加屏幕，可调整与上一屏重叠的像素'); }
  catch(error){status(error.message||'追加屏幕失败');} finally{busy=false;$('append').disabled=false;}
};
$('close-ocr').onclick=()=>$('ocr-dialog').close();
$('copy-text').onclick=async()=>{try{await window.mxchatCapture.action('copy-text',$('ocr-text').value);status('文字已复制');}catch(error){status(error.message);}};
$('translate-text').onclick=async()=>{try{await window.mxchatCapture.action('translate',$('ocr-text').value);}catch(error){status(error.message);}};
async function editImage(image) {
  disposeLong();if(longMode)await window.mxchatCapture.action('stop-scroll');
  longMode=false;longCanvas=null;previousFrame=null;strips=[];operations=[];undone=[];annotationUndo=[];annotationRedo=[];selectedAnnotation=-1;tool='';imageMode=true;editUndo=[];editRedo=[];cancelCrop();document.body.classList.add('is-image-editor');setupImageControls();
  hideLongUI();$('long-options').hidden=true;window.captureEmoji.close();$('options').hidden=true;
  screenImage.src=image;await screenImage.decode();fitEditedImage();controls.hidden=false;update();status('编辑图片 · 选择工具标注或裁剪');
}
function setupImageControls(){
  for(const button of $('toolbar').querySelectorAll('[data-action="long"],[data-action="translate"],[data-action="ocr"],[data-action="attach"]'))button.hidden=true;
  document.querySelector('[data-action="crop"]').hidden=false;
  const done=document.querySelector('[data-action="complete"]');done.innerHTML='完成';done.title='完成编辑并返回';done.setAttribute('aria-label','完成编辑');
  if($('editor-window-controls'))return;
  const actions=document.createElement('div');actions.id='image-tool-actions';for(const child of [...$('toolbar').children])if(child!==done)actions.append(child);$('toolbar').prepend(actions);
  const group=document.createElement('div');group.id='editor-window-controls';
  for(const [action,label,text]of [['minimize','最小化','−'],['maximize','最大化或还原','□'],['close','关闭编辑器','×']]){const b=document.createElement('button');b.textContent=text;b.title=label;b.setAttribute('aria-label',label);b.onclick=()=>window.mxchatCapture.controlWindow(action);group.append(b);}
  $('toolbar').append(group);
}
function positionImageControls(){
  controls.style.left='0';controls.style.top='0';
  const anchor=document.querySelector(`[data-action="${tool}"]`)?.getBoundingClientRect(),options=$('options');
  if(anchor&&!options.hidden){const p=options.getBoundingClientRect();options.style.left=clamp(anchor.left,8,Math.max(8,innerWidth-p.width-8))+'px';options.style.top='100%';}
  const panel=$('emoji-panel');if(!panel.hidden){const a=document.querySelector('[data-action="emoji"]').getBoundingClientRect(),p=panel.getBoundingClientRect();panel.style.left=clamp(a.left,8,Math.max(8,innerWidth-p.width-8))+'px';panel.style.top=controls.offsetHeight+8+'px';}
}
function fitEditedImage(){
  const inset=parseFloat(styles.getPropertyValue('--mx-space-4')),header=parseFloat(styles.getPropertyValue('--mx-viewer-header')),footer=parseFloat(styles.getPropertyValue('--mx-capture-tool'));
  const available=innerHeight-header-inset*2-footer,fit=Math.min((innerWidth-inset*2)/screenImage.naturalWidth,available/screenImage.naturalHeight,1),w=screenImage.naturalWidth*fit,h=screenImage.naturalHeight*fit;
  rect={x:(innerWidth-w)/2,y:header+inset+Math.max(0,(available-h)/2),width:w,height:h};
  Object.assign(screenImage.style,{left:rect.x+'px',top:rect.y+'px',width:w+'px',height:h+'px'});
}
function editSnapshot(){return {image:screenImage.src,operations:operations.slice()};}
function rememberEdit(){editUndo.push(editSnapshot());while(editUndo.length>30||editUndo.length>1&&[...new Set(editUndo.map(s=>s.image))].reduce((n,s)=>n+s.length,0)>128*1024*1024)editUndo.shift();editRedo=[];}
async function restoreEdit(action){
  selectedAnnotation=-1;const from=action==='undo'?editUndo:editRedo,to=action==='undo'?editRedo:editUndo;if(!from.length)return;
  busy=true;cancelCrop();try{to.push(editSnapshot());const state=from.pop();screenImage.src=state.image;await screenImage.decode();operations=state.operations;tool='';fitEditedImage();update();}finally{busy=false;}
}
function cancelCrop(){cropRect=null;$('crop-selection').hidden=true;}
function drawCrop(){if(!cropRect)return;const box=$('crop-selection'),s=scale();box.hidden=false;Object.assign(box.style,{left:rect.x+cropRect.x/s.x+'px',top:rect.y+cropRect.y/s.y+'px',width:cropRect.width/s.x+'px',height:cropRect.height/s.y+'px'});}
for(const [name,[x,y]]of Object.entries(handles)){const h=document.createElement('span');h.className='handle';h.dataset.cropHandle=name;h.style.cssText=`left:${x*100}%;top:${y*100}%;cursor:${name}-resize`;$('crop-selection').append(h);}
$('crop-selection').addEventListener('pointerdown',event=>{
  if(event.button!==0||busy||!cropRect||event.target.closest('footer'))return;
  drag={kind:event.target.dataset.cropHandle?'crop-resize':'crop-move',handle:event.target.dataset.cropHandle,origin:{...cropRect},a:point(event)};
  document.body.setPointerCapture(event.pointerId);event.preventDefault();event.stopPropagation();
});
$('cancel-crop').onclick=cancelCrop;
$('apply-crop').onclick=async()=>{
  if(busy||!cropRect||cropRect.width<2||cropRect.height<2)return;
  busy=true;try{const r=cropRect,image=new Image();image.src=exportImage();await image.decode();const c=document.createElement('canvas');c.width=Math.max(2,Math.round(r.width));c.height=Math.max(2,Math.round(r.height));c.getContext('2d').drawImage(image,Math.round(r.x),Math.round(r.y),c.width,c.height,0,0,c.width,c.height);rememberEdit();screenImage.src=c.toDataURL('image/png');await screenImage.decode();operations=[];tool='';cancelCrop();fitEditedImage();update();status('已裁剪，可撤销或继续编辑');}catch(error){status(error.message);}finally{busy=false;}
};
addEventListener('resize',()=>{if(imageMode&&!busy){cancelCrop();fitEditedImage();update();}});
async function showScreen(value){if(value?.editing)return editImage(value.image);displayScale=value?.scaleFactor||1;screenImage.src=value?.image||value;await screenImage.decode();displayScale=value?.scaleFactor||screenImage.naturalWidth/innerWidth;if(rect)update();$('next-display').hidden=!(value?.displays>1);status('拖动选择区域 · 双击或 Enter 完成 · Esc 取消');}
let enterLongAfterSelection=false;
window.mxchatCapture.onImage(async value=>{try{manualScroll=value?.manualScroll===true;await showScreen(value);enterLongAfterSelection=value?.long===true;if(enterLongAfterSelection)status(manualScroll?'选择长截图区域，再追加下一屏':'选择长截图区域，然后滚动原页面');window.mxchatCapture.loaded(true);}catch{window.mxchatCapture.loaded(false);}});
window.mxchatCapture.onError(message=>{busy=false;controls.setAttribute('aria-busy','false');clearInterval(sampleTimer);longPaused=true;status(message+'；可重试复制或保存图片');});
$('next-display').onclick=async()=>{if(rect||busy)return;busy=true;try{await showScreen(await window.mxchatCapture.action('switch-display'));}catch(error){status(error.message);}finally{busy=false;}};
const magnifier=$('magnifier'),lens=magnifier.querySelector('canvas'),lensContext=lens.getContext('2d',{willReadFrequently:true});
function inspectPixel(event){
  if(imageMode||longMode||busy||tool||operations.length||!screenImage.naturalWidth||event.target.closest('#controls,#next-display,#emoji-panel,dialog')||rect&&!drag){magnifier.hidden=true;return;}
  const scaleX=displayScale,scaleY=displayScale,x=Math.min(screenImage.naturalWidth-1,Math.max(0,Math.floor(event.clientX*scaleX))),y=Math.min(screenImage.naturalHeight-1,Math.max(0,Math.floor(event.clientY*scaleY)));
  lensContext.clearRect(0,0,lens.width,lens.height);lensContext.imageSmoothingEnabled=false;lensContext.drawImage(screenImage,x-7,y-5,15,11,0,0,lens.width,lens.height);
  const pixel=lensContext.getImageData(60,44,1,1).data;lensContext.strokeStyle='#ffffff';lensContext.lineWidth=1;lensContext.strokeRect(56.5,40.5,7,7);lensContext.strokeStyle='#000000';lensContext.strokeRect(55.5,39.5,9,9);
  magnifier.querySelector('span').textContent=`${x}, ${y} · RGB ${pixel[0]},${pixel[1]},${pixel[2]}`;magnifier.hidden=false;
  magnifier.style.left=clamp(event.clientX+20,0,innerWidth-magnifier.offsetWidth-8)+'px';magnifier.style.top=clamp(event.clientY+24,0,innerHeight-magnifier.offsetHeight-8)+'px';
}
addEventListener('contextmenu',event=>{event.preventDefault();if(busy||imageMode||longMode||operations.length||strips.length)return;if(rect){rect=null;drag=null;box.hidden=true;controls.hidden=true;$('shade').hidden=false;}else window.mxchatCapture.finish(null);});
addEventListener('pointerdown',event=>{
  if(event.button!==0||busy||longMode||event.target.closest('#controls,#next-display,#emoji-panel,#long-toolbar,#long-preview,#crop-selection,dialog,#text-editor'))return;
  window.captureEmoji.close();
  if(!screenImage.naturalWidth)return;
  commitText();
  const handle=event.target.dataset.handle;
  if(handle&&rect&&!imageMode&&!operations.length&&!strips.length)drag={kind:'resize',handle,origin:{...rect}};
  else if(rect&&event.target.closest('#selection')) {
    if(tool==='crop'&&imageMode){cancelCrop();drag={kind:'image-crop',a:point(event)};}
    else if(tool) {
      const s=scale();const o={tool,a:point(event),color,width:width*s.x,fontSize:fontSize*s.x,fill:$('fill').checked};
      if(tool==='text') {event.preventDefault();textPoint=o;const input=$('text-editor');input.value='';input.hidden=false;input.style.left=clamp(event.clientX,0,innerWidth-180)+'px';input.style.top=clamp(event.clientY,0,innerHeight-90)+'px';input.focus();return;}
      if(tool==='emoji'){const text=window.captureEmoji.value;if(text.startsWith('data:')){const image=new Image();image.onload=()=>commit({...o,image});image.src=text;}else commit({...o,text});return;}
      pending={...o,b:o.a,points:[o.a]};drag={kind:'draw'};
    } else if(operations.length){
      selectedAnnotation=hitAnnotation(point(event));render();
      if(selectedAnnotation<0)return;
      drag={kind:'annotation-move',index:selectedAnnotation,a:point(event),origin:operations[selectedAnnotation]};
    } else if(!imageMode&&!operations.length&&!strips.length)drag={kind:'move',origin:{...rect}};
    else return status('已有标注或拼接屏幕；请先撤销标注，再调整选区');
  } else {
    if(imageMode)return;
    if(operations.length||strips.length)return status('请先撤销标注、移除拼接屏幕，再重新选区');
    rect={x:event.clientX,y:event.clientY,width:1,height:1};drag={kind:'select'}; controls.hidden=true;
  }
  drag.x=event.clientX;drag.y=event.clientY; document.body.setPointerCapture(event.pointerId);event.preventDefault();
});
addEventListener('pointermove',event=>{
  inspectPixel(event);if(!drag)return;
  const x=clamp(event.clientX,0,innerWidth),y=clamp(event.clientY,0,innerHeight);
  if(drag.kind==='select')rect=normalize({x:drag.x,y:drag.y},{x,y});
  if(drag.kind==='move')rect={...drag.origin,x:clamp(drag.origin.x+x-drag.x,0,innerWidth-drag.origin.width),y:clamp(drag.origin.y+y-drag.y,0,innerHeight-drag.origin.height)};
  if(drag.kind==='resize') {
    const r=drag.origin,h=drag.handle;let left=r.x,top=r.y,right=r.x+r.width,bottom=r.y+r.height;
    if(h.includes('w'))left=clamp(x,0,right-2);if(h.includes('e'))right=clamp(x,left+2,innerWidth);
    if(h.includes('n'))top=clamp(y,0,bottom-2);if(h.includes('s'))bottom=clamp(y,top+2,innerHeight);
    rect={x:left,y:top,width:right-left,height:bottom-top};
  }
  if(drag.kind==='crop-move'||drag.kind==='crop-resize'){
    const p=point(event),r=drag.origin,W=screenImage.naturalWidth,H=screenImage.naturalHeight;
    if(drag.kind==='crop-move')cropRect={...r,x:clamp(r.x+p.x-drag.a.x,0,W-r.width),y:clamp(r.y+p.y-drag.a.y,0,H-r.height)};
    else{let left=r.x,top=r.y,right=r.x+r.width,bottom=r.y+r.height;const h=drag.handle;
      if(h.includes('w'))left=clamp(p.x,0,right-2);if(h.includes('e'))right=clamp(p.x,left+2,W);if(h.includes('n'))top=clamp(p.y,0,bottom-2);if(h.includes('s'))bottom=clamp(p.y,top+2,H);cropRect={x:left,y:top,width:right-left,height:bottom-top};}
    drawCrop();return;
  }
  if(drag.kind==='annotation-move'){
    const p=point(event),dx=p.x-drag.a.x,dy=p.y-drag.a.y;
    if((dx||dy)&&!drag.saved){rememberAnnotation();drag.saved=true;}
    operations[drag.index]=translatedOperation(drag.origin,dx,dy);render();return;
  }
  if(drag.kind==='image-crop'){cropRect=normalize(drag.a,point(event));drawCrop();return;}
  if(drag.kind==='draw'){pending.b=point(event);if(pending.points.length<10000)pending.points.push(pending.b);render();}
  else update();
});
addEventListener('pointerup',event=>{
  if(!drag)return;
  if(['image-crop','crop-move','crop-resize'].includes(drag.kind)){drag=null;if(document.body.hasPointerCapture(event.pointerId))document.body.releasePointerCapture(event.pointerId);return;}
  if(pending){const o=pending;pending=null;commit(o);}
  drag=null;magnifier.hidden=true;if(document.body.hasPointerCapture(event.pointerId))document.body.releasePointerCapture(event.pointerId);
  if(rect?.width>=2&&rect?.height>=2){controls.hidden=false;update();box.focus({preventScroll:true});if(enterLongAfterSelection){enterLongAfterSelection=false;void choose('long');}}
  else {rect=null;box.hidden=true;$('shade').hidden=false;}
});
addEventListener('pointercancel',()=>{drag=null;pending=null;render();});
box.addEventListener('dblclick',event=>{
  if(tool||event.target.dataset.handle||busy)return;
  const index=hitAnnotation(point(event)),o=operations[index];
  if(o?.tool==='text'){selectedAnnotation=-1;textPoint={...o,editIndex:index};const input=$('text-editor');input.value=o.text;input.hidden=false;input.style.left=clamp(event.clientX,0,innerWidth-180)+'px';input.style.top=clamp(event.clientY,0,innerHeight-90)+'px';input.focus();input.select();showAnnotationSelection();return;}
  if(index<0)choose('complete');
});
addEventListener('keydown',event=>{
  if(event.target.closest('dialog'))return;
  if(event.target===$('text-editor')) {if(event.key==='Escape'){textPoint=null;$('text-editor').hidden=true;box.focus();}if(event.key==='Enter'&&event.ctrlKey){event.preventDefault();commitText();box.focus();}return;}
  if(event.target.closest('input,select,textarea')){
    if(longMode&&event.key==='Escape'&&event.target.closest('#long-manual-settings')){event.preventDefault();$('long-manual-settings').hidden=true;$('finish-long').focus();}
    return;
  }
  if(event.key==='Tab'&&!rect&&!$('next-display').hidden){event.preventDefault();$('next-display').click();return;}
  if(cropRect&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();const dx=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0,dy=event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0;if(event.shiftKey){cropRect.width=clamp(cropRect.width+dx,2,screenImage.naturalWidth-cropRect.x);cropRect.height=clamp(cropRect.height+dy,2,screenImage.naturalHeight-cropRect.y);}else{cropRect.x=clamp(cropRect.x+dx,0,screenImage.naturalWidth-cropRect.width);cropRect.y=clamp(cropRect.y+dy,0,screenImage.naturalHeight-cropRect.height);}drawCrop();return;}
  if(!busy&&!tool&&selectedAnnotation>=0&&(event.key==='Delete'||event.key==='Backspace'||['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))){
    event.preventDefault();rememberAnnotation();
    if(event.key==='Delete'||event.key==='Backspace'){operations.splice(selectedAnnotation,1);selectedAnnotation=-1;}
    else{const step=event.shiftKey?10:1;operations[selectedAnnotation]=translatedOperation(operations[selectedAnnotation],event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0,event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0);}
    render();return;
  }
  if(event.key==='Escape'){event.preventDefault();if(cropRect){cancelCrop();return;}choose('cancel');return;}
  if(event.key==='Enter'){event.preventDefault();if(cropRect){$('apply-crop').click();return;}choose('complete');return;}
  if(longMode&&event.ctrlKey&&event.key.toLowerCase()==='m'){event.preventDefault();$('manual-long').click();return;}
  if(event.ctrlKey||event.metaKey){const action=({z:event.shiftKey?'redo':'undo',y:'redo',s:'save',c:'copy'})[event.key.toLowerCase()];if(action){event.preventDefault();choose(action);return;}}
  if(rect&&!tool&&!imageMode&&!longMode&&!operations.length&&!strips.length&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) {
    event.preventDefault(); const dx=event.key==='ArrowRight'?1:event.key==='ArrowLeft'?-1:0,dy=event.key==='ArrowDown'?1:event.key==='ArrowUp'?-1:0;
    if(event.shiftKey){rect.width=clamp(rect.width+dx,2,innerWidth-rect.x);rect.height=clamp(rect.height+dy,2,innerHeight-rect.y);}else{rect.x=clamp(rect.x+dx,0,innerWidth-rect.width);rect.y=clamp(rect.y+dy,0,innerHeight-rect.height);} update();
  }
});

addEventListener('pagehide',disposeLong);
