/* System emoji and user-imported stamps; no bundled proprietary artwork. */
(() => {
  const groups=[['笑脸','☺','🙂 🥺 😍 😳 😎 😭 😊 🤐 😴 😣 😡 😠 😉 😁 🤔 🙁 😟 😫 😰 🤭 😊 😮 🤔 😒 😤 😄 🤢 🤣 😱 🤫 😵 💀 👽 😖 🤗 😏 😌 🫣 🤩 😚 🤓 🥲 🥺 😆 😗 🥹 😀 😷 😳 😂 😱 😔 😞 🫠 🤦 😅 🙄 😌 🤪 😬 😇 🤤 😈 👻 🤖 💩 🤡 🥳 😘 🥰 🫡 🫢 🫨 😵‍💫 🥱 😋 😛 😜 😝'],['手势','☞','👍 👎 👏 🙌 🤝 🙏 💪 👋 ✌️ 👌 🫶 🤞 🤟 👀 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💕 💯 💢 💤 ✨ 🔥 🎉'],['生活','☕','☕ 🍵 🧋 🍺 🍷 🥂 🍎 🍊 🍉 🍓 🍒 🍰 🎂 🍦 🍚 🍜 🥟 🍕 🍔 🌹 🌸 🌻 🌈 ☀️ 🌙 ⭐ 🐱 🐶 🐼 🐰 🐻 🦊 🎁 🎈 🎵 ⚽ 🏀 🚗 ✈️ 🏠 💻 📱 💡 📷 📌 ✅ ❌ ❓ ⚠️ ⏰']];
  let chosen='🙂',category='笑脸',recent=[],favorites=[],stamps=[];
  const $=id=>document.getElementById(id), panel=$('emoji-panel');
  function read(key){try{return JSON.parse(localStorage.getItem(key)||'[]');}catch{return [];}}
  recent=read('capture.recent').slice(0,10);favorites=read('capture.favorites').slice(0,100);stamps=read('capture.stamps').slice(0,20);
  function save(key,value){try{localStorage.setItem(key,JSON.stringify(value));}catch{}}
  function pick(value){chosen=value;recent=[value,...recent.filter(v=>v!==value)].slice(0,10);save('capture.recent',recent);panel.hidden=true;document.querySelector('#selection').focus({preventScroll:true});}
  function button(value){const b=document.createElement('button');b.type='button';b.setAttribute('aria-label',value.startsWith('data:')?'选择自定义表情':`选择表情 ${value}`);b.title='点击选择，右键收藏或取消收藏';if(value.startsWith('data:')){const img=new Image();img.src=value;img.alt='自定义表情';b.append(img);}else b.textContent=value;b.onclick=()=>pick(value);b.oncontextmenu=e=>{e.preventDefault();favorites=favorites.includes(value)?favorites.filter(v=>v!==value):[value,...favorites].slice(0,100);save('capture.favorites',favorites);render();};return b;}
  function render(){
    $('recent-emojis').replaceChildren(...recent.map(button));$('emoji-recent').hidden=!recent.length;
    $('emoji-heading').textContent=category==='收藏'?'收藏表情':category==='自定义'?'自定义表情':'所有表情';
    const values=category==='收藏'?favorites:category==='自定义'?stamps:(groups.find(g=>g[0]===category)?.[2]||'').split(' ');
    $('all-emojis').replaceChildren(...values.filter(Boolean).map(button));
    if(!values.length){const hint=document.createElement('p');hint.textContent=category==='收藏'?'右键表情可收藏':'添加本机图片作为截图表情';hint.className='emoji-empty';$('all-emojis').append(hint);}
    if(category==='自定义'){const add=document.createElement('button');add.textContent='＋';add.setAttribute('aria-label','导入截图表情');add.onclick=()=>$('stamp-import').click();$('all-emojis').append(add);}
    for(const b of $('emoji-categories').children)b.setAttribute('aria-selected',String(b.dataset.category===category));
  }
  for(const [name,label] of [['笑脸','☺'],['收藏','♡'],['手势','☞'],['生活','☕'],['自定义','＋']]){const b=document.createElement('button');b.type='button';b.textContent=label;b.dataset.category=name;b.title=name;b.setAttribute('role','tab');b.setAttribute('aria-label',name);b.onclick=()=>{category=name;render();};$('emoji-categories').append(b);}
  $('stamp-import').onchange=async e=>{const file=e.target.files[0];e.target.value='';if(!file)return;if(!/^image\/(png|jpeg|webp|gif)$/.test(file.type)||file.size>512*1024||stamps.length>=20){alert('支持 PNG/JPEG/WebP/GIF，每张不超过 512 KiB，最多 20 张');return;}const reader=new FileReader();reader.onload=()=>{stamps=[...stamps,reader.result];save('capture.stamps',stamps);render();};reader.readAsDataURL(file);};
  window.captureEmoji={get value(){return chosen;},open(){render();panel.hidden=false;},close(){panel.hidden=true;}};
  panel.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();panel.hidden=true;$('selection').focus();}};
})();
