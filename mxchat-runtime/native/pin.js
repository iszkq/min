window.mxchatPin.onImage(image=>{document.getElementById('image').src=image;});
document.getElementById('close').onclick=()=>window.close();
addEventListener('keydown',event=>{if(event.key==='Escape')window.close();});
