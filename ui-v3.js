import {imageThumbnail,videoThumbnail} from './thumbnails.js';
import {runImportBatch} from './import-batch.js?v=3.6.0';
import {enableLibraryDrag,validateDrop} from './library-drag.js?v=3.6.0';
import {formatImportError,importProgress} from './import-status.js?v=3.6.0';
import {parseSubtitles} from './subtitles.js';
import * as db from './db.js?v=3.6.0';
import {ROOTS,ancestors,descendants,canMove,validName,planMoves} from './model.js?v=3.6.0';
const $=id=>document.getElementById(id),audio=$('audio'),video=$('video'),ctx=$('canvas').getContext('2d');
const icons={volume:'<path d="M11 5 6 9H3v6h3l5 4Z M15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14"/>',mark:'<path d="M6 21V4m0 0c4-3 8 3 13 0v10c-5 3-9-3-13 0"/>',cc:'<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M10 10a3 3 0 1 0 0 4M18 10a3 3 0 1 0 0 4"/>',play:'<path d="m8 5 11 7-11 7Z" fill="currentColor" stroke="none"/>',pause:'<path d="M8 5v14M16 5v14" stroke-width="4"/>',full:'<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>',exit:'<path d="M3 8h5V3m8 0v5h5M8 21v-5H3m13 5v-5h5"/>'};
const icon=(id,n)=>$(id).innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+icons[n]+'</svg>';
icon('volbtn','volume');icon('mark','mark');icon('cc','cc');icon('play','play');icon('full','full');$('cc').classList.add('on');
let page='home',stack=[],item=null,media=audio,ac,analyser,gain,data,bins,raf=0,cc=true,dragging=false,gesture=null,lastTap=null,feedbackTimer;
let selecting=false;const selectedIds=new Set();
let items=[],busy=false,offlineReady=false,libraryDrag=null,importController=null;
const heights=new Float32Array(9);
const fmt=t=>{t=Math.max(0,Math.floor(t||0));return(t>=3600?Math.floor(t/3600)+':':'')+String(Math.floor(t/60)%60).padStart(t>=3600?2:1,'0')+':'+String(t%60).padStart(2,'0');};
const notice=s=>$('notice').textContent=s;
let navigating=false,suppressClickUntil=0;
const reducedMotion=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
async function animatePage(direction,change){
 if(navigating)return;navigating=true;
 const main=$('main'),width=main.getBoundingClientRect().width;
 const start=main.style.transform||'translateX(0px)';
 try{
  if(!reducedMotion()&&main.animate){
   const out=main.animate([{transform:start,opacity:1},{transform:`translateX(${direction==='back'?width:-45}px)`,opacity:direction==='back'?1:0}],{duration:direction==='back'?210:120,easing:'cubic-bezier(.2,.7,.25,1)',fill:'forwards'});
   await out.finished.catch(()=>{});change();main.style.transform='';out.cancel();
   const incoming=main.animate([{transform:`translateX(${direction==='back'?-35:55}px)`,opacity:.35},{transform:'translateX(0px)',opacity:1}],{duration:210,easing:'cubic-bezier(.2,.7,.25,1)'});
   await incoming.finished.catch(()=>{});
  }else{main.style.transform='';change();}
 }finally{main.style.transform='';navigating=false;}
}
function go(p){if(busy||libraryDrag?.active())return;return animatePage('forward',()=>{selecting=false;selectedIds.clear();stack.push(page);page=p;render();});}
async function back(){if(!stack.length||navigating||busy)return;if(document.fullscreenElement)try{await document.exitFullscreen();}catch{}$('screen').classList.remove('expanded');document.body.style.overflow='';return animatePage('back',()=>{selecting=false;selectedIds.clear();page=stack.pop();render();});}
function render(){
 clearTimeout(tapTimer);
 if(gesture){clearTimeout(gesture.timer);gesture=null;}media.pause();cancelAnimationFrame(raf);lastTap=null;$('feedback').hidden=true;
 const playing=typeof page==='object';$('player').hidden=!playing;$('library').hidden=playing;
 const folder=items.find(x=>x.id===page);if(!playing&&page!=='home'&&!folder)page='home';
 $('back').hidden=page==='home';const previous=stack.at(-1);$('back').textContent='‹ '+(items.find(x=>x.id===previous)?.name||'ブラウズ');
 $('select-mode').hidden=playing||page==='home';$('select-mode').disabled=busy;$('select-mode').textContent=selecting?'完了':'選択';$('selection-tools').hidden=playing||!selecting;
 $('import-retry').hidden=playing||busy||!retryFiles.length;$('add').hidden=playing||selecting;$('add').disabled=busy;$('new-folder').hidden=playing||selecting||page==='home';$('new-folder').disabled=busy;
 $('crumbs').replaceChildren();const chain=ancestors(items,playing?page.parent:page==='home'?null:page);
 for(const node of [{id:'home',name:'ブラウズ'},...chain]){const b=document.createElement('button');b.textContent=node.name;b.dataset.folderId=node.id;b.disabled=busy;b.onclick=()=>go(node.id);$('crumbs').append(b);}
 if(playing){openPlayer(page);return;}item=null;for(const m of [audio,video]){if(m.getAttribute('src')){m.removeAttribute('src');m.load();}}$('library').replaceChildren();$('title').textContent=folder?.name||'ブラウズ';
 const grid=document.createElement('div');grid.className='grid';
 const list=items.filter(x=>x.parent===(page==='home'?null:page)).sort((a,b)=>(a.type==='folder'?0:1)-(b.type==='folder'?0:1)||a.name.localeCompare(b.name,'ja'));
 for(const x of list){
  const card=document.createElement('div');card.className='file-card';card.dataset.itemId=x.id;card.classList.toggle('selected',selectedIds.has(x.id));if(selecting){const check=document.createElement('span');check.className='selection-check';check.textContent=selectedIds.has(x.id)?'✓':'';check.setAttribute('aria-hidden','true');card.append(check);}
  const b=document.createElement('button');b.className='tile';b.disabled=busy;b.setAttribute('aria-label',x.name+'を開く');
  const a=document.createElement('span');a.className=x.type==='folder'?'folder':'thumb '+(x.type==='audio'?'music':'');
  if(x.type!=='folder'){if(x.thumb){const img=document.createElement('img');img.src=x.thumb;img.alt='';a.append(img);}else a.textContent=x.type==='audio'?'♫':'▶';}
  if(selecting){b.setAttribute('aria-pressed',String(selectedIds.has(x.id)));b.setAttribute('aria-label',x.name+'を選択');}
  b.append(a);b.onclick=()=>{if(selecting){toggleSelection(x.id);return;}if(x.pending){menu(x);return;}go(x.type==='folder'?x.id:x);};
  const n=document.createElement('button');n.className='name';n.textContent=x.name;n.disabled=busy;n.setAttribute('aria-label',ROOTS.includes(x.id)?x.name+'を開く':x.name+'の名前を変更');
  if(selecting)n.setAttribute('aria-label',x.name+'を選択');
  n.onclick=e=>{e.stopPropagation();if(selecting){toggleSelection(x.id);return;}if(ROOTS.includes(x.id))go(x.id);else rename(x);};
  const small=document.createElement('span');small.className='muted';small.textContent=x.type==='folder'?items.filter(y=>y.parent===x.id).length+'項目':x.pending?'取り込み中断':x.duration?fmt(x.duration):size(x.size);
  card.append(b,n,small);
  if(!selecting&&!ROOTS.includes(x.id)){const more=document.createElement('button');more.className='item-menu';more.textContent='⋯';more.setAttribute('aria-label',x.name+'の操作');more.onclick=e=>{e.stopPropagation();menu(x);};card.append(more);}
  grid.append(card);
 }
 $('library').append(grid);updateSelection();$('count').textContent=list.length+'項目';setTimeout(scheduleThumbs,0);
}
function updateSelection(){
 for(const id of selectedIds)if(!items.some(x=>x.id===id&&x.parent===page))selectedIds.delete(id);
 $('selection-count').textContent=selectedIds.size+'件選択';
 $('selection-move').disabled=busy||!selectedIds.size;$('selection-delete').disabled=busy||!selectedIds.size;
 $('select-none').disabled=busy||!selectedIds.size;$('select-all').disabled=busy;
 for(const card of document.querySelectorAll('[data-item-id]')){const on=selectedIds.has(card.dataset.itemId);card.classList.toggle('selected',on);const check=card.querySelector('.selection-check');if(check)check.textContent=on?'✓':'';if(selecting)card.querySelector('.tile')?.setAttribute('aria-pressed',String(on));}
}
function toggleSelection(id){if(busy||ROOTS.includes(id))return;selectedIds.has(id)?selectedIds.delete(id):selectedIds.add(id);updateSelection();}
$('select-mode').onclick=()=>{selecting=!selecting;selectedIds.clear();render();};
$('select-all').onclick=()=>{for(const x of items)if(x.parent===page&&!ROOTS.includes(x.id))selectedIds.add(x.id);updateSelection();};
$('select-none').onclick=()=>{selectedIds.clear();updateSelection();};
$('selection-delete').onclick=()=>confirmDeletion([...selectedIds],selectedIds.size+'件の選択項目');
$('selection-move').onclick=()=>moveSelected([...selectedIds]);
function moveSelected(ids){
 const selection=items.filter(x=>ids.includes(x.id));if(!selection.length)return;
 let target=selection[0].root;const excluded=new Set();for(const x of selection)for(const id of descendants(items,x.id))excluded.add(id);
 function show(){
  const body=actions(ids.length+'件の移動先'),path=document.createElement('p');path.textContent=ancestors(items,target).map(x=>x.name).join(' / ');body.append(path);
  const parent=items.find(x=>x.id===target)?.parent;if(parent)body.append(button('‹ 上のフォルダ',()=>{target=parent;show();}));
  for(const x of items.filter(x=>x.type==='folder'&&x.parent===target&&!excluded.has(x.id)))body.append(button('📁 '+x.name,()=>{target=x.id;show();}));
  const message=document.createElement('p');body.append(message);
  const commit=button('このフォルダへ移動',async()=>{for(const b of body.querySelectorAll('button'))b.disabled=true;busy=true;$('action-close').disabled=true;try{await markQueue;const count=await db.moveMany(ids,target);items=await db.all();selecting=false;selectedIds.clear();busy=false;render();$('actions').close();$('import-status').hidden=false;$('import-status').textContent=count+'件を移動しました。';}catch(e){message.textContent=formatImportError(e);for(const b of body.querySelectorAll('button'))b.disabled=false;}finally{busy=false;$('action-close').disabled=false;}});
  try{commit.disabled=!planMoves(items,ids,target).length;if(commit.disabled)message.textContent='現在の保存場所です。別のフォルダを選んでください。';}catch(e){commit.disabled=true;message.textContent=e.message;}
  body.append(commit);
 }show();
}
function graph(){if(ac)return;const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;ac=new AC();analyser=ac.createAnalyser();analyser.fftSize=2048;analyser.smoothingTimeConstant=.55;gain=ac.createGain();ac.createMediaElementSource(audio).connect(analyser);analyser.connect(gain);gain.connect(ac.destination);data=new Float32Array(analyser.fftSize);bins=new Uint8Array(analyser.frequencyBinCount);applyVolume();}
// iOS ignores HTMLMediaElement.volume, so audio volume goes through a GainNode once Web Audio is active.
function applyVolume(){const v=Number($('volume').value);if(media===audio&&gain){audio.volume=1;gain.gain.value=v;}else media.volume=v;}
function getMarks(){return item?.marks||[];}
let markQueue=Promise.resolve();
function save(list){
 if(!item)return;const target=item;target.marks=list;drawMarks();
 markQueue=markQueue.then(async()=>{const latest=(await db.all()).find(x=>x.id===target.id);if(!latest)return;await db.put({...latest,marks:list});items=await db.all();}).catch(()=>notice('マークを保存できませんでした。空き容量を確認してください。'));
}
function seek(t){if(Number.isFinite(media.duration)){media.currentTime=Math.max(0,Math.min(media.duration,t));sync();}}
function drawMarks(){$('marks').replaceChildren();$('ticks').replaceChildren();for(const m of [...getMarks()].sort((a,b)=>a.t-b.t)){const b=document.createElement('button');b.textContent=fmt(m.t);b.setAttribute('aria-label',fmt(m.t)+'へ移動');b.title='タップで移動・長押しで削除';let hold,held=false;const remove=()=>{held=true;if(confirm(fmt(m.t)+'のマークを削除しますか？'))save(getMarks().filter(x=>x.id!==m.id));};b.onclick=()=>{if(!held)seek(m.t);held=false;};b.onpointerdown=()=>{held=false;hold=setTimeout(remove,650);};for(const e of ['pointerup','pointerleave','pointercancel'])b.addEventListener(e,()=>clearTimeout(hold));b.oncontextmenu=e=>{e.preventDefault();clearTimeout(hold);if(!held)remove();};$('marks').append(b);if(Number.isFinite(media.duration)&&media.duration>0){const tick=document.createElement('span');tick.className='tick';tick.style.left=Math.min(100,m.t/media.duration*100)+'%';$('ticks').append(tick);}}}
function playState(){icon('play',media.paused?'play':'pause');$('play').setAttribute('aria-label',media.paused?'再生':'一時停止');}
function sync(){const t=media.currentTime||0,d=media.duration;if(!dragging)$('seek').value=t;$('seek').max=Number.isFinite(d)?d:60;$('elapsed').textContent=fmt(t);$('duration').textContent=Number.isFinite(d)?fmt(d):'--:--';let caption='';caption=(item?.subtitles||[]).filter(c=>t>=c.start&&t<c.end).map(c=>c.text).join('\n');$('caption').hidden=!cc||!caption||!!gesture?.active;$('caption').firstElementChild.textContent=caption;}
function syncAudioArtwork(){
 const art=$('audio-artwork'),src=item?.type==='audio'?item.thumb:null;
 $('artbtn').hidden=item?.type!=='audio';
 art.hidden=!src;
 if(src){if(art.getAttribute('src')!==src)art.src=src;}else art.removeAttribute('src');
}
function openPlayer(x){item=x;notice('');$('title').textContent=x.name;$('count').textContent=x.type==='audio'?'音声':'ビデオ';media=x.type==='video'?video:audio;video.hidden=media!==video;$('visual').hidden=media===video;syncAudioArtwork();$('volbox').hidden=true;$('volbtn').setAttribute('aria-expanded','false');media.src=localMediaURL(x);applyVolume();media.load();heights.fill(0);dragging=false;$('seek').value=0;drawMarks();playState();fullState();draw();}
function draw(){if(!item)return;if(media===audio){ctx.clearRect(0,0,450,192);let rms=0;const bands=new Float32Array(9);if(analyser&&!media.paused){analyser.getFloatTimeDomainData(data);analyser.getByteFrequencyData(bins);for(const v of data)rms+=v*v;rms=Math.min(1,Math.sqrt(rms/data.length)*12);const step=ac.sampleRate/analyser.fftSize;for(let i=0;i<9;i++){const low=Math.max(1,Math.floor(100*Math.pow(1.55,i)/step)),high=Math.min(bins.length-1,Math.ceil(100*Math.pow(1.55,i+1)/step));for(let j=low;j<=high;j++)bands[i]=Math.max(bands[i],bins[j]/255);}}ctx.fillStyle='#fff';for(let i=0;i<9;i++){const target=rms*(.2+.8*bands[i]);heights[i]+=(target-heights[i])*.3;const h=24+heights[i]*145;ctx.beginPath();ctx.roundRect(22+i*47,(192-h)/2,30,h,15);ctx.fill();}}sync();raf=requestAnimationFrame(draw);}
for(const m of [audio,video]){m.addEventListener('loadedmetadata',()=>{if(m===media){drawMarks();sync();}});for(const e of ['play','pause','ended'])m.addEventListener(e,()=>{if(m===media)playState();});m.addEventListener('error',()=>{if(m===media)notice(navigator.serviceWorker?.controller?'保存データを再生できませんでした。対応形式・保存内容を確認してください。元ファイルは削除しないでください。':'再生の準備中です。オンラインで一度再読み込みしてください。');});}
async function togglePlayback(){if(!media.paused){media.pause();return;}try{if(media===audio){graph();if(ac)await ac.resume();}await media.play();}catch{notice('再生を開始できませんでした。もう一度押してください。');}}
$('play').onclick=()=>{clearTimeout(tapTimer);lastTap=null;togglePlayback();};
$('seek').oninput=()=>{dragging=true;seek(Number($('seek').value));};$('seek').onchange=()=>dragging=false;$('seek').onpointercancel=()=>dragging=false;
$('volbtn').onclick=()=>{$('volbox').hidden=!$('volbox').hidden;$('volbtn').setAttribute('aria-expanded',String(!$('volbox').hidden));};$('volume').oninput=applyVolume;
$('cc').onclick=()=>{if(!item?.subtitles?.length){subtitleMenu(item);return;}cc=!cc;$('cc').classList.toggle('on',cc);$('cc').setAttribute('aria-pressed',String(cc));$('cc').setAttribute('aria-label',cc?'字幕を非表示':'字幕を表示');if(cc&&!item?.subtitles?.length)notice('このファイルには字幕データがありません。自動文字起こしは未対応です。');};
$('mark').onclick=()=>{if(!Number.isFinite(media.duration)||getMarks().some(m=>Math.abs(m.t-media.currentTime)<.25))return;save([...getMarks(),{id:Date.now()+'-'+Math.random().toString(36).slice(2),t:media.currentTime}]);};
function fullState(){const on=!!document.fullscreenElement||$('screen').classList.contains('expanded');icon('full',on?'exit':'full');$('full').setAttribute('aria-label',on?'全画面を終了':'全画面表示');}
$('full').onclick=async()=>{const s=$('screen');try{if(document.fullscreenElement)await document.exitFullscreen();else if(s.classList.contains('expanded')){s.classList.remove('expanded');document.body.style.overflow='';}else{try{if(!s.requestFullscreen)throw Error();await s.requestFullscreen();}catch{s.classList.add('expanded');document.body.style.overflow='hidden';}}}catch{notice('全画面を切り替えられませんでした。');}fullState();};
document.addEventListener('fullscreenchange',fullState);document.addEventListener('keydown',e=>{if(e.key==='Escape'){$('screen').classList.remove('expanded');document.body.style.overflow='';fullState();}});
function feedback(text,detail){clearTimeout(feedbackTimer);$('feedback').replaceChildren(document.createTextNode(text));if(detail){const small=document.createElement('small');small.textContent=detail;$('feedback').append(small);}$('feedback').hidden=false;}
function hideSoon(){clearTimeout(feedbackTimer);feedbackTimer=setTimeout(()=>$('feedback').hidden=true,700);}
let tapTimer;
function queuePlayerTap(e){
 const rect=screen.getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width,side=x<.3?'left':x>.7?'right':null,now=performance.now();
 clearTimeout(tapTimer);
 if(side&&lastTap&&lastTap.side===side&&now-lastTap.t<340){seek(media.currentTime+(side==='left'?-10:10));feedback(side==='left'?'−10秒':'＋10秒');hideSoon();lastTap=null;return;}
 lastTap={side,t:now};const target=media,selected=item;
 tapTimer=setTimeout(()=>{lastTap=null;if(media===target&&item===selected)togglePlayback();},350);
}
const screen=$('screen');screen.addEventListener('contextmenu',e=>{if(!e.target.closest('.controls'))e.preventDefault();});
screen.addEventListener('pointerdown',e=>{
 if(e.target.closest('.controls')||!e.isPrimary||e.button!==0||gesture||navigating)return;
 gesture={id:e.pointerId,x:e.clientX,y:e.clientY,t:performance.now(),active:false,valid:true,media,origin:media.currentTime};
 screen.setPointerCapture(e.pointerId);
});
function updateSeekGesture(e){
 const g=gesture;if(!g||g.id!==e.pointerId||!g.valid)return;
 const dx=e.clientX-g.x,dy=e.clientY-g.y;
 if(!g.active){
  if(Math.abs(dy)>12&&Math.abs(dy)>Math.abs(dx)*1.4){g.valid=false;return;}
  if(Math.abs(dx)<6||Math.abs(dx)<Math.abs(dy)*1.2||!Number.isFinite(media.duration))return;
  g.active=true;g.resume=!media.paused;media.pause();clearTimeout(tapTimer);lastTap=null;
 }
 if(e.cancelable)e.preventDefault();
 const destination=Math.max(0,Math.min(media.duration,g.origin+dx*.2));seek(destination);
 const delta=destination-g.origin;feedback(fmt(destination),(delta>=0?'＋':'−')+Math.abs(delta).toFixed(1)+'秒');
}
screen.addEventListener('pointermove',updateSeekGesture);
function finish(e,cancel=false){
 const g=gesture;if(!g||g.id!==e.pointerId)return;
 if(!cancel)updateSeekGesture(e);
 gesture=null;if(screen.hasPointerCapture(e.pointerId))screen.releasePointerCapture(e.pointerId);
 if(g.active){if(cancel)seek(g.origin);if(g.resume&&media===g.media)media.play().catch(()=>notice('再生ボタンを押して再開してください。'));hideSoon();return;}
 if(cancel||!g.valid||performance.now()-g.t>400){lastTap=null;return;}
 queuePlayerTap(e);
}
screen.addEventListener('pointerup',e=>finish(e));screen.addEventListener('pointercancel',e=>finish(e,true));screen.addEventListener('lostpointercapture',e=>{if(gesture?.id===e.pointerId)finish(e,true);});
let swipe=null;
const main=$('main');
function resetSwipe(){
 const start=main.style.transform;main.style.transform='';
 if(start&&!reducedMotion()&&main.animate)main.animate([{transform:start},{transform:'translateX(0px)'}],{duration:160,easing:'ease-out'});
 swipe=null;
}
function beginBackSwipe(e){
 if(libraryDrag?.active()||busy||navigating||!stack.length||!e.isPrimary||e.button!==0||$('about').open||$('actions').open)return;
 if(e.target.closest('input,.controls,#marks,button:not(.tile)'))return;
 const inPlayer=!!e.target.closest('#screen');
 const edge=inPlayer&&e.clientX-screen.getBoundingClientRect().left<=48;
 if(inPlayer&&!edge)return;
 swipe={x:e.clientX,y:e.clientY,id:e.pointerId,active:false,t:performance.now(),edge};
 if(edge)e.stopPropagation();
}
function moveBackSwipe(e){
 if(libraryDrag?.active()||!swipe||swipe.id!==e.pointerId)return;
 const dx=e.clientX-swipe.x,dy=Math.abs(e.clientY-swipe.y);
 if(!swipe.active){
  if(dy>16&&dy>Math.abs(dx)*1.4){resetSwipe();return;}
  if(dx<8||dx<dy*1.1)return;
  swipe.active=true;main.setPointerCapture(e.pointerId);
 }
 if(e.cancelable)e.preventDefault();
 if(!reducedMotion())main.style.transform=`translateX(${Math.max(0,dx)}px)`;
}
function endBackSwipe(e,cancel=false){
 if(libraryDrag?.active()||!swipe||swipe.id!==e.pointerId)return;
 const g=swipe,dx=e.clientX-g.x,dy=Math.abs(e.clientY-g.y),elapsed=Math.max(1,performance.now()-g.t);
 swipe=null;
 if(main.hasPointerCapture(e.pointerId))main.releasePointerCapture(e.pointerId);
 if(g.active)suppressClickUntil=Date.now()+450;
 if(!cancel&&g.edge&&!g.active&&Math.abs(dx)<8&&dy<8&&elapsed<400){queuePlayerTap(e);resetSwipe();return;}
 if(!cancel&&dx>dy*1.15&&(dx>=50||(dx>=25&&dx/elapsed>.35))){suppressClickUntil=Date.now()+450;back();}else resetSwipe();
}
document.addEventListener('pointerdown',beginBackSwipe,true);
window.addEventListener('pointermove',moveBackSwipe,{passive:false});
window.addEventListener('pointerup',e=>endBackSwipe(e));
window.addEventListener('pointercancel',e=>endBackSwipe(e,true));
main.addEventListener('lostpointercapture',e=>{
 // Capture moving from a touched tile to main emits a bubbling loss on the tile.
 // Only a loss belonging to main itself can cancel the page gesture.
 if(e.target===main&&swipe?.id===e.pointerId)resetSwipe();
});
document.addEventListener('click',e=>{if(e.target.closest('dialog'))return;if(navigating||Date.now()<suppressClickUntil){e.preventDefault();e.stopImmediatePropagation();}},true);

function metadata(file,type){return new Promise(resolve=>{const media=document.createElement(type==='video'?'video':'audio'),url=URL.createObjectURL(file);let finished=false,seconds;media.preload='metadata';media.muted=true;media.playsInline=true;
 const finish=(thumb)=>{if(finished)return;finished=true;clearTimeout(timeout);media.removeAttribute('src');media.load();URL.revokeObjectURL(url);resolve({duration:seconds,thumb});};
 const timeout=setTimeout(()=>finish(),5000);media.onerror=()=>finish();media.onloadedmetadata=()=>{seconds=Number.isFinite(media.duration)?media.duration:undefined;if(type==='audio')finish();else {media.currentTime=Math.min(1,(seconds||1)/2);}};
 media.onseeked=()=>{try{const c=document.createElement('canvas');c.width=480;c.height=Math.max(1,Math.round(480*media.videoHeight/media.videoWidth));c.getContext('2d').drawImage(media,0,0,c.width,c.height);finish(c.toDataURL('image/jpeg',.65));}catch{finish();}};media.src=url;});}

function size(n){return n>=1073741824?(n/1073741824).toFixed(1)+' GB':n>=1048576?(n/1048576).toFixed(1)+' MB':Math.ceil((n||0)/1024)+' KB';}
function localMediaURL(x,download=false){const u=new URL('./__media__/'+encodeURIComponent(x.id),location.href);if(download)u.searchParams.set('download','1');return u.href;}
function error(e){alert(formatImportError(e));}
async function refresh(){items=await db.all();render();}
function button(label,fn){const b=document.createElement('button');b.textContent=label;b.onclick=()=>Promise.resolve().then(fn).catch(error);return b;}
function actions(title){$('action-title').textContent=title;$('action-body').replaceChildren();if(!$('actions').open)$('actions').showModal();return $('action-body');}
function uniqueName(name,parent,except){if(items.some(x=>x.parent===parent&&x.name===name&&x.id!==except))throw Error('同じ名前の項目があります。');return name;}
function rename(x){const body=actions(x?'名前を変更':'新しいフォルダ'),input=document.createElement('input');input.value=x?.name||'';input.maxLength=240;input.setAttribute('aria-label','名前');body.append(input);body.append(button('保存',async()=>{const parent=x?x.parent:page,name=uniqueName(validName(input.value),parent,x?.id);const latest=x?(await db.all()).find(y=>y.id===x.id):null;if(x&&!latest)throw Error('項目が見つかりません。');await db.put(latest?{...latest,name}:{id:crypto.randomUUID(),name,parent,root:items.find(y=>y.id===page).root,type:'folder',created:Date.now()});$('actions').close();await refresh();}));input.focus();}
function menu(x){if(busy||ROOTS.includes(x.id))return;const body=actions(x.name);body.append(button('名前を変更',()=>rename(x)),button('別のフォルダへ移動',()=>move(x)));if(x.type!=='folder'&&!x.pending){body.append(button('サムネイルを変更',()=>{thumbnailTarget=x.id;$('thumbnail-file').value='';$('thumbnail-file').click();}));if(x.type==='video')body.append(button('動画からサムネイルを作り直す',()=>regenerateThumb(x)));body.append(button('字幕を設定',()=>subtitleMenu(x)));}if(x.type!=='folder'&&!x.pending)body.append(button('ファイルに書き出す',()=>{const a=document.createElement('a');a.href=localMediaURL(x,true);a.download=x.name;document.body.append(a);a.click();a.remove();}));const del=button('削除',()=>confirmDeletion([x.id],x.name));del.className='danger';body.append(del);}
function confirmDeletion(roots,label){
 const chosen=new Set();for(const id of roots)for(const child of descendants(items,id))if(!ROOTS.includes(child))chosen.add(child);
 const selected=items.filter(x=>chosen.has(x.id)),bytes=selected.reduce((n,x)=>n+(x.size||0),0);
 const body=actions('削除の確認'),p=document.createElement('p');
 p.textContent='「'+label+'」を削除します。対象 '+selected.length+'項目 / ファイル容量 '+size(bytes)+'。このアプリ内のデータは元に戻せません。元の「ファイル」アプリのデータは削除しません。';body.append(p);
 const commit=button('削除する',async()=>{
  commit.disabled=true;cancel.disabled=true;$('action-close').disabled=true;busy=true;commit.textContent='保存データを削除中…';
  try{
   await markQueue;
   // Keep the open player running when the file it plays is not being deleted.
   const keepPlayer=typeof page==='object'&&!chosen.has(page.id);
   if(!keepPlayer)for(const m of [audio,video]){m.pause();m.removeAttribute('src');m.load();}
   if(autoJob&&chosen.has(autoJob.id))stopAutoSubtitle('ファイルを削除したため中止しました。');
   await db.remove([...chosen]);
   if(await db.remainingRecords([...chosen]))throw Error('保存データが残っています。もう一度削除してください。');
   for(const id of chosen){thumbQueue.delete(id);attemptedThumbs.delete(id);}
   items=await db.all();if(typeof page==='object'&&chosen.has(page.id))page=page.parent;
   busy=false;selecting=false;selectedIds.clear();if(!keepPlayer)render();const result=actions('削除完了');const message=document.createElement('p');
   message.textContent=selected.length+'項目（ファイル容量 '+size(bytes)+'）を削除しました。動画・音声の保存データ本体も残っていないことを確認しました。Safari全体の容量表示や実際の空き容量への反映は、ここでは確認できません。';result.append(message);
  }catch(e){p.textContent=formatImportError(e);commit.disabled=false;cancel.disabled=false;commit.textContent='もう一度削除する';}
  finally{busy=false;$('action-close').disabled=false;}
 });commit.className='danger';const cancel=button('キャンセル',()=>$('actions').close());body.append(commit,cancel);
}
function move(x){let target=x.root;const excluded=descendants(items,x.id);function show(){const body=actions('移動先を選択'),p=document.createElement('p');p.textContent=ancestors(items,target).map(y=>y.name).join(' / ');body.append(p);const parent=items.find(y=>y.id===target)?.parent;if(parent)body.append(button('‹ 上のフォルダ',()=>{target=parent;show();}));for(const f of items.filter(y=>y.type==='folder'&&y.parent===target&&!excluded.has(y.id)))body.append(button('📁 '+f.name,()=>{target=f.id;show();}));const save=button('このフォルダへ移動',async()=>{if(!canMove(items,x,target))throw Error('この場所には移動できません。');uniqueName(x.name,target,x.id);const latest=(await db.all()).find(y=>y.id===x.id);if(!latest)throw Error('項目が見つかりません。');await db.put({...latest,parent:target});$('actions').close();await refresh();});save.disabled=!canMove(items,x,target);body.append(save);}show();}
async function ensureMediaReader(){
 if(!navigator.serviceWorker)throw Error('保存・再生の準備ができません。Safariで開いてください。');
 async function ready(){
  if(!navigator.serviceWorker.controller)return false;
  try{const response=await fetch(new URL('./__media_version__',location.href),{cache:'no-store',signal:AbortSignal.timeout(2000)});return response.headers.get('X-MyTube-Media')==='3';}catch{return false;}
 }
 // Existing compatible workers also allow import while offline.
 if(await ready())return;
 await navigator.serviceWorker.register('./sw.js');
 const deadline=Date.now()+15000;
 while(Date.now()<deadline){if(await ready())return;await new Promise(resolve=>setTimeout(resolve,250));}
 throw Error('新しい保存方式を準備中です。この画面を閉じて開き直してください。保存データの削除は不要です。');
}
let retryFiles=[],retryParent='home';
async function importFiles(selection,parent=page){
 const list=Array.from(selection);if(busy||!list.length||typeof page==='object')return;
 busy=true;importController=new AbortController();retryParent=parent;retryFiles=[];render();
 $('import-status').hidden=false;$('import-cancel').hidden=false;$('import-retry').hidden=true;$('import-cancel').textContent='取り込みを中止';
 $('import-results').replaceChildren();let success=0;
 const rows=list.map(file=>{const row=document.createElement('li');row.textContent=file.name+' — 順番待ち（まだ読み込みません）';$('import-results').append(row);return row;});
 try{
  $('import-status').textContent='保存・再生の準備を確認中…';
  await ensureMediaReader();
  // Finish any already running thumbnail read before opening the first file.
  while(thumbWorker)await new Promise(resolve=>setTimeout(resolve,100));
  await runImportBatch(list,{signal:importController.signal,betweenFiles:()=>new Promise(resolve=>setTimeout(resolve,300)),process:async(file,i)=>{
   const started=performance.now();let done=0,phase='read';
   const display=()=>{$('import-status').textContent=`${i+1}/${list.length} を1件ずつ取り込み中（保存済み ${success}件） ${file.name} — `+importProgress(done,file.size,(performance.now()-started)/1000,phase);};
   rows[i].textContent=file.name+' — 保存中';display();const ticker=setInterval(display,1000);
   try{
   const ext=file.name.split('.').pop().toLowerCase();if(!['mp4','mp3'].includes(ext))throw Error('MP4・MP3のみ対応しています。');if(!file.size)throw Error('空のファイルです。');
   const type=ext==='mp4'?'video':'audio',destination=parent==='home'?type:parent;
   if(parent!=='home'&&items.find(x=>x.id===parent)?.root!==type)throw Error('対応する「ビデオ」または「音声」のフォルダに追加してください。');
   let usage;try{usage=await navigator.storage?.estimate?.();}catch{/* An unavailable estimate must not prevent saving. */}if(usage?.quota&&usage.quota-usage.usage<file.size*1.05)throw new DOMException('空き容量が足りません。','QuotaExceededError');
   let name=file.name,index=2;while(items.some(x=>x.parent===destination&&x.name===name))name=file.name.replace(/(\.(?:mp4|mp3))?$/i,` (${index++})$1`);
   // Large files are saved first; thumbnail probing must not delay import.
   const entry={id:crypto.randomUUID(),name,parent:destination,root:type,type,size:file.size,mime:type==='video'?'video/mp4':'audio/mpeg',created:Date.now()};
   const saved=await db.add(entry,file,(bytes)=>{done=bytes;phase='write';display();},{signal:importController.signal,onRetry:(attempt,stage)=>{rows[i].textContent=file.name+' — '+stage+'を再試行中（'+attempt+'/2）';},onRead:()=>{phase='read';display();}});
   items.push(saved);if(type==='video')thumbQueue.add(saved.id);return saved;

   }finally{clearInterval(ticker);}
  },onResult:r=>{
   if(r.status==='saved'){success++;rows[r.index].textContent=r.file.name+' — 保存済み';}
   else{retryFiles.push(r.file);rows[r.index].textContent=r.file.name+' — '+(r.status==='cancelled'?'中止・未保存':formatImportError(r.error));}
  }});
 }catch(e){if(!success&&!retryFiles.length){retryFiles=list;for(const row of rows)row.textContent+=' — '+formatImportError(e);}error(e);}finally{
  busy=false;importController=null;$('import-cancel').hidden=true;$('import-retry').hidden=!retryFiles.length;
  $('import-status').textContent=`${list.length}件中 ${success}件を保存しました。`+(retryFiles.length?`${retryFiles.length}件は未保存です。下の一覧を確認してください。`:'');
  try{await refresh();scheduleThumbs();}catch(e){error(e);}
 }
}
async function info(){items=await db.all();const videos=items.filter(x=>x.type==='video'),audios=items.filter(x=>x.type==='audio');$('library-storage').textContent='このMyTube内：動画 '+videos.length+'件 / '+size(videos.reduce((n,x)=>n+(x.size||0),0))+'、音声 '+audios.length+'件 / '+size(audios.reduce((n,x)=>n+(x.size||0),0));$('delete-videos').disabled=busy||!videos.length;try{const u=await navigator.storage?.estimate?.(),protectedStorage=await navigator.storage?.persisted?.();$('storage-info').textContent=(u?size(u.usage)+' 使用 / 容量の目安 '+size(u.quota):'容量情報なし')+'。保存保護: '+(protectedStorage?'許可済み':'未許可');}catch{$('storage-info').textContent='容量情報を取得できません。';}showAiData();$('offline-info').textContent=offlineReady?'オフライン用画面を準備済み':'オフラインの準備中、または未完了';$('about').showModal();}
$('delete-videos').onclick=()=>{$('about').close();confirmDeletion(items.filter(x=>x.type==='video').map(x=>x.id),'このMyTube内の動画すべて（音声は残します）');};
$('back').onclick=back;$('info').onclick=info;$('close').onclick=()=>$('about').close();$('action-close').onclick=()=>$('actions').close();$('new-folder').onclick=()=>rename();
$('add').onclick=()=>{$('file').value='';const root=items.find(x=>x.id===page)?.root;$('file').accept=root==='video'?'.mp4,video/mp4':root==='audio'?'.mp3,audio/mpeg':'.mp4,.mp3,video/mp4,audio/mpeg';$('file').click();};
$('import-cancel').onclick=()=>{importController?.abort();$('import-cancel').textContent='中止処理中…';};
$('file').onchange=e=>{const list=Array.from(e.target.files);importFiles(list).catch(error);};
$('import-retry').onclick=()=>importFiles(retryFiles,retryParent).catch(error);
$('protect').onclick=async()=>{try{const granted=await navigator.storage?.persist?.();$('storage-info').textContent=granted?'保存保護が許可されました。Webサイトデータの手動削除は防げません。':'この環境では保存保護が許可されませんでした。元ファイルは別にも保管してください。';}catch(e){error(e);}};
window.addEventListener('beforeunload',e=>{if(busy||autoJob){e.preventDefault();e.returnValue='';}});
let subtitleTarget=null;
function subtitleMenu(x){
 if(!x)return;const body=actions('字幕 — '+x.name);const p=document.createElement('p');p.textContent=x.subtitles?.length?x.subtitles.length+'件の字幕を保存済みです。':'字幕データがありません。自動で作るか、SRT／VTTを追加するか、時刻と文章を入力してください。';body.append(p);
 body.append(button('自動で字幕を作る（試作）',()=>autoSubtitle(x)),button('SRT／VTTファイルを選ぶ',()=>{subtitleTarget=x;$('subtitle-file').click();}),button('字幕を手入力する',()=>editSubtitle(x)));
 if(x.subtitles?.length){body.append(button('字幕を表示 / 非表示',()=>{cc=!cc;$('cc').classList.toggle('on',cc);$('cc').setAttribute('aria-pressed',String(cc));$('actions').close();}),button('字幕を削除',async()=>{if(confirm('このファイルの字幕を削除しますか？')){await saveSubtitles(x,[]);$('actions').close();}}));}
}
async function saveSubtitles(x,cues){
 await markQueue;const latest=(await db.all()).find(y=>y.id===x.id);if(!latest)throw Error('ファイルが見つかりません。');
 await db.put({...latest,subtitles:cues});x.subtitles=cues;if(item?.id===x.id)item.subtitles=cues;items=await db.all();cc=true;$('cc').classList.add('on');$('cc').setAttribute('aria-pressed','true');sync();
}
function editSubtitle(x){
 const body=actions('字幕を追加');const inputs=[];
 for(const [label,value,type] of [['開始（秒）',String(Math.floor(item?.id===x.id?media.currentTime:0)),'number'],['終了（秒）',String(Math.floor(item?.id===x.id?media.currentTime:0)+5),'number'],['字幕の文章','','text']]){const l=document.createElement('label');l.textContent=label;const input=document.createElement(type==='text'?'textarea':'input');if(type!=='text'){input.type=type;input.min='0';input.step='.1';}input.value=value;input.setAttribute('aria-label',label);l.append(input);body.append(l);inputs.push(input);}
 body.append(button('保存',async()=>{const start=Number(inputs[0].value),end=Number(inputs[1].value),text=inputs[2].value.trim();if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||!text)throw Error('開始・終了時刻と字幕の文章を確認してください。');await saveSubtitles(x,[...(x.subtitles||[]),{start,end,text}].sort((a,b)=>a.start-b.start));$('actions').close();}));
}
// --- Auto subtitles (prototype) ---
// The file is decoded to 16 kHz mono here; Whisper runs in transcribe-worker.js on this device.
// It runs in the background: cues are saved after every 30-second window so they show while the
// rest is still being made, and the window at the playback position (also after seeking) goes next.
const AUTO_SUBTITLE_MAX_BYTES=300*1024*1024,AUTO_SUBTITLE_MAX_SECONDS=90*60,AUTO_SUBTITLE_LEAD=3;
let autoJob=null;
const autoStatus=document.createElement('div'),autoStatusText=document.createElement('span'),autoStop=document.createElement('button');
autoStatus.id='auto-subtitle-status';autoStatus.setAttribute('role','status');autoStatus.hidden=true;autoStop.textContent='中止';autoStatus.append(autoStatusText,autoStop);document.body.append(autoStatus);
autoStop.onclick=()=>stopAutoSubtitle('中止しました。できた所までの字幕は保存済みです。');
let autoHideTimer;
function autoMessage(text,hideAfter=0){clearTimeout(autoHideTimer);autoStatus.hidden=false;autoStatusText.textContent=text;autoStop.hidden=!autoJob;if(hideAfter)autoHideTimer=setTimeout(()=>{if(!autoJob)autoStatus.hidden=true;},hideAfter);}
function autoSubtitle(x){
 const body=actions('自動で字幕を作る（試作）'),p=document.createElement('p');body.append(p);
 if(autoJob){p.textContent=autoJob.id===x.id?'このファイルの字幕を作成中です。画面下に進み具合が出ています。':'別のファイルの字幕を作成中です。終わるか、画面下の「中止」を押してから始めてください。';return;}
 if(x.size>AUTO_SUBTITLE_MAX_BYTES){p.textContent='試作版は'+size(AUTO_SUBTITLE_MAX_BYTES)+'までのファイルに対応しています（このファイルは'+size(x.size)+'）。';return;}
 p.textContent='このiPadの中で音声を文字にします。動画・音声は外部へ送りません。作成は裏で進み、できた所から字幕が出ます。再生中なら、見ている位置から先に作ります。初回だけAIのデータをダウンロードします（アプリ情報から削除できます）。';
 if(x.subtitles?.length){const w=document.createElement('p');w.textContent='いまの字幕（'+x.subtitles.length+'件）は、自動字幕で置き換えます。';body.append(w);}
 const sizes=document.createElement('p');sizes.textContent='初回のダウンロード：速さ優先 約160MB、精度優先 約410MB（GPUが使えない端末では約80MB・約250MB）。';body.append(sizes);
 body.append(button('速さ優先で作る',()=>startAutoSubtitle(x,'fast')),button('精度優先で作る',()=>startAutoSubtitle(x,'accurate')));
}
function resampleTo16k(buffer){
 const channels=buffer.numberOfChannels,length=buffer.length,mono=new Float32Array(length);
 for(let c=0;c<channels;c++){const d=buffer.getChannelData(c);for(let i=0;i<length;i++)mono[i]+=d[i]/channels;}
 if(buffer.sampleRate===16000)return mono;
 const ratio=buffer.sampleRate/16000,out=new Float32Array(Math.floor(length/ratio));
 for(let i=0;i<out.length;i++){const from=Math.floor(i*ratio),to=Math.min(length,Math.floor((i+1)*ratio));let sum=0;for(let j=from;j<to;j++)sum+=mono[j];out[i]=to>from?sum/(to-from):0;}
 return out;
}
async function speechSamples(x){
 const blob=await db.blob(x.id);if(!blob)throw Error('保存データがありません。');
 const bytes=await blob.arrayBuffer();
 const AC=window.OfflineAudioContext||window.webkitOfflineAudioContext;if(!AC)throw Error('このブラウザでは音声を取り出せません。');
 let decoded;
 try{decoded=await new AC(1,1,16000).decodeAudioData(bytes.slice(0));}
 catch{try{decoded=await new AC(1,1,44100).decodeAudioData(bytes);}catch{throw Error('このファイルから音声を取り出せませんでした。');}}
 if(decoded.duration>AUTO_SUBTITLE_MAX_SECONDS)throw Error('試作版は'+(AUTO_SUBTITLE_MAX_SECONDS/60)+'分までの長さに対応しています。');
 return resampleTo16k(decoded);
}
async function startAutoSubtitle(x,mode){
 if(autoJob)throw Error('別の字幕を作成中です。終わるか中止してから始めてください。');
 $('actions').close();
 const job={id:x.id,x,worker:null,windows:new Map(),wakeLock:null,device:'',processedMs:0,saving:Promise.resolve(),stopped:false};
 autoJob=job;cc=true;$('cc').classList.add('on');$('cc').setAttribute('aria-pressed','true');
 autoMessage('自動字幕：音声を取り出しています…');
 try{job.wakeLock=await navigator.wakeLock?.request?.('screen');}catch{/* Keeping the screen on is optional. */}
 try{
  const samples=await speechSamples(x);
  if(job.stopped)return;
  job.worker=new Worker(new URL('./transcribe-worker.js?v=3.8.0',import.meta.url),{type:'module'});
  job.worker.onerror=e=>failAutoSubtitle(job,Error('文字起こしの準備に失敗しました。通信状態を確認してください。'+(e.message||'')));
  job.worker.onmessage=({data})=>onAutoMessage(job,data);
  autoMessage('自動字幕：AIを準備中…');
  const from=item?.id===x.id?media.currentTime+AUTO_SUBTITLE_LEAD:0;
  job.worker.postMessage({type:'run',mode,from,audio:samples},[samples.buffer]);
 }catch(e){failAutoSubtitle(job,e);}
}
function onAutoMessage(job,data){
 if(autoJob!==job)return;
 const where=()=>job.device==='gpu'?'GPU':'CPU';
 if(data.type==='load')autoMessage('自動字幕：AIを準備中'+(data.total?' '+Math.floor(data.loaded/data.total*100)+'%（'+size(data.loaded)+' / '+size(data.total)+'）':'…'));
 else if(data.type==='ready'){job.device=data.device;autoMessage('自動字幕：作成中 0%（'+where()+'）');}
 else if(data.type==='window'){
  job.windows.set(data.index,data.cues);job.processedMs+=data.ms;
  const cues=[...job.windows.values()].flat().sort((a,b)=>a.start-b.start);
  job.saving=job.saving.then(()=>storeAutoCues(job.x,cues)).catch(e=>failAutoSubtitle(job,e));
  const speed=data.done*30/Math.max(.001,job.processedMs/1000);
  autoMessage('自動字幕：作成中 '+Math.floor(data.done/data.total*100)+'%（'+where()+'・再生の約'+speed.toFixed(1)+'倍の速さ）');
 }
 else if(data.type==='done')job.saving.then(()=>{if(autoJob!==job)return;const n=[...job.windows.values()].flat().length;endAutoSubtitle(job);autoMessage(n?'自動字幕：完成しました（'+n+'件）。間違いがあることがあります。':'自動字幕：話し声を見つけられませんでした。',8000);});
 else if(data.type==='error')failAutoSubtitle(job,Error('文字起こしに失敗しました。'+data.message));
}
function endAutoSubtitle(job){if(autoJob===job)autoJob=null;job.stopped=true;job.worker?.terminate();job.wakeLock?.release?.().catch(()=>{});autoStop.hidden=true;}
function failAutoSubtitle(job,e){if(autoJob!==job)return;endAutoSubtitle(job);autoMessage('自動字幕：'+formatImportError(e),12000);}
function stopAutoSubtitle(message){const job=autoJob;if(!job)return;endAutoSubtitle(job);autoMessage('自動字幕：'+message,6000);}
function prioritizeAutoSubtitle(){if(autoJob?.worker&&item?.id===autoJob.id)autoJob.worker.postMessage({type:'prioritize',time:media.currentTime+AUTO_SUBTITLE_LEAD});}
for(const m of [audio,video])for(const e of ['seeked','play'])m.addEventListener(e,()=>{if(m===media)prioritizeAutoSubtitle();});
async function storeAutoCues(x,cues){
 await markQueue;const latest=(await db.all()).find(y=>y.id===x.id);if(!latest)throw Error('ファイルが削除されたため中止しました。');
 await db.put({...latest,subtitles:cues});x.subtitles=cues;if(item?.id===x.id)item.subtitles=cues;items=await db.all();
}
// The model and library are the only space auto subtitles use; アプリ情報 shows and deletes them.
const AI_CACHES=['transformers-cache','mytube-ai-v1'];
async function aiDataSize(){
 let bytes=0;if(!window.caches)return 0;
 for(const name of AI_CACHES){if(!(await caches.has(name)))continue;const cache=await caches.open(name);for(const request of await cache.keys()){const response=await cache.match(request);const length=Number(response?.headers.get('content-length'));bytes+=length>0?length:(await response.blob()).size;}}
 return bytes;
}
async function showAiData(){
 $('ai-delete').disabled=true;$('ai-info').textContent='自動字幕のAIデータ：確認中…';
 try{const bytes=await aiDataSize();$('ai-info').textContent='自動字幕のAIデータ：'+(bytes?size(bytes):'なし')+(bytes?'（字幕は数KBで、別に保存されています）':'');$('ai-delete').disabled=!bytes||!!autoJob;}
 catch{$('ai-info').textContent='自動字幕のAIデータの容量を確認できません。';$('ai-delete').disabled=!!autoJob;}
}
$('ai-delete').onclick=async()=>{
 if(autoJob)return;
 if(!confirm('自動字幕のAIデータを削除しますか？作った字幕は残ります。次に自動字幕を作るときに、もう一度ダウンロードします。'))return;
 for(const name of AI_CACHES)await caches.delete(name);
 await showAiData();
};
$('subtitle-file').onchange=async e=>{const file=e.target.files[0],target=subtitleTarget;e.target.value='';if(!file||!target)return;try{if(file.size>5*1024*1024)throw Error('字幕ファイルは5MB以下で指定してください。');const cues=parseSubtitles(await file.text());await saveSubtitles(target,cues);$('actions').close();notice(cues.length+'件の字幕を保存しました。');}catch(e){error(e);}};
let thumbnailTarget=null,thumbWorker=false;
$('artbtn').onclick=()=>{if(item?.type!=='audio')return;thumbnailTarget=item.id;$('thumbnail-file').value='';$('thumbnail-file').click();};
const thumbQueue=new Set(),attemptedThumbs=new Set();
function updateThumbTiles(){for(const card of document.querySelectorAll('[data-item-id]')){const entry=items.find(x=>x.id===card.dataset.itemId),art=card.querySelector('.thumb');if(!entry?.thumb||!art)continue;let img=art.querySelector('img');if(!img){img=document.createElement('img');img.alt='';art.replaceChildren(img);}if(img.getAttribute('src')!==entry.thumb)img.src=entry.thumb;}}
async function reloadThumbMetadata(){items=await db.all();if(item){const x=items.find(x=>x.id===item.id);if(x){item.thumb=x.thumb;item.thumbSource=x.thumbSource;}}syncAudioArtwork();updateThumbTiles();}
function scheduleThumbs(){for(const x of items)if(x.type==='video'&&!x.pending&&!x.thumb&&!attemptedThumbs.has(x.id))thumbQueue.add(x.id);runThumbQueue();}
async function runThumbQueue(){
 if(thumbWorker||!thumbQueue.size||!navigator.serviceWorker?.controller)return;thumbWorker=true;
 try{while(thumbQueue.size){
  if(busy||item||libraryDrag?.active()){setTimeout(runThumbQueue,1500);break;}
  const id=thumbQueue.values().next().value;thumbQueue.delete(id);attemptedThumbs.add(id);
  const x=(await db.all()).find(x=>x.id===id);if(!x||x.thumb||x.pending)continue;
  const image=await videoThumbnail(localMediaURL(x));if(image){await db.setThumbnail(id,image,'auto');await reloadThumbMetadata();}
 }}catch(e){console.warn('Thumbnail preparation failed',e);}finally{thumbWorker=false;}
}
async function regenerateThumb(x){const body=actions('サムネイルを作成中…');body.textContent='動画から画像を取得しています。';const image=await videoThumbnail(localMediaURL(x));if(!image)throw Error('動画から画像を取得できませんでした。「サムネイルを変更」から画像を選べます。');await db.setThumbnail(x.id,image,'auto',true);await reloadThumbMetadata();$('actions').close();}
$('thumbnail-file').onchange=async e=>{const file=e.target.files[0],id=thumbnailTarget;if(!file||!id)return;try{const image=await imageThumbnail(file);await db.setThumbnail(id,image,'custom');await reloadThumbMetadata();$('actions').close();}catch(e){error(e);}};
video.addEventListener('loadeddata',()=>{if(!item||item.type!=='video'||item.thumb)return;const id=item.id;try{const c=document.createElement('canvas');c.width=480;c.height=Math.max(1,Math.round(480*video.videoHeight/video.videoWidth));c.getContext('2d').drawImage(video,0,0,c.width,c.height);db.setThumbnail(id,c.toDataURL('image/jpeg',.8),'auto').then(reloadThumbMetadata).catch(()=>{});}catch{}});
libraryDrag=enableLibraryDrag({
 items:()=>items,page:()=>typeof page==='string'?page:page.parent,
 blocked:()=>selecting||busy||navigating||typeof page!=='string'||$('actions').open||$('about').open,
 prepare:()=>{resetSwipe();clearTimeout(tapTimer);},
 suppress:()=>{suppressClickUntil=Date.now()+650;},
 navigate:async(target,backward)=>{
  if(navigating)return;
  await animatePage(backward?'back':'forward',()=>{
   page=target;const path=target==='home'?[]:ancestors(items,target);stack=target==='home'?[]:['home',...path.slice(0,-1).map(x=>x.id)];render();
  });
 },
 drop:async(id,target)=>{
  await markQueue;const latest=await db.all(),updated=validateDrop(latest,id,target);
  if(updated)await db.put(updated);items=await db.all();render();
  if(updated){$('import-status').hidden=false;$('import-status').textContent='「'+updated.name+'」を「'+items.find(x=>x.id===target).name+'」へ移動しました。';}
 },error:e=>{$('import-status').hidden=false;$('import-status').textContent=e.message||'移動できませんでした。';}
});
try{
 await db.openDB();items=await db.all();render();
 if('serviceWorker' in navigator){navigator.serviceWorker.addEventListener('controllerchange',()=>{scheduleThumbs();if(item&&media.error){media.load();notice('再生の準備ができました。再生ボタンを押してください。');}});navigator.serviceWorker.register('./sw.js').then(()=>navigator.serviceWorker.ready).then(()=>{offlineReady=true;scheduleThumbs();}).catch(()=>{$('import-status').hidden=false;$('import-status').textContent='オフラインの準備に失敗しました。オンラインで再読み込みしてください。';});}
}catch(e){$('add').disabled=true;$('new-folder').disabled=true;$('library').textContent='保存データを開けませんでした。Safariの通常モードで開いてください。'+e.message;}
